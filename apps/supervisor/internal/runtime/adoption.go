package runtime

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"

	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/compose/v5/pkg/api"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/api/types/network"
	"github.com/moby/moby/client"
	"github.com/tilecast/tilecast/apps/supervisor/internal/adoption"
)

// Snapshot inspects every container and volume of the Engine. It only
// reads: nothing is started, stopped, pulled, or changed. The result
// holds container environments, which contain credentials; callers keep
// it in memory.
func (e *Engine) Snapshot(ctx context.Context) (adoption.Snapshot, error) {
	snapshot := adoption.Snapshot{TakenAt: time.Now().UTC()}
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true})
	if err != nil {
		return snapshot, fmt.Errorf("list containers: %w", err)
	}
	images := map[string]client.ImageInspectResult{}
	inUse := map[string][]string{}
	for _, summary := range list.Items {
		inspect, err := e.api.ContainerInspect(ctx, summary.ID, client.ContainerInspectOptions{})
		if cerrdefs.IsNotFound(err) {
			continue
		}
		if err != nil {
			return snapshot, fmt.Errorf("inspect container %s: %w", summary.ID, err)
		}
		c := inspect.Container
		image, ok := images[c.Image]
		if !ok {
			image, err = e.api.ImageInspect(ctx, c.Image)
			if err != nil && !cerrdefs.IsNotFound(err) {
				return snapshot, fmt.Errorf("inspect image of %s: %w", summary.ID, err)
			}
			images[c.Image] = image
		}
		item := toSnapshotContainer(c, image)
		for _, mount := range item.Mounts {
			if mount.Type == "volume" && mount.Name != "" {
				inUse[mount.Name] = append(inUse[mount.Name], item.ID)
			}
		}
		snapshot.Containers = append(snapshot.Containers, item)
	}
	volumes, err := e.api.VolumeList(ctx, client.VolumeListOptions{})
	if err != nil {
		return snapshot, fmt.Errorf("list volumes: %w", err)
	}
	sizes := map[string]int64{}
	if usage, err := e.api.DiskUsage(ctx, client.DiskUsageOptions{Volumes: true, Verbose: true}); err == nil {
		for _, volume := range usage.Volumes.Items {
			if volume.UsageData != nil {
				sizes[volume.Name] = volume.UsageData.Size
			}
		}
	}
	for _, volume := range volumes.Items {
		size, ok := sizes[volume.Name]
		if !ok {
			size = -1
		}
		snapshot.Volumes = append(snapshot.Volumes, adoption.Volume{
			Name: volume.Name, Driver: volume.Driver, Labels: maps.Clone(volume.Labels),
			InUseBy: inUse[volume.Name], SizeBytes: size,
		})
	}
	slices.SortFunc(snapshot.Containers, func(a, b adoption.Container) int { return strings.Compare(a.ID, b.ID) })
	slices.SortFunc(snapshot.Volumes, func(a, b adoption.Volume) int { return strings.Compare(a.Name, b.Name) })
	return snapshot, nil
}

func toSnapshotContainer(c container.InspectResponse, image client.ImageInspectResult) adoption.Container {
	item := adoption.Container{
		ID:          c.ID,
		Name:        strings.TrimPrefix(c.Name, "/"),
		ImageID:     c.Image,
		RepoDigests: slices.Clone(image.RepoDigests),
	}
	if created, err := time.Parse(time.RFC3339Nano, c.Created); err == nil {
		item.CreatedAt = created
	}
	if config := c.Config; config != nil {
		item.Image = config.Image
		item.Labels = maps.Clone(config.Labels)
		item.Project = config.Labels[api.ProjectLabel]
		item.Service = config.Labels[api.ServiceLabel]
		item.Env = slices.Clone(config.Env)
		item.Entrypoint = slices.Clone(config.Entrypoint)
		item.Cmd = slices.Clone(config.Cmd)
		item.User = config.User
	}
	if config := image.Config; config != nil {
		item.ImageEnv = slices.Clone(config.Env)
		item.ImageEntrypoint = slices.Clone(config.Entrypoint)
		item.ImageCmd = slices.Clone(config.Cmd)
		item.ImageUser = config.User
	}
	if state := c.State; state != nil {
		item.Running = state.Running
		if state.Health != nil {
			item.Health = string(state.Health.Status)
		}
	}
	if host := c.HostConfig; host != nil {
		item.RestartPolicy = string(host.RestartPolicy.Name)
		item.Privileged = host.Privileged
		item.CapAdd = slices.Clone(host.CapAdd)
		item.Devices = len(host.Devices)
		item.NetworkMode = string(host.NetworkMode)
		item.PidMode = string(host.PidMode)
		item.IpcMode = string(host.IpcMode)
		item.SecurityOpt = slices.Clone(host.SecurityOpt)
		for port, bindings := range host.PortBindings {
			for _, binding := range bindings {
				hostPort, _ := strconv.Atoi(binding.HostPort)
				hostIP := ""
				if binding.HostIP.IsValid() {
					hostIP = binding.HostIP.String()
				}
				item.Ports = append(item.Ports, adoption.Port{HostIP: hostIP, HostPort: hostPort, ContainerPort: int(port.Num()), Protocol: string(port.Proto())})
			}
		}
		slices.SortFunc(item.Ports, func(a, b adoption.Port) int {
			return strings.Compare(fmt.Sprint(a.HostIP, a.HostPort, a.ContainerPort), fmt.Sprint(b.HostIP, b.HostPort, b.ContainerPort))
		})
	}
	for _, mount := range c.Mounts {
		item.Mounts = append(item.Mounts, adoption.Mount{Type: string(mount.Type), Name: mount.Name, Source: mount.Source, Destination: mount.Destination, ReadOnly: !mount.RW})
	}
	if settings := c.NetworkSettings; settings != nil {
		item.Networks = slices.Sorted(maps.Keys(settings.Networks))
	}
	return item
}

// ContainerSpec is the creation configuration of a container, captured so
// that a rollback can create the same container again. It holds the
// container environment, so it is stored only in the protected recovery
// vault.
type ContainerSpec struct {
	ID         string                               `json:"id"`
	Name       string                               `json:"name"`
	ImageID    string                               `json:"imageId"`
	Running    bool                                 `json:"running"`
	Config     *container.Config                    `json:"config"`
	HostConfig *container.HostConfig                `json:"hostConfig"`
	Networks   map[string]*network.EndpointSettings `json:"networks"`
}

// ErrSpecRefused answers a captured specification that does not belong to
// the project it is restored into.
var ErrSpecRefused = errors.New("the captured container does not belong to the project")

// CaptureContainer reads the creation configuration of a container of
// project.
func (e *Engine) CaptureContainer(ctx context.Context, id, project string) (ContainerSpec, error) {
	inspect, err := e.api.ContainerInspect(ctx, id, client.ContainerInspectOptions{})
	if err != nil {
		return ContainerSpec{}, fmt.Errorf("inspect container %s: %w", id, err)
	}
	c := inspect.Container
	if c.Config == nil || c.HostConfig == nil || c.Config.Labels[api.ProjectLabel] != project {
		return ContainerSpec{}, ErrSpecRefused
	}
	spec := ContainerSpec{ID: c.ID, Name: strings.TrimPrefix(c.Name, "/"), ImageID: c.Image, Config: c.Config, HostConfig: c.HostConfig, Networks: map[string]*network.EndpointSettings{}}
	if c.State != nil {
		spec.Running = c.State.Running
	}
	if c.NetworkSettings != nil {
		for name, endpoint := range c.NetworkSettings.Networks {
			if endpoint == nil {
				continue
			}
			// Only the configuration: addresses and endpoint IDs are
			// assigned again.
			spec.Networks[name] = &network.EndpointSettings{
				IPAMConfig: endpoint.IPAMConfig, Links: endpoint.Links, Aliases: endpoint.Aliases,
				DriverOpts: endpoint.DriverOpts, GwPriority: endpoint.GwPriority,
			}
		}
	}
	return spec, nil
}

// StopContainer stops a container of project and waits up to timeout for
// it to exit.
func (e *Engine) StopContainer(ctx context.Context, id, project string, timeout time.Duration) error {
	if err := e.requireProject(ctx, id, project); err != nil {
		return err
	}
	seconds := int(timeout.Seconds())
	_, err := e.api.ContainerStop(ctx, id, client.ContainerStopOptions{Timeout: &seconds})
	if err != nil && !cerrdefs.IsNotFound(err) {
		return fmt.Errorf("stop container %s: %w", id, err)
	}
	return nil
}

// RemoveStoppedContainer removes a stopped container of project. It never
// removes volumes, anonymous or named, and refuses a running container.
func (e *Engine) RemoveStoppedContainer(ctx context.Context, id, project string) error {
	inspect, err := e.api.ContainerInspect(ctx, id, client.ContainerInspectOptions{})
	if cerrdefs.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("inspect container %s: %w", id, err)
	}
	if inspect.Container.Config == nil || inspect.Container.Config.Labels[api.ProjectLabel] != project {
		return ErrSpecRefused
	}
	if inspect.Container.State != nil && inspect.Container.State.Running {
		return fmt.Errorf("container %s is still running", id)
	}
	if _, err := e.api.ContainerRemove(ctx, id, client.ContainerRemoveOptions{RemoveVolumes: false}); err != nil && !cerrdefs.IsNotFound(err) {
		return fmt.Errorf("remove container %s: %w", id, err)
	}
	return nil
}

// RecreateContainer creates a captured container again under its name and
// starts it when it was running. A container of the name that already
// carries the same project and service is reused, so a resumed rollback
// does not create a second one.
func (e *Engine) RecreateContainer(ctx context.Context, spec ContainerSpec, project string) (string, error) {
	if spec.Config == nil || spec.HostConfig == nil || spec.Config.Labels[api.ProjectLabel] != project || spec.HostConfig.Privileged {
		return "", ErrSpecRefused
	}
	id := ""
	existing, err := e.api.ContainerInspect(ctx, spec.Name, client.ContainerInspectOptions{})
	switch {
	case err == nil:
		labels := existing.Container.Config.Labels
		if labels[api.ProjectLabel] != project || labels[api.ServiceLabel] != spec.Config.Labels[api.ServiceLabel] {
			return "", fmt.Errorf("a different container named %s exists", spec.Name)
		}
		id = existing.Container.ID
	case cerrdefs.IsNotFound(err):
		config := *spec.Config
		// Create from the exact image the container ran. A tag may have
		// moved since.
		if image, err := e.api.ImageInspect(ctx, config.Image); err != nil || image.ID != spec.ImageID {
			config.Image = spec.ImageID
		}
		created, err := e.api.ContainerCreate(ctx, client.ContainerCreateOptions{
			Name: spec.Name, Config: &config, HostConfig: spec.HostConfig,
			NetworkingConfig: &network.NetworkingConfig{EndpointsConfig: spec.Networks},
		})
		if err != nil {
			return "", fmt.Errorf("create container %s: %w", spec.Name, err)
		}
		id = created.ID
	default:
		return "", fmt.Errorf("inspect container %s: %w", spec.Name, err)
	}
	if spec.Running {
		if _, err := e.api.ContainerStart(ctx, id, client.ContainerStartOptions{}); err != nil {
			return id, fmt.Errorf("start container %s: %w", spec.Name, err)
		}
	}
	return id, nil
}

// ContainerHealth reports whether a container of project runs and its
// Docker health status.
func (e *Engine) ContainerHealth(ctx context.Context, id, project string) (running bool, health string, err error) {
	inspect, err := e.api.ContainerInspect(ctx, id, client.ContainerInspectOptions{})
	if err != nil {
		return false, "", fmt.Errorf("inspect container %s: %w", id, err)
	}
	c := inspect.Container
	if c.Config == nil || c.Config.Labels[api.ProjectLabel] != project {
		return false, "", ErrSpecRefused
	}
	if c.State != nil {
		running = c.State.Running
		if c.State.Health != nil {
			health = string(c.State.Health.Status)
		}
	}
	return running, health, nil
}

func (e *Engine) requireProject(ctx context.Context, id, project string) error {
	inspect, err := e.api.ContainerInspect(ctx, id, client.ContainerInspectOptions{})
	if cerrdefs.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("inspect container %s: %w", id, err)
	}
	if inspect.Container.Config == nil || inspect.Container.Config.Labels[api.ProjectLabel] != project {
		return ErrSpecRefused
	}
	return nil
}

// HostAddressOf returns the address a published port can be reached on
// from the host: the bound address, or loopback for every interface.
func HostAddressOf(hostIP string) netip.Addr {
	address, err := netip.ParseAddr(hostIP)
	if err != nil || address.IsUnspecified() {
		return netip.MustParseAddr("127.0.0.1")
	}
	return address.Unmap()
}
