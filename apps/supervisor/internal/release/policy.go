package release

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// Installed describes the deployment an update would replace.
type Installed struct {
	Version  string
	Platform string
	Images   deployment.Images
	// UsesProxy and UsesTunnel say the network settings run the managed
	// HTTPS proxy or the Cloudflare Tunnel connector.
	UsesProxy  bool
	UsesTunnel bool
}

// Host describes what this Supervisor implements.
type Host struct {
	DeploymentSchemaMin int
	DeploymentSchemaMax int
	SupervisorProtocol  int
}

// Requirement is one reason a release cannot be installed, or a warning.
type Requirement struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

// Assessment says whether a signed release can replace the installed one.
type Assessment struct {
	Version string `json:"version"`
	Channel string `json:"channel"`
	// Newer is true when the release is newer than the installed one.
	Newer bool `json:"newer"`
	// Installable is true when nothing blocks the Server update.
	Installable bool `json:"installable"`
	// RequiresSupervisor is true when the release needs a newer
	// Supervisor first.
	RequiresSupervisor bool          `json:"requiresSupervisor"`
	Blockers           []Requirement `json:"blockers"`
	Warnings           []Requirement `json:"warnings"`
	// Changes names each service whose image the update replaces.
	Changes []string `json:"changes"`
}

// Assess evaluates a verified inventory against the installation. A
// newer version number alone is never enough: the release must also
// accept the installed version as an upgrade source, match the host, and
// carry every image the network settings use.
func Assess(installed Installed, inventory Inventory, host Host) Assessment {
	assessment := Assessment{Version: inventory.Version, Channel: inventory.Channel, Blockers: []Requirement{}, Warnings: []Requirement{}, Changes: []string{}}
	block := func(code, format string, args ...any) {
		assessment.Blockers = append(assessment.Blockers, Requirement{Code: code, Detail: fmt.Sprintf(format, args...)})
	}
	warn := func(code, format string, args ...any) {
		assessment.Warnings = append(assessment.Warnings, Requirement{Code: code, Detail: fmt.Sprintf(format, args...)})
	}

	switch order := Compare(inventory.Version, installed.Version); {
	case order > 0:
		assessment.Newer = true
	case order == 0:
		block("installed", "Tilecast %s is already installed.", installed.Version)
	default:
		block("downgrade", "Tilecast %s is older than the installed %s. Managed never installs an older release.", inventory.Version, installed.Version)
	}
	if from := inventory.Compatibility.MinimumUpgradeFrom; from != "" && Compare(installed.Version, from) < 0 {
		block("minimum_upgrade", "Tilecast %s updates only from %s or later. Install %s first.", inventory.Version, from, from)
	}
	if schema := inventory.Compatibility.DeploymentSchema; schema < host.DeploymentSchemaMin || schema > host.DeploymentSchemaMax {
		assessment.RequiresSupervisor = true
		block("deployment_schema", "Tilecast %s needs deployment schema %d; this Supervisor provides %d to %d. Update the Supervisor first.", inventory.Version, schema, host.DeploymentSchemaMin, host.DeploymentSchemaMax)
	}
	if protocol := inventory.Compatibility.SupervisorProtocol; protocol > host.SupervisorProtocol {
		assessment.RequiresSupervisor = true
		block("supervisor_protocol", "Tilecast %s needs management protocol %d; this Supervisor provides %d. Update the Supervisor first.", inventory.Version, protocol, host.SupervisorProtocol)
	}
	if !inventory.Supports(installed.Platform) {
		block("architecture", "Tilecast %s is not available for %s.", inventory.Version, installed.Platform)
	}
	if installed.UsesProxy && (inventory.Services.Proxy == nil || !slices.Contains(inventory.Services.Proxy.Platforms, installed.Platform)) {
		block("proxy_image_missing", "Tilecast %s does not include the managed HTTPS proxy that this installation uses.", inventory.Version)
	}
	if installed.UsesTunnel && (inventory.Services.Tunnel == nil || !slices.Contains(inventory.Services.Tunnel.Platforms, installed.Platform)) {
		block("tunnel_image_missing", "Tilecast %s does not include the Cloudflare Tunnel connector that this installation uses.", inventory.Version)
	}

	if inventory.Server.Image != installed.Images.Server {
		assessment.Changes = append(assessment.Changes, deployment.ServiceServer)
	}
	if inventory.Services.Postgres.Image != installed.Images.Postgres {
		current, currentOK := PostgresMajor(installed.Images.Postgres)
		next, nextOK := PostgresMajor(inventory.Services.Postgres.Image)
		switch {
		case !currentOK || !nextOK:
			block("postgres_unknown", "The PostgreSQL version of Tilecast %s cannot be compared with the installed one, so the database is not changed.", inventory.Version)
		case current != next:
			block("postgres_major", "Tilecast %s uses PostgreSQL %d and this installation uses %d. Managed does not upgrade a PostgreSQL major version automatically.", inventory.Version, next, current)
		default:
			assessment.Changes = append(assessment.Changes, deployment.ServicePostgres)
			warn("postgres_restart", "PostgreSQL %d receives a compatible update and restarts with the Server.", next)
		}
	}
	if installed.UsesProxy && inventory.Services.Proxy != nil && inventory.Services.Proxy.Image != installed.Images.Proxy {
		assessment.Changes = append(assessment.Changes, deployment.ServiceProxy)
	}
	if installed.UsesTunnel && inventory.Services.Tunnel != nil && inventory.Services.Tunnel.Image != installed.Images.Tunnel {
		assessment.Changes = append(assessment.Changes, deployment.ServiceTunnel)
	}
	if IsBeta(inventory.Version) {
		warn("beta", "Tilecast %s is a Beta release.", inventory.Version)
	}
	assessment.Installable = assessment.Newer && len(assessment.Blockers) == 0
	return assessment
}

var postgresTag = regexp.MustCompile(`^docker\.io/library/postgres:([0-9]+)(\.[0-9]+)?(-[a-z0-9.]+)?@sha256:[0-9a-f]{64}$`)

// PostgresMajor reads the major version from the tag of a pinned
// PostgreSQL reference. The digest pins the content; the tag names the
// version, and the signed inventory authenticates both.
func PostgresMajor(reference string) (int, bool) {
	match := postgresTag.FindStringSubmatch(reference)
	if match == nil {
		return 0, false
	}
	major, err := strconv.Atoi(match[1])
	return major, err == nil
}
