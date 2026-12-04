// Package runtime drives the Docker Engine for the Supervisor. Lifecycle
// operations use the Docker Compose SDK, so the managed project behaves as
// the same Compose project an administrator would recognize. Inspection that
// Compose does not cover uses the Moby client. Every operation is scoped to
// the managed project and to resources that carry the managed label.
package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/cli/cli/command"
	"github.com/docker/cli/cli/flags"
	"github.com/docker/compose/v5/pkg/api"
	"github.com/docker/compose/v5/pkg/compose"
	"github.com/moby/moby/api/pkg/stdcopy"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/client"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// MinimumAPIVersion is the oldest Docker Engine API the Supervisor accepts.
// API 1.44 is Docker Engine 25.0.
const MinimumAPIVersion = "1.44"

// PullTimeout bounds an image download independently of readiness.
const PullTimeout = 20 * time.Minute

// ErrServiceMissing answers a restart of a service that has no managed
// container. Repair creates it.
var ErrServiceMissing = errors.New("service has no managed container; run tilecast-admin repair")

// ErrNotManaged answers a request for a resource the Supervisor does not own.
var ErrNotManaged = errors.New("resource is not part of the managed project")

// Engine is a connection to the Docker Engine.
type Engine struct {
	api client.APIClient
	cli *command.DockerCli
}

// Options configure the engine connection.
type Options struct {
	// Host is the Docker Engine endpoint, for example
	// unix:///var/run/docker.sock.
	Host string
	// ConfigDir is a private Docker client configuration directory. The
	// Supervisor does not read the configuration of an interactive account.
	ConfigDir string
}

// New connects to the Docker Engine. It negotiates the API version and does
// not fail when the Engine is unreachable; Info reports that.
func New(options Options) (*Engine, error) {
	if options.Host == "" {
		options.Host = "unix:///var/run/docker.sock"
	}
	apiClient, err := client.New(client.WithHost(options.Host), client.WithAPIVersionNegotiation())
	if err != nil {
		return nil, fmt.Errorf("create Docker client: %w", err)
	}
	cli, err := command.NewDockerCli(command.WithAPIClient(apiClient), command.WithCombinedStreams(io.Discard))
	if err != nil {
		apiClient.Close()
		return nil, fmt.Errorf("create Compose host: %w", err)
	}
	clientOptions := flags.NewClientOptions()
	clientOptions.Hosts = []string{options.Host}
	clientOptions.ConfigDir = options.ConfigDir
	if err := cli.Initialize(clientOptions); err != nil {
		apiClient.Close()
		return nil, fmt.Errorf("initialize Compose host: %w", err)
	}
	return &Engine{api: apiClient, cli: cli}, nil
}

// Close releases the connection.
func (e *Engine) Close() error { return e.api.Close() }

// EngineInfo describes the Docker Engine.
type EngineInfo struct {
	Version       string `json:"version"`
	APIVersion    string `json:"apiVersion"`
	MinAPIVersion string `json:"minApiVersion"`
	OS            string `json:"os"`
	Architecture  string `json:"architecture"`
	RootDir       string `json:"rootDir"`
	Supported     bool   `json:"supported"`
	// CPUs and MemoryBytes describe the whole host as the Engine sees it.
	CPUs        int   `json:"cpus,omitempty"`
	MemoryBytes int64 `json:"memoryBytes,omitempty"`
}

// Info reads the Engine version and storage root.
func (e *Engine) Info(ctx context.Context) (EngineInfo, error) {
	version, err := e.api.ServerVersion(ctx, client.ServerVersionOptions{})
	if err != nil {
		return EngineInfo{}, fmt.Errorf("read Docker Engine version: %w", err)
	}
	info := EngineInfo{
		Version:       version.Version,
		APIVersion:    version.APIVersion,
		MinAPIVersion: version.MinAPIVersion,
		OS:            version.Os,
		Architecture:  version.Arch,
		Supported:     version.Os == "linux" && !versionLess(version.APIVersion, MinimumAPIVersion),
	}
	if system, err := e.api.Info(ctx, client.InfoOptions{}); err == nil {
		info.RootDir = system.Info.DockerRootDir
		info.CPUs = system.Info.NCPU
		info.MemoryBytes = system.Info.MemTotal
	}
	return info, nil
}

// Progress receives Compose SDK events.
type Progress interface {
	Operation(name string)
	Resource(id, parent, text, details, state string, percent int)
}

// Apply converges the host on the project. It pulls the pinned images, then
// creates or recreates only the containers whose configuration differs, and
// waits until every service is running and healthy.
func (e *Engine) Apply(ctx context.Context, project *types.Project, progress Progress, timeout time.Duration) error {
	service, err := e.compose(project.Name, progress, nil)
	if err != nil {
		return err
	}
	// Pull has its own deadline; the health wait below receives the full
	// timeout independently. The project's missing-image policy allows
	// cached digest-pinned images to be used when the registry is offline.
	if err := pullWithDeadline(ctx, PullTimeout, func(pullCtx context.Context) error {
		return service.Pull(pullCtx, project, api.PullOptions{})
	}); err != nil {
		return fmt.Errorf("pull images: %w", err)
	}
	// The pull above can take minutes. Check ownership again on a fresh
	// snapshot, then remove managed orphans (a disabled proxy) by ID.
	// Compose never removes orphans itself, so a foreign container that
	// joined the project is left alone.
	if err := e.removeManagedOrphans(ctx, project); err != nil {
		return err
	}
	return service.Up(ctx, project, api.UpOptions{
		Create: api.CreateOptions{
			Recreate:             api.RecreateDiverged,
			RecreateDependencies: api.RecreateDiverged,
			RemoveOrphans:        false,
			Inherit:              true,
			QuietPull:            true,
		},
		Start: api.StartOptions{Project: project, Wait: true, WaitTimeout: timeout},
	})
}

// removeManagedOrphans refuses a project that contains a container the
// Supervisor does not own, and removes managed containers of services the
// project no longer declares. Both decisions use one snapshot.
func (e *Engine) removeManagedOrphans(ctx context.Context, project *types.Project) error {
	filters := make(client.Filters).Add("label", api.ProjectLabel+"="+project.Name)
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: filters})
	if err != nil {
		return fmt.Errorf("list project containers: %w", err)
	}
	return e.removeOrphans(ctx, project, list.Items)
}

func (e *Engine) removeOrphans(ctx context.Context, project *types.Project, items []container.Summary) error {
	for _, summary := range items {
		if summary.Labels[deployment.ManagedLabel] != "true" {
			return fmt.Errorf("%w: container %s claims project %q", ErrNotManaged, summary.ID, project.Name)
		}
	}
	for _, summary := range items {
		if _, declared := project.Services[summary.Labels[api.ServiceLabel]]; declared {
			continue
		}
		if _, err := e.api.ContainerRemove(ctx, summary.ID, client.ContainerRemoveOptions{Force: true}); err != nil && !cerrdefs.IsNotFound(err) {
			return fmt.Errorf("remove orphan %s: %w", summary.Labels[api.ServiceLabel], err)
		}
	}
	return nil
}

func pullWithDeadline(ctx context.Context, timeout time.Duration, pull func(context.Context) error) error {
	pullCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	err := pull(pullCtx)
	// Compose can return nil when an interrupted pull ends. Never start
	// containers based on an incomplete pull.
	return errors.Join(err, pullCtx.Err())
}

// Start starts stopped services of the project.
func (e *Engine) Start(ctx context.Context, project *types.Project, services []string, progress Progress, timeout time.Duration) error {
	scoped, err := scope(project, services)
	if err != nil {
		return err
	}
	service, err := e.compose(project.Name, progress, nil)
	if err != nil {
		return err
	}
	return service.Start(ctx, project.Name, api.StartOptions{Project: scoped, Wait: true, WaitTimeout: timeout})
}

// Stop stops services of the project. Containers, volumes, and networks
// remain.
func (e *Engine) Stop(ctx context.Context, project *types.Project, services []string, progress Progress) error {
	if _, err := scope(project, services); err != nil {
		return err
	}
	// Select and check ownership from the same snapshot, then stop by ID.
	// Compose's project-wide stop can select a newly arrived foreign
	// container after the Supervisor's separate ownership check.
	filters := make(client.Filters).Add("label", api.ProjectLabel+"="+project.Name)
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: filters})
	if err != nil {
		return fmt.Errorf("list project containers: %w", err)
	}
	for _, summary := range list.Items {
		if summary.Labels[deployment.ManagedLabel] != "true" {
			return fmt.Errorf("%w: container %s claims project %q", ErrNotManaged, summary.ID, project.Name)
		}
	}
	// Stop the optional ingress services first, then the Server and
	// PostgreSQL. Include managed orphans when stopping the whole project,
	// but never operate on an unknown service.
	for _, name := range []string{deployment.ServiceTunnel, deployment.ServiceProxy, deployment.ServiceServer, deployment.ServicePostgres} {
		if len(services) > 0 && !slices.Contains(services, name) {
			continue
		}
		for _, summary := range list.Items {
			if summary.Labels[api.ServiceLabel] != name {
				continue
			}
			if progress != nil {
				progress.Resource(summary.ID, "", "Stopping "+name, "", "Working", 0)
			}
			if _, err := e.api.ContainerStop(ctx, summary.ID, client.ContainerStopOptions{}); err != nil && !cerrdefs.IsNotFound(err) {
				return fmt.Errorf("stop %s: %w", name, err)
			}
			if progress != nil {
				progress.Resource(summary.ID, "", "Stopped "+name, "", "Done", 100)
			}
		}
	}
	return nil
}

// Restart restarts services of the project.
func (e *Engine) Restart(ctx context.Context, project *types.Project, services []string, progress Progress) error {
	if _, err := scope(project, services); err != nil {
		return err
	}
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: managedFilters(project.Name)})
	if err != nil {
		return fmt.Errorf("list project containers: %w", err)
	}
	if name := missingService(project, services, list.Items); name != "" {
		return fmt.Errorf("%w: %s", ErrServiceMissing, name)
	}
	targets := services
	if len(targets) == 0 {
		targets = deployment.Services
	}
	service, err := e.compose(project.Name, progress, targets)
	if err != nil {
		return err
	}
	return service.Restart(ctx, project.Name, api.RestartOptions{Project: project, Services: services})
}

// missingService returns the first requested service (every project service
// when none is requested) without a container in items.
func missingService(project *types.Project, services []string, items []container.Summary) string {
	want := services
	if len(want) == 0 {
		want = project.ServiceNames()
	}
	for _, name := range want {
		if !slices.ContainsFunc(items, func(c container.Summary) bool { return c.Labels[api.ServiceLabel] == name }) {
			return name
		}
	}
	return ""
}

// Down removes the containers and networks of the project. It never removes
// volumes or images. Tests and the Container exit path use it.
func (e *Engine) Down(ctx context.Context, project *types.Project, progress Progress) error {
	service, err := e.compose(project.Name, progress, nil)
	if err != nil {
		return err
	}
	return service.Down(ctx, project.Name, api.DownOptions{Project: project})
}

// ServiceStatus is the observed state of one managed container.
type ServiceStatus struct {
	Service     string     `json:"service"`
	ContainerID string     `json:"containerId"`
	State       string     `json:"state"`
	Health      string     `json:"health,omitempty"`
	Status      string     `json:"status"`
	Image       string     `json:"image"`
	ImageDigest string     `json:"imageDigest,omitempty"`
	StartedAt   *time.Time `json:"startedAt,omitempty"`
	ExitCode    int        `json:"exitCode,omitempty"`
	Restarts    int        `json:"restarts"`
}

// Services lists the managed containers of a project.
func (e *Engine) Services(ctx context.Context, projectName string) ([]ServiceStatus, error) {
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: managedFilters(projectName)})
	if err != nil {
		return nil, fmt.Errorf("list managed containers: %w", err)
	}
	statuses := make([]ServiceStatus, 0, len(list.Items))
	for _, summary := range list.Items {
		inspect, err := e.api.ContainerInspect(ctx, summary.ID, client.ContainerInspectOptions{})
		if err != nil {
			return nil, fmt.Errorf("inspect container %s: %w", summary.ID, err)
		}
		container := inspect.Container
		status := ServiceStatus{
			Service:     summary.Labels[api.ServiceLabel],
			ContainerID: summary.ID,
			State:       string(summary.State),
			Status:      summary.Status,
			Image:       container.Config.Image,
			Restarts:    container.RestartCount,
		}
		if container.State != nil {
			if container.State.Health != nil {
				status.Health = string(container.State.Health.Status)
			}
			status.ExitCode = container.State.ExitCode
			if started, err := time.Parse(time.RFC3339Nano, container.State.StartedAt); err == nil && !started.IsZero() && started.Year() > 1 {
				status.StartedAt = &started
			}
		}
		if image, err := e.api.ImageInspect(ctx, container.Image); err == nil {
			status.ImageDigest = matchingDigest(image.RepoDigests, container.Config.Image)
		}
		statuses = append(statuses, status)
	}
	slices.SortFunc(statuses, func(a, b ServiceStatus) int { return strings.Compare(a.Service, b.Service) })
	return statuses, nil
}

// ServiceUsage is the resource use of one managed container, as the
// Engine measures it for that container only.
type ServiceUsage struct {
	Service string `json:"service"`
	// CPUPercent is the share of one CPU over the last second; 200 means
	// two full CPUs. Nil when the Engine reported no usable sample.
	CPUPercent       *float64 `json:"cpuPercent,omitempty"`
	MemoryBytes      uint64   `json:"memoryBytes"`
	MemoryLimitBytes uint64   `json:"memoryLimitBytes,omitempty"`
}

// Usage samples the running managed containers. The Engine takes two
// samples one second apart, so a call takes about a second.
func (e *Engine) Usage(ctx context.Context, projectName string) ([]ServiceUsage, error) {
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{Filters: managedFilters(projectName)})
	if err != nil {
		return nil, fmt.Errorf("list managed containers: %w", err)
	}
	usage := make([]ServiceUsage, 0, len(list.Items))
	for _, summary := range list.Items {
		result, err := e.api.ContainerStats(ctx, summary.ID, client.ContainerStatsOptions{IncludePreviousSample: true})
		if err != nil {
			return nil, fmt.Errorf("read container statistics: %w", err)
		}
		var stats container.StatsResponse
		err = json.NewDecoder(io.LimitReader(result.Body, 1<<20)).Decode(&stats)
		result.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("decode container statistics: %w", err)
		}
		usage = append(usage, serviceUsage(summary.Labels[api.ServiceLabel], stats))
	}
	slices.SortFunc(usage, func(a, b ServiceUsage) int { return strings.Compare(a.Service, b.Service) })
	return usage, nil
}

// serviceUsage applies the calculation of docker stats: memory excludes
// the reclaimable page cache, and CPU is the container share of the host
// CPU time between the two samples.
func serviceUsage(service string, stats container.StatsResponse) ServiceUsage {
	memory := stats.MemoryStats.Usage
	for _, key := range []string{"inactive_file", "total_inactive_file"} {
		if inactive, ok := stats.MemoryStats.Stats[key]; ok && inactive < memory {
			memory -= inactive
			break
		}
	}
	result := ServiceUsage{Service: service, MemoryBytes: memory, MemoryLimitBytes: stats.MemoryStats.Limit}
	cpuDelta := float64(stats.CPUStats.CPUUsage.TotalUsage) - float64(stats.PreCPUStats.CPUUsage.TotalUsage)
	systemDelta := float64(stats.CPUStats.SystemUsage) - float64(stats.PreCPUStats.SystemUsage)
	cpus := float64(stats.CPUStats.OnlineCPUs)
	if cpus == 0 {
		cpus = float64(len(stats.CPUStats.CPUUsage.PercpuUsage))
	}
	if stats.PreCPUStats.SystemUsage > 0 && systemDelta > 0 && cpuDelta >= 0 && cpus > 0 {
		percent := cpuDelta / systemDelta * cpus * 100
		result.CPUPercent = &percent
	}
	return result
}

// LogOptions select container output.
type LogOptions struct {
	Tail       int
	Follow     bool
	Timestamps bool
}

// Logs copies the output of one managed service to w.
func (e *Engine) Logs(ctx context.Context, projectName, service string, options LogOptions, w io.Writer) error {
	if !slices.Contains(deployment.Services, service) {
		return fmt.Errorf("%w: service %q", ErrNotManaged, service)
	}
	filters := managedFilters(projectName).Add("label", api.ServiceLabel+"="+service)
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: filters})
	if err != nil {
		return fmt.Errorf("find %s container: %w", service, err)
	}
	if len(list.Items) == 0 {
		return fmt.Errorf("%w: no container for %s", ErrNotManaged, service)
	}
	tail := "all"
	if options.Tail > 0 {
		tail = fmt.Sprint(options.Tail)
	}
	stream, err := e.api.ContainerLogs(ctx, list.Items[0].ID, client.ContainerLogsOptions{
		ShowStdout: true, ShowStderr: true, Follow: options.Follow, Tail: tail, Timestamps: options.Timestamps,
	})
	if err != nil {
		return fmt.Errorf("read %s logs: %w", service, err)
	}
	defer stream.Close()
	if _, err := stdcopy.StdCopy(w, w, stream); err != nil && !errors.Is(err, context.Canceled) {
		return fmt.Errorf("copy %s logs: %w", service, err)
	}
	return nil
}

// ManagedContainerIDs lists every container that claims the project name,
// with or without the managed label. Adoption and isolation checks use it.
// PublishedPorts lists the host TCP ports that running containers publish,
// except those of the managed project. A network change refuses a port
// another container publishes, even when the Docker userland proxy is off
// and no host process listens on it.
func (e *Engine) PublishedPorts(ctx context.Context, managedProject string) ([]netip.AddrPort, error) {
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list containers: %w", err)
	}
	var ports []netip.AddrPort
	for _, summary := range list.Items {
		if summary.Labels[api.ProjectLabel] == managedProject && summary.Labels[deployment.ManagedLabel] == "true" {
			continue
		}
		for _, port := range summary.Ports {
			if port.PublicPort == 0 || port.Type != "tcp" {
				continue
			}
			address := port.IP
			if !address.IsValid() {
				address = netip.IPv4Unspecified()
			}
			ports = append(ports, netip.AddrPortFrom(address.Unmap(), port.PublicPort))
		}
	}
	return ports, nil
}

func (e *Engine) ProjectContainers(ctx context.Context, projectName string) (managed, foreign []string, err error) {
	filters := make(client.Filters).Add("label", api.ProjectLabel+"="+projectName)
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: filters})
	if err != nil {
		return nil, nil, fmt.Errorf("list project containers: %w", err)
	}
	for _, summary := range list.Items {
		if summary.Labels[deployment.ManagedLabel] == "true" {
			managed = append(managed, summary.ID)
		} else {
			foreign = append(foreign, summary.ID)
		}
	}
	return managed, foreign, nil
}

func (e *Engine) compose(project string, progress Progress, restartTargets []string) (api.Compose, error) {
	options := []compose.Option{
		// The Supervisor never answers an interactive question.
		compose.WithPrompt(func(string, bool) (bool, error) { return false, nil }),
		compose.WithStreams(io.Discard, io.Discard, strings.NewReader("")),
	}
	if progress != nil {
		options = append(options, compose.WithEventProcessor(eventBridge{progress: progress}))
	}
	// Guard the actual container snapshots used by Compose to plan changes,
	// not just the Supervisor's earlier project-wide preflight.
	cli := &projectCLI{Cli: e.cli, api: &projectClient{
		APIClient: e.api, project: project, restartTargets: restartTargets,
	}}
	service, err := compose.NewComposeService(cli, options...)
	if err != nil {
		return nil, fmt.Errorf("create Compose service: %w", err)
	}
	return service, nil
}

func scope(project *types.Project, services []string) (*types.Project, error) {
	for _, name := range services {
		if _, ok := project.Services[name]; !ok {
			return nil, fmt.Errorf("%w: service %q", ErrNotManaged, name)
		}
	}
	if len(services) == 0 {
		return project, nil
	}
	return project.WithSelectedServices(services)
}

func managedFilters(projectName string) client.Filters {
	return make(client.Filters).
		Add("label", api.ProjectLabel+"="+projectName).
		Add("label", deployment.ManagedLabel+"=true")
}

func matchingDigest(repoDigests []string, reference string) string {
	repository := deployment.Repository(reference)
	for _, candidate := range repoDigests {
		name, digest, ok := strings.Cut(candidate, "@")
		if ok && deployment.Repository(name+"@"+digest) == repository {
			return digest
		}
	}
	return ""
}

// versionLess compares dotted API versions numerically.
func versionLess(a, b string) bool {
	as, bs := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < max(len(as), len(bs)); i++ {
		var x, y int
		if i < len(as) {
			fmt.Sscan(as[i], &x)
		}
		if i < len(bs) {
			fmt.Sscan(bs[i], &y)
		}
		if x != y {
			return x < y
		}
	}
	return false
}

// eventBridge forwards Compose SDK events to job progress.
type eventBridge struct{ progress Progress }

func (b eventBridge) Start(_ context.Context, operation string) { b.progress.Operation(operation) }

func (b eventBridge) On(events ...api.Resource) {
	for _, event := range events {
		b.progress.Resource(event.ID, event.ParentID, event.Text, event.Details, event.StatusText(), event.Percent)
	}
}

func (b eventBridge) Done(string, bool) {}

// VolumeExists reports whether a Docker volume with the name exists.
func (e *Engine) VolumeExists(ctx context.Context, name string) (bool, error) {
	_, err := e.api.VolumeInspect(ctx, name, client.VolumeInspectOptions{})
	if err == nil {
		return true, nil
	}
	if cerrdefs.IsNotFound(err) {
		return false, nil
	}
	return false, fmt.Errorf("inspect volume %s: %w", name, err)
}
