package supervisortest

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
)

// Restic is an in-memory repository for tests of the Supervisor's use of
// Restic. The restic package tests run the real program.
type Restic struct {
	mu        sync.Mutex
	snapshots []restic.Snapshot
	content   map[string][]byte
	next      int
	// Calls records each command.
	Calls []string
	// OnRepositoryID runs when a repository is opened, before its ID is
	// returned. A test uses it to stop the process at that point.
	OnRepositoryID func()
}

// NewRestic returns an empty repository.
func NewRestic() *Restic { return &Restic{content: map[string][]byte{}} }

// Add stores one stdin snapshot and returns its ID.
func (r *Restic) Add(host, name string, tags []string, at time.Time, data []byte) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.next++
	id := fmt.Sprintf("%064x", r.next)
	r.snapshots = append(r.snapshots, restic.Snapshot{
		ID: id, ShortID: id[:8], Time: at, Hostname: host, Paths: []string{"/" + name}, Tags: slices.Clone(tags),
		Summary: &restic.Summary{TotalBytesProcessed: int64(len(data))},
	})
	r.content[id] = slices.Clone(data)
	return id
}

// Replace changes the content of a snapshot, as a damaged repository would.
func (r *Restic) Replace(id string, data []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.content[id] = slices.Clone(data)
}

func (r *Restic) record(call string) {
	r.mu.Lock()
	r.Calls = append(r.Calls, call)
	r.mu.Unlock()
}

// Version implements supervisor.ResticRunner.
func (r *Restic) Version(context.Context) (string, error) { return "0.18.0", nil }

// RepositoryID implements supervisor.ResticRunner.
func (r *Restic) RepositoryID(context.Context, restic.Repository) (string, error) {
	if r.OnRepositoryID != nil {
		r.OnRepositoryID()
	}
	return strings.Repeat("e", 64), nil
}

// Init implements supervisor.ResticRunner.
func (r *Restic) Init(context.Context, restic.Repository) (string, error) {
	return "", errors.New("the test repository exists")
}

// Backup implements supervisor.ResticRunner.
func (r *Restic) Backup(_ context.Context, _ restic.Repository, stdin io.Reader, name, host string, tags []string, _ func(restic.BackupStatus)) (restic.Summary, error) {
	data, err := io.ReadAll(stdin)
	if err != nil {
		return restic.Summary{}, err
	}
	r.record("backup " + name)
	id := r.Add(host, name, tags, time.Now().UTC(), data)
	return restic.Summary{SnapshotID: id, TotalBytesProcessed: int64(len(data))}, nil
}

// Snapshots implements supervisor.ResticRunner.
func (r *Restic) Snapshots(_ context.Context, _ restic.Repository, host string, tags []string) ([]restic.Snapshot, error) {
	r.record("snapshots " + host)
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []restic.Snapshot
	for _, snapshot := range r.snapshots {
		if host != "" && snapshot.Hostname != host {
			continue
		}
		if slices.ContainsFunc(tags, func(tag string) bool { return !slices.Contains(snapshot.Tags, tag) }) {
			continue
		}
		out = append(out, snapshot)
	}
	return out, nil
}

// Check implements supervisor.ResticRunner.
func (r *Restic) Check(context.Context, restic.Repository, bool) error { return nil }

// Dump implements supervisor.ResticRunner.
func (r *Restic) Dump(_ context.Context, _ restic.Repository, snapshot, name string, w io.Writer) error {
	r.record("dump " + name)
	r.mu.Lock()
	data, ok := r.content[snapshot]
	r.mu.Unlock()
	if !ok {
		return restic.ErrNoRepository
	}
	_, err := io.Copy(w, bytes.NewReader(data))
	return err
}

// Forget implements supervisor.ResticRunner.
func (r *Restic) Forget(context.Context, restic.Repository, string, string, string, restic.Retention) (int, error) {
	return 0, nil
}

// Prune implements supervisor.ResticRunner.
func (r *Restic) Prune(context.Context, restic.Repository) error { return nil }

// Unlock implements supervisor.ResticRunner.
func (r *Restic) Unlock(context.Context, restic.Repository) error { return nil }
