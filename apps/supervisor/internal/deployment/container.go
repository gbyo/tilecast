package deployment

import (
	_ "embed"
	"fmt"
	"maps"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/compose-spec/compose-go/v2/dotenv"
)

// ContainerCompose is a copy of deploy/docker/compose.yml, the canonical
// Tilecast Container project. A test fails when the two differ. Returning
// an installation to Tilecast Container writes this file and an
// environment file for it; the Supervisor never runs it.
//
//go:embed container-compose.yml
var ContainerCompose []byte

// ContainerServerRepository is the repository that ContainerCompose names.
const ContainerServerRepository = "ghcr.io/gbyo/tilecast-server"

// ContainerPostgresMajor is the PostgreSQL major that ContainerCompose runs.
const ContainerPostgresMajor = "17"

// Acknowledgements a return to Tilecast Container may need.
const (
	// AckContainerHTTPS: Tilecast Container has no managed HTTPS proxy.
	AckContainerHTTPS = "managed-https"
	// AckContainerBinding: Tilecast Container publishes one address.
	AckContainerBinding = "single-binding"
	// AckContainerDiscovery: Supervisor LAN discovery stops.
	AckContainerDiscovery = "discovery"
	// AckContainerTunnelImage: the Container tunnel image is not pinned.
	AckContainerTunnelImage = "tunnel-image"
)

// ContainerSecrets are the credentials a Container installation needs.
type ContainerSecrets struct {
	PostgresPassword       string
	PresentationNetworkKey string
	SMTPPassword           string
	TunnelToken            string
}

// ContainerExport is the result of translating a desired state to Tilecast
// Container. Env holds credentials and must be written only to a
// protected file.
type ContainerExport struct {
	// Variables are the names in Env, without values.
	Variables []string `json:"variables"`
	// Acknowledgements are the changes the operator must accept.
	Acknowledgements []string `json:"acknowledgements"`
	// Notes describe each change in operator terms.
	Notes []string `json:"notes"`
	// Blockers make the export impossible.
	Blockers []string `json:"blockers"`
	// ServerImage is the digest-pinned image the Container runs.
	ServerImage string `json:"serverImage"`
	Env         []byte `json:"-"`
}

// ExportContainer translates a desired state to the environment file of
// ContainerCompose. It is pure: it reads nothing and writes nothing.
func ExportContainer(desired DesiredState, credentials ContainerSecrets) ContainerExport {
	var out ContainerExport
	env := map[string]string{}
	block := func(format string, args ...any) { out.Blockers = append(out.Blockers, fmt.Sprintf(format, args...)) }
	ack := func(name, note string) {
		if !slices.Contains(out.Acknowledgements, name) {
			out.Acknowledgements = append(out.Acknowledgements, name)
		}
		out.Notes = append(out.Notes, note)
	}

	env["COMPOSE_PROJECT_NAME"] = desired.ProjectName
	version, ok := containerVersion(desired.Images.Server, desired.ServerVersion)
	if !ok {
		block("the Server image %q is not a digest-pinned image of %s", desired.Images.Server, ContainerServerRepository)
	}
	env["TILECAST_VERSION"] = version
	out.ServerImage = ContainerServerRepository + ":" + version
	if major := imageMajor(desired.Images.Postgres); major != ContainerPostgresMajor {
		block("Tilecast Container runs PostgreSQL %s and this installation runs PostgreSQL %q", ContainerPostgresMajor, major)
	}
	if credentials.PostgresPassword == "" {
		block("the database password is not available")
	}
	// The canonical Container file interpolates this value directly into
	// URL userinfo. Refuse credentials that would need percent encoding.
	// Never silently change the actual PostgreSQL password.
	if url.UserPassword("tilecast", credentials.PostgresPassword).String() != "tilecast:"+credentials.PostgresPassword {
		block("the database password contains characters that Tilecast Container cannot represent in its database URL")
	}
	env["POSTGRES_PASSWORD"] = credentials.PostgresPassword
	if credentials.PresentationNetworkKey != "" {
		env["TILECAST_PRESENTATION_NETWORK_KEY"] = credentials.PresentationNetworkKey
	}
	env["TILECAST_PUBLIC_URL"] = desired.PublicURL
	env["TILECAST_COOKIE_SECURE"] = strconv.FormatBool(desired.CookieSecure())

	network, _ := desired.EffectiveNetwork()
	binding := containerBinding(network, ack)
	if binding.Address != "" && binding.Address != "0.0.0.0" {
		env["TILECAST_BIND_ADDRESS"] = binding.Address
	}
	env["TILECAST_PORT"] = strconv.Itoa(binding.Port)
	switch network.Remote.Mode {
	case RemoteManagedHTTPS:
		ack(AckContainerHTTPS, fmt.Sprintf("Tilecast Container has no managed HTTPS proxy. Put your own proxy for %s in front of %s:%d; the certificates stay in the caddy_data volume", network.Remote.Hostname, binding.Address, binding.Port))
	case RemoteCloudflareTunnel:
		if credentials.TunnelToken == "" {
			block("the Cloudflare Tunnel token is not available")
		}
		env["COMPOSE_PROFILES"] = "tunnel"
		env["CLOUDFLARE_TUNNEL_TOKEN"] = credentials.TunnelToken
		env["TILECAST_TRUSTED_PROXY_SERVICE"] = "cloudflared"
		ack(AckContainerTunnelImage, "Tilecast Container runs the cloudflared image by its latest tag, not the digest the Supervisor verified")
	}
	if network.Discovery.Enabled {
		ack(AckContainerDiscovery, "LAN discovery stops: Players must be given the Server address")
	}
	env["TILECAST_MDNS_ENABLED"] = "false"

	if email := desired.Email; email != nil {
		env["TILECAST_SMTP_HOST"] = email.Host
		env["TILECAST_SMTP_PORT"] = strconv.Itoa(email.Port)
		env["TILECAST_SMTP_TLS"] = email.TLS
		env["TILECAST_SMTP_ALLOW_INSECURE"] = strconv.FormatBool(email.AllowInsecure)
		env["TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH"] = strconv.FormatBool(email.AllowPlaintextAuth)
		if email.Username != "" {
			env["TILECAST_SMTP_USERNAME"] = email.Username
		}
		if email.PasswordSet {
			if credentials.SMTPPassword == "" {
				block("the mail password is not available")
			}
			env["TILECAST_SMTP_PASSWORD"] = credentials.SMTPPassword
		}
	}
	maps.Copy(env, desired.Settings)

	var builder strings.Builder
	builder.WriteString("# Tilecast Container settings written by tilecast-admin detach.\n# This file holds credentials. Keep it readable only by root.\n")
	for _, name := range slices.Sorted(maps.Keys(env)) {
		value := env[name]
		if strings.ContainsAny(value, "\x00\r\n") {
			block("the value of %s cannot be written to an environment file", name)
			continue
		}
		out.Variables = append(out.Variables, name)
		// Compose reads single-quoted values literally.
		if strings.Contains(value, "'") {
			block("the value of %s cannot be quoted", name)
			continue
		}
		fmt.Fprintf(&builder, "%s='%s'\n", name, value)
	}
	if len(out.Blockers) == 0 {
		// The file is read by Compose's own parser. Read it back with that
		// parser so no value can change meaning or set another variable.
		parsed, err := dotenv.ParseWithLookup(strings.NewReader(builder.String()), func(string) (string, bool) { return "", false })
		switch {
		case err != nil:
			block("the environment file could not be read back")
		case !maps.Equal(parsed, env):
			for _, name := range slices.Sorted(maps.Keys(env)) {
				if parsed[name] != env[name] {
					block("the value of %s cannot be written to an environment file", name)
				}
			}
		default:
			out.Env = []byte(builder.String())
		}
	}
	if out.Acknowledgements == nil {
		out.Acknowledgements = []string{}
	}
	if out.Notes == nil {
		out.Notes = []string{}
	}
	return out
}

// containerBinding picks the one address Tilecast Container publishes.
func containerBinding(network Network, ack func(string, string)) Binding {
	recovery := Binding{Address: "127.0.0.1", Port: network.RecoveryPort}
	if recovery.Port == 0 {
		recovery.Port = DefaultRecoveryPort
	}
	chosen := recovery
	if network.Local.Enabled {
		chosen = Binding{Address: network.Local.Address, Port: network.Local.Port}
	}
	if network.Remote.Mode == RemoteExternalProxy {
		upstream := network.ExternalUpstream()
		if !network.Local.Enabled {
			chosen = upstream
		} else if upstream != chosen {
			ack(AckContainerBinding, fmt.Sprintf("Tilecast Container publishes one address. Your proxy must forward to %s:%d instead of %s:%d", chosen.Address, chosen.Port, upstream.Address, upstream.Port))
		}
	}
	if network.Local.Enabled {
		if address, err := netip.ParseAddr(chosen.Address); err == nil && !address.IsLoopback() {
			ack(AckContainerBinding, fmt.Sprintf("The loopback recovery address 127.0.0.1:%d is no longer published", recovery.Port))
		}
	}
	return chosen
}

// containerVersion returns the TILECAST_VERSION value that makes
// ContainerCompose name image: a tag and digest.
func containerVersion(image, version string) (string, bool) {
	rest, ok := strings.CutPrefix(image, ContainerServerRepository)
	if !ok || !strings.Contains(rest, "@sha256:") {
		return "", false
	}
	switch {
	case strings.HasPrefix(rest, ":"):
		return rest[1:], true
	case strings.HasPrefix(rest, "@") && version != "":
		return version + rest, true
	}
	return "", false
}

func imageMajor(image string) string {
	reference, _, _ := strings.Cut(image, "@")
	slash := strings.LastIndex(reference, "/")
	colon := strings.LastIndex(reference, ":")
	if colon <= slash {
		return ""
	}
	tag := reference[colon+1:]
	major, _, _ := strings.Cut(tag, "-")
	major, _, _ = strings.Cut(major, ".")
	return major
}
