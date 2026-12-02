// Command tilecast-supervisor is the host service of Tilecast Managed. It
// owns the managed deployment on one Linux host and serves the local
// management API.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/spf13/cobra"
	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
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

type initOptions struct {
	project       string
	channel       string
	serverVersion string
	serverImage   string
	postgresImage string
	platform      string
	publicURL     string
	bindings      []string
}

func initCommand(global *globalOptions) *cobra.Command {
	options := &initOptions{}
	command := &cobra.Command{
		Use:   "init",
		Short: "Provision the managed deployment on this host",
		Long: `init records the installation, creates the protected deployment secrets,
and stores the first desired deployment. It is idempotent: it never replaces
an existing secret or deployment. The installer and the Debian package call
it. The images must be pinned to digests from the verified release inventory.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return initialize(cmd, global, options)
		},
	}
	flags := command.Flags()
	flags.StringVar(&options.project, "project", "tilecast", "Compose project name")
	flags.StringVar(&options.channel, "channel", deployment.ChannelStable, "release channel: stable or beta")
	flags.StringVar(&options.serverVersion, "server-version", "", "Tilecast release version, for example 0.27.0")
	flags.StringVar(&options.serverImage, "server-image", "", "Server image pinned to a digest")
	flags.StringVar(&options.postgresImage, "postgres-image", "", "PostgreSQL image pinned to a digest")
	flags.StringVar(&options.platform, "platform", "", "image platform, for example linux/amd64 (default: the Engine platform)")
	flags.StringVar(&options.publicURL, "public-url", "", "address that browsers and Players use (default: http://<first binding>)")
	flags.StringSliceVar(&options.bindings, "bind", []string{"127.0.0.1:8080"}, "host address and port for the Server; repeat for more")
	for _, name := range []string{"server-version", "server-image", "postgres-image"} {
		_ = command.MarkFlagRequired(name)
	}
	return command
}

func initialize(cmd *cobra.Command, global *globalOptions, options *initOptions) error {
	out := cmd.OutOrStdout()
	bindings, err := parseBindings(options.bindings)
	if err != nil {
		return err
	}
	publicURL := options.publicURL
	if publicURL == "" {
		publicURL = "http://" + netip.AddrPortFrom(netip.MustParseAddr(bindings[0].Address), uint16(bindings[0].Port)).String()
	}
	desired := deployment.DesiredState{
		SchemaVersion: deployment.SchemaVersion,
		ProjectName:   options.project,
		Channel:       options.channel,
		ServerVersion: options.serverVersion,
		Images:        deployment.Images{Server: options.serverImage, Postgres: options.postgresImage},
		Platform:      options.platform,
		PublicURL:     publicURL,
		Bindings:      bindings,
	}
	if err := deployment.DefaultPolicy().ValidateDesired(desired); err != nil {
		return err
	}

	for _, dir := range []string{global.configDir, global.stateDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	store, err := state.Open(filepath.Join(global.stateDir, "supervisor.db"))
	if err != nil {
		return fmt.Errorf("%w (stop tilecast-supervisor.service before running init)", err)
	}
	defer store.Close()
	if generation, err := store.Desired(); err == nil {
		fmt.Fprintf(out, "Tilecast Managed is already initialized (deployment generation %d). Nothing was changed.\n", generation.Number)
		return nil
	} else if !errors.Is(err, state.ErrNotFound) {
		return err
	}

	secretStore, err := secrets.Create(global.secretsDir())
	if err != nil {
		return err
	}
	defer secretStore.Close()

	if !secretStore.Exists(secrets.PostgresPassword) {
		// A new password cannot open a database that already exists. Refuse
		// instead of creating a deployment that can never start.
		engine, err := global.openEngine()
		if err != nil {
			return err
		}
		volume := options.project + "_postgres_data"
		exists, err := engine.VolumeExists(cmd.Context(), volume)
		engine.Close()
		if err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("the Docker volume %s already holds a Tilecast database, and no matching password is stored. Adopt the existing installation with tilecast-admin adopt, or restore the secret from its recovery copy", volume)
		}
	}
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey} {
		created, err := secretStore.Ensure(name, 32)
		if err != nil {
			return err
		}
		if created {
			fmt.Fprintf(out, "Created protected secret %s.\n", filepath.Join(global.secretsDir(), name))
		}
	}
	installation, _, err := store.Initialize("managed")
	if err != nil {
		return err
	}
	generation, err := store.PutDesired(desired, "initial installation")
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "Initialized Tilecast Managed %s (deployment generation %d).\n", installation.ID, generation.Number)
	fmt.Fprintln(out, "Start the service with: systemctl enable --now tilecast-supervisor.socket tilecast-supervisor.service")
	return nil
}

func parseBindings(values []string) ([]deployment.Binding, error) {
	if len(values) == 0 {
		return nil, errors.New("at least one --bind address and port is required")
	}
	bindings := make([]deployment.Binding, 0, len(values))
	for _, value := range values {
		addressPort, err := netip.ParseAddrPort(strings.TrimSpace(value))
		if err != nil {
			return nil, fmt.Errorf("--bind %q must be ADDRESS:PORT, for example 192.168.1.10:8080 or [::1]:8080", value)
		}
		bindings = append(bindings, deployment.Binding{Address: addressPort.Addr().String(), Port: int(addressPort.Port())})
	}
	return bindings, nil
}
