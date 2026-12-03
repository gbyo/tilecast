// Package release authenticates Tilecast Managed releases. The Update
// Framework (go-tuf v2) authenticates the release inventory and its
// freshness. Sigstore (sigstore-go) authenticates the publisher of each
// Server image. The Supervisor installs only what both accept.
//
// TUF and Sigstore describe and authenticate targets. They do not install
// anything: the deployment and job packages own installation.
package release

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/mod/semver"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// InventorySchemaVersion is the version of the inventory and channel
// documents.
const InventorySchemaVersion = 1

// maxDocumentBytes caps an inventory or a channel document. TUF already
// caps the target length; this also caps what a test or a cache supplies.
const maxDocumentBytes = 256 << 10

// maxPackageBytes caps one Supervisor package.
const maxPackageBytes = 256 << 20

// ErrInvalidInventory wraps every inventory and channel validation failure.
var ErrInvalidInventory = errors.New("invalid release inventory")

// Channel is the TUF target channels/<channel>.json. It names the newest
// release the channel offers. TUF timestamp and snapshot metadata keep it
// fresh, so a mirror cannot hold a channel on an old release.
type Channel struct {
	SchemaVersion int    `json:"schemaVersion"`
	Channel       string `json:"channel"`
	Version       string `json:"version"`
}

// Inventory is the TUF target releases/<version>.json. It is the complete,
// signed description of one Managed release.
type Inventory struct {
	SchemaVersion int    `json:"schemaVersion"`
	Version       string `json:"version"`
	Channel       string `json:"channel"`
	// Commit is the source commit of the coordinated release.
	Commit string `json:"commit"`

	// ServerCommit is the originating Server build commit, which can differ
	// from Commit when the coordinated release inherits the Server image.
	ServerCommit string `json:"serverCommit"`

	Server        Image         `json:"server"`
	Services      Services      `json:"services"`
	Supervisor    Supervisor    `json:"supervisor"`
	Compatibility Compatibility `json:"compatibility"`
	// Notes is an optional plain-text summary of the release and the
	// address of the full release notes. TUF signs it with the rest of the
	// inventory.
	Notes *Notes `json:"notes,omitempty"`
}

// Notes describe a release for administrators.
type Notes struct {
	// Summary is plain text, at most 4,000 characters. Studio never renders
	// it as HTML.
	Summary string `json:"summary"`
	// URL is the https address of the full notes.
	URL string `json:"url"`
}

// Image is one digest-pinned image and the platforms its digest provides.
type Image struct {
	Image     string   `json:"image"`
	Platforms []string `json:"platforms"`
}

// Services are the managed service images other than the Server. The set
// is closed and matches the deployment policy. Proxy (Caddy) and Tunnel
// (cloudflared) are approved third-party images: the signed inventory pins
// their digests, and they run only when the network settings use them.
// Inventories without them stay valid; such a release offers neither
// managed HTTPS nor Cloudflare Tunnel.
type Services struct {
	Postgres Image  `json:"postgres"`
	Proxy    *Image `json:"proxy,omitempty"`
	Tunnel   *Image `json:"tunnel,omitempty"`
}

// Supervisor lists the native packages of the release.
type Supervisor struct {
	Packages []Package `json:"packages"`
}

// Package is one native package. TUF signs the inventory, so the digest
// here is authenticated by the targets role, not by an unsigned checksum
// file.
type Package struct {
	Platform  string `json:"platform"`
	Format    string `json:"format"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"sizeBytes"`
}

// SupervisorPackageURL is the sole approved distribution location. Package
// filenames use the release version, not the Debian-normalized version.
func SupervisorPackageURL(version, platform string) string {
	if !deployment.ValidVersion(version) || !deployment.ValidPlatform(platform) {
		return ""
	}
	return fmt.Sprintf("https://github.com/gbyo/tilecast/releases/download/v%s/tilecast-supervisor_%s_%s.deb",
		version, version, strings.TrimPrefix(platform, "linux/"))
}

// Compatibility states what the release needs from the host and from the
// installation it replaces.
type Compatibility struct {
	// DeploymentSchema is the DesiredState schema the release uses.
	DeploymentSchema int `json:"deploymentSchema"`
	// SupervisorProtocol is the management protocol version.
	SupervisorProtocol int `json:"supervisorProtocol"`
	// MinimumUpgradeFrom is the oldest installed Server version that can
	// update to this release. Empty allows every earlier version.
	MinimumUpgradeFrom string `json:"minimumUpgradeFrom,omitempty"`
}

var (
	commitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
	sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// decodeStrict decodes exactly one JSON object and refuses unknown fields,
// so a field that a newer publisher adds cannot be silently ignored.
func decodeStrict(data []byte, into any) error {
	if len(data) > maxDocumentBytes {
		return fmt.Errorf("%w: document exceeds %d bytes", ErrInvalidInventory, maxDocumentBytes)
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(into); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidInventory, err)
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return fmt.Errorf("%w: trailing data after the document", ErrInvalidInventory)
	}
	return nil
}

// ParseChannel decodes and validates a channel document for channel.
func ParseChannel(data []byte, channel string) (Channel, error) {
	var document Channel
	if err := decodeStrict(data, &document); err != nil {
		return Channel{}, err
	}
	if document.SchemaVersion != InventorySchemaVersion {
		return Channel{}, fmt.Errorf("%w: channel schemaVersion %d is not supported", ErrInvalidInventory, document.SchemaVersion)
	}
	if document.Channel != channel {
		return Channel{}, fmt.Errorf("%w: the %s channel document names the %q channel", ErrInvalidInventory, channel, document.Channel)
	}
	if !deployment.ValidVersion(document.Version) {
		return Channel{}, fmt.Errorf("%w: channel version %q is not a release version", ErrInvalidInventory, document.Version)
	}
	if channel == deployment.ChannelStable && IsBeta(document.Version) {
		return Channel{}, fmt.Errorf("%w: the stable channel names the beta release %s", ErrInvalidInventory, document.Version)
	}
	return document, nil
}

// ParseInventory decodes and validates the inventory of version.
func ParseInventory(data []byte, version string) (Inventory, error) {
	var inventory Inventory
	if err := decodeStrict(data, &inventory); err != nil {
		return Inventory{}, err
	}
	if inventory.Version != version {
		return Inventory{}, fmt.Errorf("%w: the inventory of %s describes %q", ErrInvalidInventory, version, inventory.Version)
	}
	if err := inventory.Validate(); err != nil {
		return Inventory{}, err
	}
	return inventory, nil
}

// Validate checks every field of the inventory.
func (i Inventory) Validate() error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	if i.SchemaVersion != InventorySchemaVersion {
		add("schemaVersion %d is not supported", i.SchemaVersion)
	}
	if !deployment.ValidVersion(i.Version) {
		add("version %q is not a release version", i.Version)
	}
	switch i.Channel {
	case deployment.ChannelStable:
		if IsBeta(i.Version) {
			add("a beta version cannot be a stable release")
		}
	case deployment.ChannelBeta:
		if !IsBeta(i.Version) {
			add("a stable version cannot be a beta release")
		}
	default:
		add("channel must be stable or beta")
	}
	if !commitPattern.MatchString(i.Commit) {
		add("commit must be a full lowercase Git commit")
	}
	if !commitPattern.MatchString(i.ServerCommit) {
		add("serverCommit must be a full lowercase Git commit")
	}
	validateImage(i.Server, "server", add)
	validateImage(i.Services.Postgres, "services.postgres", add)
	repositories := deployment.DefaultPolicy().Repositories
	for _, optional := range []struct {
		image   *Image
		where   string
		service string
	}{{i.Services.Proxy, "services.proxy", deployment.ServiceProxy}, {i.Services.Tunnel, "services.tunnel", deployment.ServiceTunnel}} {
		if optional.image == nil {
			continue
		}
		validateImage(*optional.image, optional.where, add)
		if deployment.Repository(optional.image.Image) != repositories[optional.service] {
			add("%s.image must come from %s", optional.where, repositories[optional.service])
		}
	}
	platforms := map[string]bool{}
	for n, pkg := range i.Supervisor.Packages {
		where := fmt.Sprintf("supervisor.packages[%d]", n)
		if !deployment.ValidPlatform(pkg.Platform) {
			add("%s: platform %q is not supported", where, pkg.Platform)
		} else if platforms[pkg.Platform] {
			add("%s repeats %s", where, pkg.Platform)
		}
		platforms[pkg.Platform] = true
		if pkg.Format != "deb" {
			add("%s: format must be deb", where)
		}
		if pkg.URL != SupervisorPackageURL(i.Version, pkg.Platform) {
			add("%s: url must name the exact Tilecast GitHub release package", where)
		}
		if !sha256Pattern.MatchString(pkg.SHA256) {
			add("%s: sha256 must be 64 lowercase hexadecimal digits", where)
		}
		if pkg.SizeBytes < 1 || pkg.SizeBytes > maxPackageBytes {
			add("%s: sizeBytes is outside 1-%d", where, maxPackageBytes)
		}
	}
	if len(i.Supervisor.Packages) == 0 {
		add("supervisor.packages must list at least one package")
	}
	installable := false
	for platform := range platforms {
		if deployment.ValidPlatform(platform) && i.Supports(platform) {
			installable = true
			break
		}
	}
	if !installable {
		add("the Server, PostgreSQL and Supervisor package must share at least one platform")
	}
	if i.Compatibility.DeploymentSchema < 1 {
		add("compatibility.deploymentSchema is required")
	}
	if i.Compatibility.SupervisorProtocol < 1 {
		add("compatibility.supervisorProtocol is required")
	}
	if from := i.Compatibility.MinimumUpgradeFrom; from != "" {
		if !deployment.ValidVersion(from) {
			add("compatibility.minimumUpgradeFrom %q is not a release version", from)
		} else if deployment.ValidVersion(i.Version) && Compare(from, i.Version) >= 0 {
			add("compatibility.minimumUpgradeFrom must be older than the release")
		}
	}
	if notes := i.Notes; notes != nil {
		if len(notes.Summary) > 4000 || strings.ContainsRune(notes.Summary, 0) {
			add("notes.summary must be at most 4000 characters of text")
		}
		if parsed, err := url.Parse(notes.URL); err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			add("notes.url must be an https URL")
		}
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", ErrInvalidInventory, strings.Join(problems, "; "))
	}
	return nil
}

func validateImage(image Image, where string, add func(string, ...any)) {
	if err := deployment.PinnedReference(image.Image); err != nil {
		add("%s.image: %v", where, err)
	}
	if len(image.Platforms) == 0 {
		add("%s.platforms must list at least one platform", where)
	}
	for _, platform := range image.Platforms {
		if !deployment.ValidPlatform(platform) {
			add("%s.platforms: %q is not supported", where, platform)
		}
	}
}

// Supports reports whether every component of the release is available
// for platform.
func (i Inventory) Supports(platform string) bool {
	return slices.Contains(i.Server.Platforms, platform) &&
		slices.Contains(i.Services.Postgres.Platforms, platform) &&
		i.Package(platform) != nil
}

// Package returns the Supervisor package for platform, or nil.
func (i Inventory) Package(platform string) *Package {
	for n := range i.Supervisor.Packages {
		if i.Supervisor.Packages[n].Platform == platform {
			return &i.Supervisor.Packages[n]
		}
	}
	return nil
}

// IsBeta reports whether version is a beta release.
func IsBeta(version string) bool { return strings.Contains(version, "-beta.") }

// Compare orders two release versions like semantic versions: a beta comes
// before its stable release.
func Compare(a, b string) int { return semver.Compare("v"+a, "v"+b) }
