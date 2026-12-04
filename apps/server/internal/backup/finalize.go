package backup

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// PartialSuffix marks an archive that is still being copied into the backup
// root. The catalog ignores such a file, so an interrupted copy never shows
// as an archive.
const PartialSuffix = ".partial"

// FinalizePartial renames a verified partial archive to its archive name and
// returns that path. The caller verifies the content first.
func FinalizePartial(path string) (string, error) {
	final, ok := strings.CutSuffix(path, PartialSuffix)
	if !ok || filepath.Base(final) == "" || !strings.HasSuffix(final, ".tar") {
		return "", fmt.Errorf("%s is not a partial archive", filepath.Base(path))
	}
	if err := os.Rename(path, final); err != nil {
		return "", fmt.Errorf("finalize archive: %w", err)
	}
	if dir, err := os.Open(filepath.Dir(final)); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return final, nil
}

// RegisterVerified records an archive that passed verification as a complete,
// verified imported archive and writes its sidecar, so Studio can list and
// restore it.
func (s *Service) RegisterVerified(ctx context.Context, fileName string, result VerifyResult) error {
	now := time.Now().UTC()
	return s.RegisterArchive(ctx, Archive{
		FileName:         fileName,
		Kind:             KindImported,
		Status:           "complete",
		SizeBytes:        result.SizeBytes,
		ArchiveSHA256:    result.ArchiveSHA256,
		TilecastVersion:  result.Manifest.TilecastVersion,
		SchemaVersion:    result.Manifest.SchemaVersion,
		InstallationID:   result.Manifest.InstallationID,
		OrganizationName: result.Manifest.OrganizationName,
		Components:       result.Manifest.Components,
		Verification:     "verified",
		VerifiedAt:       &now,
		CreatedAt:        result.Manifest.CreatedAt,
	})
}
