package backup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5"
)

// errMediaChanged reports that media files named by the database snapshot were
// removed before the file walk reached them.
var errMediaChanged = errors.New("media files changed during the backup")

// mediaQuerier is the read side of a pool or transaction.
type mediaQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// activeMediaFiles lists the archive paths of the files that active asset
// variants refer to. It runs inside the snapshot transaction, so it names the
// same rows the table dumps hold.
func activeMediaFiles(ctx context.Context, q mediaQuerier) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT v.storage_key FROM asset_variants v JOIN assets a ON a.id=v.asset_id
		WHERE v.storage_provider='local' AND v.deleted_at IS NULL AND a.deleted_at IS NULL
		AND a.processing_status NOT IN ('deleting','deleted')`)
	if err != nil {
		return nil, fmt.Errorf("list active media files: %w", err)
	}
	defer rows.Close()
	var files []string
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, fmt.Errorf("list active media files: %w", err)
		}
		if archivePath, ok := mediaArchivePath(key); ok {
			files = append(files, archivePath)
		}
	}
	return files, rows.Err()
}

// mediaArchivePath maps a storage key to its path in the archive. Keys outside
// the three archived media roots are not backed up and are not checked.
func mediaArchivePath(key string) (string, bool) {
	key = path.Clean(strings.ReplaceAll(key, "\\", "/"))
	for _, prefix := range []string{originalsPrefix, variantsPrefix, thumbnailsPrefix} {
		if rest, ok := strings.CutPrefix("media/"+key, prefix); ok && rest != "" {
			return prefix + rest, true
		}
	}
	return "", false
}

// missingMediaBeforeCapture records pre-existing missing files before any
// database dump. An optimizer commits the replacement before unlinking the
// original, so a snapshot taken after this observation includes its replacement.
func missingMediaBeforeCapture(ctx context.Context, db mediaQuerier, root string) (map[string]struct{}, error) {
	files, err := activeMediaFiles(ctx, db)
	if err != nil {
		return nil, err
	}
	missing := make(map[string]struct{})
	for _, file := range files {
		key := strings.TrimPrefix(file, "media/")
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(key))); errors.Is(err, os.ErrNotExist) {
			missing[key] = struct{}{}
		} else if err != nil {
			return nil, fmt.Errorf("inspect media before backup: %w", err)
		}
	}
	return missing, nil
}

// checkMediaConsistency tolerates only files observed missing before the first
// snapshot whose variant remains active. A missing file first observed during
// capture is a race even if the worker has not yet updated the variant row.
func checkMediaConsistency(ctx context.Context, db mediaQuerier, expected []string, archived []ManifestFile, missingBefore map[string]struct{}) error {
	have := make(map[string]struct{}, len(archived))
	for _, file := range archived {
		have[file.Path] = struct{}{}
	}
	var missing []string
	for _, file := range expected {
		if _, ok := have[file]; !ok {
			missing = append(missing, strings.TrimPrefix(file, "media/"))
		}
	}
	if len(missing) == 0 {
		return nil
	}
	rows, err := db.Query(ctx, `SELECT v.storage_key FROM asset_variants v JOIN assets a ON a.id=v.asset_id
		WHERE v.storage_provider='local' AND v.deleted_at IS NULL AND a.deleted_at IS NULL
		AND a.processing_status NOT IN ('deleting','deleted') AND v.storage_key=ANY($1)`, missing)
	if err != nil {
		return fmt.Errorf("recheck missing media files: %w", err)
	}
	defer rows.Close()
	stillActive := make(map[string]struct{}, len(missing))
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return fmt.Errorf("recheck missing media files: %w", err)
		}
		stillActive[key] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("recheck missing media files: %w", err)
	}
	removed := 0
	for _, key := range missing {
		_, active := stillActive[key]
		_, preexisting := missingBefore[key]
		if !active || !preexisting {
			removed++
		}
	}
	if removed > 0 {
		return fmt.Errorf("%w: %d file(s) of assets present in the database snapshot were removed before they were archived", errMediaChanged, removed)
	}
	return nil
}
