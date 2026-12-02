package runtime

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/docker/cli/cli/command"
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

// The same guarded snapshot is passed to the real Compose Restart SDK.
// No Docker calls other than listing should occur when a target is missing
// or the observed project contains a foreign container.
type snapshotClient struct {
	client.APIClient
	items     []container.Summary
	restarted []string
}

func (c *snapshotClient) ContainerList(context.Context, client.ContainerListOptions) (client.ContainerListResult, error) {
	return client.ContainerListResult{Items: c.items}, nil
}

func (c *snapshotClient) ContainerRestart(_ context.Context, id string, _ client.ContainerRestartOptions) (client.ContainerRestartResult, error) {
	c.restarted = append(c.restarted, id)
	return client.ContainerRestartResult{}, nil
}

func TestComposeRestartChecksTargetsInItsOwnSnapshot(t *testing.T) {
	project := &types.Project{Name: "tilecast", Services: types.Services{
		deployment.ServiceServer:   {Name: deployment.ServiceServer},
		deployment.ServicePostgres: {Name: deployment.ServicePostgres},
	}}
	postgres := container.Summary{ID: "postgres-id", Labels: map[string]string{
		api.ProjectLabel: project.Name, api.ServiceLabel: deployment.ServicePostgres, deployment.ManagedLabel: "true",
	}}
	for _, tt := range []struct {
		name    string
		targets []string
		items   []container.Summary
		want    string
	}{
		{"explicit missing", []string{deployment.ServiceServer}, []container.Summary{postgres}, "run tilecast-admin repair"},
		{"all missing", nil, []container.Summary{postgres}, "run tilecast-admin repair"},
		{"foreign declared service", []string{deployment.ServiceServer}, []container.Summary{postgres, {ID: "foreign", Labels: map[string]string{api.ProjectLabel: project.Name, api.ServiceLabel: deployment.ServiceServer}}}, "not part of the managed project"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			fake := &snapshotClient{items: tt.items}
			cli, err := command.NewDockerCli(command.WithAPIClient(fake), command.WithCombinedStreams(io.Discard))
			if err != nil {
				t.Fatal(err)
			}
			engine := &Engine{api: fake, cli: cli}
			err = engine.Restart(context.Background(), project, tt.targets, nil)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("Restart = %v, want %q", err, tt.want)
			}
			if len(fake.restarted) != 0 {
				t.Fatalf("restarted containers on rejected snapshot: %v", fake.restarted)
			}
		})
	}
}
