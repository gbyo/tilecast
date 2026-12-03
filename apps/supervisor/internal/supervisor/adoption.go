package supervisor

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/supervisor/internal/adoption"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// Job kinds of adoption.
const (
	JobAdoption        = "adoption"
	JobAdoptionRecover = "adoption-recover"
)

// MinimumAdoptableVersion is the oldest Tilecast Server that can be
// adopted: the first release whose image answers the maintenance
// interface the Supervisor uses for backups and identity checks.
const MinimumAdoptableVersion = "0.28.0"

// Adoption phases. Each is recorded before its step starts.
const (
	AdoptionPrepared       = "prepared"
	AdoptionSecrets        = "importing-secrets"
	AdoptionGeneration     = "generation-stored"
	AdoptionStoppingSource = "stopping-source"
	AdoptionRemovingSource = "removing-source"
	AdoptionBackup         = "backup-running"
	AdoptionStarting       = "starting"
	AdoptionVerified       = "verified"
	AdoptionCommitting     = "committing"
	AdoptionRollingBack    = "rolling-back"
	AdoptionRollbackFailed = "rollback-failed"
)

// Adoption results.
const (
	AdoptionCommitted  = "committed"
	AdoptionRolledBack = "rolled-back"
)

// Adopter is the part of the runtime an adoption uses. Every method acts
// only on containers of the named Compose project.
type Adopter interface {
	Snapshot(ctx context.Context) (adoption.Snapshot, error)
	CaptureContainer(ctx context.Context, id, project string) (runtime.ContainerSpec, error)
	StopContainer(ctx context.Context, id, project string, timeout time.Duration) error
	RemoveStoppedContainer(ctx context.Context, id, project string) error
	RecreateContainer(ctx context.Context, spec runtime.ContainerSpec, project string) (string, error)
	ContainerHealth(ctx context.Context, id, project string) (bool, string, error)
	Down(ctx context.Context, project *types.Project, progress runtime.Progress) error
}

func (s *Supervisor) adopter() Adopter {
	if a, ok := s.engine.(Adopter); ok {
		return a
	}
	return nil
}

// AdoptionRequest is a local administrator's request to adopt one
// installation with the plan they reviewed.
type AdoptionRequest struct {
	Project          string   `json:"project"`
	Fingerprint      string   `json:"fingerprint"`
	LocalAddress     string   `json:"localAddress,omitempty"`
	Acknowledgements []string `json:"acknowledgements,omitempty"`
}

var projectNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)

func (r AdoptionRequest) validate() error {
	if !projectNamePattern.MatchString(r.Project) {
		return fmt.Errorf("%w: project must be a Compose project name", deployment.ErrInvalid)
	}
	if r.Fingerprint != "" && len(r.Fingerprint) != 64 {
		return fmt.Errorf("%w: fingerprint must be a plan fingerprint", deployment.ErrInvalid)
	}
	if r.LocalAddress != "" {
		if _, err := netip.ParseAddr(r.LocalAddress); err != nil {
			return fmt.Errorf("%w: localAddress must be an IP address", deployment.ErrInvalid)
		}
	}
	if len(r.Acknowledgements) > 8 {
		return fmt.Errorf("%w: too many acknowledgements", deployment.ErrInvalid)
	}
	return nil
}

// AdoptionTransaction is the durable record of an adoption. It contains
// no secret; the rollback payload is in the protected vault.
type AdoptionTransaction struct {
	txn.Header
	Project        string `json:"project"`
	InstallationID string `json:"installationId"`
	Fingerprint    string `json:"fingerprint"`
	ServerVersion  string `json:"serverVersion"`
	// Containers are the source containers in stop order.
	Containers []AdoptedContainer `json:"containers"`
	// ImportedSecrets are the secrets this adoption created. A rollback
	// removes exactly these.
	ImportedSecrets []string `json:"importedSecrets,omitempty"`
	// Generation is the fenced Managed generation; FinalGeneration the
	// unfenced one written with the commit decision.
	Generation      uint64         `json:"generation,omitempty"`
	FinalGeneration uint64         `json:"finalGeneration,omitempty"`
	RecoveryPoint   *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Actor           *state.Actor   `json:"actor,omitempty"`
	FailureCode     string         `json:"failureCode,omitempty"`
	FailureMessage  string         `json:"failureMessage,omitempty"`
}

// AdoptedContainer names one source container.
type AdoptedContainer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Service string `json:"service"`
	Running bool   `json:"running"`
}

// AdoptionResult is the outcome of a finished adoption.
type AdoptionResult struct {
	ID             string         `json:"id"`
	JobID          string         `json:"jobId,omitempty"`
	Project        string         `json:"project"`
	InstallationID string         `json:"installationId"`
	ServerVersion  string         `json:"serverVersion"`
	Result         string         `json:"result"`
	Code           string         `json:"code,omitempty"`
	Message        string         `json:"message,omitempty"`
	RecoveryPoint  *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Actor          *state.Actor   `json:"actor,omitempty"`
	StartedAt      time.Time      `json:"startedAt"`
	FinishedAt     time.Time      `json:"finishedAt"`
}

type adoptionRecord struct{ AdoptionTransaction }

func (r *adoptionRecord) Head() *txn.Header { return &r.Header }

// adoptionVault is the protected rollback payload: the creation
// configuration of every source container and the value of every secret
// the adoption imports. It is written once, before the first change.
type adoptionVault struct {
	Specs   []runtime.ContainerSpec `json:"specs"`
	Secrets map[string]string       `json:"secrets"`
}

func (s *Supervisor) adoptionJournal() *txn.Journal[*adoptionRecord] {
	return txn.NewJournal(txn.StateRecord(s.store, state.RecordAdoptionTransaction), func() *adoptionRecord { return &adoptionRecord{} })
}

func (s *Supervisor) adoptionVault() *txn.Vault[adoptionVault] {
	return txn.NewVault[adoptionVault](s.secrets, secrets.AdoptionVault)
}

// PendingAdoption returns the unresolved adoption, or nil.
func (s *Supervisor) PendingAdoption() (*AdoptionTransaction, error) {
	record, err := s.adoptionJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &record.AdoptionTransaction, nil
}

// AdoptionHistory returns recent adoption outcomes, newest first.
func (s *Supervisor) AdoptionHistory() ([]AdoptionResult, error) {
	var history []AdoptionResult
	err := s.store.Record(state.RecordAdoptionHistory, &history)
	if errors.Is(err, state.ErrNotFound) {
		return nil, nil
	}
	return history, err
}

// DiscoverAdoption looks at the host without changing it.
func (s *Supervisor) DiscoverAdoption(ctx context.Context) (adoption.Discovery, error) {
	adopter := s.adopter()
	if adopter == nil {
		return adoption.Discovery{}, errors.New("the container runtime cannot inspect existing installations")
	}
	snapshot, err := adopter.Snapshot(ctx)
	if err != nil {
		return adoption.Discovery{}, &jobs.CodedError{Code: "docker_unavailable", Message: "The Docker Engine could not be inspected", Err: err}
	}
	return adoption.Discover(snapshot, s.policy, "tilecast"), nil
}

// PlanAdoption builds the read-only plan for one discovered project.
func (s *Supervisor) PlanAdoption(ctx context.Context, request AdoptionRequest) (adoption.Plan, error) {
	if err := request.validate(); err != nil {
		return adoption.Plan{}, err
	}
	plan, _, _, err := s.planAdoption(ctx, request)
	return plan, err
}

func (s *Supervisor) planAdoption(ctx context.Context, request AdoptionRequest) (adoption.Plan, adoption.Snapshot, adoption.NetworkInput, error) {
	adopter := s.adopter()
	if adopter == nil {
		return adoption.Plan{}, adoption.Snapshot{}, adoption.NetworkInput{}, errors.New("the container runtime cannot inspect existing installations")
	}
	snapshot, err := adopter.Snapshot(ctx)
	if err != nil {
		return adoption.Plan{}, snapshot, adoption.NetworkInput{}, &jobs.CodedError{Code: "docker_unavailable", Message: "The Docker Engine could not be inspected", Err: err}
	}
	discovery := adoption.Discover(snapshot, s.policy, "tilecast")
	inputs := adoption.Inputs{
		Project: request.Project, Platform: s.hostPlatform, MinimumVersion: MinimumAdoptableVersion,
		FreeBytes: -1, Now: time.Now(),
		Network: adoption.NetworkInput{LocalAddress: request.LocalAddress},
	}
	if report, err := s.inspectInterfaces(); err == nil {
		for _, iface := range report.Interfaces {
			for _, address := range iface.Addresses {
				if address.Usable {
					if parsed, err := netip.ParseAddr(address.Address); err == nil {
						inputs.Network.HostAddresses = append(inputs.Network.HostAddresses, parsed.Unmap())
					}
				}
			}
		}
	}
	if info, err := s.engine.Info(ctx); err == nil && info.RootDir != "" {
		inputs.FreeBytes = freeBytes(info.RootDir)
	}
	if candidate, ok := discovery.Find(request.Project); ok && candidate.Kind == adoption.KindContainer {
		if token := adoption.TunnelToken(snapshot, candidate); token != "" {
			if id, err := ParseTunnelToken(token); err == nil {
				inputs.Network.TunnelID = id
			}
		}
		server := findContainer(snapshot, candidate.Server)
		inputs.Release = s.matchRelease(ctx, server)
		inputs.Identity = s.sourceIdentity(ctx, server)
	}
	return adoption.BuildPlan(snapshot, discovery, inputs), snapshot, inputs.Network, nil
}

func findContainer(snapshot adoption.Snapshot, id string) adoption.Container {
	for _, container := range snapshot.Containers {
		if container.ID == id {
			return container
		}
	}
	return adoption.Container{}
}

// matchRelease finds the signed inventory whose Server digest is the
// digest of the running image. The tag is a hint, never trust: a tag
// such as stable is mutable, so only the digest decides.
func (s *Supervisor) matchRelease(ctx context.Context, server adoption.Container) *adoption.Release {
	digest := ""
	for _, candidate := range server.RepoDigests {
		name, value, ok := strings.Cut(candidate, "@")
		if ok && deployment.Repository(name) == s.policy.Repositories[deployment.ServiceServer] {
			digest = value
			break
		}
	}
	if digest == "" {
		return nil
	}
	var inventories []release.Inventory
	if name, _, _ := strings.Cut(server.Image, "@"); strings.Contains(name, ":") {
		tag := name[strings.LastIndex(name, ":")+1:]
		if deployment.ValidVersion(tag) {
			if inventory, err := s.releases.Inventory(ctx, tag); err == nil {
				inventories = append(inventories, inventory)
			}
		}
	}
	for _, channel := range []string{deployment.ChannelStable, deployment.ChannelBeta} {
		if inventory, err := s.releases.Resolve(ctx, channel, ""); err == nil {
			inventories = append(inventories, inventory)
		}
	}
	for _, inventory := range inventories {
		if deployment.Digest(inventory.Server.Image) != digest || !slices.Contains(inventory.Server.Platforms, s.hostPlatform) {
			continue
		}
		provenance, err := s.releases.VerifyServer(ctx, inventory)
		if err != nil {
			s.logger.Warn("verify the adopted Server image", "version", inventory.Version, "error", err)
			return nil
		}
		channel := deployment.ChannelStable
		if release.IsBeta(inventory.Version) {
			channel = deployment.ChannelBeta
		}
		found := &adoption.Release{
			Version: inventory.Version, Channel: channel,
			ServerImage: inventory.Server.Image, PostgresImage: inventory.Services.Postgres.Image,
			Record: deployment.ReleaseRecord{Verified: true, Commit: inventory.Commit, ServerSigner: provenance.Signer,
				VerifiedAt: time.Now().UTC().Truncate(time.Second), ServerCommit: inventory.ServerCommit},
			MinimumAdoptable: release.Compare(inventory.Version, MinimumAdoptableVersion) >= 0,
		}
		if proxy := inventory.Services.Proxy; proxy != nil && slices.Contains(proxy.Platforms, s.hostPlatform) {
			found.ProxyImage = proxy.Image
		}
		if tunnel := inventory.Services.Tunnel; tunnel != nil && slices.Contains(tunnel.Platforms, s.hostPlatform) {
			found.TunnelImage = tunnel.Image
		}
		return found
	}
	return nil
}

// sourceIdentity reads the identity of the running source Server on the
// host address its port is published on. It is a read-only request.
func (s *Supervisor) sourceIdentity(ctx context.Context, server adoption.Container) *adoption.Identity {
	for _, port := range server.Ports {
		if port.ContainerPort != deployment.ServerPort || port.Protocol != "tcp" || port.HostPort == 0 {
			continue
		}
		origin := "http://" + netip.AddrPortFrom(runtime.HostAddressOf(port.HostIP), uint16(port.HostPort)).String()
		probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		result, err := s.prober.Identity(probeCtx, IdentityRequest{Origin: origin, AllowLoopback: true})
		cancel()
		if err != nil || result.Status != 200 || result.Product != "tilecast" {
			continue
		}
		identity := &adoption.Identity{InstallationID: result.InstallationID, OrganizationName: result.OrganizationName}
		setupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		required, err := s.setup(setupCtx, origin)
		cancel()
		if err != nil || required {
			identity.InstallationID = ""
		}
		identity.Claimed = err == nil && !required
		return identity
	}
	return nil
}

// StartAdoption revalidates the reviewed plan and adopts the installation
// in a job.
func (s *Supervisor) StartAdoption(origin Origin, request AdoptionRequest) (state.Job, error) {
	if err := request.validate(); err != nil {
		return state.Job{}, err
	}
	if request.Fingerprint == "" {
		return state.Job{}, fmt.Errorf("%w: adoption needs the fingerprint of a reviewed plan", deployment.ErrInvalid)
	}
	if s.adopter() == nil || s.maint == nil {
		return state.Job{}, errors.New("the container runtime cannot adopt installations")
	}
	return s.jobs.Start(jobs.Request{Kind: JobAdoption, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.runAdoption(ctx, report, origin, request)
	})
}

func (s *Supervisor) runAdoption(ctx context.Context, report *jobs.Reporter, origin Origin, request AdoptionRequest) error {
	if err := s.pendingTransaction(); err != nil {
		return err
	}
	if _, err := s.store.Installation(); err == nil {
		return &jobs.CodedError{Code: "already_installed", Message: "This host already has a Tilecast Managed installation"}
	}
	report.Phase("checking", 2)
	plan, snapshot, network, err := s.planAdoption(ctx, request)
	if err != nil {
		return err
	}
	if plan.Fingerprint != request.Fingerprint {
		return &jobs.CodedError{Code: "plan_changed", Message: "The installation changed since the plan was made. Review a new plan"}
	}
	if !plan.Ready || plan.Desired == nil {
		return &jobs.CodedError{Code: "plan_blocked", Message: "The plan has blockers. Resolve them and review a new plan"}
	}
	if missing := plan.Missing(request.Acknowledgements); len(missing) > 0 {
		return &jobs.CodedError{Code: "acknowledgement_required", Message: "Acknowledge: " + missing[0].Message}
	}
	credentials, err := adoption.CredentialsFor(snapshot, plan.Candidate, network)
	if err != nil {
		return &jobs.CodedError{Code: "plan_changed", Message: "The installation changed since the plan was made", Err: err}
	}

	// Everything a rollback needs is captured before the first change.
	candidate := plan.Candidate
	order := []string{candidate.Server, candidate.Tunnel, candidate.Postgres}
	adopter := s.adopter()
	var specs []runtime.ContainerSpec
	var containers []AdoptedContainer
	for _, id := range order {
		if id == "" {
			continue
		}
		spec, err := adopter.CaptureContainer(ctx, id, candidate.Project)
		if err != nil {
			return &jobs.CodedError{Code: "capture_failed", Message: "The current containers could not be recorded. Nothing was changed", Err: err}
		}
		specs = append(specs, spec)
		containers = append(containers, AdoptedContainer{ID: spec.ID, Name: spec.Name, Service: spec.Config.Labels["com.docker.compose.service"], Running: spec.Running})
	}
	payload, imported, err := s.adoptionSecrets(credentials, plan.Desired)
	if err != nil {
		return err
	}
	payload.Specs = specs

	vault := s.adoptionVault()
	// A vault without a record is left from a crash before Begin.
	if err := vault.Discard(); err != nil {
		return &jobs.CodedError{Code: "secret_write_failed", Message: "A stale recovery record could not be removed", Err: err}
	}
	if err := vault.Seal(payload); err != nil {
		return &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be stored. Nothing was changed", Err: err}
	}
	record := &adoptionRecord{AdoptionTransaction{
		Header:  txn.Header{ID: uuid.NewString(), Kind: JobAdoption, JobID: report.JobID()},
		Project: candidate.Project, InstallationID: plan.Installation.ID, Fingerprint: plan.Fingerprint,
		ServerVersion: plan.Installation.ServerVersion, Containers: containers, ImportedSecrets: imported, Actor: origin.Actor,
	}}
	journal := s.adoptionJournal()
	if err := journal.Begin(record, AdoptionPrepared); err != nil {
		_ = vault.Discard()
		return &jobs.CodedError{Code: "state_write_failed", Message: "The adoption could not be recorded. Nothing was changed", Err: err}
	}
	if err := report.Checkpoint("adoption-prepared"); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}

	report.Phase("credentials", 8)
	if err := journal.Advance(record, AdoptionSecrets); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	for _, name := range imported {
		if err := s.secrets.Put(name, []byte(payload.Secrets[name])); err != nil && !s.secrets.IsExist(err) {
			return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "secret_write_failed", Message: "A credential could not be stored", Err: err})
		}
	}
	if _, err := s.store.SetMethod(state.MethodAdopting, ""); err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "state_write_failed", Message: "The installation could not be recorded", Err: err})
	}
	fenced := *plan.Desired
	fenced.Maintenance = deployment.MaintenanceUpdate
	generation, err := s.store.PutDesired(fenced, "adoption of Tilecast Container project "+candidate.Project)
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "state_write_failed", Message: "The Managed deployment could not be recorded", Err: err})
	}
	record.Generation = generation.Number
	if err := journal.Advance(record, AdoptionGeneration); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	_ = report.Generation(generation.Number)
	project, err := s.project(ctx, generation)
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "render_failed", Message: "The Managed deployment could not be prepared", Err: err})
	}
	progress := progressReporter{report: report}
	report.Phase("download", 12)
	if err := s.maint.Pull(ctx, project, progress); err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "download_failed", Message: "The Managed images could not be downloaded. Nothing was changed", Err: err})
	}

	// From here the Container installation stops.
	report.Phase("stopping", 20)
	if err := journal.Advance(record, AdoptionStoppingSource); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	for _, container := range record.Containers {
		if err := adopter.StopContainer(ctx, container.ID, record.Project, time.Minute); err != nil {
			return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "stop_failed", Message: "The Container services could not be stopped", Err: err})
		}
	}
	if err := journal.Advance(record, AdoptionRemovingSource); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	for _, container := range record.Containers {
		if err := adopter.RemoveStoppedContainer(ctx, container.ID, record.Project); err != nil {
			return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "stop_failed", Message: "The Container services could not be released", Err: err})
		}
	}

	// A backup of exactly the stopped installation, made by its own
	// Server image against its own database.
	report.Phase("backup", 30)
	if err := journal.Advance(record, AdoptionBackup); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	database, err := project.WithSelectedServices([]string{deployment.ServicePostgres})
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	if err := s.engine.Apply(ctx, database, progress, s.ApplyTimeout); err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "apply_failed", Message: "PostgreSQL did not start on the existing database volume", Err: err})
	}
	build, err := s.serverBuild(ctx, generation.Desired, project)
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "maintenance_unsupported", Message: "The Server image does not answer the maintenance interface", Err: err})
	}
	if build.Version != generation.Desired.ServerVersion || (generation.Desired.Release.ServerCommit != "" && build.Commit != generation.Desired.Release.ServerCommit) {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "build_identity_mismatch", Message: "The Server image reports a different build than its signed release"})
	}
	point, err := s.createRecoveryPoint(ctx, report, generation, project, record.InstallationID)
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	if err := s.verifyRecoveryPoint(ctx, generation, project, point); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	record.RecoveryPoint = point

	report.Phase("starting", 55)
	if err := journal.Advance(record, AdoptionStarting); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	return s.completeAdoption(ctx, report, record)
}

// adoptionSecrets prepares the values the adoption imports and names the
// ones it creates. A secret that exists already must hold the same value;
// anything else is a conflict this adoption does not resolve.
func (s *Supervisor) adoptionSecrets(credentials adoption.Credentials, desired *deployment.DesiredState) (adoptionVault, []string, error) {
	payload := adoptionVault{Secrets: map[string]string{}}
	random := func() (string, error) {
		buffer := make([]byte, 32)
		if _, err := rand.Read(buffer); err != nil {
			return "", err
		}
		return hex.EncodeToString(buffer), nil
	}
	values := map[string]string{secrets.PostgresPassword: credentials.PostgresPassword}
	key := credentials.PresentationNetworkKey
	if key == "" {
		var err error
		if key, err = random(); err != nil {
			return payload, nil, err
		}
	}
	values[secrets.PresentationNetworkKey] = key
	credential, err := random()
	if err != nil {
		return payload, nil, err
	}
	values[secrets.ServerCredential] = credential
	// The installation finished setup in Tilecast Container. Its setup
	// code expired before it was written, so no code can reopen setup.
	_, document, err := setupcode.Issue(time.Now().Add(-setupcode.TTL - time.Hour))
	if err != nil {
		return payload, nil, err
	}
	values[secrets.SetupCode] = string(document)
	if desired.Email != nil && desired.Email.PasswordSet {
		values[secrets.SMTPPassword] = credentials.SMTPPassword
	}
	if desired.Network != nil && desired.Network.Remote.TokenSet {
		values[secrets.TunnelToken] = credentials.TunnelToken
	}
	var imported []string
	for _, name := range slices.Sorted(mapKeys(values)) {
		existing, err := s.secrets.Read(name)
		switch {
		case errors.Is(err, secrets.ErrNotFound):
			imported = append(imported, name)
			payload.Secrets[name] = values[name]
		case err != nil:
			return payload, nil, &jobs.CodedError{Code: "secret_read_failed", Message: "The protected secret store could not be read", Err: err}
		case name == secrets.ServerCredential || name == secrets.SetupCode:
			// A Supervisor-generated value from an earlier attempt is
			// kept; it belongs to no other installation.
		case strings.TrimSpace(string(existing)) != values[name]:
			return payload, nil, &jobs.CodedError{Code: "secret_conflict", Message: "The protected store already holds a different " + name + ". Nothing was changed"}
		}
	}
	return payload, imported, nil
}

func mapKeys(m map[string]string) func(func(string) bool) {
	return func(yield func(string) bool) {
		for key := range m {
			if !yield(key) {
				return
			}
		}
	}
}

// completeAdoption starts the fenced Managed deployment, verifies it, and
// commits. A resumed transaction enters here too.
func (s *Supervisor) completeAdoption(ctx context.Context, report *jobs.Reporter, record *adoptionRecord) error {
	generation, err := s.store.Generation(record.Generation)
	if err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	if err := s.reconcileWith(ctx, report, generation, false); err != nil {
		return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "candidate_not_ready", Message: "The Managed services did not become ready", Err: err})
	}
	report.Phase("verifying", 80)
	if err := s.verifyCandidate(ctx, generation.Desired, record.InstallationID); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	if err := s.adoptionJournal().Advance(record, AdoptionVerified); err != nil {
		return s.rollbackAdoption(ctx, report, record, err)
	}
	return s.commitAdoption(ctx, report, record)
}

// commitAdoption records the commit decision together with the unfenced
// generation, then removes the fence. After the decision, recovery rolls
// forward only.
func (s *Supervisor) commitAdoption(ctx context.Context, report *jobs.Reporter, record *adoptionRecord) error {
	report.Phase("committing", 92)
	if record.FinalGeneration == 0 {
		candidate, err := s.store.Generation(record.Generation)
		if err != nil {
			return s.rollbackAdoption(ctx, report, record, err)
		}
		final := candidate.Desired
		final.Maintenance = ""
		if err := record.Decide(txn.Commit); err != nil {
			return err
		}
		record.Phase, record.UpdatedAt = AdoptionCommitting, time.Now().UTC()
		stored, err := s.store.PutDesiredAndRecord(candidate.Number, final, "commit adoption", state.RecordAdoptionTransaction, func(generation state.Generation) any {
			record.FinalGeneration = generation.Number
			return record
		})
		if err != nil {
			record.Decision = txn.Undecided
			record.FinalGeneration = 0
			return s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "state_write_failed", Message: "The adoption could not be committed", Err: err})
		}
		_ = report.Generation(stored.Number)
	}
	return s.finishAdoptionCommit(ctx, report, record)
}

func (s *Supervisor) finishAdoptionCommit(ctx context.Context, report *jobs.Reporter, record *adoptionRecord) error {
	final, err := s.store.Generation(record.FinalGeneration)
	if err != nil {
		return adoptionIncomplete("The committed deployment could not be read", err)
	}
	if err := s.reconcileWith(ctx, report, final, true); err != nil {
		return adoptionIncomplete("The Managed services did not restart without the fence", err)
	}
	if got := s.loopbackIdentity(ctx, final.Desired); got != record.InstallationID {
		return adoptionIncomplete("The Server reports a different installation identity", fmt.Errorf("identity %q", got))
	}
	if _, err := s.store.SetMethod(state.MethodAdopted, state.MethodAdopting, state.MethodAdopted); err != nil {
		return adoptionIncomplete("The installation could not be marked as adopted", err)
	}
	if err := s.adoptionVault().Discard(); err != nil {
		return adoptionIncomplete("The recovery record could not be removed", err)
	}
	if err := s.store.FinishRecord(state.RecordAdoptionTransaction, state.RecordAdoptionHistory, s.adoptionResult(record, AdoptionCommitted, nil), 20); err != nil {
		return adoptionIncomplete("The adoption could not be recorded as committed", err)
	}
	if report != nil {
		return report.Checkpoint("adoption-committed")
	}
	return nil
}

func adoptionIncomplete(message string, err error) error {
	return &jobs.CodedError{Code: "commit_incomplete", Message: message + ". The adoption is committed and its data is kept; run tilecast-admin adopt recover to finish it", Err: err}
}

func (s *Supervisor) adoptionResult(record *adoptionRecord, result string, cause error) AdoptionResult {
	entry := AdoptionResult{
		ID: record.ID, JobID: record.JobID, Project: record.Project, InstallationID: record.InstallationID,
		ServerVersion: record.ServerVersion, Result: result, RecoveryPoint: record.RecoveryPoint, Actor: record.Actor,
		StartedAt: record.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if cause != nil {
		entry.Code, entry.Message = updateFailure(cause)
	}
	return entry
}

// rollbackAdoption restores the Container installation: the Managed
// services stop, the source containers are created again from their
// recorded configuration, the imported secrets are removed, and the host
// is no longer a Managed installation. Volumes are never removed. The
// candidate ran the same Server image as the source, so the database
// schema is unchanged and the pre-adoption archive stays as evidence.
func (s *Supervisor) rollbackAdoption(ctx context.Context, report *jobs.Reporter, record *adoptionRecord, cause error) error {
	ctx = context.WithoutCancel(ctx)
	if !record.CanRollback() {
		return adoptionIncomplete("The adoption committed before the failure", cause)
	}
	if report != nil {
		report.Phase("rolling-back", 95)
	}
	code, message := updateFailure(cause)
	if record.FailureCode == "" {
		record.FailureCode, record.FailureMessage = code, message
	}
	journal := s.adoptionJournal()
	if err := journal.Decide(record, txn.Rollback, AdoptionRollingBack); err != nil {
		return s.adoptionRollbackFailed(record, err)
	}
	if err := s.restoreSource(ctx, record); err != nil {
		return s.adoptionRollbackFailed(record, err)
	}
	if err := s.store.FinishRecord(state.RecordAdoptionTransaction, state.RecordAdoptionHistory, s.adoptionResult(record, AdoptionRolledBack, cause), 20); err != nil {
		return s.adoptionRollbackFailed(record, err)
	}
	if err := s.adoptionVault().Discard(); err != nil {
		s.logger.Warn("remove the adoption recovery record", "error", err)
	}
	return &jobs.CodedError{Code: code, Message: message + ". The Container installation was restored", Err: cause}
}

func (s *Supervisor) adoptionRollbackFailed(record *adoptionRecord, err error) error {
	record.FailureMessage = strings.TrimSpace(record.FailureMessage + " Rollback: " + err.Error())
	if writeErr := s.adoptionJournal().Advance(record, AdoptionRollbackFailed); writeErr != nil {
		s.logger.Error("record the failed adoption rollback", "error", writeErr)
	}
	return &jobs.CodedError{Code: "rollback_failed", Message: "The Container installation could not be restored automatically. Its volumes, images, and recovery record are kept. Run tilecast-admin adopt recover", Err: err}
}

// restoreSource is idempotent: every step checks what already happened,
// so a rollback that a crash interrupted runs again from the start.
func (s *Supervisor) restoreSource(ctx context.Context, record *adoptionRecord) error {
	adopter := s.adopter()
	if adopter == nil {
		return errors.New("the container runtime cannot restore containers")
	}
	payload, err := s.adoptionVault().Open()
	if err != nil {
		return fmt.Errorf("open the adoption recovery record: %w", err)
	}
	if record.Generation != 0 {
		generation, err := s.store.Generation(record.Generation)
		if err != nil {
			return err
		}
		lifecycle, err := deployment.RenderLifecycle(ctx, generation.Desired, s.policy, s.paths.StateDir)
		if err != nil {
			return err
		}
		if err := adopter.Down(ctx, lifecycle, nil); err != nil {
			return fmt.Errorf("stop the Managed services: %w", err)
		}
	}
	// Create in dependency order: the database first.
	specs := slices.Clone(payload.Specs)
	slices.Reverse(specs)
	ids := map[string]string{}
	for _, spec := range specs {
		id, err := adopter.RecreateContainer(ctx, spec, record.Project)
		if err != nil {
			return err
		}
		ids[spec.ID] = id
	}
	deadline := time.Now().Add(3 * time.Minute)
	for _, spec := range specs {
		if !spec.Running {
			continue
		}
		for {
			running, health, err := adopter.ContainerHealth(ctx, ids[spec.ID], record.Project)
			if err == nil && running && (health == "" || health == "healthy") {
				break
			}
			if time.Now().After(deadline) {
				return fmt.Errorf("%s did not become healthy (running %v, health %q, %v)", spec.Name, running, health, err)
			}
			time.Sleep(2 * time.Second)
		}
	}
	for _, name := range record.ImportedSecrets {
		value := payload.Secrets[name]
		switch name {
		case secrets.SMTPPassword, secrets.TunnelToken:
			err = s.secrets.Remove(name)
		default:
			err = s.secrets.Discard(name, []byte(value))
		}
		if err != nil && !errors.Is(err, secrets.ErrNotFound) {
			return fmt.Errorf("remove the imported %s: %w", name, err)
		}
	}
	return s.store.Abandon()
}

// RecoverAdoptionNow resolves an interrupted adoption in a job: a
// committed adoption finishes, any other rolls back.
func (s *Supervisor) RecoverAdoptionNow(origin Origin) (state.Job, error) {
	record, err := s.adoptionJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return state.Job{}, ErrNoAdoption
	}
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobAdoptionRecover, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if record.Decision == txn.Commit && record.FinalGeneration != 0 {
			return s.finishAdoptionCommit(ctx, report, record)
		}
		err := s.rollbackAdoption(ctx, report, record, &jobs.CodedError{Code: "adoption_interrupted", Message: "The adoption was interrupted"})
		var coded *jobs.CodedError
		if errors.As(err, &coded) && coded.Code == "adoption_interrupted" {
			return nil
		}
		return err
	})
}

// ErrNoAdoption answers a recovery request without an adoption.
var ErrNoAdoption = errors.New("no adoption needs recovery")

// resumeAdoption starts the recovery of an interrupted adoption. It
// reports whether one is pending.
func (s *Supervisor) resumeAdoption() (bool, error) {
	pending, err := s.adoptionJournal().Pending()
	if !pending {
		return false, nil
	}
	if err != nil {
		return true, err
	}
	_, err = s.RecoverAdoptionNow(Local(RequesterSupervisor))
	return true, err
}

func freeBytes(path string) int64 {
	free, _, err := space(path)
	if err != nil || free > 1<<62 {
		return -1
	}
	return int64(free)
}
