package admincli

import (
	"context"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"testing"

	"github.com/rogpeppe/go-internal/testscript"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

// The scripts in testdata/script run tilecast-admin as a separate process,
// without a terminal, against a Supervisor with a fake Docker host. They
// are the acceptance tests of the host commands: what an administrator
// types, what is printed, and the exit status.
func TestMain(m *testing.M) {
	testscript.Main(m, map[string]func(){
		"tilecast-admin": func() { os.Exit(Main(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) },
	})
}

func serveFixture(t *testing.T, fixture *supervisortest.Fixture) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tcs")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	server := api.NewServer(fixture.Supervisor, api.Authorizer{AllowUIDs: []int{os.Getuid()}}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	done := make(chan struct{})
	go func() { _ = server.Serve(ctx, listener); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return socket
}

// TestManagedScripts runs against a fresh Managed installation waiting for
// first-run setup.
func TestManagedScripts(t *testing.T) {
	testscript.Run(t, testscript.Params{
		Dir: filepath.Join("testdata", "script", "managed"),
		Setup: func(env *testscript.Env) error {
			fixture := supervisortest.New(t)
			job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
			if err != nil {
				return err
			}
			if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
				t.Fatalf("reconcile = %+v", job.Error)
			}
			maint := supervisortest.NewMaintenance()
			build := maint.Builds[supervisortest.Desired().Images.Server]
			build.Features = []string{deployment.FeatureExpectedIdentity, deployment.FeatureRestoreOutcome, deployment.FeatureStagedImport}
			maint.Builds[supervisortest.Desired().Images.Server] = build
			maint.Archives = map[string]string{"tilecast-backup-20261130T120000Z.tar": "7d1f0c2e-3a4b-4c5d-8e6f-112233445566"}
			maint.OnRestore = func(installation string) { fixture.Prober.SetInstallationID(installation) }
			fixture.Supervisor.SetMaintenance(maint)
			plan, err := fixture.Supervisor.PlanDetach(context.Background())
			if err != nil {
				return err
			}
			env.Setenv("SOCKET", serveFixture(t, fixture))
			env.Setenv("CONTAINER_DIR", plan.Directory)
			return nil
		},
	})
}

// TestAdoptionScripts runs against a host with a Tilecast Container
// installation and no Managed installation.
func TestAdoptionScripts(t *testing.T) {
	testscript.Run(t, testscript.Params{
		Dir: filepath.Join("testdata", "script", "adoption"),
		Setup: func(env *testscript.Env) error {
			fixture := supervisortest.NewUninitialized(t)
			fixture.Engine.Host = supervisortest.NewContainerHost()
			fixture.Engine.Running = true
			fixture.Supervisor.SetMaintenance(supervisortest.NewMaintenance())
			fixture.Supervisor.SetReleaseSource(&supervisortest.Releases{Offered: supervisortest.AdoptionInventory()})
			fixture.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
			env.Setenv("SOCKET", serveFixture(t, fixture))
			return nil
		},
	})
}
