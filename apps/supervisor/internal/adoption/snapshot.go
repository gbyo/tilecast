// Package adoption decides whether an existing Tilecast Container
// installation can become a Tilecast Managed installation, and how.
//
// The package is pure. It reads a Snapshot that the runtime takes with
// typed Docker Engine inspection and returns a Discovery and a Plan. It
// never talks to Docker, never reads the administrator's compose.yml or
// .env file, and never runs Compose configuration it found on the host.
// The Supervisor owns the transaction that applies a plan.
//
// A snapshot holds the environment of the inspected containers, which
// contains credentials. Container.Env is therefore never encoded: the
// Discovery and Plan types carry only names, decisions, and fingerprints.
package adoption

import (
	"slices"
	"strings"
	"time"
)

// Snapshot is a read-only view of the Docker Engine at one moment.
type Snapshot struct {
	TakenAt    time.Time   `json:"takenAt"`
	Containers []Container `json:"containers"`
	Volumes    []Volume    `json:"volumes"`
}

// Container is the inspected configuration and state of one container.
type Container struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Project string `json:"project,omitempty"`
	Service string `json:"service,omitempty"`
	// Image is the reference the container was created from, for example
	// ghcr.io/gbyo/tilecast-server:stable.
	Image   string `json:"image"`
	ImageID string `json:"imageId"`
	// RepoDigests are the registry digests of the local image.
	RepoDigests []string          `json:"repoDigests,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
	// Env is the effective environment. It contains credentials and is
	// never encoded.
	Env []string `json:"-"`
	// ImageEnv is the environment the image itself defines.
	ImageEnv        []string `json:"-"`
	Entrypoint      []string `json:"entrypoint,omitempty"`
	ImageEntrypoint []string `json:"imageEntrypoint,omitempty"`
	Cmd             []string `json:"cmd,omitempty"`
	ImageCmd        []string `json:"imageCmd,omitempty"`
	User            string   `json:"user,omitempty"`
	ImageUser       string   `json:"imageUser,omitempty"`
	Running         bool     `json:"running"`
	// Health is the Docker health status, or "" without a health check.
	Health        string    `json:"health,omitempty"`
	RestartPolicy string    `json:"restartPolicy,omitempty"`
	Privileged    bool      `json:"privileged,omitempty"`
	CapAdd        []string  `json:"capAdd,omitempty"`
	Devices       int       `json:"devices,omitempty"`
	NetworkMode   string    `json:"networkMode,omitempty"`
	PidMode       string    `json:"pidMode,omitempty"`
	IpcMode       string    `json:"ipcMode,omitempty"`
	SecurityOpt   []string  `json:"securityOpt,omitempty"`
	Mounts        []Mount   `json:"mounts,omitempty"`
	Ports         []Port    `json:"ports,omitempty"`
	Networks      []string  `json:"networks,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
}

// Mount is one container mount.
type Mount struct {
	// Type is volume, bind, tmpfs, or another Docker mount type.
	Type        string `json:"type"`
	Name        string `json:"name,omitempty"`
	Source      string `json:"source,omitempty"`
	Destination string `json:"destination"`
	ReadOnly    bool   `json:"readOnly,omitempty"`
}

// Port is one published port.
type Port struct {
	// HostIP is "" or 0.0.0.0 when the port is published on every
	// interface.
	HostIP        string `json:"hostIp,omitempty"`
	HostPort      int    `json:"hostPort"`
	ContainerPort int    `json:"containerPort"`
	Protocol      string `json:"protocol"`
}

// Volume is one Docker volume.
type Volume struct {
	Name   string            `json:"name"`
	Driver string            `json:"driver"`
	Labels map[string]string `json:"labels,omitempty"`
	// InUseBy lists the IDs of containers that mount it.
	InUseBy []string `json:"inUseBy,omitempty"`
	// SizeBytes is the size the Engine reports, or -1 when unknown.
	SizeBytes int64 `json:"sizeBytes"`
}

// Lookup returns the value of key in an environment list.
func Lookup(env []string, key string) (string, bool) {
	for _, entry := range slices.Backward(env) {
		name, value, ok := strings.Cut(entry, "=")
		if ok && name == key {
			return value, true
		}
	}
	return "", false
}

// own returns the environment the container sets in addition to its
// image: an entry the image defines with the same value is not the
// administrator's configuration.
func (c Container) own() map[string]string {
	image := map[string]string{}
	for _, entry := range c.ImageEnv {
		if name, value, ok := strings.Cut(entry, "="); ok {
			image[name] = value
		}
	}
	env := map[string]string{}
	for _, entry := range c.Env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if imageValue, inImage := image[name]; inImage && imageValue == value {
			continue
		}
		env[name] = value
	}
	return env
}

// mountAt returns the mount at destination.
func (c Container) mountAt(destination string) (Mount, bool) {
	for _, mount := range c.Mounts {
		if mount.Destination == destination {
			return mount, true
		}
	}
	return Mount{}, false
}
