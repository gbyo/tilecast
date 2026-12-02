package supervisortest

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/moby/moby/api/types/container"
	"github.com/tilecast/tilecast/apps/supervisor/internal/adoption"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
)

// Host is a scripted Docker host for adoption tests. It holds the
// containers of a Tilecast Container installation, so a test can observe
// that a rollback created the same containers again.
type Host struct {
	mu         sync.Mutex
	containers []adoption.Container
	volumes    []adoption.Volume
	removed    map[string]adoption.Container
	next       int
	// Calls records each container operation.
	Calls []string
	// FailRecreate makes RecreateContainer fail.
	FailRecreate error
	// FailStop makes StopContainer fail for a container name.
	FailStop map[string]error
}

// Container release values of the adopted installation: Tilecast 0.28.0,
// the first release that can be adopted.
const (
	AdoptedPassword = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0"
	AdoptedKey      = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
)

// NewContainerHost returns a host that runs a canonical Tilecast Container
// installation of CandidateInventory's release, published on every
// interface on port 8080.
func NewContainerHost() *Host {
	labels := func(service string) map[string]string {
		return map[string]string{"com.docker.compose.project": "tilecast", "com.docker.compose.service": service}
	}
	digest := strings.SplitN(CandidateServerImage, "@", 2)[1]
	return &Host{
		removed:  map[string]adoption.Container{},
		FailStop: map[string]error{},
		containers: []adoption.Container{
			{
				ID: "source-server", Name: "tilecast-server-1", Project: "tilecast", Service: "server",
				Image: "ghcr.io/gbyo/tilecast-server:stable", ImageID: "sha256:source-server",
				RepoDigests: []string{"ghcr.io/gbyo/tilecast-server@" + digest},
				Labels:      labels("server"),
				Env: []string{"PATH=/usr/bin",
					"TILECAST_ENV=production", "TILECAST_HTTP_ADDR=:8080",
					"TILECAST_DATABASE_URL=postgres://tilecast:" + AdoptedPassword + "@postgres:5432/tilecast?sslmode=disable",
					"TILECAST_PUBLIC_URL=http://192.168.1.10:8080", "TILECAST_PRESENTATION_NETWORK_KEY=" + AdoptedKey,
					"TILECAST_MEDIA_ROOT=/data/media", "TILECAST_MEDIA_WORKERS=4"},
				ImageEnv: []string{"PATH=/usr/bin"}, ImageEntrypoint: []string{"/usr/local/bin/tilecast-server"}, ImageUser: "tilecast",
				Running: true, Health: "healthy",
				Mounts: []adoption.Mount{{Type: "volume", Name: "tilecast_tilecast_data", Destination: "/data"}},
				Ports:  []adoption.Port{{HostIP: "0.0.0.0", HostPort: 8080, ContainerPort: 8080, Protocol: "tcp"}},
			},
			{
				ID: "source-postgres", Name: "tilecast-postgres-1", Project: "tilecast", Service: "postgres",
				Image: "postgres:17-alpine", ImageID: "sha256:source-postgres", Labels: labels("postgres"),
				Env:      []string{"PG_MAJOR=17", "POSTGRES_DB=tilecast", "POSTGRES_USER=tilecast", "POSTGRES_PASSWORD=" + AdoptedPassword},
				ImageEnv: []string{"PG_MAJOR=17"}, ImageEntrypoint: []string{"docker-entrypoint.sh"},
				Running: true, Health: "healthy",
				Mounts: []adoption.Mount{{Type: "volume", Name: "tilecast_postgres_data", Destination: "/var/lib/postgresql/data"}},
			},
		},
		volumes: []adoption.Volume{
			{Name: "tilecast_postgres_data", Labels: map[string]string{"com.docker.compose.project": "tilecast", "com.docker.compose.volume": "postgres_data"}, InUseBy: []string{"source-postgres"}, SizeBytes: 1 << 20},
			{Name: "tilecast_tilecast_data", Labels: map[string]string{"com.docker.compose.project": "tilecast", "com.docker.compose.volume": "tilecast_data"}, InUseBy: []string{"source-server"}, SizeBytes: 1 << 20},
		},
	}
}

// AdoptionInventory is CandidateInventory listed for the adopted host.
func AdoptionInventory() release.Inventory { return CandidateInventory() }

func (h *Host) record(call string) {
	h.Calls = append(h.Calls, call)
}

// CallList returns the recorded calls.
func (h *Host) CallList() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.Calls)
}

// Containers returns the current containers.
func (h *Host) Containers() []adoption.Container {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.containers)
}

// Mutate changes the host, as an administrator would between plan and
// apply.
func (h *Host) Mutate(change func(containers []adoption.Container)) {
	h.mu.Lock()
	defer h.mu.Unlock()
	change(h.containers)
}

func (h *Host) find(id string) int {
	return slices.IndexFunc(h.containers, func(c adoption.Container) bool { return c.ID == id || c.Name == id })
}

// Snapshot implements supervisor.Adopter.
func (h *Host) Snapshot(context.Context) (adoption.Snapshot, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	snapshot := adoption.Snapshot{TakenAt: time.Now().UTC(), Volumes: slices.Clone(h.volumes)}
	for _, c := range h.containers {
		c.Env = slices.Clone(c.Env)
		snapshot.Containers = append(snapshot.Containers, c)
	}
	return snapshot, nil
}

// CaptureContainer implements supervisor.Adopter.
func (h *Host) CaptureContainer(_ context.Context, id, project string) (runtime.ContainerSpec, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	index := h.find(id)
	if index < 0 {
		return runtime.ContainerSpec{}, fmt.Errorf("no container %s", id)
	}
	c := h.containers[index]
	if c.Project != project {
		return runtime.ContainerSpec{}, runtime.ErrSpecRefused
	}
	h.removed[c.Name] = c
	return runtime.ContainerSpec{
		ID: c.ID, Name: c.Name, ImageID: c.ImageID, Running: c.Running,
		Config:     &container.Config{Image: c.Image, Env: slices.Clone(c.Env), Labels: maps.Clone(c.Labels)},
		HostConfig: &container.HostConfig{},
	}, nil
}

// StopContainer implements supervisor.Adopter.
func (h *Host) StopContainer(_ context.Context, id, _ string, _ time.Duration) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	index := h.find(id)
	if index < 0 {
		return nil
	}
	h.record("stop " + h.containers[index].Name)
	if err := h.FailStop[h.containers[index].Name]; err != nil {
		return err
	}
	h.containers[index].Running = false
	return nil
}

// RemoveStoppedContainer implements supervisor.Adopter.
func (h *Host) RemoveStoppedContainer(_ context.Context, id, _ string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	index := h.find(id)
	if index < 0 {
		return nil
	}
	if h.containers[index].Running {
		return errors.New("container is running")
	}
	h.record("remove " + h.containers[index].Name)
	h.containers = slices.Delete(h.containers, index, index+1)
	return nil
}

// RecreateContainer implements supervisor.Adopter.
func (h *Host) RecreateContainer(_ context.Context, spec runtime.ContainerSpec, project string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.FailRecreate != nil {
		return "", h.FailRecreate
	}
	if spec.Config == nil || spec.Config.Labels["com.docker.compose.project"] != project {
		return "", runtime.ErrSpecRefused
	}
	if index := h.find(spec.Name); index >= 0 {
		h.containers[index].Running = h.containers[index].Running || spec.Running
		return h.containers[index].ID, nil
	}
	template, ok := h.removed[spec.Name]
	if !ok {
		return "", fmt.Errorf("no captured container %s", spec.Name)
	}
	h.next++
	template.ID = fmt.Sprintf("%s-recreated-%d", spec.ID, h.next)
	template.Env = slices.Clone(spec.Config.Env)
	template.Running = spec.Running
	h.record("recreate " + spec.Name)
	h.containers = append(h.containers, template)
	return template.ID, nil
}

// ContainerHealth implements supervisor.Adopter.
func (h *Host) ContainerHealth(_ context.Context, id, _ string) (bool, string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	index := h.find(id)
	if index < 0 {
		return false, "", fmt.Errorf("no container %s", id)
	}
	if !h.containers[index].Running {
		return false, "", nil
	}
	return true, "healthy", nil
}

// Snapshot implements supervisor.Adopter for the fake engine.
func (e *Engine) Snapshot(ctx context.Context) (adoption.Snapshot, error) {
	if e.Host == nil {
		return adoption.Snapshot{}, nil
	}
	return e.Host.Snapshot(ctx)
}

// CaptureContainer implements supervisor.Adopter.
func (e *Engine) CaptureContainer(ctx context.Context, id, project string) (runtime.ContainerSpec, error) {
	return e.Host.CaptureContainer(ctx, id, project)
}

// StopContainer implements supervisor.Adopter.
func (e *Engine) StopContainer(ctx context.Context, id, project string, timeout time.Duration) error {
	return e.Host.StopContainer(ctx, id, project, timeout)
}

// RemoveStoppedContainer implements supervisor.Adopter.
func (e *Engine) RemoveStoppedContainer(ctx context.Context, id, project string) error {
	return e.Host.RemoveStoppedContainer(ctx, id, project)
}

// RecreateContainer implements supervisor.Adopter.
func (e *Engine) RecreateContainer(ctx context.Context, spec runtime.ContainerSpec, project string) (string, error) {
	return e.Host.RecreateContainer(ctx, spec, project)
}

// ContainerHealth implements supervisor.Adopter.
func (e *Engine) ContainerHealth(ctx context.Context, id, project string) (bool, string, error) {
	return e.Host.ContainerHealth(ctx, id, project)
}

// Down implements supervisor.Adopter: the managed services stop and their
// containers go away.
func (e *Engine) Down(_ context.Context, _ *types.Project, _ runtime.Progress) error {
	e.record("down")
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.DownErr != nil {
		return e.DownErr
	}
	e.Running = false
	return nil
}
