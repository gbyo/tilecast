// Command tilecast-supervisor is the host service of Tilecast Managed. It
// owns the managed deployment on one Linux host and serves the local
// management API.
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/spf13/cobra"
	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/host"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

type globalOptions struct {
	configDir    string
	stateDir     string
	socket       string
	serverSocket string
	serverUID    int
	serverGID    int
	dockerHost   string
	adminGroup   string
	logLevel     string
}

func main() {
	if err := rootCommand().Execute(); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func rootCommand() *cobra.Command {
	options := &globalOptions{}
	root := &cobra.Command{
		Use:           "tilecast-supervisor",
		Short:         "Host service for Tilecast Managed",
		Long:          "tilecast-supervisor owns a Tilecast Managed deployment on this host.\nsystemd runs it as tilecast-supervisor.service. Administrators use tilecast-admin.",
		Version:       supervisor.Version,
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	flags := root.PersistentFlags()
	flags.StringVar(&options.configDir, "config-dir", "/etc/tilecast", "configuration and protected secrets")
	flags.StringVar(&options.stateDir, "state-dir", "/var/lib/tilecast", "durable Supervisor state")
	flags.StringVar(&options.socket, "socket", api.DefaultSocket, "management socket")
	flags.StringVar(&options.serverSocket, "server-socket", api.DefaultServerSocket, "restricted socket for Tilecast Server; empty disables it")
	flags.IntVar(&options.serverUID, "server-uid", api.ServerUID, "kernel account of the Server process that may use the Server socket")
	flags.IntVar(&options.serverGID, "server-gid", api.ServerGID, "group of the Server socket")
	_ = flags.MarkHidden("server-uid")
	_ = flags.MarkHidden("server-gid")
	flags.StringVar(&options.dockerHost, "docker-host", "unix:///var/run/docker.sock", "Docker Engine endpoint")
	flags.StringVar(&options.adminGroup, "admin-group", "tilecast-admin", "host group allowed to use the management socket")
	flags.StringVar(&options.logLevel, "log-level", "info", "debug, info, warn, or error")
	root.AddCommand(runCommand(options), initCommand(options), selfUpdateCommand(options))
	return root
}

func (o *globalOptions) logger() *slog.Logger {
	level := slog.LevelInfo
	_ = level.UnmarshalText([]byte(o.logLevel))
	return host.NewLogger(os.Stderr, level)
}

func (o *globalOptions) secretsDir() string { return filepath.Join(o.configDir, "secrets") }

func (o *globalOptions) openEngine() (*runtime.Engine, error) {
	return runtime.New(runtime.Options{Host: o.dockerHost, ConfigDir: filepath.Join(o.stateDir, "docker")})
}

func runCommand(options *globalOptions) *cobra.Command {
	trust := &initOptions{}
	command := &cobra.Command{
		Use:   "run",
		Short: "Run the Supervisor service",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return run(cmd.Context(), options, trust)
		},
	}
	// A release repository other than the one compiled in, for tests of
	// unpublished releases. Hidden: not an installation method.
	flags := command.Flags()
	flags.StringVar(&trust.trustRoot, "trust-root", "", "TUF root.json of a release repository other than the built-in one")
	flags.StringVar(&trust.trustMetadataURL, "trust-metadata-url", "", "TUF metadata URL that goes with --trust-root")
	flags.StringVar(&trust.trustTargetsURL, "trust-targets-url", "", "TUF targets URL that goes with --trust-root")
	for _, name := range []string{"trust-root", "trust-metadata-url", "trust-targets-url"} {
		_ = flags.MarkHidden(name)
	}
	return command
}

func run(parent context.Context, options *globalOptions, trust *initOptions) error {
	logger := options.logger()
	ctx, stop := signal.NotifyContext(parent, syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	if err := os.MkdirAll(options.stateDir, 0o700); err != nil {
		return fmt.Errorf("create state directory: %w", err)
	}
	store, err := state.Open(filepath.Join(options.stateDir, "supervisor.db"))
	if err != nil {
		return err
	}
	defer store.Close()
	secretStore, err := secrets.Open(options.secretsDir())
	if err != nil {
		return err
	}
	defer secretStore.Close()
	engine, err := options.openEngine()
	if err != nil {
		return err
	}
	defer engine.Close()

	manager := jobs.NewManager(ctx, store, logger)
	service := supervisor.New(store, secretStore, engine, manager, logger, supervisor.Paths{
		StateDir: options.stateDir, SecretsDir: options.secretsDir(), RuntimeDir: filepath.Dir(options.socket),
	})
	if repository, err := trustRepository(trust); err == nil {
		service.SetReleaseSource(supervisor.TUFSource{Repository: repository, Dir: filepath.Join(options.stateDir, "release"), UserAgent: "tilecast-supervisor/" + supervisor.Version})
	} else {
		logger.Warn("release verification is not available; updates are off", "error", err)
	}
	service.SetRestic(restic.NewRunner(options.stateDir))
	if platform, err := enginePlatform(ctx, options); err == nil {
		service.SetHostPlatform(platform)
	}
	// The result of a Supervisor package update finishes its job before
	// unfinished jobs are marked interrupted.
	if err := service.RecoverSupervisorUpdate(ctx); err != nil {
		logger.Error("recover the Supervisor package update", "error", err)
	}
	if err := service.InterruptUnfinished(); err != nil {
		return err
	}
	// An interrupted Server update is resolved before any other recovery:
	// startup must never reconcile an old Server against a database that a
	// new version may have migrated.
	if err := service.RecoverUpdate(); err != nil {
		logger.Error("recover the interrupted update", "error", err)
	}
	if err := service.RecoverSettings(); err != nil {
		// Keep the local management socket available for repair.
		logger.Error("recover uncommitted settings", "error", err)
	}
	// A backup destination change that did not commit restores the
	// previous repository credentials.
	if err := service.RecoverOffsite(); err != nil {
		logger.Error("recover uncommitted backup destination change", "error", err)
	}
	// A network change that waits for confirmation resumes after startup;
	// any other uncommitted change is restored before requests arrive.
	if err := service.RecoverNetwork(); err != nil {
		logger.Error("recover uncommitted network change", "error", err)
	}
	// An automatic Cloudflare setup that the restart interrupted reports
	// the resources that may remain. Its credential did not survive.
	if err := service.RecoverCloudflare(); err != nil {
		logger.Error("recover interrupted Cloudflare setup", "error", err)
	}

	serverSocketDir := ""
	if options.serverSocket != "" {
		if filepath.Base(options.serverSocket) != "server.sock" {
			return fmt.Errorf("server socket must be named server.sock: %q", options.serverSocket)
		}
		serverSocketDir = filepath.Dir(options.serverSocket)
	}
	if err := deployment.CheckServerSocketDir(serverSocketDir, options.socket); err != nil {
		return err
	}
	policy := deployment.DefaultPolicy()
	policy.ServerSocketDir = serverSocketDir
	service.SetPolicy(policy)

	specs := []host.SocketSpec{{Name: host.AdminSocketName, Unit: "tilecast-supervisor.socket", Path: options.socket, Group: options.adminGroup, Mode: 0o660}}
	if options.serverSocket != "" {
		specs = append(specs, host.SocketSpec{Name: host.ServerSocketName, Unit: "tilecast-supervisor-server.socket", Path: options.serverSocket, GID: options.serverGID, Mode: 0o660, Optional: true})
	}
	listeners, activated, err := host.Listeners(specs...)
	if err != nil {
		return err
	}
	serveErr := make(chan error, len(listeners))
	admin := api.NewServer(service, api.Authorizer{Group: options.adminGroup}, logger)
	go func() { serveErr <- admin.Serve(ctx, listeners[0]) }()
	if len(listeners) > 1 {
		credential := func() ([]byte, error) { return secretStore.Read(secrets.ServerCredential) }
		link := api.NewLinkServer(service, credential, []int{options.serverUID}, logger)
		go func() { serveErr <- link.Serve(ctx, listeners[1]) }()
	} else if options.serverSocket != "" {
		logger.Warn("Server socket unavailable; host management remains available")
	}

	go host.Watchdog(ctx, logger, store.Ping)
	host.Ready("Accepting management requests")
	logger.Info("Supervisor started", "version", supervisor.Version, "socket", options.socket, "serverSocket", options.serverSocket, "socketActivated", activated)
	recoveryDone := make(chan struct{})
	go func() {
		defer close(recoveryDone)
		service.Recover(ctx)
	}()
	go service.RunDiscovery(ctx)
	go service.RunUpdateChecks(ctx)
	go service.WatchSupervisorUpdate(ctx)

	var apiErr error
	remaining := len(listeners)
	select {
	case <-ctx.Done():
	case apiErr = <-serveErr:
		remaining--
		if apiErr != nil {
			logger.Error("management API stopped", "error", apiErr)
		}
	}
	stop()
	host.Stopping()
	logger.Info("Supervisor stopping")
	// Stop request handling and background reconciliation before waiting for
	// jobs, so neither can add a worker after the wait begins.
	for range remaining {
		if err := <-serveErr; apiErr == nil {
			apiErr = err
		}
	}
	<-recoveryDone
	waited := make(chan struct{})
	go func() { manager.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(30 * time.Second):
		logger.Warn("a job did not stop within 30 seconds; it will be marked interrupted at the next start")
	}
	return apiErr
}
