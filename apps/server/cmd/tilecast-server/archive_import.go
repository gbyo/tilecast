package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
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
// A retry of an interrupted import accepts an existing archive only when it
// has exactly the verified bytes, and the caller registers it again.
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
		// An earlier import may have stopped after it published this
		// archive and before it registered it. The retry completes the
		// registration only when the existing file is the same archive.
		if errors.Is(err, os.ErrExist) {
			if same, sameErr := sameRegularFile(destination, stage); sameErr == nil && same {
				return result, nil
			}
		}
		return backup.VerifyResult{}, fmt.Errorf("publish archive without overwriting: %w", err)
	}
	return result, nil
}

// sameRegularFile reports whether path is a regular file, not a symbolic
// link, with exactly the bytes of reference.
func sameRegularFile(path, reference string) (bool, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false, err
	}
	file, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return false, err
	}
	want, err := os.Open(reference)
	if err != nil {
		return false, err
	}
	defer want.Close()
	wantInfo, err := want.Stat()
	if err != nil || wantInfo.Size() != opened.Size() {
		return false, err
	}
	a, b := make([]byte, 64<<10), make([]byte, 64<<10)
	for {
		n, errA := io.ReadFull(file, a)
		m, errB := io.ReadFull(want, b)
		if n != m || !bytes.Equal(a[:n], b[:m]) {
			return false, nil
		}
		endA := errors.Is(errA, io.EOF) || errors.Is(errA, io.ErrUnexpectedEOF)
		endB := errors.Is(errB, io.EOF) || errors.Is(errB, io.ErrUnexpectedEOF)
		if endA || endB {
			return endA && endB, nil
		}
		if errA != nil || errB != nil {
			return false, errors.Join(errA, errB)
		}
	}
}
