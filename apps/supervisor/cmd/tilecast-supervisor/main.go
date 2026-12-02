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
	"github.com/tilecast/tilecast/apps/supervisor/internal/host"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

type globalOptions struct {
	configDir  string
	stateDir   string
	socket     string
	dockerHost string
	adminGroup string
	logLevel   string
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
	flags.StringVar(&options.dockerHost, "docker-host", "unix:///var/run/docker.sock", "Docker Engine endpoint")
	flags.StringVar(&options.adminGroup, "admin-group", "tilecast-admin", "host group allowed to use the management socket")
	flags.StringVar(&options.logLevel, "log-level", "info", "debug, info, warn, or error")
	root.AddCommand(runCommand(options), initCommand(options))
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
	return &cobra.Command{
		Use:   "run",
		Short: "Run the Supervisor service",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return run(cmd.Context(), options)
		},
	}
}

func run(parent context.Context, options *globalOptions) error {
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
	if err := service.InterruptUnfinished(); err != nil {
		return err
	}

	listener, activated, err := host.Listener(options.socket, options.adminGroup)
	if err != nil {
		return err
	}
	authorizer := api.Authorizer{Group: options.adminGroup}
	server := api.NewServer(service, authorizer, logger)
	serveErr := make(chan error, 1)
	go func() { serveErr <- server.Serve(ctx, listener) }()

	go host.Watchdog(ctx, logger, store.Ping)
	host.Ready("Accepting management requests")
	logger.Info("Supervisor started", "version", supervisor.Version, "socket", options.socket, "socketActivated", activated)
	recoveryDone := make(chan struct{})
	go func() {
		defer close(recoveryDone)
		service.Recover(ctx)
	}()

	var apiErr error
	serving := true
	select {
	case <-ctx.Done():
	case apiErr = <-serveErr:
		serving = false
		if apiErr != nil {
			logger.Error("management API stopped", "error", apiErr)
		}
	}
	stop()
	host.Stopping()
	logger.Info("Supervisor stopping")
	// Stop request handling and background reconciliation before waiting for
	// jobs, so neither can add a worker after the wait begins.
	if serving {
		apiErr = <-serveErr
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
