package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/version"
)

// Kind classifies why a backup archive exists.
type Kind string

const (
	KindManual     Kind = "manual"
	KindScheduled  Kind = "scheduled"
	KindPreRestore Kind = "pre_restore"
	KindImported   Kind = "imported"
	// KindPreUpdate is the recovery point of a Tilecast Managed update. The
	// Supervisor creates it with the previous Server while that Server is
	// stopped, and restores it when the update rolls back.
	KindPreUpdate Kind = "pre_update"
)

// ErrInsufficientSpace answers a backup that would not fit on its volume
// with the reserved free space left.
var ErrInsufficientSpace = errors.New("not enough space on the backup volume")

// ParseKind accepts the kinds a command line may request.
func ParseKind(value string) (Kind, bool) {
	switch Kind(value) {
	case KindManual, KindPreUpdate:
		return Kind(value), true
	}
	return "", false
}

// fileComponent maps a directory on disk to an archive prefix.
type fileComponent struct {
	name    string
	root    string
	prefix  string
	exclude func(rel string) bool
}

// CreateOptions configures one backup creation run.
type CreateOptions struct {
	DB          *pgxpool.Pool
	MediaRoot   string
	UpdatesRoot string
	BackupRoot  string
	Kind        Kind
	// Build is stamped into the manifest so support and restore workflows
	// can tell which server build created the archive.
	Build version.Build
	// ReservedFreeBytes must remain free on the backup volume after the
	// estimated archive is written.
	ReservedFreeBytes int64
	Limits            Limits
	// Progress receives coarse phase updates; may be nil.
	Progress func(phase string, percent int)
	// Clock supports deterministic archive names in tests; nil uses time.Now.
	Clock func() time.Time
}

// CreateResult describes a completed, verified archive.
type CreateResult struct {
	FileName      string
	Path          string
	SizeBytes     int64
	ArchiveSHA256 string
	Manifest      Manifest
}

// backupComponents returns the durable file components included in a backup.
// Media uploads (in-flight) and trash are transient and excluded. Cached
// Player update artifacts are also excluded: release/deployment metadata lives
// in PostgreSQL and the artifacts can be cached again from the update provider.
func backupComponents(mediaRoot string) []fileComponent {
	return []fileComponent{
		{name: ComponentMediaOriginals, root: filepath.Join(mediaRoot, "originals"), prefix: originalsPrefix},
		{name: ComponentMediaVariants, root: filepath.Join(mediaRoot, "variants"), prefix: variantsPrefix},
		{name: ComponentMediaThumbnails, root: filepath.Join(mediaRoot, "thumbnails"), prefix: thumbnailsPrefix},
	}
}

// Create builds a complete backup archive using temporary files, fully
// verifies it, and only then atomically renames it into the backup root.
func Create(ctx context.Context, opts CreateOptions) (CreateResult, error) {
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	now := opts.Clock().UTC()
	if opts.Progress == nil {
		opts.Progress = func(string, int) {}
	}

	tmpDir := filepath.Join(opts.BackupRoot, "tmp")
	if err := os.MkdirAll(tmpDir, 0o750); err != nil {
		return CreateResult{}, fmt.Errorf("create backup workspace: %w", err)
	}

	opts.Progress("checking_disk_space", 2)
	if err := checkBackupDiskSpace(ctx, opts); err != nil {
		return CreateResult{}, err
	}

	fileName := archiveFileName(now, opts.Kind)
	partialPath := filepath.Join(tmpDir, fileName+".partial")
	partial, err := os.OpenFile(partialPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return CreateResult{}, fmt.Errorf("create archive file: %w", err)
	}
	cleanup := func() {
		partial.Close()
		os.Remove(partialPath)
	}

	// Capture the known missing paths before the first database snapshot, not
	// after a worker may have unlinked them. Keep this baseline across retries.
	missingBefore, err := missingMediaBeforeCapture(ctx, opts.DB, opts.MediaRoot)
	if err != nil {
		cleanup()
		return CreateResult{}, err
	}

	var writer *archiveWriter
	var snapshot snapshotInfo
	var components []ManifestComponent
	// A media worker finishing a deletion between the database snapshot and
	// the file walk leaves an archive whose rows name files it does not hold.
	// Capture again when that happens; a few tries absorb the narrow window.
	for attempt := 1; ; attempt++ {
		if attempt > 1 {
			if err := partial.Truncate(0); err != nil {
				cleanup()
				return CreateResult{}, fmt.Errorf("restart archive: %w", err)
			}
			if _, err := partial.Seek(0, io.SeekStart); err != nil {
				cleanup()
				return CreateResult{}, fmt.Errorf("restart archive: %w", err)
			}
		}
		writer = newArchiveWriter(partial)
		var captureErr error
		snapshot, components, captureErr = captureArchive(ctx, opts, writer, tmpDir, missingBefore)
		if captureErr == nil {
			break
		}
		if !errors.Is(captureErr, errMediaChanged) || attempt >= maxCaptureAttempts {
			cleanup()
			return CreateResult{}, captureErr
		}
	}

	packages, err := snapshotPackages(ctx, opts.DB)
	if err != nil {
		cleanup()
		return CreateResult{}, fmt.Errorf("package snapshot failed: %w", err)
	}

	manifest := Manifest{
		FormatVersion:    FormatVersion,
		TilecastVersion:  opts.Build.Version,
		ServerChannel:    opts.Build.Channel,
		BuildCommit:      opts.Build.Commit,
		BuildDate:        opts.Build.Date,
		SchemaVersion:    snapshot.SchemaVersion,
		InstallationID:   snapshot.InstallationID,
		OrganizationName: snapshot.OrganizationName,
		CreatedAt:        now,
		Components:       components,
		Database:         DatabaseManifest{Tables: snapshot.Tables, Sequences: snapshot.Sequences},
		Packages:         packages,
		PluginSecrets:    snapshot.PluginSecrets,
	}

	opts.Progress("finalizing_archive", 85)
	if err := writer.finish(manifest); err != nil {
		cleanup()
		return CreateResult{}, err
	}
	if err := partial.Sync(); err != nil {
		cleanup()
		return CreateResult{}, fmt.Errorf("flush archive: %w", err)
	}
	if err := partial.Close(); err != nil {
		os.Remove(partialPath)
		return CreateResult{}, fmt.Errorf("close archive: %w", err)
	}

	// The archive only becomes visible after every component and checksum
	// verifies against the manifest that was just written.
	opts.Progress("verifying", 90)
	verified, err := Verify(ctx, partialPath, opts.Limits)
	if err != nil {
		os.Remove(partialPath)
		return CreateResult{}, fmt.Errorf("new archive failed verification: %w", err)
	}

	finalPath := filepath.Join(opts.BackupRoot, fileName)
	if err := os.Rename(partialPath, finalPath); err != nil {
		os.Remove(partialPath)
		return CreateResult{}, fmt.Errorf("finalize archive: %w", err)
	}
	stat, err := os.Stat(finalPath)
	if err != nil {
		return CreateResult{}, fmt.Errorf("stat finished archive: %w", err)
	}
	opts.Progress("complete", 100)
	return CreateResult{
		FileName:      fileName,
		Path:          finalPath,
		SizeBytes:     stat.Size(),
		ArchiveSHA256: verified.ArchiveSHA256,
		Manifest:      verified.Manifest,
	}, nil
}

// snapshotPackages pins the activated extension packages into the backup
// manifest: exact IDs, versions, digests, sources, and signer identities.
// The full rows ride in the database snapshot; the summary names them
// without a restore.
func snapshotPackages(ctx context.Context, db *pgxpool.Pool) ([]PackageRecord, error) {
	rows, err := db.Query(ctx, `SELECT package_id,package_version,digest,source_kind,
		source_reference,registry_reference,signer_identity,trust_state
		FROM installed_packages ORDER BY package_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PackageRecord{}
	for rows.Next() {
		var record PackageRecord
		if err := rows.Scan(&record.PackageID, &record.PackageVersion,
			&record.Digest, &record.SourceKind, &record.SourceReference,
			&record.RegistryReference, &record.SignerIdentity,
			&record.TrustState); err != nil {
			return nil, err
		}
		out = append(out, record)
	}
	return out, rows.Err()
}

func databaseComponent(files []ManifestFile) ManifestComponent {
	summary := ManifestComponent{Name: ComponentDatabase}
	for _, file := range files {
		if strings.HasPrefix(file.Path, databasePrefix) {
			summary.FileCount++
			summary.TotalBytes += file.SizeBytes
		}
	}
	return summary
}

// archiveDirectory walks one component directory and adds every regular file.
// Symlinks are rejected outright: a Tilecast-managed tree never contains
// them, and following one could leak files from outside the tree.
func archiveDirectory(ctx context.Context, writer *archiveWriter, component fileComponent) (ManifestComponent, error) {
	summary := ManifestComponent{Name: component.name}
	if _, err := os.Stat(component.root); os.IsNotExist(err) {
		// An empty component (for example no player updates yet) is valid.
		return summary, nil
	}
	err := filepath.WalkDir(component.root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("%s is not a regular file; refusing to archive it", path)
		}
		rel, err := filepath.Rel(component.root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if component.exclude != nil && component.exclude(rel) {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		file, err := os.Open(path)
		if err != nil {
			return err
		}
		defer file.Close()
		if err := writer.addFile(component.prefix+rel, info.Size(), info.ModTime(), file); err != nil {
			return err
		}
		summary.FileCount++
		summary.TotalBytes += info.Size()
		return nil
	})
	if errors.Is(err, fs.ErrNotExist) {
		return ManifestComponent{}, fmt.Errorf("%w: %w", errMediaChanged, err)
	}
	if err != nil {
		return ManifestComponent{}, err
	}
	return summary, nil
}

const maxCaptureAttempts = 3

// captureArchive writes the database snapshot and the file components into
// writer, then checks that every media file the snapshot names was archived.
func captureArchive(ctx context.Context, opts CreateOptions, writer *archiveWriter, tmpDir string, missingBefore map[string]struct{}) (snapshotInfo, []ManifestComponent, error) {
	opts.Progress("database_snapshot", 5)
	snapshot, err := dumpDatabase(ctx, opts.DB, writer, tmpDir, opts.Kind == KindPreRestore, func(table string) {
		opts.Progress("database_snapshot:"+table, 10)
	})
	if err != nil {
		return snapshotInfo{}, nil, fmt.Errorf("database snapshot failed: %w", err)
	}

	components := []ManifestComponent{databaseComponent(writer.files)}
	for index, component := range backupComponents(opts.MediaRoot) {
		opts.Progress("archiving_"+component.name, 25+index*15)
		summary, err := archiveDirectory(ctx, writer, component)
		if err != nil {
			return snapshotInfo{}, nil, fmt.Errorf("archive %s: %w", component.name, err)
		}
		components = append(components, summary)
	}
	// Normal backups omit all update files. The safety archive also captures
	// verified direct uploads, which cannot be fetched from a provider.
	updateSummary, err := archiveDirectUploads(ctx, writer, opts.UpdatesRoot, snapshot.DirectUploads)
	if err != nil {
		return snapshotInfo{}, nil, fmt.Errorf("archive direct Player uploads: %w", err)
	}
	components = append(components, updateSummary)
	if err := checkMediaConsistency(ctx, opts.DB, snapshot.MediaFiles, writer.files, missingBefore); err != nil {
		return snapshotInfo{}, nil, err
	}
	return snapshot, components, nil
}

func archiveFileName(now time.Time, kind Kind) string {
	suffix := ""
	switch kind {
	case KindPreRestore:
		suffix = "-pre-restore"
	case KindPreUpdate:
		suffix = "-pre-update"
	}
	return fmt.Sprintf("tilecast-backup-%s%s.tar", now.Format("20060102T150405Z"), suffix)
}

// checkBackupDiskSpace estimates the archive size from the database size and
// component file sizes, and requires that plus the reserve to fit on the
// backup volume.
func checkBackupDiskSpace(ctx context.Context, opts CreateOptions) error {
	var databaseBytes int64
	if err := opts.DB.QueryRow(ctx, `SELECT pg_database_size(current_database())`).Scan(&databaseBytes); err != nil {
		return fmt.Errorf("estimate database size: %w", err)
	}
	estimate := databaseBytes
	for _, component := range backupComponents(opts.MediaRoot) {
		size, err := directorySize(component.root)
		if err != nil {
			return fmt.Errorf("estimate %s size: %w", component.name, err)
		}
		estimate += size
	}
	if opts.Kind == KindPreRestore {
		uploads, err := directUploadArtifacts(ctx, opts.DB)
		if err != nil {
			return err
		}
		for _, upload := range uploads {
			estimate += upload.Size
		}
	}
	available, err := availableBytes(opts.BackupRoot)
	if err != nil {
		return fmt.Errorf("check backup volume free space: %w", err)
	}
	needed := estimate + estimate/10 + opts.ReservedFreeBytes
	if int64(available) < needed {
		return fmt.Errorf("%w: about %d bytes needed, %d available", ErrInsufficientSpace, needed, available)
	}
	return nil
}

func directorySize(root string) (int64, error) {
	var total int64
	if _, err := os.Stat(root); os.IsNotExist(err) {
		return 0, nil
	}
	err := filepath.WalkDir(root, func(_ string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.Type().IsRegular() {
			info, err := entry.Info()
			if err != nil {
				return err
			}
			total += info.Size()
		}
		return nil
	})
	return total, err
}

func availableBytes(path string) (uint64, error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, err
	}
	return stat.Bavail * uint64(stat.Bsize), nil
}
