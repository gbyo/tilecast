package httpapi

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// StorageRoots are the directories whose use System settings reports.
type StorageRoots struct {
	Media    string
	Backups  string
	Updates  string
	Packages string
	// Reserved free space that media uploads and backups keep.
	MediaReservedBytes  int64
	BackupReservedBytes int64
}

const (
	storageCacheTTL     = 5 * time.Minute
	storageWalkDeadline = 8 * time.Second
	storageWalkMaxFiles = 2_000_000
)

type storageCategory struct {
	ID string `json:"id"`
	// Status is measured, incomplete (the measurement stopped at its time
	// or file limit, so Bytes is a lower bound), or unavailable.
	Status string `json:"status"`
	Bytes  int64  `json:"bytes"`
	Files  int64  `json:"files"`
}

type storageFilesystem struct {
	// ID is data (the file system of Tilecast media and backups) or host
	// (the container storage of the host, measured by the Supervisor).
	ID         string   `json:"id"`
	FreeBytes  uint64   `json:"freeBytes"`
	TotalBytes uint64   `json:"totalBytes"`
	Holds      []string `json:"holds,omitempty"`
}

type storageReport struct {
	Filesystems []storageFilesystem `json:"filesystems"`
	Categories  []storageCategory   `json:"categories"`
	MeasuredAt  time.Time           `json:"measuredAt"`
	Reserved    map[string]int64    `json:"reservedBytes"`
	Low         bool                `json:"low"`
}

type storageCache struct {
	mu         sync.Mutex
	categories []storageCategory
	measuredAt time.Time
}

// measure walks each directory once per cache period. Symbolic links are
// not followed, so the result counts only files inside the directory.
func (c *storageCache) measure(ctx context.Context, roots StorageRoots) ([]storageCategory, time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.measuredAt.IsZero() && time.Since(c.measuredAt) < storageCacheTTL {
		return c.categories, c.measuredAt
	}
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, storageWalkDeadline)
	defer cancel()
	categories := []storageCategory{}
	for _, entry := range []struct{ id, root string }{
		{"media", roots.Media}, {"backups", roots.Backups}, {"updates", roots.Updates}, {"packages", roots.Packages},
	} {
		if entry.root == "" {
			continue
		}
		categories = append(categories, walkSize(ctx, entry.id, entry.root))
	}
	measuredAt := time.Now().UTC()
	if parent.Err() == nil {
		c.categories, c.measuredAt = categories, measuredAt
	}
	return categories, measuredAt
}

var errWalkLimit = errors.New("storage walk limit")

func walkSize(ctx context.Context, id, root string) storageCategory {
	category := storageCategory{ID: id, Status: "measured"}
	if _, err := os.Stat(root); err != nil {
		category.Status = "unavailable"
		return category
	}
	err := filepath.WalkDir(root, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			// An unreadable entry makes the total a lower bound.
			category.Status = "incomplete"
			if entry != nil && entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if ctx.Err() != nil || category.Files >= storageWalkMaxFiles {
			return errWalkLimit
		}
		if entry.Type().IsRegular() {
			if info, err := entry.Info(); err == nil {
				category.Bytes += info.Size()
				category.Files++
			} else {
				category.Status = "incomplete"
			}
		}
		return nil
	})
	if errors.Is(err, errWalkLimit) {
		category.Status = "incomplete"
	} else if err != nil {
		category.Status = "unavailable"
	}
	return category
}

func filesystemOf(path string) (free, total uint64, device uint64, err error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0, 0, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0, 0, 0, err
	}
	if sys, ok := info.Sys().(*syscall.Stat_t); ok {
		device = uint64(sys.Dev)
	}
	return stat.Bavail * uint64(stat.Bsize), stat.Blocks * uint64(stat.Bsize), device, nil
}

func (s *server) systemStorage(w http.ResponseWriter, r *http.Request) {
	report := storageReport{Filesystems: []storageFilesystem{}, Reserved: map[string]int64{
		"media": s.storageRoots.MediaReservedBytes, "backups": s.storageRoots.BackupReservedBytes,
	}}
	// Directories on one file system share one entry.
	seen := map[uint64]int{}
	for _, entry := range []struct{ id, root string }{
		{"media", s.storageRoots.Media}, {"backups", s.storageRoots.Backups}, {"updates", s.storageRoots.Updates}, {"packages", s.storageRoots.Packages},
	} {
		if entry.root == "" {
			continue
		}
		free, total, device, err := filesystemOf(entry.root)
		if err != nil {
			continue
		}
		if index, ok := seen[device]; ok {
			report.Filesystems[index].Holds = append(report.Filesystems[index].Holds, entry.id)
			continue
		}
		seen[device] = len(report.Filesystems)
		report.Filesystems = append(report.Filesystems, storageFilesystem{ID: "data", FreeBytes: free, TotalBytes: total, Holds: []string{entry.id}})
	}
	for _, filesystem := range report.Filesystems {
		reserved := uint64(max(s.storageRoots.MediaReservedBytes, s.storageRoots.BackupReservedBytes))
		if filesystem.FreeBytes < 2*reserved {
			report.Low = true
		}
	}
	if s.managedLink.Managed() {
		if status, err := s.managedLink.Status(r.Context()); err == nil {
			for _, storage := range status.Storage {
				if storage.ID == "disk-docker" {
					report.Filesystems = append(report.Filesystems, storageFilesystem{ID: "host", FreeBytes: storage.FreeBytes, TotalBytes: storage.TotalBytes})
				}
			}
		}
	}
	categories, measuredAt := s.storage.measure(r.Context(), s.storageRoots)
	report.Categories = append([]storageCategory{}, categories...)
	report.MeasuredAt = measuredAt
	database := storageCategory{ID: "database", Status: "measured"}
	if err := s.db.QueryRow(r.Context(), `SELECT pg_database_size(current_database())`).Scan(&database.Bytes); err != nil {
		database.Status = "unavailable"
	}
	report.Categories = append(report.Categories, database)
	writeJSON(w, http.StatusOK, map[string]any{"data": report})
}
