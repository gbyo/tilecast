package runtime

import (
	"context"
	"fmt"
	"slices"

	"github.com/docker/cli/cli/command"
	"github.com/docker/compose/v5/pkg/api"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/client"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// projectCLI keeps Compose's ordinary configuration but gives it a
// project-scoped view of the Docker API for lifecycle operations.
type projectCLI struct {
	command.Cli
	api client.APIClient
}

func (c *projectCLI) Client() client.APIClient { return c.api }

// projectClient rejects foreign containers in the very snapshot Compose
// uses to choose container IDs for start, replacement, restart and removal.
// Checking in a separate list call cannot protect against concurrent Docker
// clients. Containers cannot change their labels or IDs once created.
type projectClient struct {
	client.APIClient
	project string
	// Compose Restart lists all non-oneoff project containers before
	// restarting any of them; verify every requested service in that list.
	restartTargets []string
}

func (c *projectClient) ContainerList(ctx context.Context, options client.ContainerListOptions) (client.ContainerListResult, error) {
	result, err := c.APIClient.ContainerList(ctx, options)
	if err != nil {
		return client.ContainerListResult{}, err
	}
	for _, item := range result.Items {
		if item.Labels[api.ProjectLabel] == c.project && item.Labels[deployment.ManagedLabel] != "true" {
			return client.ContainerListResult{}, fmt.Errorf("%w: container %s claims project %q", ErrNotManaged, item.ID, c.project)
		}
	}
	// Compose 5.8 Restart's project-wide snapshot selects all (including
	// stopped) non-oneoff containers with a configuration hash.
	labels := options.Filters["label"]
	if len(c.restartTargets) > 0 {
		if !options.All || !labels[api.ProjectLabel+"="+c.project] ||
			!labels[api.ConfigHashLabel] || !labels[api.OneoffLabel+"=False"] || len(labels) != 3 {
			return client.ContainerListResult{}, fmt.Errorf("cannot verify restart targets from a partial container snapshot")
		}
		for _, name := range c.restartTargets {
			if !slices.ContainsFunc(result.Items, func(item container.Summary) bool {
				return item.Labels[api.ProjectLabel] == c.project &&
					item.Labels[deployment.ManagedLabel] == "true" && item.Labels[api.ServiceLabel] == name
			}) {
				return client.ContainerListResult{}, fmt.Errorf("managed service %s has no container; run tilecast-admin repair", name)
			}
		}
		// Restart checks this snapshot before any per-container work begins.
		c.restartTargets = nil
	}
	return result, nil
}
