package runtime

import (
	"archive/tar"
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/compose/v5/pkg/api"
	"github.com/moby/moby/api/pkg/stdcopy"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/api/types/mount"
	"github.com/moby/moby/api/types/network"
	"github.com/moby/moby/client"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// maxMaintenanceOutput bounds what a maintenance container may print.
const maxMaintenanceOutput = 4 << 20

// MaintenanceResult is the outcome of one maintenance container.
type MaintenanceResult struct {
	ExitCode int
	// Stderr is the last part of the error stream, for the journal. It is
	// never stored in a job record.
	Stderr []byte
}

// RunMaintenance runs the Server service of a checked maintenance project
// as a one-off container and calls line for each line of its standard
// output. Compose's own one-off runner replaces the process signal
// handlers, so the Supervisor creates the container from the checked
// project with the Moby client and copies the secrets the way Compose
// does: into /run/secrets with their owner and mode, before start.
//
// When ctx ends, the container is stopped. It is always removed.
func (e *Engine) RunMaintenance(ctx context.Context, project *types.Project, desired deployment.DesiredState, policy deployment.Policy, line func([]byte)) (MaintenanceResult, error) {
	if err := deployment.CheckMaintenanceProject(project, desired, policy); err != nil {
		return MaintenanceResult{}, err
	}
	service := project.Services[deployment.MaintenanceService]
	volume, ok := project.Volumes["tilecast_data"]
	if !ok || volume.Name == "" {
		return MaintenanceResult{}, errors.New("maintenance project has no data volume")
	}
	backend, ok := project.Networks["backend"]
	if !ok || backend.Name == "" {
		return MaintenanceResult{}, errors.New("maintenance project has no backend network")
	}
	env := make([]string, 0, len(service.Environment))
	for _, key := range slices.Sorted(mapsKeys(service.Environment)) {
		if value := service.Environment[key]; value != nil {
			env = append(env, key+"="+*value)
		}
	}
	labels := map[string]string{}
	for key, value := range service.Labels {
		labels[key] = value
	}
	labels[api.ProjectLabel] = project.Name
	labels[api.ServiceLabel] = "maintenance"
	labels[api.OneoffLabel] = "True"
	suffix := make([]byte, 4)
	_, _ = rand.Read(suffix)
	name := project.Name + "-maintenance-" + hex.EncodeToString(suffix)

	created, err := e.api.ContainerCreate(ctx, client.ContainerCreateOptions{
		Name: name,
		Config: &container.Config{
			Image:        service.Image,
			Cmd:          []string(service.Command),
			Env:          env,
			Labels:       labels,
			AttachStdout: true,
			AttachStderr: true,
		},
		HostConfig: &container.HostConfig{
			NetworkMode:   container.NetworkMode(backend.Name),
			Mounts:        []mount.Mount{{Type: mount.TypeVolume, Source: volume.Name, Target: "/data"}},
			CapDrop:       []string{"ALL"},
			SecurityOpt:   []string{"no-new-privileges:true"},
			RestartPolicy: container.RestartPolicy{Name: container.RestartPolicyDisabled},
		},
		NetworkingConfig: &network.NetworkingConfig{EndpointsConfig: map[string]*network.EndpointSettings{backend.Name: {}}},
	})
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("create maintenance container: %w", err)
	}
	id := created.ID
	defer func() {
		removeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		_, _ = e.api.ContainerRemove(removeCtx, id, client.ContainerRemoveOptions{Force: true})
	}()

	secrets, err := secretArchive(project, service)
	if err != nil {
		return MaintenanceResult{}, err
	}
	if _, err := e.api.CopyToContainer(ctx, id, client.CopyToContainerOptions{DestinationPath: "/", Content: secrets}); err != nil {
		return MaintenanceResult{}, fmt.Errorf("copy secrets into the maintenance container: %w", err)
	}
	attached, err := e.api.ContainerAttach(ctx, id, client.ContainerAttachOptions{Stream: true, Stdout: true, Stderr: true})
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("attach to the maintenance container: %w", err)
	}
	defer attached.Close()
	wait := e.api.ContainerWait(context.WithoutCancel(ctx), id, client.ContainerWaitOptions{Condition: container.WaitConditionNextExit})
	if _, err := e.api.ContainerStart(ctx, id, client.ContainerStartOptions{}); err != nil {
		return MaintenanceResult{}, fmt.Errorf("start the maintenance container: %w", err)
	}

	stdout, stdoutWriter := io.Pipe()
	stderr := &tailBuffer{limit: 64 << 10}
	copied := make(chan error, 1)
	go func() {
		_, err := stdcopy.StdCopy(stdoutWriter, stderr, attached.Reader)
		stdoutWriter.CloseWithError(err)
		copied <- err
	}()
	scanned := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(io.LimitReader(stdout, maxMaintenanceOutput))
		scanner.Buffer(make([]byte, 64<<10), 1<<20)
		for scanner.Scan() {
			line(scanner.Bytes())
		}
		// Drain what is left so the copier never blocks.
		_, _ = io.Copy(io.Discard, stdout)
		scanned <- scanner.Err()
	}()

	// Container exit can precede the final multiplexed output. Drain before
	// closing the attachment; on errors close it first, then join both readers.
	drain := func() error {
		var copyErr error
		select {
		case copyErr = <-copied:
		case <-time.After(30 * time.Second):
			attached.Close()
			<-copied
			copyErr = errors.New("maintenance output did not close after container exit")
		}
		return errors.Join(copyErr, <-scanned)
	}
	select {
	case <-ctx.Done():
		stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 45*time.Second)
		timeout := 30
		_, _ = e.api.ContainerStop(stopCtx, id, client.ContainerStopOptions{Timeout: &timeout})
		cancel()
		attached.Close()
		_ = drain()
		return MaintenanceResult{Stderr: stderr.Bytes()}, ctx.Err()
	case response := <-wait.Result:
		scanErr := drain()
		result := MaintenanceResult{ExitCode: int(response.StatusCode), Stderr: stderr.Bytes()}
		if response.Error != nil && response.Error.Message != "" {
			return result, fmt.Errorf("maintenance container: %s", response.Error.Message)
		}
		return result, scanErr
	case err := <-wait.Error:
		attached.Close()
		_ = drain()
		return MaintenanceResult{Stderr: stderr.Bytes()}, fmt.Errorf("wait for the maintenance container: %w", err)
	}
}

// secretArchive builds the tar that places each secret of the service at
// /run/secrets/<target> with its owner and mode.
func secretArchive(project *types.Project, service types.ServiceConfig) (io.Reader, error) {
	var buffer bytes.Buffer
	writer := tar.NewWriter(&buffer)
	now := time.Now()
	if err := writer.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: "run/secrets/", Mode: 0o755, ModTime: now}); err != nil {
		return nil, err
	}
	for _, reference := range service.Secrets {
		definition, ok := project.Secrets[reference.Source]
		if !ok || definition.Environment == "" {
			return nil, fmt.Errorf("secret %s has no in-memory source", reference.Source)
		}
		value, ok := project.Environment[definition.Environment]
		if !ok {
			return nil, fmt.Errorf("secret %s has no value", reference.Source)
		}
		uid, _ := strconv.Atoi(reference.UID)
		gid, _ := strconv.Atoi(reference.GID)
		mode := int64(0o400)
		if reference.Mode != nil {
			mode = int64(*reference.Mode)
		}
		header := &tar.Header{Typeflag: tar.TypeReg, Name: "run/secrets/" + reference.Target, Mode: mode, Uid: uid, Gid: gid, Size: int64(len(value)), ModTime: now}
		if err := writer.WriteHeader(header); err != nil {
			return nil, err
		}
		if _, err := writer.Write([]byte(value)); err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return &buffer, nil
}

func mapsKeys[V any](m map[string]V) func(func(string) bool) {
	return func(yield func(string) bool) {
		for key := range m {
			if !yield(key) {
				return
			}
		}
	}
}

// tailBuffer keeps the last limit bytes written.
type tailBuffer struct {
	limit int
	data  []byte
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	b.data = append(b.data, p...)
	if over := len(b.data) - b.limit; over > 0 {
		b.data = b.data[over:]
	}
	return len(p), nil
}

func (b *tailBuffer) Bytes() []byte { return slices.Clone(b.data) }

// Pull downloads the images of a project without changing a container,
// so an update can fetch its candidate before it stops anything.
func (e *Engine) Pull(ctx context.Context, project *types.Project, progress Progress) error {
	service, err := e.compose(project.Name, progress, nil)
	if err != nil {
		return err
	}
	return pullWithDeadline(ctx, PullTimeout, func(pullCtx context.Context) error {
		return service.Pull(pullCtx, project, api.PullOptions{})
	})
}

// ImagePresent reports whether the Engine holds an image reference.
func (e *Engine) ImagePresent(ctx context.Context, reference string) (bool, error) {
	_, err := e.api.ImageInspect(ctx, reference)
	if err == nil {
		return true, nil
	}
	if cerrdefs.IsNotFound(err) {
		return false, nil
	}
	return false, fmt.Errorf("inspect image: %w", err)
}

// VolumeSizes returns the disk use of the named volumes of a project in
// bytes. The Engine computes it, which can take time on a large volume.
func (e *Engine) VolumeSizes(ctx context.Context, projectName string, names []string) (map[string]int64, error) {
	usage, err := e.api.DiskUsage(ctx, client.DiskUsageOptions{Volumes: true, Verbose: true})
	if err != nil {
		return nil, fmt.Errorf("read volume disk use: %w", err)
	}
	sizes := map[string]int64{}
	for _, item := range usage.Volumes.Items {
		for _, name := range names {
			if item.Name == projectName+"_"+name && item.UsageData != nil {
				sizes[name] = item.UsageData.Size
			}
		}
	}
	return sizes, nil
}

// serviceContainer returns the managed container of a service, running or
// stopped.
func (e *Engine) serviceContainer(ctx context.Context, projectName, service string) (string, error) {
	filters := managedFilters(projectName).Add("label", api.ServiceLabel+"="+service)
	list, err := e.api.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: filters})
	if err != nil {
		return "", fmt.Errorf("list %s containers: %w", service, err)
	}
	for _, summary := range list.Items {
		if summary.Labels[api.OneoffLabel] != "True" {
			return summary.ID, nil
		}
	}
	return "", fmt.Errorf("%w: no %s container", ErrNotManaged, service)
}

// CopyArchiveFrom streams one archive out of the backup root of the Server
// container. The container may be stopped. Only a valid archive name
// reaches the Engine. The caller closes the reader.
func (e *Engine) CopyArchiveFrom(ctx context.Context, projectName, archive string) (io.ReadCloser, int64, error) {
	if !deployment.ValidArchiveName(archive) {
		return nil, 0, fmt.Errorf("%w: archive name %q", deployment.ErrInvalid, archive)
	}
	id, err := e.serviceContainer(ctx, projectName, deployment.ServiceServer)
	if err != nil {
		return nil, 0, err
	}
	result, err := e.api.CopyFromContainer(ctx, id, client.CopyFromContainerOptions{SourcePath: deployment.BackupRootInServer + "/" + archive})
	if err != nil {
		if cerrdefs.IsNotFound(err) {
			return nil, 0, fmt.Errorf("%w: %s", ErrArchiveMissing, archive)
		}
		return nil, 0, fmt.Errorf("copy archive out of the Server container: %w", err)
	}
	reader := tar.NewReader(result.Content)
	header, err := reader.Next()
	if err != nil {
		result.Content.Close()
		return nil, 0, fmt.Errorf("read archive stream: %w", err)
	}
	if header.Typeflag != tar.TypeReg || header.Name != archive {
		result.Content.Close()
		return nil, 0, fmt.Errorf("%w: %s is not a regular file", ErrArchiveMissing, archive)
	}
	return readCloser{Reader: reader, Closer: result.Content}, header.Size, nil
}

// ErrArchiveMissing answers an archive that the Server volume does not
// hold.
var ErrArchiveMissing = errors.New("the archive is not in the Server backup root")

type readCloser struct {
	io.Reader
	io.Closer
}

// CopyArchiveTo writes one archive into the backup root of the Server
// container, owned by the Server account. The container may be stopped.
// archive may be the partial name of an archive, which the catalog ignores
// until the Server verifies and finalizes it, or a private import staging
// path in the backup workspace.
func (e *Engine) CopyArchiveTo(ctx context.Context, projectName, archive string, size int64, content io.Reader) error {
	if !deployment.ValidArchiveName(archive) && !deployment.ValidPartialName(archive) && !deployment.ValidImportStageName(archive) {
		return fmt.Errorf("%w: archive name %q", deployment.ErrInvalid, archive)
	}
	id, err := e.serviceContainer(ctx, projectName, deployment.ServiceServer)
	if err != nil {
		return err
	}
	reader, writer := io.Pipe()
	go func() {
		archiveWriter := tar.NewWriter(writer)
		err := archiveWriter.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: archive, Mode: 0o640, Uid: 100, Gid: 101, Size: size, ModTime: time.Now()})
		if err == nil {
			var copied int64
			copied, err = io.Copy(archiveWriter, io.LimitReader(content, size))
			if err == nil && copied != size {
				err = io.ErrUnexpectedEOF
			}
		}
		if err == nil {
			err = archiveWriter.Close()
		}
		writer.CloseWithError(err)
	}()
	if _, err := e.api.CopyToContainer(ctx, id, client.CopyToContainerOptions{DestinationPath: deployment.BackupRootInServer, Content: reader}); err != nil {
		reader.CloseWithError(err)
		return fmt.Errorf("copy archive into the Server container: %w", err)
	}
	return nil
}
