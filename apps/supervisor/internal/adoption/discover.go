package adoption

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// Compose labels the Engine records on containers and volumes. They are
// read as facts; a label alone never makes a container Tilecast.
const (
	labelProject = "com.docker.compose.project"
	labelService = "com.docker.compose.service"
	labelVolume  = "com.docker.compose.volume"
	labelOneoff  = "com.docker.compose.oneoff"
)

// Paths and values of the Tilecast Server image.
const (
	serverEntrypoint = "/usr/local/bin/tilecast-server"
	dataMount        = "/data"
	postgresMount    = "/var/lib/postgresql/data"
	tunnelRepository = "docker.io/cloudflare/cloudflared"
)

// Kind classifies a discovered installation.
type Kind string

// Kinds of discovered installations.
const (
	// KindContainer is a Tilecast Container installation. Its plan says
	// whether it can be adopted.
	KindContainer Kind = "container"
	// KindManaged is already a Tilecast Managed deployment.
	KindManaged Kind = "managed"
	// KindUnsupported runs the Tilecast Server in a way Managed cannot
	// represent, for example from an image Tilecast did not publish.
	KindUnsupported Kind = "unsupported"
	// KindConflict is a Compose project with a Tilecast project name that
	// runs something other than Tilecast.
	KindConflict Kind = "conflict"
)

// Issue is one finding. It never contains a secret value.
type Issue struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	// Subject names the setting, container, or volume the issue is about.
	Subject string `json:"subject,omitempty"`
}

// Candidate is one discovered installation.
type Candidate struct {
	Project string `json:"project"`
	Kind    Kind   `json:"kind"`
	// Server, Postgres, and Tunnel are container IDs, or "".
	Server   string `json:"server,omitempty"`
	Postgres string `json:"postgres,omitempty"`
	Tunnel   string `json:"tunnel,omitempty"`
	// Containers lists every container of the project.
	Containers []ContainerSummary `json:"containers"`
	// DataVolume and DatabaseVolume are the volumes the plan reuses.
	DataVolume     string  `json:"dataVolume,omitempty"`
	DatabaseVolume string  `json:"databaseVolume,omitempty"`
	Blockers       []Issue `json:"blockers,omitempty"`
}

// ContainerSummary describes a container without its configuration.
type ContainerSummary struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Service string `json:"service,omitempty"`
	Image   string `json:"image"`
	Running bool   `json:"running"`
	Health  string `json:"health,omitempty"`
}

// OrphanedVolume is a Tilecast data volume that no container mounts.
type OrphanedVolume struct {
	Name      string `json:"name"`
	Project   string `json:"project,omitempty"`
	SizeBytes int64  `json:"sizeBytes"`
}

// Discovery is the read-only result of looking at the host.
type Discovery struct {
	Candidates      []Candidate      `json:"candidates"`
	OrphanedVolumes []OrphanedVolume `json:"orphanedVolumes,omitempty"`
}

// Adoptable returns the candidates of kind container without blockers.
func (d Discovery) Adoptable() []Candidate {
	var out []Candidate
	for _, candidate := range d.Candidates {
		if candidate.Kind == KindContainer && len(candidate.Blockers) == 0 {
			out = append(out, candidate)
		}
	}
	return out
}

// Find returns the candidate of project.
func (d Discovery) Find(project string) (Candidate, bool) {
	for _, candidate := range d.Candidates {
		if candidate.Project == project {
			return candidate, true
		}
	}
	return Candidate{}, false
}

// Discover classifies the snapshot. The managed project name is the one
// the Supervisor would use for a new installation; a project of that
// name that is not Tilecast is a conflict.
func Discover(snapshot Snapshot, policy deployment.Policy, managedProject string) Discovery {
	byProject := map[string][]Container{}
	for _, container := range snapshot.Containers {
		if container.Labels[labelOneoff] == "True" {
			continue
		}
		project := container.Project
		if project == "" {
			project = container.Labels[labelProject]
		}
		if project == "" && !isTilecastServer(container) {
			continue
		}
		byProject[project] = append(byProject[project], container)
	}

	var discovery Discovery
	for _, project := range slices.Sorted(maps.Keys(byProject)) {
		containers := byProject[project]
		slices.SortFunc(containers, func(a, b Container) int { return strings.Compare(a.Name, b.Name) })
		candidate, ok := classify(project, containers, policy, managedProject)
		if ok {
			discovery.Candidates = append(discovery.Candidates, candidate)
		}
	}
	discovery.OrphanedVolumes = orphans(snapshot)
	servers := 0
	for _, candidate := range discovery.Candidates {
		if candidate.Kind == KindContainer || candidate.Kind == KindManaged {
			servers++
		}
	}
	if servers > 1 {
		for i := range discovery.Candidates {
			if discovery.Candidates[i].Kind == KindContainer {
				discovery.Candidates[i].Blockers = append(discovery.Candidates[i].Blockers, Issue{
					Code:    "multiple_installations",
					Message: "This host runs more than one Tilecast installation. Managed manages one installation; stop or remove the others first",
				})
			}
		}
	}
	return discovery
}

// isTilecastServer looks at what the container runs, not at its name or
// labels: the Tilecast Server entry point with a database setting.
func isTilecastServer(c Container) bool {
	entrypoint := c.Entrypoint
	if len(entrypoint) == 0 {
		entrypoint = c.ImageEntrypoint
	}
	if len(entrypoint) == 0 || entrypoint[0] != serverEntrypoint {
		return false
	}
	for _, key := range []string{"TILECAST_DATABASE_URL", "TILECAST_DATABASE_URL_FILE"} {
		if _, ok := Lookup(c.Env, key); ok {
			return true
		}
	}
	return false
}

func isPostgres(c Container) bool {
	_, ok := Lookup(c.Env, "PG_MAJOR")
	return ok && deployment.Repository(c.Image) == "docker.io/library/postgres"
}

func isTunnel(c Container) bool {
	return normalizedRepository(c.Image) == tunnelRepository
}

// normalizedRepository returns the repository of a reference that may be
// a tag, a digest, or both.
func normalizedRepository(reference string) string {
	return deployment.Repository(reference)
}

func summary(c Container) ContainerSummary {
	return ContainerSummary{ID: c.ID, Name: c.Name, Service: c.Service, Image: c.Image, Running: c.Running, Health: c.Health}
}

func classify(project string, containers []Container, policy deployment.Policy, managedProject string) (Candidate, bool) {
	candidate := Candidate{Project: project, Kind: KindContainer}
	block := func(code, subject, format string, args ...any) {
		candidate.Blockers = append(candidate.Blockers, Issue{Code: code, Subject: subject, Message: fmt.Sprintf(format, args...)})
	}
	var servers, postgres, tunnels, others []Container
	managed := false
	for _, container := range containers {
		candidate.Containers = append(candidate.Containers, summary(container))
		if container.Labels[deployment.ManagedLabel] == "true" {
			managed = true
		}
		switch {
		case isTilecastServer(container):
			servers = append(servers, container)
		case isPostgres(container):
			postgres = append(postgres, container)
		case isTunnel(container):
			tunnels = append(tunnels, container)
		default:
			others = append(others, container)
		}
	}
	if managed {
		candidate.Kind = KindManaged
		return candidate, true
	}
	if len(servers) == 0 {
		if project == managedProject {
			candidate.Kind = KindConflict
			block("project_conflict", project, "The Compose project %s exists and does not run Tilecast. Managed will not take over its name", project)
			return candidate, true
		}
		return candidate, false
	}
	if project == "" {
		candidate.Kind = KindUnsupported
		block("not_compose", servers[0].Name, "The Tilecast Server container %s was not created by Docker Compose. Managed adopts only Tilecast Container installations", servers[0].Name)
		return candidate, true
	}

	if len(servers) > 1 {
		block("multiple_servers", project, "The project runs %d Tilecast Servers. Managed runs exactly one", len(servers))
	}
	server := servers[0]
	candidate.Server = server.ID
	if repository := normalizedRepository(server.Image); repository != policy.Repositories[deployment.ServiceServer] {
		candidate.Kind = KindUnsupported
		block("unsupported_image", server.Name, "The Server runs %s, which Tilecast did not publish. Managed runs only signed Tilecast releases", server.Image)
	} else if serverDigest(server, policy) == "" {
		block("image_without_digest", server.Name, "The Server image has no registry digest, so its release cannot be verified. Pull a published Tilecast release first")
	}
	checkRuntime(server, block)
	if len(server.Cmd) > 0 && !slices.Equal(server.Cmd, server.ImageCmd) {
		block("custom_command", server.Name, "The Server runs with a custom command")
	}

	// Mounts: exactly the named data volume.
	for _, mount := range server.Mounts {
		if mount.Destination != dataMount {
			block("extra_mount", server.Name, "The Server mounts %s at %s. Managed mounts only the data volume", mountSource(mount), mount.Destination)
		}
	}
	if mount, ok := server.mountAt(dataMount); !ok {
		block("missing_data_volume", server.Name, "The Server has no data volume at /data")
	} else if mount.Type != "volume" {
		block("bind_mounted_data", server.Name, "The Server stores media in the host directory %s. Managed uses Docker volumes; move the data to the volume %s first", mount.Source, project+"_tilecast_data")
	} else if mount.Name != project+"_tilecast_data" {
		block("custom_data_volume", server.Name, "The Server data volume is %s, not %s", mount.Name, project+"_tilecast_data")
	} else {
		candidate.DataVolume = mount.Name
	}

	// The database must be the project's own PostgreSQL container.
	if len(postgres) != 1 {
		block("external_database", project, "The project has no PostgreSQL container of its own. Managed does not adopt an external database")
	} else {
		db := postgres[0]
		candidate.Postgres = db.ID
		checkRuntime(db, block)
		if mount, ok := db.mountAt(postgresMount); !ok || mount.Type != "volume" {
			block("bind_mounted_database", db.Name, "The database is not stored in a Docker volume")
		} else if mount.Name != project+"_postgres_data" {
			block("custom_database_volume", db.Name, "The database volume is %s, not %s", mount.Name, project+"_postgres_data")
		} else {
			candidate.DatabaseVolume = mount.Name
		}
		for _, mount := range db.Mounts {
			if mount.Destination != postgresMount {
				block("extra_mount", db.Name, "PostgreSQL mounts %s at %s", mountSource(mount), mount.Destination)
			}
		}
		if len(db.Ports) > 0 {
			block("published_database", db.Name, "PostgreSQL publishes a port on the host. Managed never exposes the database")
		}
	}
	if len(tunnels) > 1 {
		block("multiple_tunnels", project, "The project runs more than one Cloudflare Tunnel connector")
	} else if len(tunnels) == 1 {
		candidate.Tunnel = tunnels[0].ID
		checkRuntime(tunnels[0], block)
	}
	for _, other := range others {
		block("extra_service", other.Name, "The project also runs %s (%s). Managed runs only the Tilecast services; move it to its own project first", other.Name, other.Image)
	}
	if !server.Running {
		block("source_not_running", server.Name, "The Server is not running. Start the Container installation so its identity and health can be checked")
	}
	return candidate, true
}

func checkRuntime(c Container, block func(code, subject, format string, args ...any)) {
	if c.Privileged || len(c.CapAdd) > 0 || c.Devices > 0 {
		block("privileged_service", c.Name, "%s runs with extra privileges or devices", c.Name)
	}
	if c.NetworkMode == "host" || strings.HasPrefix(c.NetworkMode, "container:") || c.PidMode != "" || (c.IpcMode != "" && c.IpcMode != "private" && c.IpcMode != "shareable") {
		block("host_namespace", c.Name, "%s shares a host or container namespace", c.Name)
	}
	if len(c.Entrypoint) > 0 && !slices.Equal(c.Entrypoint, c.ImageEntrypoint) {
		block("custom_entrypoint", c.Name, "%s runs with a custom entry point", c.Name)
	}
	if c.User != "" && c.User != c.ImageUser {
		block("custom_user", c.Name, "%s runs as a different user than its image", c.Name)
	}
	for _, option := range c.SecurityOpt {
		if option != "no-new-privileges" && option != "no-new-privileges:true" && option != "label=disable" {
			block("custom_security", c.Name, "%s uses the security option %s, which Managed cannot keep", c.Name, option)
		}
	}
}

func mountSource(m Mount) string {
	if m.Name != "" {
		return m.Name
	}
	return m.Source
}

// serverDigest returns the registry digest of the Server image in the
// approved repository, or "".
func serverDigest(c Container, policy deployment.Policy) string {
	repository := policy.Repositories[deployment.ServiceServer]
	for _, candidate := range c.RepoDigests {
		name, digest, ok := strings.Cut(candidate, "@")
		if ok && deployment.Repository(name) == repository && strings.HasPrefix(digest, "sha256:") {
			return digest
		}
	}
	return ""
}

func orphans(snapshot Snapshot) []OrphanedVolume {
	var out []OrphanedVolume
	for _, volume := range snapshot.Volumes {
		if len(volume.InUseBy) > 0 {
			continue
		}
		name := volume.Labels[labelVolume]
		if name != "postgres_data" && name != "tilecast_data" {
			continue
		}
		out = append(out, OrphanedVolume{Name: volume.Name, Project: volume.Labels[labelProject], SizeBytes: volume.SizeBytes})
	}
	slices.SortFunc(out, func(a, b OrphanedVolume) int { return strings.Compare(a.Name, b.Name) })
	return out
}
