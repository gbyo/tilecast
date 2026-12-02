package backup

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

type releaseArtifact struct {
	ID     uuid.UUID
	Family string
	Size   int64
	SHA256 string
}

func (a releaseArtifact) archivePath() string {
	return updatesPrefix + updates.ArtifactFileName(a.ID, a.Family)
}

type releaseQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func directUploadArtifacts(ctx context.Context, db releaseQuerier) ([]releaseArtifact, error) {
	rows, err := db.Query(ctx, `SELECT id,player_family,apk_size,apk_sha256 FROM player_releases
		WHERE source='upload' AND cache_status='cached' AND verification_status='verified'`)
	if err != nil {
		return nil, fmt.Errorf("list direct Player uploads: %w", err)
	}
	defer rows.Close()
	var artifacts []releaseArtifact
	for rows.Next() {
		var a releaseArtifact
		if err := rows.Scan(&a.ID, &a.Family, &a.Size, &a.SHA256); err != nil {
			return nil, err
		}
		artifacts = append(artifacts, a)
	}
	return artifacts, rows.Err()
}

// archiveDirectUploads uses only the verified release rows from the database
// snapshot. Never copy provider files, temporary uploads or OAuth state.
func archiveDirectUploads(ctx context.Context, writer *archiveWriter, root string, artifacts []releaseArtifact) (ManifestComponent, error) {
	summary := ManifestComponent{Name: ComponentPlayerUpdates}
	for _, a := range artifacts {
		if err := ctx.Err(); err != nil {
			return summary, err
		}
		if err := archiveDirectUpload(writer, root, a); err != nil {
			return summary, err
		}
		summary.FileCount++
		summary.TotalBytes += a.Size
	}
	return summary, nil
}

func archiveDirectUpload(writer *archiveWriter, root string, a releaseArtifact) error {
	path := filepath.Join(root, updates.ArtifactFileName(a.ID, a.Family))
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("read direct upload %s: %w", a.ID, err)
	}
	if !info.Mode().IsRegular() || info.Size() != a.Size {
		return fmt.Errorf("direct upload %s is not a regular file of the expected size", a.ID)
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	if err := writer.addFile(a.archivePath(), a.Size, info.ModTime(), file); err != nil {
		return err
	}
	if !a.matches(writer.files[len(writer.files)-1]) {
		return fmt.Errorf("direct upload %s failed release checksum verification", a.ID)
	}
	return nil
}

func (a releaseArtifact) matches(file ManifestFile) bool {
	return a.archivePath() == file.Path && a.Size == file.SizeBytes && a.SHA256 == file.SHA256
}

// Reconcile each release against the actual verified archive files, not the
// aggregate component count. A safety archive can contain direct uploads but
// still omit every provider-backed release. Legacy archives also benefit when
// a particular release file was absent or did not match its database record.
func resetRestoredPlayerUpdateCache(ctx context.Context, conn *pgx.Conn, manifest Manifest) error {
	files := make(map[string]ManifestFile)
	for _, file := range manifest.Files {
		files[file.Path] = file
	}
	rows, err := conn.Query(ctx, `SELECT id,player_family,apk_size,apk_sha256,cache_status,verification_status
		FROM player_releases WHERE cache_status<>'missing' OR cache_downloaded_bytes<>0 OR verification_status='verified'`)
	if err != nil {
		return fmt.Errorf("read restored Player releases: %w", err)
	}
	var missing []uuid.UUID
	for rows.Next() {
		var a releaseArtifact
		var cache, verification string
		if err := rows.Scan(&a.ID, &a.Family, &a.Size, &a.SHA256, &cache, &verification); err != nil {
			rows.Close()
			return err
		}
		if cache == "cached" && verification == "verified" && a.matches(files[a.archivePath()]) {
			continue
		}
		missing = append(missing, a.ID)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if len(missing) == 0 {
		return nil
	}
	_, err = conn.Exec(ctx, `UPDATE player_releases
		SET cache_status='missing',
			cache_downloaded_bytes=0,
			verification_status=CASE
				WHEN verification_status='verified' THEN 'verified_manifest'
				ELSE verification_status
			END,
			verification_error=NULL
		WHERE id=ANY($1)`, missing)
	if err != nil {
		return fmt.Errorf("reset restored Player update cache state: %w", err)
	}
	return nil
}
