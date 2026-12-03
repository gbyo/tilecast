//go:build linux

// Package integration runs the Supervisor against a real Docker Engine.
//
// The test is opt-in because it pulls and runs real images:
//
//	TILECAST_SUPERVISOR_DOCKER=1 \
//	TILECAST_IT_SERVER_IMAGE=tilecast/server:managed-it \
//	go test ./internal/integration/ -v -timeout 20m
//
// TILECAST_IT_SERVER_IMAGE is a local Server image built from the same
// branch (docker build -f deploy/docker/Dockerfile -t tilecast/server:managed-it .).
// The test pushes it to a disposable registry so that the Supervisor runs it
// by digest, exactly as a release would.
package integration

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/docker/compose/v5/pkg/api"
	"github.com/moby/moby/client"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// postgresImage is the PostgreSQL 17 Alpine index digest qualified with this
// change. Release inventories approve later digests.
const postgresImage = "docker.io/library/postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73"

// proxyImage and tunnelImage are the approved Caddy and cloudflared digests
// of deploy/managed/release.json.
const (
	proxyImage  = "docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
	tunnelImage = "docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6"
)

type harness struct {
	t          *testing.T
	ctx        context.Context
	docker     *client.Client
	engine     *runtime.Engine
	store      *state.Store
	supervisor *supervisor.Supervisor
	manager    *jobs.Manager
	desired    deployment.DesiredState
	secrets    *secrets.Store
	root       string
}

func TestManagedLifecycleOnDocker(t *testing.T) {
	if os.Getenv("TILECAST_SUPERVISOR_DOCKER") != "1" {
		t.Skip("set TILECAST_SUPERVISOR_DOCKER=1 to run against a Docker Engine")
	}
	sourceImage := os.Getenv("TILECAST_IT_SERVER_IMAGE")
	if sourceImage == "" {
		t.Skip("set TILECAST_IT_SERVER_IMAGE to a Server image built from this branch")
	}
	testcontainers.SkipIfProviderIsNotHealthy(t)
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Minute)
	defer cancel()

	docker, err := client.New(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		t.Fatal(err)
	}
	defer docker.Close()

	// A disposable registry lets the Supervisor run the branch image by digest.
	registry, err := testcontainers.Run(ctx, "registry:3",
		testcontainers.WithExposedPorts("5000/tcp"),
		testcontainers.WithWaitStrategy(wait.ForHTTP("/v2/").WithPort("5000/tcp").WithStartupTimeout(time.Minute)),
	)
	testcontainers.CleanupContainer(t, registry)
	if err != nil {
		t.Fatal(err)
	}
	registryPort, err := registry.MappedPort(ctx, "5000/tcp")
	if err != nil {
		t.Fatal(err)
	}
	serverImage := pushToRegistry(t, ctx, docker, sourceImage, fmt.Sprintf("localhost:%d/tilecast-server", registryPort.Num()))

	// An unrelated Compose application on the same host must be untouched.
	unrelated, err := testcontainers.Run(ctx, "postgres:17-alpine",
		testcontainers.WithLabels(map[string]string{api.ProjectLabel: "unrelated-app", api.ServiceLabel: "db"}),
		testcontainers.WithEnv(map[string]string{"POSTGRES_PASSWORD": "unrelated"}),
		testcontainers.WithWaitStrategy(wait.ForLog("ready to accept connections").WithOccurrence(2).WithStartupTimeout(2*time.Minute)),
	)
	testcontainers.CleanupContainer(t, unrelated)
	if err != nil {
		t.Fatal(err)
	}

	h := newHarness(t, ctx, docker, serverImage, fmt.Sprintf("localhost:%d/tilecast-server", registryPort.Num()))

	t.Run("reconcile upgrades the setup secret and verifies the deployment", func(t *testing.T) {
		job := h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
		for _, checkpoint := range []string{supervisor.CheckpointRendered, supervisor.CheckpointPulledUp, supervisor.CheckpointVerified, supervisor.CheckpointCommitted} {
			if !job.Reached(checkpoint) {
				t.Fatalf("checkpoint %s missing: %+v", checkpoint, job.Checkpoints)
			}
		}
		if !slices.ContainsFunc(job.Resources, func(r state.Resource) bool { return strings.Contains(r.ID, "server") }) {
			t.Fatalf("Compose events did not reach the job: %+v", job.Resources)
		}
		pointers, _ := h.store.Pointers()
		if pointers.KnownGood != pointers.Desired {
			t.Fatalf("pointers = %+v", pointers)
		}
		status := h.supervisor.Status(ctx)
		if issues := unexpectedIssues(status.Issues); len(issues) != 0 {
			t.Fatalf("issues after install = %+v", issues)
		}
		for _, service := range status.Services {
			if service.State != "running" || service.Health != "healthy" {
				t.Fatalf("service = %+v", service)
			}
			if service.Service == deployment.ServiceServer && service.ImageDigest != deployment.Digest(serverImage) {
				t.Fatalf("server digest %s, want %s", service.ImageDigest, deployment.Digest(serverImage))
			}
		}
	})

	t.Run("secrets stay out of the container environment", func(t *testing.T) {
		password, err := h.secrets.Read(secrets.PostgresPassword)
		if err != nil {
			t.Fatal(err)
		}
		list, err := docker.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: make(client.Filters).Add("label", api.ProjectLabel+"="+h.desired.ProjectName)})
		if err != nil {
			t.Fatal(err)
		}
		for _, summary := range list.Items {
			inspect, err := docker.ContainerInspect(ctx, summary.ID, client.ContainerInspectOptions{})
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range inspect.Container.Config.Env {
				if strings.Contains(entry, string(password)) {
					t.Fatalf("container %s exposes a secret in its environment", summary.Names)
				}
			}
			for label, value := range inspect.Container.Config.Labels {
				if strings.Contains(value, string(password)) {
					t.Fatalf("container label %s exposes a secret", label)
				}
			}
		}
	})

	t.Run("logs are available", func(t *testing.T) {
		var output strings.Builder
		if err := h.supervisor.Logs(ctx, deployment.ServiceServer, runtime.LogOptions{Tail: 50}, &output); err != nil {
			t.Fatal(err)
		}
		if output.Len() == 0 {
			t.Fatal("no server logs")
		}
		if err := h.supervisor.Logs(ctx, "db", runtime.LogOptions{Tail: 5}, io.Discard); err == nil {
			t.Fatal("logs of an unmanaged service were returned")
		}
	})

	t.Run("reconcile is idempotent", func(t *testing.T) {
		before := containerIDs(t, ctx, docker, h.desired.ProjectName)
		h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
		after := containerIDs(t, ctx, docker, h.desired.ProjectName)
		if !slices.Equal(before, after) {
			t.Fatalf("an unchanged deployment recreated containers: %v -> %v", before, after)
		}
	})

	t.Run("stop, start, and restart", func(t *testing.T) {
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobStop, supervisor.Local("integration"), nil)
		})
		status := h.supervisor.Status(ctx)
		if !slices.ContainsFunc(status.Issues, func(i supervisor.Issue) bool { return i.Key == "server-not-ready" }) {
			t.Fatalf("issues while stopped = %+v", status.Issues)
		}
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobStart, supervisor.Local("integration"), nil)
		})
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobRestart, supervisor.Local("integration"), []string{deployment.ServiceServer})
		})
		waitReady(t, ctx, h)
	})

	t.Run("a foreign container in the project blocks changes", func(t *testing.T) {
		foreign, err := testcontainers.Run(ctx, "postgres:17-alpine",
			testcontainers.WithLabels(map[string]string{api.ProjectLabel: h.desired.ProjectName, api.ServiceLabel: "intruder"}),
			testcontainers.WithEnv(map[string]string{"POSTGRES_PASSWORD": "foreign"}),
		)
		if err != nil {
			t.Fatal(err)
		}
		job, err := h.supervisor.Reconcile(supervisor.Local("integration"))
		if err != nil {
			t.Fatal(err)
		}
		job = h.wait(t, job.ID)
		testcontainers.CleanupContainer(t, foreign)
		if err := foreign.Terminate(ctx); err != nil {
			t.Fatal(err)
		}
		if job.Status != state.JobFailed || job.Error.Code != "project_conflict" {
			t.Fatalf("job = %+v", job)
		}
	})

	t.Run("a foreign container arriving during pull blocks Compose mutations", func(t *testing.T) {
		password, err := h.secrets.Read(secrets.PostgresPassword)
		if err != nil {
			t.Fatal(err)
		}
		key, err := h.secrets.Read(secrets.PresentationNetworkKey)
		if err != nil {
			t.Fatal(err)
		}
		setupDocument, err := h.secrets.Read(secrets.SetupCode)
		if err != nil {
			t.Fatal(err)
		}
		credential, err := h.secrets.Read(secrets.ServerCredential)
		if err != nil {
			t.Fatal(err)
		}
		policy := deployment.DefaultPolicy()
		policy.Repositories[deployment.ServiceServer] = deployment.Repository(serverImage)
		project, err := deployment.Render(ctx, h.desired, deployment.Secrets{
			PostgresPassword:       strings.TrimSpace(string(password)),
			PresentationNetworkKey: strings.TrimSpace(string(key)),
			SetupCode:              setupDocument,
			ServerCredential:       strings.TrimSpace(string(credential)),
		}, policy, t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		for _, service := range []string{"metrics", deployment.ServiceServer} {
			t.Run(service, func(t *testing.T) {
				before := containerIDs(t, ctx, docker, h.desired.ProjectName)
				// The Supervisor's initial ownership check sees only managed
				// containers. Inject a normally Compose-labelled foreign
				// container at the beginning of the real SDK pull operation.
				_, foreignIDs, err := h.engine.ProjectContainers(ctx, h.desired.ProjectName)
				if err != nil || len(foreignIDs) != 0 {
					t.Fatalf("preflight: foreign containers %v, err %v", foreignIDs, err)
				}
				var foreign testcontainers.Container
				var createErr error
				progress := operationProgress{onOperation: func(operation string) {
					if operation != "pull" || foreign != nil || createErr != nil {
						return
					}
					foreign, createErr = testcontainers.Run(ctx, "postgres:17-alpine",
						testcontainers.WithCmd("sleep", "600"),
						testcontainers.WithLabels(map[string]string{
							api.ProjectLabel:         h.desired.ProjectName,
							api.ServiceLabel:         service,
							api.ConfigHashLabel:      "foreign-config",
							api.OneoffLabel:          "False",
							api.ContainerNumberLabel: "1",
						}),
					)
				}}
				err = h.engine.Apply(ctx, project, progress, time.Minute)
				if foreign != nil {
					testcontainers.CleanupContainer(t, foreign)
				}
				if createErr != nil || foreign == nil {
					t.Fatalf("inject foreign container: %v", createErr)
				}
				if !errors.Is(err, runtime.ErrNotManaged) {
					t.Fatalf("Apply = %v, want ownership refusal", err)
				}
				inspect, err := docker.ContainerInspect(ctx, foreign.GetContainerID(), client.ContainerInspectOptions{})
				if err != nil || !inspect.Container.State.Running {
					t.Fatalf("foreign container was changed: inspect %v, err %v", inspect, err)
				}
				if err := foreign.Terminate(ctx); err != nil {
					t.Fatal(err)
				}
				if after := containerIDs(t, ctx, docker, h.desired.ProjectName); !slices.Equal(before, after) {
					t.Fatalf("managed containers changed after rejected Apply: %v -> %v", before, after)
				}
			})
		}
	})

	t.Run("the unrelated application is untouched", func(t *testing.T) {
		inspect, err := docker.ContainerInspect(ctx, unrelated.GetContainerID(), client.ContainerInspectOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if !inspect.Container.State.Running || inspect.Container.RestartCount != 0 {
			t.Fatalf("unrelated container state = %+v", inspect.Container.State)
		}
	})

	t.Run("offline backup restores the original installation and Player credential", func(t *testing.T) {
		origin := fmt.Sprintf("http://127.0.0.1:%d", h.desired.Network.RecoveryPort)
		owner := newStudio(t, origin, h.issueSetupCode(t), nil)
		identity, _ := getJSON(t, http.DefaultClient, origin+"/api/v1/system/identity")["installationId"].(string)
		if identity == "" {
			t.Fatal("no installation identity")
		}
		original := pair(t, owner, origin, nil, identity)
		local := supervisor.Local("integration")
		job := h.run(t, func() (state.Job, error) { return h.supervisor.CreateLocalBackup(local) })
		if !job.Reached("backup-verified") {
			t.Fatalf("backup was not verified: %+v", job)
		}
		archives, err := h.supervisor.LocalArchives(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var archive string
		for _, item := range archives {
			if item.Kind == "manual" && item.InstallationID == identity && item.SizeBytes > 0 {
				archive = item.FileName
				break
			}
		}
		if archive == "" {
			t.Fatalf("no archive of the original installation: %+v", archives)
		}
		h.run(t, func() (state.Job, error) { return h.supervisor.VerifyLocalArchive(local, archive) })
		// Add state after the backup. It must not survive the restore.
		owner = newStudio(t, origin, "", nil)
		later := pair(t, owner, origin, nil, identity)
		plan, err := h.supervisor.PlanLocalRestore(ctx, archive)
		if err != nil || !plan.Restorable || plan.InstallationID != identity {
			t.Fatalf("restore plan: %+v, %v", plan, err)
		}
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobStop, local, []string{deployment.ServiceServer})
		})
		job = h.run(t, func() (state.Job, error) { return h.supervisor.RestoreLocalArchive(local, archive) })
		if !job.Reached("archive-restored") {
			t.Fatalf("restore did not finish: %+v", job)
		}
		if got := getJSON(t, http.DefaultClient, origin+"/api/v1/system/identity")["installationId"]; got != identity {
			t.Fatalf("identity after restore = %v, want %s", got, identity)
		}
		if status := playerGet(t, http.DefaultClient, origin, original, "/api/v1/player/manifest"); status != http.StatusOK && status != http.StatusNotModified {
			t.Fatalf("original Player credential failed after restore: %d", status)
		}
		if status := playerGet(t, http.DefaultClient, origin, later, "/api/v1/player/manifest"); status != http.StatusUnauthorized && status != http.StatusForbidden {
			t.Fatalf("credential issued after backup survived restore: %d", status)
		}
	})

	t.Run("cached pinned image permits offline container recreation", func(t *testing.T) {
		if _, err := docker.ContainerStop(ctx, registry.GetContainerID(), client.ContainerStopOptions{}); err != nil {
			t.Fatal(err)
		}
		// Remove only the disposable Server container, not its data volume.
		list, err := docker.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: make(client.Filters).Add("label", api.ProjectLabel+"="+h.desired.ProjectName).Add("label", api.ServiceLabel+"="+deployment.ServiceServer)})
		if err != nil || len(list.Items) != 1 {
			t.Fatalf("managed Server containers: %d, %v", len(list.Items), err)
		}
		if _, err := docker.ContainerRemove(ctx, list.Items[0].ID, client.ContainerRemoveOptions{Force: true}); err != nil {
			t.Fatal(err)
		}
		for _, targets := range [][]string{{deployment.ServiceServer}, nil} {
			job, err := h.supervisor.ServiceAction(supervisor.JobRestart, supervisor.Local("integration"), targets)
			if err != nil {
				t.Fatal(err)
			}
			job = h.wait(t, job.ID)
			if job.Status != state.JobFailed || job.Error == nil || !strings.Contains(job.Error.Message, "tilecast-admin repair") {
				t.Fatalf("restart with an absent service: %+v", job)
			}
		}

		h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
	})
}

type operationProgress struct {
	onOperation func(string)
}

func (p operationProgress) Operation(name string)                              { p.onOperation(name) }
func (operationProgress) Resource(string, string, string, string, string, int) {}

func newHarness(t *testing.T, ctx context.Context, docker *client.Client, serverImage, repository string) *harness {
	t.Helper()
	root := t.TempDir()
	host := os.Getenv("DOCKER_HOST")
	engine, err := runtime.New(runtime.Options{Host: host, ConfigDir: filepath.Join(root, "docker")})
	if err != nil {
		t.Fatal(err)
	}
	store, err := state.Open(filepath.Join(root, "supervisor.db"))
	if err != nil {
		t.Fatal(err)
	}
	secretStore, err := secrets.Create(filepath.Join(root, "secrets"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey} {
		if _, err := secretStore.Ensure(name, 32); err != nil {
			t.Fatal(err)
		}
	}
	// Phase 1 stored the deployment and these secrets before setup codes
	// existed. The first reconcile must fill in the missing document.
	suffix := make([]byte, 4)
	_, _ = rand.Read(suffix)
	port := freePort(t)
	desired := deployment.DesiredState{
		SchemaVersion: deployment.SchemaVersion,
		ProjectName:   "tcit-" + hex.EncodeToString(suffix),
		Channel:       deployment.ChannelStable,
		ServerVersion: "0.0.1",
		Images:        deployment.Images{Server: serverImage, Postgres: postgresImage, Proxy: proxyImage, Tunnel: tunnelImage},
	}.WithNetwork(deployment.Network{RecoveryPort: port, Remote: deployment.RemoteAccess{Mode: deployment.RemoteNone}})
	if _, _, err := store.Initialize("managed"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutDesired(desired, "integration"); err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	jobContext, stopJobs := context.WithCancel(ctx)
	manager := jobs.NewManager(jobContext, store, logger)
	service := supervisor.New(store, secretStore, engine, manager, logger, supervisor.Paths{StateDir: root})
	policy := deployment.DefaultPolicy()
	policy.Repositories[deployment.ServiceServer] = repository
	service.SetPolicy(policy)
	service.ApplyTimeout = 8 * time.Minute

	t.Cleanup(func() {
		stopJobs()
		manager.Wait()
		cleanupProject(t, docker, engine, desired.ProjectName)
		store.Close()
		secretStore.Close()
		engine.Close()
	})
	return &harness{t: t, ctx: ctx, docker: docker, engine: engine, store: store, supervisor: service, manager: manager, desired: desired, secrets: secretStore, root: root}
}

// issueSetupCode returns a new first-run code. The harness never sees the
// code the first reconcile stored, so it issues one the way an
// administrator recovers a lost code, and waits for the Server to restart.
func (h *harness) issueSetupCode(t *testing.T) string {
	t.Helper()
	var code string
	h.run(t, func() (state.Job, error) {
		issued, err := h.supervisor.IssueSetupCode(h.ctx, "integration")
		code = issued.Code
		return issued.Job, err
	})
	waitReady(t, h.ctx, h)
	return code
}

func (h *harness) run(t *testing.T, start func() (state.Job, error)) state.Job {
	t.Helper()
	job, err := start()
	if err != nil {
		t.Fatal(err)
	}
	job = h.wait(t, job.ID)
	if job.Status != state.JobSucceeded {
		t.Fatalf("job %s %s: %+v", job.Kind, job.Status, job.Error)
	}
	return job
}

func (h *harness) wait(t *testing.T, id string) state.Job {
	t.Helper()
	for {
		job, err := h.store.Job(id)
		if err != nil {
			t.Fatal(err)
		}
		if job.Finished() {
			return job
		}
		select {
		case <-h.ctx.Done():
			t.Fatalf("job %s did not finish: %+v", id, job)
		case <-time.After(time.Second):
		}
	}
}

func waitReady(t *testing.T, ctx context.Context, h *harness) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Minute)
	for time.Now().Before(deadline) {
		status := h.supervisor.Status(ctx)
		if len(unexpectedIssues(status.Issues)) == 0 {
			return
		}
		time.Sleep(2 * time.Second)
	}
	t.Fatalf("deployment did not recover: %+v", unexpectedIssues(h.supervisor.Status(ctx).Issues))
}

// unexpectedIssues drops release-unverified: the test runs a Server image
// built from the branch, which no signed release lists.
func unexpectedIssues(issues []supervisor.Issue) []supervisor.Issue {
	return slices.DeleteFunc(slices.Clone(issues), func(issue supervisor.Issue) bool { return issue.Key == "release-unverified" })
}

func pushToRegistry(t *testing.T, ctx context.Context, docker *client.Client, source, repository string) string {
	t.Helper()
	target := repository + ":it"
	if _, err := docker.ImageTag(ctx, client.ImageTagOptions{Source: source, Target: target}); err != nil {
		t.Fatalf("tag %s: %v", source, err)
	}
	auth := base64.URLEncoding.EncodeToString([]byte("{}"))
	response, err := docker.ImagePush(ctx, target, client.ImagePushOptions{RegistryAuth: auth})
	if err != nil {
		t.Fatalf("push %s: %v", target, err)
	}
	for message, err := range response.JSONMessages(ctx) {
		if err != nil {
			t.Fatalf("push %s: %v", target, err)
		}
		if message.Error != nil {
			t.Fatalf("push %s: %s", target, message.Error.Message)
		}
	}
	response.Close()
	inspect, err := docker.ImageInspect(ctx, target)
	if err != nil {
		t.Fatal(err)
	}
	for _, candidate := range inspect.RepoDigests {
		if strings.HasPrefix(candidate, repository+"@") {
			return candidate
		}
	}
	t.Fatalf("no digest for %s in %v", repository, inspect.RepoDigests)
	return ""
}

func containerIDs(t *testing.T, ctx context.Context, docker *client.Client, project string) []string {
	t.Helper()
	list, err := docker.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: make(client.Filters).Add("label", api.ProjectLabel+"="+project)})
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(list.Items))
	for _, item := range list.Items {
		ids = append(ids, item.ID)
	}
	slices.Sort(ids)
	return ids
}

// cleanupProject removes the test project. The Supervisor itself never
// removes volumes; only this test does.
func cleanupProject(t *testing.T, docker *client.Client, engine *runtime.Engine, project string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	ids, _ := docker.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: make(client.Filters).Add("label", api.ProjectLabel+"="+project)})
	for _, item := range ids.Items {
		_, _ = docker.ContainerRemove(ctx, item.ID, client.ContainerRemoveOptions{Force: true})
	}
	_ = engine // networks are removed with the project containers below
	networks, _ := docker.NetworkList(ctx, client.NetworkListOptions{Filters: make(client.Filters).Add("label", api.ProjectLabel+"="+project)})
	for _, network := range networks.Items {
		_, _ = docker.NetworkRemove(ctx, network.ID, client.NetworkRemoveOptions{})
	}
	for _, volume := range []string{project + "_postgres_data", project + "_tilecast_data", project + "_caddy_data", project + "_caddy_config"} {
		if _, err := docker.VolumeRemove(ctx, volume, client.VolumeRemoveOptions{Force: true}); err != nil {
			t.Logf("remove volume %s: %v", volume, err)
		}
	}
}

func freePort(t *testing.T) int {
	t.Helper()
	for range 20 {
		n, _ := rand.Int(rand.Reader, big.NewInt(20000))
		port := 20000 + int(n.Int64())
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			listener.Close()
			return port
		}
	}
	t.Fatal("no free port")
	return 0
}
