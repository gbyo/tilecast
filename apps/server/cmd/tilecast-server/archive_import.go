package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/backup"
)

var (
	importStagePattern   = regexp.MustCompile(`^import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.partial$`)
	importArchivePattern = regexp.MustCompile(`^tilecast-backup-[0-9]{8}T[0-9]{6}Z(-pre-restore|-pre-update)?\.tar$`)
)

func validStagedImport(root, stage, destination string) bool {
	return stage == filepath.Join(root, "tmp", filepath.Base(stage)) &&
		importStagePattern.MatchString(filepath.Base(stage)) &&
		destination == filepath.Join(root, filepath.Base(destination)) &&
		importArchivePattern.MatchString(filepath.Base(destination))
}

// publishStagedImport consumes a private regular file. No catalog entry or
// final archive is changed until verification and restore planning succeed.
// A hard link on the same volume is atomic and, unlike Rename, fails if the
// destination already exists (including an unrecognized file or symlink).
func publishStagedImport(ctx context.Context, db *pgxpool.Pool, stage, destination string, limits backup.Limits) (backup.VerifyResult, error) {
	info, err := os.Lstat(stage)
	if err != nil {
		return backup.VerifyResult{}, err
	}
	if !info.Mode().IsRegular() {
		return backup.VerifyResult{}, fmt.Errorf("staged archive is not a regular file")
	}
	defer os.Remove(stage)
	result, err := backup.Verify(ctx, stage, limits)
	if err != nil {
		return backup.VerifyResult{}, err
	}
	if _, err := backup.Plan(ctx, db, stage, limits); err != nil {
		return backup.VerifyResult{}, err
	}
	if _, err := uuid.Parse(result.Manifest.InstallationID); err != nil {
		return backup.VerifyResult{}, fmt.Errorf("the archive does not name its installation: %w", err)
	}
	if err := os.Link(stage, destination); err != nil {
		return backup.VerifyResult{}, fmt.Errorf("publish archive without overwriting: %w", err)
	}
	return result, nil
}
