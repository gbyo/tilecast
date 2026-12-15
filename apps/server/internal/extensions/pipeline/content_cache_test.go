package pipeline

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
)

// layoutRegistry writes the fixture layout into every pull directory.
// Pulls wait on release, so callers overlap.
type layoutRegistry struct {
	Registry
	manifest []byte
	content  []byte
	pulls    atomic.Int32
	release  chan struct{}
}

func (r *layoutRegistry) Pull(ctx context.Context, _, _, dir string) error {
	r.pulls.Add(1)
	select {
	case <-r.release:
	case <-ctx.Done():
		return ctx.Err()
	}
	_, err := packages.WriteLayout(dir, r.manifest, r.content)
	return err
}

func TestConcurrentCallersPullADigestOnce(t *testing.T) {
	fake := &layoutRegistry{
		manifest: []byte(pipelineManifest(t, "registry.example/acme/tilecast-athletics", "2.4.1")),
		content:  pipelineContent(t),
		release:  make(chan struct{}),
	}
	digest, err := packages.WriteLayout(t.TempDir(), fake.manifest, fake.content)
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{registry: fake, packagesRoot: t.TempDir()}

	const callers = 8
	var wait sync.WaitGroup
	failures := make(chan error, callers)
	for range callers {
		wait.Add(1)
		go func() {
			defer wait.Done()
			layout, _, err := service.ensureContent(context.Background(), "registry.example/acme", digest)
			if err == nil {
				_, err = packages.VerifyLayout(layout)
			}
			if err != nil {
				failures <- err
			}
		}()
	}
	close(fake.release)
	wait.Wait()
	close(failures)
	for err := range failures {
		t.Error(err)
	}
	if got := fake.pulls.Load(); got != 1 {
		t.Fatalf("pulls = %d, want 1", got)
	}
}

func TestWaitingForAPullStopsWithTheRequest(t *testing.T) {
	fake := &layoutRegistry{release: make(chan struct{})}
	service := &Service{registry: fake, packagesRoot: t.TempDir()}
	const digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000"

	first, stopFirst := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _, _ = service.ensureContent(first, "registry.example/acme", digest)
	}()
	for fake.pulls.Load() == 0 {
		time.Sleep(time.Millisecond)
	}

	waiting, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := service.ensureContent(waiting, "registry.example/acme", digest); err == nil {
		t.Fatal("a cancelled caller waited for the pull")
	}
	stopFirst()
	<-done
	if got := fake.pulls.Load(); got != 1 {
		t.Fatalf("pulls = %d, want 1", got)
	}
}
