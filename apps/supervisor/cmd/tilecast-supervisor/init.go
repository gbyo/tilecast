package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

type initOptions struct {
	project   string
	channel   string
	version   string
	platform  string
	publicURL string
	bindings  []string

	// Development installs only. They name images directly instead of
	// resolving a signed release, and the installation reports itself as
	// unverified.
	allowUnverified bool
	serverImage     string
	postgresImage   string
	proxyImage      string
	tunnelImage     string

	// A release repository other than the one compiled in, for testing a
	// release before it is published. The root is the trust anchor.
	trustRoot        string
	trustMetadataURL string
	trustTargetsURL  string
}

func initCommand(global *globalOptions) *cobra.Command {
	options := &initOptions{}
	command := &cobra.Command{
		Use:   "init",
		Short: "Provision the managed deployment on this host",
		Long: `init records the installation, creates the protected deployment secrets,
issues the first setup code, and stores the first desired deployment.

It resolves the release from the signed Tilecast Managed release metadata
(The Update Framework), and it verifies the Sigstore attestation of the
Server image. It installs a release because the signed metadata lists it,
never because a registry tag moved.

init is idempotent. It never replaces an existing secret or deployment.
The installer calls it.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return initialize(cmd, global, options)
		},
	}
	flags := command.Flags()
	flags.StringVar(&options.project, "project", "tilecast", "Compose project name")
	flags.StringVar(&options.channel, "channel", deployment.ChannelStable, "release channel: stable or beta")
	flags.StringVar(&options.version, "version", "", "install this release instead of the newest release of the channel")
	flags.StringVar(&options.platform, "platform", "", "image platform, linux/amd64 or linux/arm64 (default: the Docker Engine platform)")
	flags.StringVar(&options.publicURL, "public-url", "", "address that browsers and Players use (default: first non-loopback binding, or first loopback binding)")
	flags.StringSliceVar(&options.bindings, "bind", []string{"127.0.0.1:8080"}, "host address and port for the Server; one local address plus IPv4 loopback recovery")
	flags.BoolVar(&options.allowUnverified, "allow-unverified-images", false, "development only: use --server-image and --postgres-image without release verification")
	flags.StringVar(&options.serverImage, "server-image", "", "development only: Server image pinned to a digest")
	flags.StringVar(&options.postgresImage, "postgres-image", "", "development only: PostgreSQL image pinned to a digest")
	flags.StringVar(&options.proxyImage, "proxy-image", "", "development only: Caddy image pinned to a digest")
	flags.StringVar(&options.tunnelImage, "tunnel-image", "", "development only: cloudflared image pinned to a digest")
	flags.StringVar(&options.trustRoot, "trust-root", "", "TUF root.json of a release repository other than the built-in one")
	flags.StringVar(&options.trustMetadataURL, "trust-metadata-url", "", "TUF metadata URL that goes with --trust-root")
	flags.StringVar(&options.trustTargetsURL, "trust-targets-url", "", "TUF targets URL that goes with --trust-root")
	for _, name := range []string{"allow-unverified-images", "server-image", "postgres-image", "proxy-image", "tunnel-image", "trust-root", "trust-metadata-url", "trust-targets-url"} {
		_ = flags.MarkHidden(name)
	}
	return command
}

func initialize(cmd *cobra.Command, global *globalOptions, options *initOptions) (retErr error) {
	out := cmd.OutOrStdout()
	bindings, err := parseBindings(options.bindings)
	if err != nil {
		return err
	}
	publicURL := defaultPublicURL(options.publicURL, bindings)

	for _, dir := range []string{global.configDir, global.stateDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	statePath := filepath.Join(global.stateDir, "supervisor.db")
	_, statErr := os.Stat(statePath)
	created := errors.Is(statErr, fs.ErrNotExist)
	store, err := state.Open(statePath)
	if err != nil {
		return fmt.Errorf("%w (stop tilecast-supervisor.service before running init)", err)
	}
	defer func() {
		// A first init that stops before it records anything, for example
		// because the release does not verify, leaves no state file. The
		// installer then does not take the host for an existing
		// installation on the next run.
		abandoned := false
		if created && retErr != nil {
			_, desiredErr := store.Desired()
			_, installationErr := store.Installation()
			abandoned = errors.Is(desiredErr, state.ErrNotFound) && errors.Is(installationErr, state.ErrNotInitialized)
		}
		store.Close()
		if abandoned {
			_ = os.Remove(statePath)
		}
	}()
	secretStore, err := secrets.Create(global.secretsDir())
	if err != nil {
		return err
	}
	defer secretStore.Close()

	for _, record := range []string{state.RecordAdoptionTransaction, state.RecordDetachTransaction, state.RecordRecoveryTransaction} {
		if _, err := store.RawRecord(record); err == nil || !errors.Is(err, state.ErrNotFound) {
			return fmt.Errorf("an unfinished %s needs recovery first; start tilecast-supervisor.service and run tilecast-admin status", strings.TrimSuffix(record, "-transaction"))
		}
	}
	if installation, err := store.Installation(); err == nil && installation.Method == state.MethodDetached {
		return errors.New("this installation was returned to Tilecast Container; the Supervisor does not initialize it again")
	}
	if generation, err := store.Desired(); err == nil {
		fmt.Fprintf(out, "Tilecast Managed is already initialized (deployment generation %d). The deployment was not changed.\n", generation.Number)
		return ensureSetupCode(out, secretStore)
	} else if !errors.Is(err, state.ErrNotFound) {
		return err
	}

	platform := options.platform
	if platform == "" {
		if platform, err = enginePlatform(cmd.Context(), global); err != nil {
			return err
		}
	}
	desired := deployment.DesiredState{
		SchemaVersion: deployment.SchemaVersion,
		ProjectName:   options.project,
		Channel:       options.channel,
		Platform:      platform,
		PublicURL:     publicURL,
		Bindings:      bindings,
	}
	if options.allowUnverified {
		if options.serverImage == "" || options.postgresImage == "" || options.version == "" {
			return errors.New("--allow-unverified-images needs --server-image, --postgres-image, and --version")
		}
		desired.ServerVersion = options.version
		desired.Images = deployment.Images{Server: options.serverImage, Postgres: options.postgresImage, Proxy: options.proxyImage, Tunnel: options.tunnelImage}
		if err := checkApprovedRepositories(desired.Images); err != nil {
			return err
		}
		fmt.Fprintln(cmd.ErrOrStderr(), "warning: these images are not verified against the signed release metadata. Use this only for development.")
	} else {
		if options.serverImage != "" || options.postgresImage != "" || options.proxyImage != "" || options.tunnelImage != "" {
			return errors.New("--server-image, --postgres-image, --proxy-image, and --tunnel-image need --allow-unverified-images; a normal installation resolves its images from the signed release metadata")
		}
		inventory, provenance, err := resolveRelease(cmd.Context(), global, options, platform)
		if err != nil {
			return err
		}
		desired.ServerVersion = inventory.Version
		desired.Images = deployment.Images{Server: inventory.Server.Image, Postgres: inventory.Services.Postgres.Image}
		if proxy := inventory.Services.Proxy; proxy != nil && slices.Contains(proxy.Platforms, platform) {
			desired.Images.Proxy = proxy.Image
		}
		if tunnel := inventory.Services.Tunnel; tunnel != nil && slices.Contains(tunnel.Platforms, platform) {
			desired.Images.Tunnel = tunnel.Image
		}
		desired.Release = deployment.ReleaseRecord{
			Verified:     true,
			Commit:       inventory.Commit,
			ServerSigner: provenance.Signer,
			VerifiedAt:   time.Now().UTC().Truncate(time.Second),
		}
		fmt.Fprintf(out, "Verified Tilecast %s (%s) from the signed release metadata.\n", inventory.Version, inventory.Channel)
		fmt.Fprintf(out, "Verified the Server image attestation from %s.\n", provenance.Signer)
	}
	desired, err = initialNetwork(desired)
	if err != nil {
		return err
	}
	if err := deployment.DefaultPolicy().ValidateDesired(desired); err != nil {
		return err
	}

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
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey, secrets.ServerCredential} {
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
	return ensureSetupCode(out, secretStore)
}

// ensureSetupCode creates the first setup code when none exists and prints
// it. The plaintext exists only in this output. An existing code is kept:
// a rerun of the installer must not invalidate a code the administrator
// already has.
func ensureSetupCode(out io.Writer, store *secrets.Store) error {
	if store.Exists(secrets.SetupCode) {
		fmt.Fprintln(out, "A setup code was issued earlier. To issue a new one, run: tilecast-admin setup-code")
		return nil
	}
	code, document, err := setupcode.Issue(time.Now())
	if err != nil {
		return err
	}
	if err := store.Put(secrets.SetupCode, document); err != nil {
		if errors.Is(err, os.ErrExist) {
			fmt.Fprintln(out, "A setup code was issued earlier. To issue a new one, run: tilecast-admin setup-code")
			return nil
		}
		return err
	}
	parsed, err := setupcode.Parse(document)
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "Setup code: %s\n", code)
	fmt.Fprintf(out, "The setup code expires at %s. Tilecast does not store it.\n", parsed.ExpiresAt.Local().Format("2006-01-02 15:04 MST"))
	return nil
}

// enginePlatform maps the Docker Engine architecture to an image platform.
func enginePlatform(ctx context.Context, global *globalOptions) (string, error) {
	engine, err := global.openEngine()
	if err != nil {
		return "", err
	}
	defer engine.Close()
	info, err := engine.Info(ctx)
	if err != nil {
		return "", err
	}
	switch info.Architecture {
	case "x86_64", "amd64":
		return "linux/amd64", nil
	case "aarch64", "arm64":
		return "linux/arm64", nil
	default:
		return "", fmt.Errorf("the Docker Engine architecture %q is not supported", info.Architecture)
	}
}

// resolveRelease returns the inventory that the signed metadata names and
// the verified provenance of its Server image.
func resolveRelease(ctx context.Context, global *globalOptions, options *initOptions, platform string) (release.Inventory, release.Provenance, error) {
	repository, err := trustRepository(options)
	if err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	releaseDir := filepath.Join(global.stateDir, "release")
	if err := os.MkdirAll(releaseDir, 0o700); err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	client, err := release.NewClient(repository, filepath.Join(releaseDir, "tuf"), release.WithUserAgent("tilecast-supervisor/"+supervisor.Version))
	if err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	session, err := client.Refresh(ctx)
	if err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	inventory, err := session.Resolve(options.channel, options.version)
	if err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	if schema := inventory.Compatibility.DeploymentSchema; schema < deployment.MinSchemaVersion || schema > deployment.SchemaVersion {
		return release.Inventory{}, release.Provenance{}, fmt.Errorf("Tilecast %s needs deployment schema %d; this Supervisor provides %d. Install the Supervisor of that release", inventory.Version, inventory.Compatibility.DeploymentSchema, deployment.SchemaVersion)
	}
	if inventory.Compatibility.SupervisorProtocol > state.ProtocolVersion {
		return release.Inventory{}, release.Provenance{}, fmt.Errorf("Tilecast %s needs management protocol %d; this Supervisor provides %d. Install the Supervisor of that release", inventory.Version, inventory.Compatibility.SupervisorProtocol, state.ProtocolVersion)
	}
	if !inventory.Supports(platform) {
		return release.Inventory{}, release.Provenance{}, fmt.Errorf("Tilecast %s is not available for %s", inventory.Version, platform)
	}
	verifier := release.NewImageVerifier(release.ServerImagePolicy(), release.OCIBundles{}, release.SigstorePublicGood(filepath.Join(releaseDir, "sigstore")))
	provenance, err := verifier.VerifyForCommit(ctx, inventory.Server.Image, inventory.ServerCommit)
	if err != nil {
		return release.Inventory{}, release.Provenance{}, err
	}
	return inventory, provenance, nil
}

func trustRepository(options *initOptions) (release.Repository, error) {
	if options.trustRoot == "" && options.trustMetadataURL == "" && options.trustTargetsURL == "" {
		return release.EmbeddedRepository()
	}
	if options.trustRoot == "" || options.trustMetadataURL == "" || options.trustTargetsURL == "" {
		return release.Repository{}, errors.New("--trust-root, --trust-metadata-url, and --trust-targets-url go together")
	}
	root, err := os.ReadFile(options.trustRoot)
	if err != nil {
		return release.Repository{}, err
	}
	if !json.Valid(root) {
		return release.Repository{}, fmt.Errorf("%s is not a TUF root.json", options.trustRoot)
	}
	return release.Repository{MetadataURL: options.trustMetadataURL, TargetsURL: options.trustTargetsURL, Root: root}, nil
}

// initialNetwork refuses a conversion that would discard an explicitly
// requested binding. A loopback recovery binding may be added.
func initialNetwork(desired deployment.DesiredState) (deployment.DesiredState, error) {
	next := desired.WithNetwork(deployment.LegacyNetwork(desired))
	for _, binding := range desired.Bindings {
		if !slices.Contains(next.Bindings, binding) {
			return deployment.DesiredState{}, fmt.Errorf("--bind %s cannot be represented by managed network settings; specify one local address and optionally the IPv4 loopback recovery address", netip.AddrPortFrom(netip.MustParseAddr(binding.Address), uint16(binding.Port)))
		}
	}
	// Compare canonical origins so an explicit default port or trailing
	// slash does not make an otherwise lossless conversion fail.
	requested, err := url.Parse(desired.PublicURL)
	if err != nil {
		return deployment.DesiredState{}, err
	}
	canonical, err := url.Parse(next.PublicURL)
	if err != nil {
		return deployment.DesiredState{}, err
	}
	port := func(u *url.URL) string {
		if p := u.Port(); p != "" {
			return p
		}
		if u.Scheme == "https" {
			return "443"
		}
		return "80"
	}
	if requested.Scheme != canonical.Scheme || requested.Hostname() != canonical.Hostname() ||
		port(requested) != port(canonical) || requested.User != nil || requested.RawQuery != "" ||
		requested.Fragment != "" || (requested.Path != "" && requested.Path != "/") {
		return deployment.DesiredState{}, fmt.Errorf("--public-url %q cannot be represented by managed network settings (derived origin %s)", desired.PublicURL, next.PublicURL)
	}
	return next, nil
}

func parseBindings(values []string) ([]deployment.Binding, error) {
	if len(values) == 0 {
		return nil, errors.New("at least one --bind address is required")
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

func defaultPublicURL(explicit string, bindings []deployment.Binding) string {
	if explicit != "" {
		return explicit
	}
	binding := bindings[0]
	for _, candidate := range bindings {
		if !netip.MustParseAddr(candidate.Address).Unmap().IsLoopback() {
			binding = candidate
			break
		}
	}
	return "http://" + netip.AddrPortFrom(netip.MustParseAddr(binding.Address), uint16(binding.Port)).String()
}

// checkApprovedRepositories refuses an unverified image from a repository
// the deployment policy would reject at every later repair.
func checkApprovedRepositories(images deployment.Images) error {
	approved := deployment.DefaultPolicy().Repositories
	for service, image := range map[string]string{
		deployment.ServiceServer: images.Server, deployment.ServicePostgres: images.Postgres,
		deployment.ServiceProxy: images.Proxy, deployment.ServiceTunnel: images.Tunnel,
	} {
		if image == "" {
			continue
		}
		if repository := deployment.Repository(image); repository != approved[service] {
			return fmt.Errorf("the %s image repository %q is not approved; the only approved repository is %q", service, repository, approved[service])
		}
	}
	return nil
}
