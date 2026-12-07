package deployment

import (
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/docker/compose/v5/pkg/api"
)

// ManagedLabel marks every resource that the Supervisor owns.
const ManagedLabel = "org.tilecast.managed"

// Policy is the trusted input that limits what a project may run. It comes
// from the Supervisor build and, from Phase 2, from the verified release
// inventory. It never comes from the management API.
type Policy struct {
	// Repositories maps each service to the only repository it may run. The
	// release inventory approves digests within the repository.
	Repositories map[string]string
	// ServerSocketDir is the host directory of the restricted Server
	// socket. It is mounted read-only into the Server. Empty disables the
	// mount.
	ServerSocketDir string
	// ProxyAdminDir is the host directory of the admin socket of the
	// managed proxy. It is mounted only into the proxy. Together with the
	// Server socket directory, these are the only host paths a managed
	// container may mount.
	ProxyAdminDir string
	// ProxyHostPorts are the host ports of the managed proxy, HTTP then
	// HTTPS. Zero means 80 and 443. Only integration tests change them; the
	// management API cannot.
	ProxyHostPorts [2]int
}

// ProxyPorts returns the host ports the managed proxy publishes.
func (p Policy) ProxyPorts() (httpPort, httpsPort int) {
	httpPort, httpsPort = p.ProxyHostPorts[0], p.ProxyHostPorts[1]
	if httpPort == 0 {
		httpPort = ProxyHTTPPort
	}
	if httpsPort == 0 {
		httpsPort = ProxyHTTPSPort
	}
	return httpPort, httpsPort
}

// DefaultServerSocketDir holds only the Server socket. The management
// socket of tilecast-admin is in its parent and is never mounted.
const DefaultServerSocketDir = "/run/tilecast/server"

// DefaultPolicy is the production policy.
func DefaultPolicy() Policy {
	return Policy{
		Repositories: map[string]string{
			ServiceServer:   "ghcr.io/gbyo/tilecast-server",
			ServicePostgres: "docker.io/library/postgres",
			ServiceProxy:    "docker.io/library/caddy",
			ServiceTunnel:   "docker.io/cloudflare/cloudflared",
		},
		ServerSocketDir: DefaultServerSocketDir,
		ProxyAdminDir:   DefaultProxyAdminDir,
	}
}

// CheckServerSocketDir refuses a Server socket directory that would expose
// more than the Server socket: a relative or unclean path, a system
// directory, or a directory that contains the management socket.
func CheckServerSocketDir(dir, adminSocket string) error {
	if dir == "" {
		return nil
	}
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return fmt.Errorf("%w: server socket directory %q must be a clean absolute path", ErrInvalid, dir)
	}
	if strings.Count(dir, "/") < 3 {
		return fmt.Errorf("%w: server socket directory %q must be a dedicated directory such as %s", ErrInvalid, dir, DefaultServerSocketDir)
	}
	admin := filepath.Clean(adminSocket)
	if admin == dir || strings.HasPrefix(admin, dir+"/") {
		return fmt.Errorf("%w: server socket directory %q contains the management socket", ErrInvalid, dir)
	}
	return nil
}

// ValidateDesired checks the typed state and the approved image repositories
// before a generation can be committed. Render checks the loaded model too.
func (p Policy) ValidateDesired(desired DesiredState) error {
	if err := desired.Validate(); err != nil {
		return err
	}
	for _, target := range []struct{ name, image string }{
		{ServiceServer, desired.Images.Server},
		{ServicePostgres, desired.Images.Postgres},
	} {
		if err := checkImageRepository(target.name, target.image, p.Repositories[target.name]); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	return nil
}

func checkImageRepository(name, image, repository string) error {
	if repository == "" || Repository(image) != repository {
		return fmt.Errorf("%s image repository %q is not approved", name, Repository(image))
	}
	return nil
}

// serviceVolumes maps each service to the only named volume and target it
// may mount.
var serviceVolumes = map[string]map[string]string{
	ServiceServer:   {"tilecast_data": "/data"},
	ServicePostgres: {"postgres_data": "/var/lib/postgresql/data"},
	ServiceProxy:    {"caddy_data": "/data", "caddy_config": "/config"},
	ServiceTunnel:   {},
}

// serviceCommands are the only commands a service may run. The core
// services use their image entry point and command.
var serviceCommands = map[string][]string{
	ServiceProxy:  {"caddy", "run", "--resume"},
	ServiceTunnel: {"tunnel", "--no-autoupdate", "--metrics", "127.0.0.1:20241", "run", "--token-file", "/run/secrets/tunnel_token"},
}

// serviceSecrets lists the secrets of each service. The Server also has
// smtp_password when a mail password is configured.
var serviceSecrets = map[string][]string{
	ServiceServer:   {"database_url", "presentation_network_key", "setup_code", "supervisor_token"},
	ServicePostgres: {"postgres_password"},
	ServiceProxy:    {},
	ServiceTunnel:   {"tunnel_token"},
}

func expectedSecrets(service string, desired DesiredState) []string {
	names := slices.Clone(serviceSecrets[service])
	if service == ServiceServer && desired.Email != nil && desired.Email.PasswordSet {
		names = append(names, "smtp_password")
	}
	slices.Sort(names)
	return names
}

var serverEnvironment = []string{
	"TILECAST_ENV", "TILECAST_HTTP_ADDR", "TILECAST_DATABASE_URL_FILE",
	"TILECAST_PRESENTATION_NETWORK_KEY_FILE", "TILECAST_SETUP_CODE_FILE", "TILECAST_PUBLIC_URL",
	"TILECAST_COOKIE_SECURE", "TILECAST_MDNS_ENABLED", "TILECAST_MEDIA_ROOT",
	"TILECAST_UPDATE_ROOT", "TILECAST_BACKUP_ROOT",
	"TILECAST_SUPERVISOR_SOCKET", "TILECAST_SUPERVISOR_TOKEN_FILE",
	"TILECAST_SMTP_HOST", "TILECAST_SMTP_PORT", "TILECAST_SMTP_USERNAME", "TILECAST_SMTP_TLS",
	"TILECAST_SMTP_ALLOW_INSECURE", "TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", "TILECAST_SMTP_PASSWORD_FILE",
	"TILECAST_LOCAL_PLAYER_URL", "TILECAST_MAINTENANCE_MODE", "TILECAST_TRUSTED_PROXY_SERVICE",
}

// ServerManagedVariables are the Server settings that a Managed
// installation provides. The Server reports them as owned by the
// installation, so Studio never offers to change them elsewhere.
func ServerManagedVariables() []string { return slices.Clone(serverEnvironment) }

// ServerOwnedVariables also includes values carried from an earlier
// Container installation. They are controlled by the desired generation.
func ServerOwnedVariables() []string {
	names := ServerManagedVariables()
	for _, setting := range ServerSettings() {
		names = append(names, setting.Name)
	}
	return names
}

// ServerEditableVariables are the managed Server settings that an Owner
// may change in Studio, through the email and tuning operations.
func ServerEditableVariables() []string {
	return append([]string{
		"TILECAST_SMTP_HOST", "TILECAST_SMTP_PORT", "TILECAST_SMTP_USERNAME", "TILECAST_SMTP_TLS",
		"TILECAST_SMTP_ALLOW_INSECURE", "TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", "TILECAST_SMTP_PASSWORD",
	}, TuningVariables()...)
}

var serviceEnvironment = map[string][]string{
	ServicePostgres: {"POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD_FILE"},
	ServiceServer:   serverEnvironment,
	ServiceProxy:    {"CADDY_ADMIN"},
	ServiceTunnel:   {},
}

// CheckProject refuses any project that contains something the Supervisor
// did not intend. The check runs on the loaded model, after interpolation,
// so a value that changes the meaning of the template cannot pass.
func CheckProject(project *types.Project, desired DesiredState, policy Policy) error {
	return checkProject(project, desired, policy, true)
}

func checkProject(project *types.Project, desired DesiredState, policy Policy, requireSecretValues bool) error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }

	if project.Name != desired.ProjectName {
		add("project name %q does not match %q", project.Name, desired.ProjectName)
	}
	if names := slices.Sorted(maps.Keys(project.Services)); !slices.Equal(names, slices.Sorted(slices.Values(desired.ProjectServices()))) {
		add("services %v are not the managed set", names)
	}
	if len(project.DisabledServices) > 0 {
		add("disabled services are not allowed")
	}
	if names := slices.Sorted(maps.Keys(project.Volumes)); !slices.Equal(names, projectVolumes(desired)) {
		add("volumes %v are not the managed set", names)
	}
	for name, volume := range project.Volumes {
		if volume.External || volume.Driver != "" || len(volume.DriverOpts) > 0 {
			add("volume %s must be a local named volume", name)
		}
	}
	if names := slices.Sorted(maps.Keys(project.Networks)); !slices.Equal(names, projectNetworks(desired)) {
		add("networks %v are not the managed set", names)
	}
	for name, network := range project.Networks {
		if network.External || (network.Driver != "" && network.Driver != "bridge") || len(network.DriverOpts) > 0 {
			add("network %s must be a project bridge network", name)
		}
	}
	for _, name := range []string{"backend", "proxy", "tunnel"} {
		if network, ok := project.Networks[name]; ok && !network.Internal {
			add("network %s must be internal", name)
		}
	}
	if len(project.Configs) > 0 {
		add("configs are not allowed")
	}
	var wantSecrets []string
	for _, service := range desired.ProjectServices() {
		wantSecrets = append(wantSecrets, expectedSecrets(service, desired)...)
	}
	slices.Sort(wantSecrets)
	if names := slices.Sorted(maps.Keys(project.Secrets)); !slices.Equal(names, wantSecrets) {
		add("secrets %v are not the managed set", names)
	}
	for name, secret := range project.Secrets {
		variable := secretVariables[name]
		if secret.File != "" || secret.Content != "" || secret.Environment != variable || bool(secret.External) || secret.Driver != "" || secret.TemplateDriver != "" {
			add("secret %s must come from its in-memory variable only", name)
		}
		if requireSecretValues && variable != "" && project.Environment[variable] == "" {
			add("secret %s has no value", name)
		}
	}
	for variable := range project.Environment {
		if !slices.Contains(slices.Collect(maps.Values(secretVariables)), variable) {
			add("project environment variable %s is not allowed", variable)
		}
	}

	expectedImages := map[string]string{
		ServiceServer: desired.Images.Server, ServicePostgres: desired.Images.Postgres,
		ServiceProxy: desired.Images.Proxy, ServiceTunnel: desired.Images.Tunnel,
	}
	for name, service := range project.Services {
		checkService(name, service, expectedImages[name], policy.Repositories[name], desired, policy, add)
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: managed project refused: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	return nil
}

func checkService(name string, service types.ServiceConfig, image, repository string, desired DesiredState, policy Policy, add func(string, ...any)) {
	if service.Image != image {
		add("%s image %q is not the desired image", name, service.Image)
	}
	if err := checkImageRepository(name, service.Image, repository); err != nil {
		add("%v", err)
	}
	if service.Build != nil {
		add("%s must not build an image", name)
	}
	if service.PullPolicy != "missing" {
		add("%s pull policy must be missing", name)
	}
	if service.Privileged || len(service.CapAdd) > 0 || len(service.Devices) > 0 || len(service.DeviceCgroupRules) > 0 {
		add("%s must not request privileges or devices", name)
	}
	if service.NetworkMode != "" || service.Pid != "" || service.Ipc != "" || service.UserNSMode != "" || service.Uts != "" || service.Cgroup != "" || service.CgroupParent != "" {
		add("%s must not share a host or container namespace", name)
	}
	if len(service.VolumesFrom) > 0 || len(service.Sysctls) > 0 || len(service.ExtraHosts) > 0 || len(service.DNS) > 0 || len(service.Tmpfs) > 0 {
		add("%s uses a field the managed project does not allow", name)
	}
	if len(service.Profiles) > 0 || len(service.Configs) > 0 || service.Entrypoint != nil || service.User != "" {
		add("%s must use the image entry point, user, and the default profile", name)
	}
	if want, ok := serviceCommands[name]; ok {
		if !slices.Equal([]string(service.Command), want) {
			add("%s command is not the managed command", name)
		}
	} else if service.Command != nil {
		add("%s must use the image command", name)
	}
	if name != ServicePostgres && !slices.Equal(service.CapDrop, []string{"ALL"}) {
		add("%s must drop every capability", name)
	}
	if !slices.Equal(service.SecurityOpt, []string{"no-new-privileges:true"}) {
		add("%s security options %v are not the managed set", name, service.SecurityOpt)
	}
	if service.Labels[ManagedLabel] != "true" {
		add("%s is missing the managed label", name)
	}
	if service.CustomLabels[api.ProjectLabel] != desired.ProjectName || service.CustomLabels[api.ServiceLabel] != name {
		add("%s is missing its Compose project labels", name)
	}
	if service.PullPolicy != types.PullPolicyMissing {
		add("%s pull policy must be missing", name)
	}
	if service.Restart != types.RestartPolicyUnlessStopped {
		add("%s restart policy must be unless-stopped", name)
	}

	allowedVolumes := serviceVolumes[name]
	wantMounts := len(allowedVolumes)
	socketMount := name == ServiceServer && policy.ServerSocketDir != ""
	adminMount := name == ServiceProxy
	if socketMount || adminMount {
		wantMounts++
	}
	if len(service.Volumes) != wantMounts {
		add("%s mounts %d volumes, want %d", name, len(service.Volumes), wantMounts)
	}
	for _, volume := range service.Volumes {
		if volume.Type == types.VolumeTypeBind && socketMount && isServerSocketMount(volume, policy) {
			continue
		}
		if volume.Type == types.VolumeTypeBind && adminMount && isProxyAdminMount(volume, policy) {
			continue
		}
		if volume.Type != types.VolumeTypeVolume || allowedVolumes[volume.Source] != volume.Target {
			add("%s mount %s:%s is not allowed", name, volume.Source, volume.Target)
		}
	}

	secretNames := make([]string, 0, len(service.Secrets))
	for _, secret := range service.Secrets {
		secretNames = append(secretNames, secret.Source)
		if secret.Target != secret.Source || secret.Mode == nil || *secret.Mode != 0o400 {
			add("%s secret %s must be mounted read-only for its owner under its own name", name, secret.Source)
		}
	}
	slices.Sort(secretNames)
	if !slices.Equal(secretNames, expectedSecrets(name, desired)) {
		add("%s secrets %v are not allowed", name, secretNames)
	}

	networkNames := slices.Sorted(maps.Keys(service.Networks))
	if !slices.Equal(networkNames, serviceNetworksFor(name, desired)) {
		add("%s networks %v are not allowed", name, networkNames)
	}
	for network, config := range service.Networks {
		if config != nil && (len(config.Aliases) > 0 || config.Ipv4Address != "" || config.Ipv6Address != "" || len(config.LinkLocalIPs) > 0 || config.MacAddress != "" || len(config.DriverOpts) > 0) {
			add("%s network %s must use the default attachment", name, network)
		}
	}

	allowedEnvironment := serviceEnvironment[name]
	for key, value := range service.Environment {
		if name == ServiceServer {
			if want, carried := desired.Settings[key]; carried {
				if value == nil || *value != want {
					add("server setting %s is not the desired value", key)
				}
				continue
			}
		}
		if !slices.Contains(allowedEnvironment, key) {
			add("%s environment variable %s is not allowed", name, key)
		}
		// Compose fills a variable without a value from the project
		// environment, which holds the secrets.
		if value == nil {
			add("%s environment variable %s has no explicit value", name, key)
		}
	}
	if name == ServiceServer {
		for key := range desired.Settings {
			if _, ok := service.Environment[key]; !ok {
				add("server is missing setting %s", key)
			}
		}
	}

	if name == ServiceProxy {
		if value := service.Environment["CADDY_ADMIN"]; value == nil || *value != "unix/"+ProxyAdminSocket {
			add("proxy admin endpoint must be its socket")
		}
		checkProxyPorts(service, desired, policy, add)
		return
	}
	if name != ServiceServer {
		if len(service.Ports) > 0 || len(service.Expose) > 0 {
			add("%s must not publish ports", name)
		}
		return
	}
	if value, ok := service.Environment["TILECAST_MAINTENANCE_MODE"]; ok && (value == nil || *value != desired.Maintenance) {
		add("server maintenance fence is not the desired one")
	} else if !ok && desired.Maintenance != "" {
		add("server is missing its maintenance fence")
	}
	wantProxy := trustedProxyService(desired)
	if value, ok := service.Environment["TILECAST_TRUSTED_PROXY_SERVICE"]; ok {
		if value == nil || *value != wantProxy || wantProxy == "" {
			add("server trusted proxy service does not match its network mode")
		}
	} else if wantProxy != "" {
		add("server is missing its trusted proxy service")
	}
	if value := service.Environment["TILECAST_LOCAL_PLAYER_URL"]; value != nil {
		if desired.Network == nil || *value != desired.Network.LocalPlayerOrigin() {
			add("server local Player address is not the one of the network settings")
		}
	}
	if len(service.Ports) != len(desired.Bindings) {
		add("server publishes %d ports, want %d", len(service.Ports), len(desired.Bindings))
		return
	}
	for i, port := range service.Ports {
		binding := desired.Bindings[i]
		if port.HostIP != binding.Address || port.Published != strconv.Itoa(binding.Port) || port.Target != ServerPort || port.Protocol != "tcp" {
			add("server port %d does not match binding %s:%d", i, binding.Address, binding.Port)
		}
	}
}

func checkProxyPorts(service types.ServiceConfig, desired DesiredState, policy Policy, add func(string, ...any)) {
	if len(service.Expose) > 0 || desired.Network == nil {
		add("proxy publishes unexpected ports")
		return
	}
	var want []string
	httpPort, httpsPort := policy.ProxyPorts()
	for _, address := range desired.Network.Remote.ProxyAddresses {
		want = append(want, fmt.Sprintf("%s|%d|%d|tcp", address, httpPort, ProxyHTTPPort), fmt.Sprintf("%s|%d|%d|tcp", address, httpsPort, ProxyHTTPSPort))
	}
	var got []string
	for _, port := range service.Ports {
		got = append(got, fmt.Sprintf("%s|%s|%d|%s", port.HostIP, port.Published, port.Target, port.Protocol))
	}
	if !slices.Equal(got, want) {
		add("proxy ports %v are not the managed proxy addresses", got)
	}
}

// isProxyAdminMount accepts exactly the read-write mount of the proxy
// admin directory into the proxy.
func isProxyAdminMount(volume types.ServiceVolumeConfig, policy Policy) bool {
	if policy.ProxyAdminDir == "" || volume.Source != policy.ProxyAdminDir || volume.Target != ProxyAdminTarget || volume.ReadOnly {
		return false
	}
	if volume.Consistency != "" || volume.Volume != nil || volume.Tmpfs != nil || volume.Image != nil {
		return false
	}
	if volume.Bind != nil && (volume.Bind.Propagation != "" || volume.Bind.SELinux != "" || volume.Bind.Recursive != "") {
		return false
	}
	return true
}

// isServerSocketMount accepts exactly the read-only mount of the Server
// socket directory: no other source or target, no propagation, and no
// SELinux relabel, which would change the labels of the host directory.
func isServerSocketMount(volume types.ServiceVolumeConfig, policy Policy) bool {
	if volume.Source != policy.ServerSocketDir || volume.Target != ServerSocketTarget || !volume.ReadOnly {
		return false
	}
	if volume.Consistency != "" || volume.Volume != nil || volume.Tmpfs != nil || volume.Image != nil {
		return false
	}
	if volume.Bind != nil && (volume.Bind.Propagation != "" || volume.Bind.SELinux != "" || volume.Bind.Recursive != "") {
		return false
	}
	return true
}
