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
