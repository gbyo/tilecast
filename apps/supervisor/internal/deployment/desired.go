// Package deployment owns the typed desired state of a Tilecast Managed
// installation and turns it into a trusted Compose project. The Supervisor
// never loads a Compose document that a caller supplies. It loads only the
// template compiled into this binary, interpolates it from validated typed
// values, adds typed values that Compose cannot express as interpolation,
// and then checks the result against a closed policy.
package deployment

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/distribution/reference"
)

// SchemaVersion is the version of the DesiredState encoding that new
// generations use. Schema 2 adds the typed network settings and the
// optional proxy and tunnel images.
const SchemaVersion = 2

// MinSchemaVersion is the oldest encoding this Supervisor still reads and
// renders. A schema 1 generation keeps working unchanged; it becomes
// schema 2 only when a network change writes a new generation.
const MinSchemaVersion = 1

// ServerPort is the port the Server listens on inside its container.
const ServerPort = 8080

// Channels a Managed installation can follow.
const (
	ChannelStable = "stable"
	ChannelBeta   = "beta"
)

// Service names in the managed project. The set is closed.
const (
	ServiceServer   = "server"
	ServicePostgres = "postgres"
	// ServiceProxy is the optional managed HTTPS proxy (Caddy).
	ServiceProxy = "proxy"
	// ServiceTunnel is the optional Cloudflare Tunnel connector.
	ServiceTunnel = "tunnel"
)

// Services lists the core managed services in start order. Operations
// that name services accept only these; the proxy and tunnel follow the
// network settings.
var Services = []string{ServicePostgres, ServiceServer}

// ProjectServices lists the services a desired state runs.
func (d DesiredState) ProjectServices() []string {
	services := []string{ServicePostgres, ServiceServer}
	if d.Network == nil {
		return services
	}
	switch d.Network.Remote.Mode {
	case RemoteManagedHTTPS:
		services = append(services, ServiceProxy)
	case RemoteCloudflareTunnel:
		services = append(services, ServiceTunnel)
	}
	return services
}

// ErrInvalid wraps every validation failure.
var ErrInvalid = errors.New("invalid desired state")

// DesiredState is what the Supervisor makes true on the host. It is stored
// as one immutable generation for each change. It contains no secret.
type DesiredState struct {
	SchemaVersion int `json:"schemaVersion"`
	// ProjectName is the Compose project. It stays "tilecast" for normal
	// installations so adoption keeps the volume names that the Container
	// installation uses.
	ProjectName string `json:"projectName"`
	Channel     string `json:"channel"`
	// ServerVersion is the Tilecast release the Server image belongs to.
	ServerVersion string `json:"serverVersion"`
	Images        Images `json:"images"`
	// Platform optionally fixes the image platform, for example linux/amd64.
	// Empty selects the platform of the Docker Engine.
	Platform  string `json:"platform,omitempty"`
	PublicURL string `json:"publicUrl"`
	// Bindings are the host addresses where the Server port is published.
	// An empty host address is refused: Managed never publishes on every
	// interface by accident.
	Bindings []Binding `json:"bindings"`
	// Release records how the images were chosen. A generation that TUF
	// and Sigstore did not authenticate is reported as unverified.
	Release ReleaseRecord `json:"release"`
	// Email is the mail relay for notifications. Nil means none is
	// configured. Generations written before Phase 3 have none.
	Email *EmailSettings `json:"email,omitempty"`
	// Network is how staff and Players reach the installation. Schema 2
	// requires it; schema 1 generations derive it from PublicURL and
	// Bindings (see LegacyNetwork).
	Network *Network `json:"network,omitempty"`
	// Maintenance fences the Server while a host operation is not
	// committed. MaintenanceUpdate is the only value: the candidate of a
	// Server update runs with it until the update commits. The fence is
	// part of the container configuration, so a restart or a reboot keeps
	// it.
	Maintenance string `json:"maintenance,omitempty"`
	// Settings are carried Server tuning settings whose value differs
	// from the Server default, keyed by variable name. Only an adoption
	// of a Tilecast Container installation writes them; see
	// ServerSettings for the closed list.
	Settings map[string]string `json:"settings,omitempty"`
}

// MaintenanceUpdate fences a Server update candidate.
const MaintenanceUpdate = "update"

// ReleaseRecord is the verification result for the images of a
// generation. It is evidence for administrators, not an authorization:
// the Supervisor verifies a release when it creates the generation.
type ReleaseRecord struct {
	Verified bool `json:"verified"`
	// Commit is the source commit that the signed inventory names.
	Commit string `json:"commit,omitempty"`
	// ServerSigner is the workflow identity of the Server image
	// attestation.
	ServerSigner string    `json:"serverSigner,omitempty"`
	VerifiedAt   time.Time `json:"verifiedAt,omitzero"`
	// ServerCommit is the originating build commit of the Server image,
	// which differs from Commit when the release inherits the image.
	// Generations written before Phase 5 have none.
	ServerCommit string `json:"serverCommit,omitempty"`
}

// Images are digest-pinned references. A tag alone is refused.
type Images struct {
	Server   string `json:"server"`
	Postgres string `json:"postgres"`
	// Proxy and Tunnel are the approved Caddy and cloudflared images of
	// the release. They run only when the network settings use them.
	Proxy  string `json:"proxy,omitempty"`
	Tunnel string `json:"tunnel,omitempty"`
}

// Binding is one published address for the Server.
type Binding struct {
	Address string `json:"address"`
	Port    int    `json:"port"`
}

var (
	projectPattern  = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,62}$`)
	versionPattern  = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-beta\.[1-9][0-9]{0,3})?$`)
	platformPattern = regexp.MustCompile(`^linux/(amd64|arm64)$`)
	commitPattern   = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

// Validate checks every field. It does not touch the host.
func (d DesiredState) Validate() error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }

	if d.SchemaVersion < MinSchemaVersion || d.SchemaVersion > SchemaVersion {
		add("schemaVersion %d is not supported", d.SchemaVersion)
	}
	if !projectPattern.MatchString(d.ProjectName) {
		add("projectName must be lowercase letters, digits, '-' or '_'")
	}
	switch d.Channel {
	case ChannelStable, ChannelBeta:
	default:
		add("channel must be stable or beta")
	}
	if !versionPattern.MatchString(d.ServerVersion) {
		add("serverVersion must be a release version such as 0.27.0 or 0.27.0-beta.3")
	} else if d.Channel == ChannelStable && strings.Contains(d.ServerVersion, "-beta.") {
		add("the stable channel cannot install a beta release")
	}
	if err := pinnedReference(d.Images.Server); err != nil {
		add("images.server: %v", err)
	}
	if err := pinnedReference(d.Images.Postgres); err != nil {
		add("images.postgres: %v", err)
	}
	if d.Platform != "" && !platformPattern.MatchString(d.Platform) {
		add("platform must be linux/amd64 or linux/arm64")
	}
	if err := validatePublicURL(d.PublicURL); err != nil {
		add("%v", err)
	}
	if len(d.Bindings) == 0 {
		add("at least one binding is required")
	}
	if len(d.Bindings) > 8 {
		add("at most 8 bindings are allowed")
	}
	seen := map[string]bool{}
	for i, binding := range d.Bindings {
		if err := binding.validate(); err != nil {
			add("bindings[%d]: %v", i, err)
			continue
		}
		key := net.JoinHostPort(binding.Address, fmt.Sprint(binding.Port))
		if seen[key] {
			add("bindings[%d] repeats %s", i, key)
		}
		seen[key] = true
	}
	if d.Email != nil {
		if err := d.Email.Validate(); err != nil {
			add("%v", strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "))
		}
	}
	d.validateNetwork(add)
	validateSettings(d.Settings, add)
	if d.Maintenance != "" && d.Maintenance != MaintenanceUpdate {
		add("maintenance must be empty or %s", MaintenanceUpdate)
	}
	if d.Release.ServerCommit != "" && !commitPattern.MatchString(d.Release.ServerCommit) {
		add("release.serverCommit must be a full lowercase Git commit")
	}
	if d.Release.Verified && (!commitPattern.MatchString(d.Release.Commit) || d.Release.ServerSigner == "" || d.Release.VerifiedAt.IsZero()) {
		add("a verified release needs its commit, signer, and verification time")
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	return nil
}

func (b Binding) validate() error {
	address, err := netip.ParseAddr(b.Address)
	if err != nil {
		return fmt.Errorf("address %q is not an IP address", b.Address)
	}
	if address.Unmap().IsUnspecified() {
		return errors.New("an unspecified address publishes on every interface; name a host address")
	}
	if address.Zone() != "" {
		return errors.New("an address with a zone is not supported")
	}
	if b.Port < 1 || b.Port > 65535 {
		return fmt.Errorf("port %d is outside 1-65535", b.Port)
	}
	return nil
}

// Loopback reports whether the binding is only reachable from the host.
func (b Binding) Loopback() bool {
	address, err := netip.ParseAddr(b.Address)
	return err == nil && address.Unmap().IsLoopback()
}

func validatePublicURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || raw == "" {
		return errors.New("publicUrl must be an absolute URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return errors.New("publicUrl must use http or https")
	}
	if parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("publicUrl must be an origin without credentials, query, or fragment")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return errors.New("publicUrl must not contain a path")
	}
	if strings.ContainsAny(raw, " \t\r\n$`'\"\\") {
		return errors.New("publicUrl contains a character that is not allowed")
	}
	return nil
}

// CookieSecure follows the scheme of the public URL.
func (d DesiredState) CookieSecure() bool {
	parsed, err := url.Parse(d.PublicURL)
	return err == nil && parsed.Scheme == "https"
}

// pinnedReference accepts only a fully qualified reference with a sha256
// digest. The distribution/reference grammar is the one the Docker Engine
// uses, so the Supervisor and the Engine agree on what the string names.
func pinnedReference(value string) error {
	named, err := reference.ParseNormalizedNamed(value)
	if err != nil {
		return fmt.Errorf("%q is not an image reference", value)
	}
	if named.String() != value {
		return fmt.Errorf("%q must be written in full as %q", value, named.String())
	}
	canonical, ok := named.(reference.Canonical)
	if !ok || canonical.Digest().Algorithm() != "sha256" {
		return fmt.Errorf("%q must be pinned to a sha256 digest", value)
	}
	if err := canonical.Digest().Validate(); err != nil {
		return fmt.Errorf("%q has an invalid digest", value)
	}
	return nil
}

// PinnedReference reports why value is not a fully qualified reference
// pinned to a sha256 digest, or nil.
func PinnedReference(value string) error { return pinnedReference(value) }

// ValidVersion reports whether value is a Tilecast release version.
func ValidVersion(value string) bool { return versionPattern.MatchString(value) }

// ValidPlatform reports whether value is a platform Managed supports.
func ValidPlatform(value string) bool { return platformPattern.MatchString(value) }

// Repository returns the fully qualified repository of a valid reference.
func Repository(value string) string {
	named, err := reference.ParseNormalizedNamed(value)
	if err != nil {
		return ""
	}
	return named.Name()
}

// Digest returns the digest of a valid pinned reference.
func Digest(value string) string {
	named, err := reference.ParseNormalizedNamed(value)
	if err != nil {
		return ""
	}
	if canonical, ok := named.(reference.Canonical); ok {
		return canonical.Digest().String()
	}
	return ""
}
