package runtime

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/docker/compose/v5/pkg/api"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/client"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

func TestPullWithDeadlineDetectsInterruptedPullReturningNil(t *testing.T) {
	err := pullWithDeadline(context.Background(), time.Millisecond, func(ctx context.Context) error {
		<-ctx.Done()
		return nil
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("pull = %v, want deadline exceeded", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := pullWithDeadline(ctx, time.Minute, func(context.Context) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("pull = %v, want cancellation", err)
	}
}

func TestPullWithDeadlinePreservesPullResult(t *testing.T) {
	failure := errors.New("registry unavailable")
	if err := pullWithDeadline(context.Background(), time.Minute, func(context.Context) error { return failure }); !errors.Is(err, failure) {
		t.Fatalf("pull = %v, want original error", err)
	}
	if err := pullWithDeadline(context.Background(), time.Minute, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
}

type removeRecorder struct {
	client.APIClient
	removed []string
}

func (r *removeRecorder) ContainerRemove(_ context.Context, id string, _ client.ContainerRemoveOptions) (client.ContainerRemoveResult, error) {
	r.removed = append(r.removed, id)
	return client.ContainerRemoveResult{}, nil
}

func summary(id, service string, managed bool) container.Summary {
	labels := map[string]string{api.ServiceLabel: service}
	if managed {
		labels[deployment.ManagedLabel] = "true"
	}
	return container.Summary{ID: id, Labels: labels}
}

func TestRemoveOrphansRemovesOnlyManagedUndeclared(t *testing.T) {
	project := &types.Project{Name: "tilecast", Services: types.Services{"server": {}, "postgres": {}}}
	recorder := &removeRecorder{}
	engine := &Engine{api: recorder}
	items := []container.Summary{summary("a", "server", true), summary("b", "proxy", true)}
	if err := engine.removeOrphans(context.Background(), project, items); err != nil {
		t.Fatal(err)
	}
	if len(recorder.removed) != 1 || recorder.removed[0] != "b" {
		t.Fatalf("removed = %v, want [b]", recorder.removed)
	}
}

func TestRemoveOrphansRefusesForeignContainerWithoutRemoving(t *testing.T) {
	project := &types.Project{Name: "tilecast", Services: types.Services{"server": {}}}
	recorder := &removeRecorder{}
	engine := &Engine{api: recorder}
	items := []container.Summary{summary("b", "proxy", true), summary("x", "other", false)}
	if err := engine.removeOrphans(context.Background(), project, items); !errors.Is(err, ErrNotManaged) {
		t.Fatalf("err = %v, want ErrNotManaged", err)
	}
	if len(recorder.removed) != 0 {
		t.Fatalf("removed = %v, want none", recorder.removed)
	}
}

func TestMissingService(t *testing.T) {
	project := &types.Project{Name: "tilecast", Services: types.Services{"server": {Name: "server"}, "postgres": {Name: "postgres"}}}
	items := []container.Summary{summary("a", "server", true)}
	if got := missingService(project, []string{"server"}, items); got != "" {
		t.Fatalf("missing = %q, want none", got)
	}
	if got := missingService(project, []string{"postgres"}, items); got != "postgres" {
		t.Fatalf("missing = %q, want postgres", got)
	}
	if got := missingService(project, nil, items); got != "postgres" {
		t.Fatalf("all-services missing = %q, want postgres", got)
	}
}
