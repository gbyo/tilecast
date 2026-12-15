package adoption

import (
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"maps"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// Credentials are the secrets an adoption moves into the protected
// Supervisor store. They are never part of a plan, a job record, or
// output. Empty means the source has none.
type Credentials struct {
	PostgresPassword string
	// PresentationNetworkKey is normalized to 64 hexadecimal characters.
	PresentationNetworkKey string
	SMTPPassword           string
	TunnelToken            string
}

// Acknowledgements an administrator gives for a change the adoption makes
// on purpose.
const (
	// AckNarrowBinding: the Server was published on every interface and
	// Managed publishes it on one local address and loopback.
	AckNarrowBinding = "narrow-binding"
	// AckStudioOrigin: the Studio address changes.
	AckStudioOrigin = "studio-origin"
	// AckDiscovery: Container mDNS cannot continue without a local address.
	AckDiscovery = "discovery"
	// AckDroppedCredentials: release publishing credentials are not kept.
	AckDroppedCredentials = "dropped-credentials"
	// AckDroppedEnvironment: variables outside Tilecast are not kept.
	AckDroppedEnvironment = "dropped-environment"
)

// Translation is the typed Managed configuration derived from a source
// Server. It contains no secret.
type Translation struct {
	Network  deployment.Network        `json:"network"`
	Email    *deployment.EmailSettings `json:"email,omitempty"`
	Settings map[string]string         `json:"settings,omitempty"`
	Changes  []Change                  `json:"changes,omitempty"`
	// Credentials lists what happens to each credential, by name only.
	Credentials      []CredentialAction `json:"credentials"`
	Acknowledgements []Acknowledgement  `json:"acknowledgements,omitempty"`
	Blockers         []Issue            `json:"blockers,omitempty"`
	Notes            []Issue            `json:"notes,omitempty"`
}

// Change is one setting whose meaning or form changes.
type Change struct {
	Setting string `json:"setting"`
	From    string `json:"from,omitempty"`
	To      string `json:"to,omitempty"`
	Reason  string `json:"reason"`
}

// CredentialAction says what happens to a credential.
type CredentialAction struct {
	Name string `json:"name"`
	// Action is moved, generated, re-enter, or not-kept.
	Action string `json:"action"`
	Detail string `json:"detail,omitempty"`
}

// Acknowledgement is a change that needs the administrator's consent.
type Acknowledgement struct {
	ID      string `json:"id"`
	Message string `json:"message"`
}

// NetworkInput is what the host contributes to the network translation.
type NetworkInput struct {
	// HostAddresses are the usable addresses of the host's own network
	// interfaces, without loopback and container bridges (netinfo).
	HostAddresses []netip.Addr
	// LocalAddress is the administrator's choice when the Server was
	// published on every interface. Empty selects the only private IPv4
	// address of the host, if there is exactly one.
	LocalAddress string
	// TunnelID is the tunnel UUID read from the connector token, when the
	// project runs Cloudflare Tunnel.
	TunnelID string
}

// fixed are Server variables whose value Managed sets. The source must
// use the same value or not set the variable.
var fixed = map[string]string{
	"TILECAST_ENV":           "production",
	"TILECAST_HTTP_ADDR":     ":8080",
	"TILECAST_MEDIA_ROOT":    "/data/media",
	"TILECAST_UPDATE_ROOT":   "/data/updates",
	"TILECAST_BACKUP_ROOT":   "/data/backups",
	"TILECAST_PACKAGES_ROOT": "/data/packages",
	"TILECAST_FFMPEG_PATH":   "/usr/bin/ffmpeg",
	"TILECAST_FFPROBE_PATH":  "/usr/bin/ffprobe",
	// The plugin secret keys stay in the data volume, which Managed adopts.
	"TILECAST_SECRETS_KEY_FILE": "/data/secrets/kek.json",
}

// translated are Server variables the translation reads on purpose.
var translated = []string{
	"TILECAST_DATABASE_URL", "TILECAST_PUBLIC_URL", "TILECAST_COOKIE_SECURE", "TILECAST_MDNS_ENABLED",
	"TILECAST_PRESENTATION_NETWORK_KEY", "TILECAST_LOCAL_PLAYER_URL",
	"TILECAST_TRUSTED_PROXIES", "TILECAST_TRUSTED_PROXY_SERVICE",
	"TILECAST_SMTP_HOST", "TILECAST_SMTP_PORT", "TILECAST_SMTP_USERNAME", "TILECAST_SMTP_PASSWORD",
	"TILECAST_SMTP_TLS", "TILECAST_SMTP_ALLOW_INSECURE", "TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH",
}

// dropped are credentials Managed has no place for. Release publishing is
// a development workflow; a Managed installation updates from signed
// releases.
var dropped = []string{"TILECAST_GITHUB_TOKEN", "TILECAST_RELEASE_PUBLISH_TOKEN"}

// Translate derives the Managed configuration of a source Server. The
// server and postgres containers come from the candidate; tunnel may be
// nil. It returns the translation and the credentials to move.
func Translate(server, postgres Container, tunnel *Container, input NetworkInput) (Translation, Credentials) {
	var t Translation
	var credentials Credentials
	block := func(code, subject, format string, args ...any) {
		t.Blockers = append(t.Blockers, Issue{Code: code, Subject: subject, Message: fmt.Sprintf(format, args...)})
	}
	note := func(code, subject, format string, args ...any) {
		t.Notes = append(t.Notes, Issue{Code: code, Subject: subject, Message: fmt.Sprintf(format, args...)})
	}
	env := server.own()
	get := func(key string) string { return strings.TrimSpace(env[key]) }

	// Every variable is accounted for: fixed, translated, carried,
	// dropped with consent, or refused.
	var droppedEnvironment, droppedCredentials []string
	for _, key := range slices.Sorted(maps.Keys(env)) {
		value := strings.TrimSpace(env[key])
		switch {
		case fixed[key] != "":
			if value != "" && value != fixed[key] {
				block("custom_fixed_setting", key, "%s is %q. Managed requires %q", key, value, fixed[key])
			}
		case strings.HasSuffix(key, "_FILE") && strings.HasPrefix(key, "TILECAST_"):
			block("file_secret", key, "%s reads a setting from a file, which Managed cannot carry. Set the value directly in Tilecast Container first", key)
		case slices.Contains(translated, key):
		case slices.Contains(dropped, key):
			if value != "" {
				droppedCredentials = append(droppedCredentials, key)
			}
		case strings.HasPrefix(key, "TILECAST_"):
			if value == "" {
				continue
			}
			setting, ok := deployment.LookupServerSetting(key)
			if !ok {
				block("unknown_setting", key, "%s is not a setting Managed can carry", key)
				continue
			}
			if value == setting.Default {
				continue
			}
			if err := setting.Validate(value); err != nil {
				block("invalid_setting", key, "%v", err)
				continue
			}
			if t.Settings == nil {
				t.Settings = map[string]string{}
			}
			t.Settings[key] = value
			t.Changes = append(t.Changes, Change{Setting: key, From: value, To: value, Reason: "kept"})
		default:
			if value != "" {
				droppedEnvironment = append(droppedEnvironment, key)
			}
		}
	}
	if len(droppedCredentials) > 0 {
		t.Acknowledgements = append(t.Acknowledgements, Acknowledgement{ID: AckDroppedCredentials,
			Message: "Managed does not keep " + strings.Join(droppedCredentials, ", ") + ". Managed updates from signed releases and does not publish releases"})
		for _, key := range droppedCredentials {
			t.Credentials = append(t.Credentials, CredentialAction{Name: key, Action: "not-kept"})
		}
	}
	if len(droppedEnvironment) > 0 {
		t.Acknowledgements = append(t.Acknowledgements, Acknowledgement{ID: AckDroppedEnvironment,
			Message: "Managed does not keep the variables " + strings.Join(droppedEnvironment, ", ")})
	}

	// Database.
	password, _ := Lookup(postgres.Env, "POSTGRES_PASSWORD")
	if user, ok := Lookup(postgres.Env, "POSTGRES_USER"); ok && user != "tilecast" {
		block("custom_database_identity", "POSTGRES_USER", "The database user is not tilecast. Managed uses the user and database tilecast")
	}
	if db, ok := Lookup(postgres.Env, "POSTGRES_DB"); ok && db != "tilecast" {
		block("custom_database_identity", "POSTGRES_DB", "The database is not tilecast. Managed uses the user and database tilecast")
	}
	if _, ok := Lookup(postgres.Env, "POSTGRES_PASSWORD_FILE"); ok {
		block("file_secret", "POSTGRES_PASSWORD_FILE", "PostgreSQL reads its password from a file, which Managed cannot carry")
	}
	if problem := checkDatabaseURL(get("TILECAST_DATABASE_URL"), password, postgres); problem != "" {
		block("custom_database_url", "TILECAST_DATABASE_URL", "%s", problem)
	}
	switch {
	case len(password) < 32:
		block("weak_database_password", "POSTGRES_PASSWORD", "The database password is shorter than 32 characters. Managed requires a generated password; change it in Tilecast Container first")
	case len(password) > 1024 || strings.ContainsAny(password, "\x00\r\n"):
		block("invalid_database_password", "POSTGRES_PASSWORD", "The database password contains a character Managed cannot store")
	default:
		credentials.PostgresPassword = password
		t.Credentials = append(t.Credentials, CredentialAction{Name: "database password", Action: "moved"})
	}

	// Presentation Network key: keep the key that sealed stored Wi-Fi
	// credentials. Without one, nothing was sealed and a new key is safe.
	if raw := get("TILECAST_PRESENTATION_NETWORK_KEY"); raw != "" {
		key, err := normalizeKey(raw)
		if err != nil {
			block("invalid_presentation_network_key", "TILECAST_PRESENTATION_NETWORK_KEY", "The Presentation Network key is not a 32-byte key")
		} else {
			credentials.PresentationNetworkKey = key
			t.Credentials = append(t.Credentials, CredentialAction{Name: "Presentation Network key", Action: "moved"})
		}
	} else {
		t.Credentials = append(t.Credentials, CredentialAction{Name: "Presentation Network key", Action: "generated",
			Detail: "The Container installation had no key, so no Presentation Network credentials were stored"})
	}
	t.Credentials = append(t.Credentials, CredentialAction{Name: "Supervisor credential", Action: "generated"})

	// Email.
	if host := get("TILECAST_SMTP_HOST"); host != "" {
		email := deployment.EmailSettings{Host: host, Port: 587, Username: get("TILECAST_SMTP_USERNAME"), TLS: deployment.EmailTLSStartTLS}
		if raw := get("TILECAST_SMTP_PORT"); raw != "" {
			port, err := strconv.Atoi(raw)
			if err != nil {
				block("invalid_email", "TILECAST_SMTP_PORT", "The mail port is not a number")
			}
			email.Port = port
		}
		if raw := get("TILECAST_SMTP_TLS"); raw != "" {
			email.TLS = raw
		}
		email.AllowInsecure = parseBool(get("TILECAST_SMTP_ALLOW_INSECURE"))
		email.AllowPlaintextAuth = parseBool(get("TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH"))
		if smtpPassword := env["TILECAST_SMTP_PASSWORD"]; smtpPassword != "" {
			if len(smtpPassword) > deployment.MaxEmailPasswordLength || strings.ContainsAny(smtpPassword, "\x00\r\n") {
				block("invalid_email", "TILECAST_SMTP_PASSWORD", "The mail password cannot be stored")
			} else {
				email.PasswordSet = true
				credentials.SMTPPassword = smtpPassword
				t.Credentials = append(t.Credentials, CredentialAction{Name: "mail password", Action: "moved"})
			}
		}
		if err := email.Validate(); err != nil {
			block("invalid_email", "TILECAST_SMTP_HOST", "%v", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
		} else {
			t.Email = &email
		}
	}

	// Tunnel token.
	if tunnel != nil {
		token := strings.TrimSpace(tunnel.own()["TUNNEL_TOKEN"])
		if token == "" {
			block("unsupported_tunnel", tunnel.Name, "The Cloudflare Tunnel connector is not configured with a connector token. Managed runs only token-based tunnels")
		} else if len(token) > 4096 || strings.ContainsAny(token, "\x00\r\n ") {
			block("unsupported_tunnel", tunnel.Name, "The tunnel connector token cannot be stored")
		} else {
			credentials.TunnelToken = token
			t.Credentials = append(t.Credentials, CredentialAction{Name: "Cloudflare Tunnel token", Action: "moved",
				Detail: "The same connector continues; Managed does not create a second one"})
		}
	}

	translateNetwork(&t, server, tunnel != nil && credentials.TunnelToken != "", input, get, block, note)
	// The source network addresses do not describe the replacement connector.
	// Never carry a source subnet (or an arbitrary proxy hostname) into Managed.
	for _, key := range []string{"TILECAST_TRUSTED_PROXIES", "TILECAST_TRUSTED_PROXY_SERVICE"} {
		if value := get(key); value != "" {
			if t.Network.Remote.Mode == deployment.RemoteCloudflareTunnel {
				t.Changes = append(t.Changes, Change{Setting: key, From: value, To: "tunnel service", Reason: "managed connector identity replaces source proxy trust"})
				note("proxy_trust_translated", key, "Managed trusts only its Cloudflare Tunnel connector, not the source proxy addresses")
			} else {
				block("unsupported_proxy_trust", key, "%s is configured, but no supported Cloudflare Tunnel connector was found", key)
			}
		}
	}
	return t, credentials
}

func parseBool(value string) bool {
	parsed, err := strconv.ParseBool(value)
	return err == nil && parsed
}

// checkDatabaseURL accepts only the Container form: the tilecast user and
// database on the project's PostgreSQL service, with the same password.
func checkDatabaseURL(raw, password string, postgres Container) string {
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "postgres" && parsed.Scheme != "postgresql") {
		return "The Server does not use a PostgreSQL URL Managed can represent"
	}
	if parsed.User == nil || parsed.User.Username() != "tilecast" {
		return "The Server connects as a different database user"
	}
	if secret, ok := parsed.User.Password(); !ok || secret != password {
		return "The Server's database password differs from the PostgreSQL container's. Managed cannot tell which one is current"
	}
	host := parsed.Hostname()
	if host != "postgres" && host != postgres.Service && host != postgres.Name {
		return "The Server connects to a database outside its project. Managed does not adopt an external database"
	}
	if port := parsed.Port(); port != "" && port != "5432" {
		return "The Server connects to PostgreSQL on a custom port"
	}
	if strings.TrimPrefix(parsed.Path, "/") != "tilecast" {
		return "The Server uses a database other than tilecast"
	}
	query := parsed.Query()
	if len(query) > 1 || (len(query) == 1 && query.Get("sslmode") != "disable") {
		return "The database URL has options Managed cannot keep"
	}
	return ""
}

// normalizeKey accepts the encodings the Server accepts and returns hex.
func normalizeKey(raw string) (string, error) {
	if len(raw) == 64 {
		if decoded, err := hex.DecodeString(raw); err == nil {
			return hex.EncodeToString(decoded), nil
		}
	}
	for _, encoding := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if decoded, err := encoding.DecodeString(raw); err == nil && len(decoded) == 32 {
			return hex.EncodeToString(decoded), nil
		}
	}
	return "", fmt.Errorf("not a 32-byte key")
}

// serverBinding returns the single published Server port. Docker reports
// a port published on every interface once for IPv4 and once for IPv6.
func serverBinding(server Container) (address netip.Addr, all bool, port int, ok bool) {
	type key struct {
		host string
		port int
	}
	seen := map[key]bool{}
	for _, published := range server.Ports {
		if published.ContainerPort != deployment.ServerPort || published.Protocol != "tcp" || published.HostPort == 0 {
			continue
		}
		host := published.HostIP
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = ""
		}
		seen[key{host, published.HostPort}] = true
	}
	if len(seen) != 1 {
		return netip.Addr{}, false, 0, false
	}
	for k := range seen {
		if k.host == "" {
			return netip.Addr{}, true, k.port, true
		}
		parsed, err := netip.ParseAddr(k.host)
		if err != nil {
			return netip.Addr{}, false, 0, false
		}
		return parsed.Unmap(), false, k.port, true
	}
	return netip.Addr{}, false, 0, false
}

func translateNetwork(t *Translation, server Container, tunnel bool, input NetworkInput, get func(string) string,
	block func(code, subject, format string, args ...any), note func(code, subject, format string, args ...any)) {
	address, all, port, ok := serverBinding(server)
	if !ok {
		block("unsupported_ports", server.Name, "The Server must publish port 8080 exactly once. Managed cannot represent this port configuration")
		return
	}
	publicURL := get("TILECAST_PUBLIC_URL")
	if publicURL == "" {
		publicURL = "http://localhost:8080"
	}
	public, err := url.Parse(publicURL)
	if err != nil || (public.Scheme != "http" && public.Scheme != "https") || public.Host == "" {
		block("invalid_public_url", "TILECAST_PUBLIC_URL", "The Studio address is not an http or https origin")
		return
	}
	network := deployment.Network{RecoveryPort: port, Remote: deployment.RemoteAccess{Mode: deployment.RemoteNone}}

	// The one local address Managed publishes the Server on.
	var local netip.Addr
	switch {
	case address.IsValid() && address.IsLoopback():
	case address.IsValid():
		local = address
	case all:
		local = chooseLocal(input, public)
		if !local.IsValid() {
			block("choose_local_address", "TILECAST_BIND_ADDRESS", "The Server is published on every interface and this host has more than one private address. Choose the local address with --local-address")
			return
		}
		t.Acknowledgements = append(t.Acknowledgements, Acknowledgement{ID: AckNarrowBinding,
			Message: fmt.Sprintf("The Server is published on every interface. Managed publishes it on %s port %d and on loopback only", local, port)})
		t.Changes = append(t.Changes, Change{Setting: "TILECAST_BIND_ADDRESS", From: "every interface", To: local.String(), Reason: "Managed never publishes on every interface"})
	}
	if local.IsValid() {
		network.Local = deployment.LocalAccess{Enabled: true, Address: local.String(), Port: port}
	}

	host := public.Hostname()
	switch public.Scheme {
	case "https":
		network.Remote.Hostname = host
		if tunnel {
			network.Remote.Mode = deployment.RemoteCloudflareTunnel
			network.Remote.TunnelID = input.TunnelID
			network.Remote.TokenSet = true
			if public.Port() != "" && public.Port() != "443" {
				block("unsupported_public_url", "TILECAST_PUBLIC_URL", "A Cloudflare Tunnel address with a custom port cannot be represented")
			}
		} else {
			network.Remote.Mode = deployment.RemoteExternalProxy
			if p, err := strconv.Atoi(public.Port()); err == nil && p != 443 {
				network.Remote.Port = p
			}
			network.Remote.UpstreamAddress = "127.0.0.1"
			if local.IsValid() {
				network.Remote.UpstreamAddress = local.String()
			}
			note("external_proxy", "TILECAST_PUBLIC_URL", "Your reverse proxy keeps serving %s. It must keep forwarding to port %d of this host, which Managed publishes on %s", host, port, network.Remote.UpstreamAddress)
		}
	default:
		if tunnel {
			block("unsupported_tunnel", "TILECAST_PUBLIC_URL", "The project runs a Cloudflare Tunnel connector, but the Studio address is plain HTTP. Set the Studio address to the tunnel's https address in Tilecast Container first")
		}
		if address, err := netip.ParseAddr(host); err == nil {
			if !address.IsLoopback() && (!local.IsValid() || address.Unmap() != local) {
				block("unsupported_public_url", "TILECAST_PUBLIC_URL", "The Studio address %s is not an address the Server is published on", publicURL)
			}
		} else if host != "localhost" {
			if !strings.HasSuffix(host, ".local") || !local.IsValid() {
				block("unsupported_public_url", "TILECAST_PUBLIC_URL", "Managed publishes plain HTTP only on a local address or a .local name. Use HTTPS for %s, or change the Studio address in Tilecast Container first", host)
			} else {
				network.Local.Hostname = host
			}
		}
	}

	if parseBool(get("TILECAST_MDNS_ENABLED")) {
		if network.Local.Enabled {
			network.Discovery = deployment.Discovery{Enabled: true}
			t.Changes = append(t.Changes, Change{Setting: "TILECAST_MDNS_ENABLED", From: "true", To: "host advertiser", Reason: "Managed advertises from the host, not from the Server container"})
		} else {
			t.Acknowledgements = append(t.Acknowledgements, Acknowledgement{ID: AckDiscovery,
				Message: "LAN discovery stops: Managed advertises only a local address, and this installation has none. Players keep their saved address"})
		}
	}
	if err := network.Validate(); err != nil {
		block("unsupported_network", "network", "%v", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
		return
	}
	t.Network = network

	// Compare origins in canonical form.
	from := canonicalOrigin(public)
	to := network.StudioOrigin()
	if from != to {
		t.Acknowledgements = append(t.Acknowledgements, Acknowledgement{ID: AckStudioOrigin,
			Message: fmt.Sprintf("The Studio address changes from %s to %s. Bookmarks and passkeys registered for the old address stop working", from, to)})
		t.Changes = append(t.Changes, Change{Setting: "TILECAST_PUBLIC_URL", From: from, To: to, Reason: "Managed derives the Studio address from the network settings"})
	}
	if secure := get("TILECAST_COOKIE_SECURE"); secure != "" && parseBool(secure) != (public.Scheme == "https") {
		t.Changes = append(t.Changes, Change{Setting: "TILECAST_COOKIE_SECURE", From: secure, To: strconv.FormatBool(public.Scheme == "https"), Reason: "Managed sets secure cookies exactly for an https Studio address"})
	}
	if raw := get("TILECAST_LOCAL_PLAYER_URL"); raw != "" && raw != network.LocalPlayerOrigin() {
		t.Changes = append(t.Changes, Change{Setting: "TILECAST_LOCAL_PLAYER_URL", From: raw, To: network.LocalPlayerOrigin(), Reason: "Managed derives the local Player address from the network settings"})
	}
}

// chooseLocal picks the local address for a Server published on every
// interface.
func chooseLocal(input NetworkInput, public *url.URL) netip.Addr {
	if input.LocalAddress != "" {
		address, err := netip.ParseAddr(input.LocalAddress)
		if err != nil || !slices.Contains(input.HostAddresses, address.Unmap()) {
			return netip.Addr{}
		}
		return address.Unmap()
	}
	if address, err := netip.ParseAddr(public.Hostname()); err == nil && slices.Contains(input.HostAddresses, address.Unmap()) && !address.IsLoopback() {
		return address.Unmap()
	}
	var private []netip.Addr
	for _, address := range input.HostAddresses {
		if address.Is4() && address.IsPrivate() {
			private = append(private, address)
		}
	}
	if len(private) == 1 {
		return private[0]
	}
	return netip.Addr{}
}

func canonicalOrigin(u *url.URL) string {
	host := u.Hostname()
	if host == "localhost" {
		host = "127.0.0.1"
	}
	port := u.Port()
	if (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		port = ""
	}
	if address, err := netip.ParseAddr(host); err == nil && address.Is6() && !address.Is4In6() {
		host = "[" + address.String() + "]"
	}
	if port != "" {
		host += ":" + port
	}
	return u.Scheme + "://" + host
}
