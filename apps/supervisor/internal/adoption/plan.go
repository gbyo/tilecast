package adoption

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// PlanFormat identifies the plan encoding.
const PlanFormat = "tilecast-adoption-plan/1"

// Release is the verified release the source Server runs. The Supervisor
// fills it from the signed inventory whose Server digest equals the digest
// of the running image. Nil means no signed release matches.
type Release struct {
	Version       string                   `json:"version"`
	Channel       string                   `json:"channel"`
	ServerImage   string                   `json:"serverImage"`
	PostgresImage string                   `json:"postgresImage"`
	ProxyImage    string                   `json:"proxyImage,omitempty"`
	TunnelImage   string                   `json:"tunnelImage,omitempty"`
	Record        deployment.ReleaseRecord `json:"record"`
	// MinimumAdoptable is false when the version predates the maintenance
	// interface Managed needs.
	MinimumAdoptable bool `json:"minimumAdoptable"`
}

// Identity is what the running source Server reports about itself.
type Identity struct {
	InstallationID   string `json:"installationId"`
	OrganizationName string `json:"organizationName,omitempty"`
	// Claimed is true when the installation has finished first-run setup.
	Claimed bool `json:"claimed"`
}

// Inputs are the facts the Supervisor gathers besides the snapshot.
type Inputs struct {
	Project  string
	Network  NetworkInput
	Release  *Release
	Identity *Identity
	// Platform is the image platform of the Engine.
	Platform string
	// MinimumVersion is the oldest Server version that can be adopted.
	MinimumVersion string
	// FreeBytes is the free space of the Docker storage root, or -1.
	FreeBytes int64
	Now       time.Time
}

// Plan is the read-only description of an adoption. It contains no secret
// value. The fingerprint changes when anything the plan depends on
// changes, so apply refuses a stale plan.
type Plan struct {
	Format      string    `json:"format"`
	CreatedAt   time.Time `json:"createdAt"`
	Fingerprint string    `json:"fingerprint"`
	// Ready is true when nothing blocks the adoption. Acknowledgements may
	// still be needed.
	Ready        bool                     `json:"ready"`
	Installation PlanInstallation         `json:"installation"`
	Source       []ContainerSummary       `json:"source"`
	Volumes      []PlanVolume             `json:"volumes"`
	Target       PlanTarget               `json:"target"`
	Translation  Translation              `json:"translation"`
	Downtime     string                   `json:"downtime"`
	Storage      PlanStorage              `json:"storage"`
	Update       *PlanUpdate              `json:"update,omitempty"`
	Rollback     string                   `json:"rollback"`
	Blockers     []Issue                  `json:"blockers,omitempty"`
	Steps        []string                 `json:"steps"`
	Candidate    Candidate                `json:"candidate"`
	Desired      *deployment.DesiredState `json:"-"`
}

// PlanInstallation identifies the installation.
type PlanInstallation struct {
	ID               string `json:"id"`
	OrganizationName string `json:"organizationName,omitempty"`
	Project          string `json:"project"`
	ServerVersion    string `json:"serverVersion,omitempty"`
	ServerImage      string `json:"serverImage"`
	Healthy          bool   `json:"healthy"`
}

// PlanVolume is a volume the adoption reuses in place.
type PlanVolume struct {
	Name      string `json:"name"`
	Purpose   string `json:"purpose"`
	SizeBytes int64  `json:"sizeBytes"`
	Action    string `json:"action"`
}

// PlanTarget is the Managed deployment the adoption creates.
type PlanTarget struct {
	ServerVersion string   `json:"serverVersion,omitempty"`
	ServerImage   string   `json:"serverImage,omitempty"`
	PostgresImage string   `json:"postgresImage,omitempty"`
	StudioOrigin  string   `json:"studioOrigin,omitempty"`
	PlayerOrigins []string `json:"playerOrigins,omitempty"`
}

// PlanStorage estimates the space the adoption needs.
type PlanStorage struct {
	// BackupBytes is the estimated size of the pre-adoption archive.
	BackupBytes int64 `json:"backupBytes"`
	FreeBytes   int64 `json:"freeBytes"`
}

// PlanUpdate says that the Container installation must be updated before
// it can be adopted, and how.
type PlanUpdate struct {
	Reason  string `json:"reason"`
	Command string `json:"command"`
}

// BuildPlan derives the plan for one candidate. snapshot must be the one
// the discovery came from.
func BuildPlan(snapshot Snapshot, discovery Discovery, inputs Inputs) Plan {
	plan := Plan{Format: PlanFormat, CreatedAt: inputs.Now.UTC(), Rollback: "Until the adoption commits, a failure restores the Container installation: the same containers, images, settings, and volumes."}
	block := func(code, subject, format string, args ...any) {
		plan.Blockers = append(plan.Blockers, Issue{Code: code, Subject: subject, Message: fmt.Sprintf(format, args...)})
	}
	candidate, ok := discovery.Find(inputs.Project)
	if !ok {
		block("not_found", inputs.Project, "No Tilecast installation runs in the Compose project %s", inputs.Project)
		plan.fingerprint(snapshot, inputs)
		return plan
	}
	plan.Candidate = candidate
	plan.Source = candidate.Containers
	plan.Blockers = append(plan.Blockers, candidate.Blockers...)
	plan.Installation.Project = candidate.Project
	if candidate.Kind == KindManaged {
		block("already_managed", candidate.Project, "This installation is already Tilecast Managed")
	}
	server, okServer := containerByID(snapshot, candidate.Server)
	postgres, okPostgres := containerByID(snapshot, candidate.Postgres)
	if !okServer || !okPostgres || candidate.Kind != KindContainer {
		plan.finish(snapshot, inputs)
		return plan
	}
	var tunnel *Container
	if candidate.Tunnel != "" {
		if found, ok := containerByID(snapshot, candidate.Tunnel); ok {
			tunnel = &found
		}
	}
	plan.Installation.ServerImage = server.Image
	plan.Installation.Healthy = server.Running && (server.Health == "" || server.Health == "healthy")
	if server.Health != "" && server.Health != "healthy" {
		block("source_unhealthy", server.Name, "The Server reports %s. Adopt only a healthy installation", server.Health)
	}

	// Identity: the running Server, not a label, says what it is.
	switch {
	case inputs.Identity == nil:
		block("identity_unavailable", server.Name, "The Server did not report its installation identity")
	case inputs.Identity.InstallationID == "":
		block("not_set_up", server.Name, "The installation has not finished first-run setup. Install Tilecast Managed instead of adopting")
	default:
		plan.Installation.ID = inputs.Identity.InstallationID
		plan.Installation.OrganizationName = inputs.Identity.OrganizationName
	}

	// Release: the running image must be a signed Tilecast release.
	release := inputs.Release
	if release == nil {
		plan.Update = &PlanUpdate{Reason: "The running Server image is not a verified Tilecast release.",
			Command: "docker compose pull && docker compose up -d"}
		block("server_update_required", server.Name, "The running Server image does not match a signed Tilecast release. Update Tilecast Container to the current release first")
	} else {
		plan.Installation.ServerVersion = release.Version
		if !release.MinimumAdoptable {
			plan.Update = &PlanUpdate{Reason: fmt.Sprintf("Tilecast %s predates adoption support; %s or later is required.", release.Version, inputs.MinimumVersion),
				Command: "docker compose pull && docker compose up -d"}
			block("server_update_required", server.Name, "Update Tilecast Container to %s or later first", inputs.MinimumVersion)
		}
		plan.Target.ServerVersion = release.Version
		plan.Target.ServerImage = release.ServerImage
		plan.Target.PostgresImage = release.PostgresImage
		sourceMajor, _ := Lookup(postgres.Env, "PG_MAJOR")
		if targetMajor := postgresMajor(release.PostgresImage); targetMajor == "" || sourceMajor != targetMajor {
			block("postgres_major", postgres.Name, "The database runs PostgreSQL %s and Tilecast %s uses PostgreSQL %s. Managed does not upgrade PostgreSQL major versions", sourceMajor, release.Version, targetMajor)
		}
	}

	translation, credentials := Translate(server, postgres, tunnel, inputs.Network)
	plan.Translation = translation
	plan.Blockers = append(plan.Blockers, translation.Blockers...)
	plan.Translation.Blockers = nil
	if tunnel != nil && credentials.TunnelToken != "" && inputs.Network.TunnelID == "" {
		block("unsupported_tunnel", tunnel.Name, "The tunnel connector token does not name a tunnel")
	}
	if tunnel != nil && release != nil && release.TunnelImage == "" {
		block("tunnel_unavailable", tunnel.Name, "Tilecast %s offers no Cloudflare Tunnel image for this platform", release.Version)
	}

	// Volumes are reused where they are.
	for _, volume := range snapshot.Volumes {
		switch volume.Name {
		case candidate.DatabaseVolume:
			plan.Volumes = append(plan.Volumes, PlanVolume{Name: volume.Name, Purpose: "database", SizeBytes: volume.SizeBytes, Action: "reuse in place"})
		case candidate.DataVolume:
			plan.Volumes = append(plan.Volumes, PlanVolume{Name: volume.Name, Purpose: "media and backups", SizeBytes: volume.SizeBytes, Action: "reuse in place"})
		}
	}
	slices.SortFunc(plan.Volumes, func(a, b PlanVolume) int { return strings.Compare(a.Name, b.Name) })
	for _, volume := range plan.Volumes {
		if volume.SizeBytes > 0 {
			plan.Storage.BackupBytes += volume.SizeBytes
		}
	}
	plan.Storage.FreeBytes = inputs.FreeBytes
	if inputs.FreeBytes >= 0 && plan.Storage.BackupBytes > 0 && inputs.FreeBytes < plan.Storage.BackupBytes+1<<30 {
		block("insufficient_storage", "storage", "The pre-adoption backup needs about %d bytes and %d are free", plan.Storage.BackupBytes, inputs.FreeBytes)
	}

	if release != nil && len(plan.Blockers) == 0 {
		desired := deployment.DesiredState{
			SchemaVersion: deployment.SchemaVersion,
			ProjectName:   candidate.Project,
			Channel:       release.Channel,
			ServerVersion: release.Version,
			Images:        deployment.Images{Server: release.ServerImage, Postgres: release.PostgresImage, Proxy: release.ProxyImage, Tunnel: release.TunnelImage},
			Platform:      inputs.Platform,
			Release:       release.Record,
			Email:         translation.Email,
			Settings:      translation.Settings,
		}.WithNetwork(translation.Network)
		if err := desired.Validate(); err != nil {
			block("invalid_target", "deployment", "%v", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
		} else {
			plan.Desired = &desired
			plan.Target.StudioOrigin = translation.Network.StudioOrigin()
			plan.Target.PlayerOrigins = translation.Network.PlayerOrigins()
		}
	}
	plan.Downtime = "Studio and the Server API are unavailable for a few minutes while the database is backed up and the services restart. Players keep playing their saved content and reconnect on their own."
	plan.Steps = []string{
		"Record the current containers and credentials in the protected recovery record",
		"Move the credentials into the protected Supervisor store",
		"Stop the Container services; keep their images and volumes",
		"Back up the installation with its own Server image",
		"Start the Managed services on the same volumes, fenced read-only",
		"Verify the installation identity, images, and Studio and Player addresses",
		"Commit, then remove the fence",
	}
	plan.finish(snapshot, inputs)
	return plan
}

// Missing returns the acknowledgements the plan needs that given lacks.
func (p Plan) Missing(given []string) []Acknowledgement {
	var missing []Acknowledgement
	for _, ack := range p.Translation.Acknowledgements {
		if !slices.Contains(given, ack.ID) {
			missing = append(missing, ack)
		}
	}
	return missing
}

func (p *Plan) finish(snapshot Snapshot, inputs Inputs) {
	p.Ready = len(p.Blockers) == 0 && p.Desired != nil
	p.fingerprint(snapshot, inputs)
}

// fingerprint hashes everything the plan depends on. Container
// configuration cannot change without a new container ID, so IDs, image
// IDs, and states stand for the configuration, including the credentials
// in it, without hashing a secret.
func (p *Plan) fingerprint(snapshot Snapshot, inputs Inputs) {
	type fact struct {
		ID, Image, ImageID, Health string
		Running                    bool
	}
	var facts []fact
	for _, summary := range p.Source {
		container, _ := containerByID(snapshot, summary.ID)
		facts = append(facts, fact{container.ID, container.Image, container.ImageID, container.Health, container.Running})
	}
	// Verification timestamps and live usage are observations, not changes
	// to the deployment being approved. Keep them in the displayed plan.
	volumes := slices.Clone(p.Volumes)
	for i := range volumes {
		volumes[i].SizeBytes = 0
	}
	desired := p.Desired
	if desired != nil {
		copy := *desired
		copy.Release.VerifiedAt = time.Time{}
		desired = &copy
	}
	release := inputs.Release
	if release != nil {
		copy := *release
		copy.Record.VerifiedAt = time.Time{}
		release = &copy
	}
	encoded, _ := json.Marshal(struct {
		Format       string
		Facts        []fact
		Volumes      []PlanVolume
		Target       PlanTarget
		Translation  Translation
		Installation PlanInstallation
		Desired      *deployment.DesiredState
		Blockers     []Issue
		Release      *Release
	}{PlanFormat, facts, volumes, p.Target, p.Translation, p.Installation, desired, p.Blockers, release})
	sum := sha256.Sum256(encoded)
	p.Fingerprint = hex.EncodeToString(sum[:])
}

func containerByID(snapshot Snapshot, id string) (Container, bool) {
	if id == "" {
		return Container{}, false
	}
	for _, container := range snapshot.Containers {
		if container.ID == id {
			return container, true
		}
	}
	return Container{}, false
}

// postgresMajor reads the major version from an official PostgreSQL image
// tag such as postgres:17-alpine@sha256:...
func postgresMajor(reference string) string {
	name, _, _ := strings.Cut(reference, "@")
	_, tag, ok := strings.Cut(name[strings.LastIndex(name, "/")+1:], ":")
	if !ok {
		return ""
	}
	major, _, _ := strings.Cut(tag, "-")
	major, _, _ = strings.Cut(major, ".")
	for _, r := range major {
		if r < '0' || r > '9' {
			return ""
		}
	}
	return major
}

// CredentialsFor returns the credentials of the plan's candidate from a
// snapshot. The Supervisor calls it only inside the adoption transaction,
// after it has revalidated the plan.
func CredentialsFor(snapshot Snapshot, candidate Candidate, network NetworkInput) (Credentials, error) {
	server, ok := containerByID(snapshot, candidate.Server)
	if !ok {
		return Credentials{}, fmt.Errorf("the Server container is gone")
	}
	postgres, ok := containerByID(snapshot, candidate.Postgres)
	if !ok {
		return Credentials{}, fmt.Errorf("the PostgreSQL container is gone")
	}
	var tunnel *Container
	if found, ok := containerByID(snapshot, candidate.Tunnel); ok {
		tunnel = &found
	}
	_, credentials := Translate(server, postgres, tunnel, network)
	return credentials, nil
}

// TunnelToken returns the connector token of the candidate's tunnel, so
// the Supervisor can read the tunnel ID from it.
func TunnelToken(snapshot Snapshot, candidate Candidate) string {
	tunnel, ok := containerByID(snapshot, candidate.Tunnel)
	if !ok {
		return ""
	}
	return strings.TrimSpace(tunnel.own()["TUNNEL_TOKEN"])
}
