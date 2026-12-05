package supervisortest

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/compose-spec/compose-go/v2/types"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
)

// Maintenance is a scripted maintenance runtime. It keeps the archives of
// a fake Server volume and a fake database schema, so a test can observe
// that a rollback restored data and not only restarted a container.
type Maintenance struct {
	mu sync.Mutex
	// Calls records each maintenance command and copy.
	Calls []string
	// Builds maps a Server image to the build commit and schema it
	// reports.
	Builds map[string]Build
	// Volume holds the archives of the Server backup root.
	Volume map[string][]byte
	// Schema is the database schema version; a candidate that starts
	// migrates it, and a restore sets it to the archive's.
	Schema int64
	// Fail makes a command answer with an error event of this code.
	Fail map[string]string
	// Block, when set, holds a command until it is closed.
	Block map[string]chan struct{}
	// Restores counts completed restores.
	Restores int
	// Archives maps an archive to the installation it is of; others are
	// of InstallationID.
	Archives map[string]string
	// Accounts says the database has accounts, so a restore onto a fresh
	// installation is refused.
	Accounts bool
	// CurrentInstallationID models the database identity independently
	// from the command response and the running Server.
	CurrentInstallationID string
	// MissingSecretKeys are the plugin secret keys an archive needs that the
	// Server does not hold. A restore then needs --confirm-unreadable-secrets.
	MissingSecretKeys []string
	// RestoreArgs are the arguments of the last restore apply.
	RestoreArgs []string
	// LoseRestoreResult simulates committing a restore and losing its response.
	LoseRestoreResult bool
	Imported          map[string]map[string]any
	// OnRestore runs after a restore with the restored installation.
	OnRestore func(installation string)
	// Registered lists the archives that backup verify --register recorded
	// in the catalog.
	Registered []string
	pulls      []string
}

// Build is what a fake image reports.
type Build struct {
	Version string
	Commit  string
	Schema  int64
	// Features are the maintenance features the image reports.
	Features []string
}

// NewMaintenance returns a runtime whose installed image reports schema
// 100 and whose candidate image reports schema 101.
func NewMaintenance() *Maintenance {
	return &Maintenance{
		Builds: map[string]Build{
			Desired().Images.Server: {Version: "0.27.0", Commit: strings.Repeat("0123456789", 4), Schema: 100},
			CandidateServerImage:    {Version: "0.28.0", Commit: CandidateServerCommit, Schema: 101},
		},
		Volume: map[string][]byte{}, Schema: 100, Fail: map[string]string{}, Block: map[string]chan struct{}{},
		CurrentInstallationID: InstallationID, Imported: map[string]map[string]any{},
	}
}

// Candidate release values.
var (
	CandidateServerImage  = "ghcr.io/gbyo/tilecast-server:0.28.0@sha256:" + strings.Repeat("c", 64)
	CandidateServerCommit = strings.Repeat("fedcba9876", 4)
)

func (m *Maintenance) record(call string) {
	m.mu.Lock()
	m.Calls = append(m.Calls, call)
	m.mu.Unlock()
}

// CallList returns the recorded calls.
func (m *Maintenance) CallList() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.Calls...)
}

// Migrate is what a fake candidate Server does when it starts.
func (m *Maintenance) Migrate(image string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if build, ok := m.Builds[image]; ok && build.Schema > m.Schema {
		m.Schema = build.Schema
	}
}

// CurrentSchema returns the fake database schema.
func (m *Maintenance) CurrentSchema() int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.Schema
}

// Pull implements supervisor.Maintenance.
func (m *Maintenance) Pull(_ context.Context, project *types.Project, _ runtime.Progress) error {
	m.record("pull " + project.Services[deployment.ServiceServer].Image)
	if code := m.failure("pull " + project.Services[deployment.ServiceServer].Image); code != "" {
		return errors.New(code)
	}
	return nil
}

func (m *Maintenance) failure(name string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.Fail[name]
}

// RunMaintenance implements supervisor.Maintenance.
func (m *Maintenance) RunMaintenance(ctx context.Context, project *types.Project, desired deployment.DesiredState, policy deployment.Policy, line func([]byte)) (runtime.MaintenanceResult, error) {
	if err := deployment.CheckMaintenanceProject(project, desired, policy); err != nil {
		return runtime.MaintenanceResult{}, err
	}
	server := project.Services[deployment.MaintenanceService]
	args := []string(server.Command)
	name := args[0] + " " + args[1]
	m.record(name + " " + server.Image)
	m.mu.Lock()
	block := m.Block[name]
	m.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return runtime.MaintenanceResult{}, ctx.Err()
		}
	}
	emit := func(value map[string]any) {
		raw, _ := json.Marshal(value)
		line(raw)
	}
	if code := m.failure(name); code != "" {
		emit(map[string]any{"type": "error", "code": code, "message": "scripted failure of " + name})
		return runtime.MaintenanceResult{ExitCode: 1}, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	build := m.Builds[server.Image]
	archive := func(fileName string, data []byte, schema int64) map[string]any {
		sum := sha256.Sum256(data)
		installation := InstallationID
		if id, ok := m.Archives[fileName]; ok {
			installation = id
		}
		return map[string]any{
			"fileName": fileName, "sizeBytes": len(data), "archiveSha256": hex.EncodeToString(sum[:]),
			"tilecastVersion": build.Version, "schemaVersion": schema, "installationId": installation,
			"createdAt": time.Now().UTC().Format(time.RFC3339),
		}
	}
	switch name {
	case "maintenance info":
		emit(map[string]any{"type": "result", "interface": 1, "version": build.Version, "commit": build.Commit, "schemaVersion": build.Schema, "features": build.Features})
	case "maintenance database-status", "maintenance recover-restore":
		emit(map[string]any{"type": "result", "currentInstallationId": m.CurrentInstallationID, "currentSchemaVersion": m.Schema, "binarySchemaVersion": build.Schema})
	case "backup create":
		fileName := fmt.Sprintf("tilecast-backup-%sZ-pre-update.tar", time.Now().UTC().Format("20060102T150405"))
		data := []byte(fmt.Sprintf("archive schema=%d at %s", m.Schema, time.Now().UTC().Format(time.RFC3339Nano)))
		m.Volume[fileName] = data
		emit(map[string]any{"type": "progress", "phase": "database_snapshot", "percent": 10})
		emit(map[string]any{"type": "result", "archive": archive(fileName, data, m.Schema)})
	case "backup verify", "restore verify", "backup import":
		finalize, register := slices.Contains(args, "--finalize"), slices.Contains(args, "--register")
		if (finalize || register) && !slices.Contains(build.Features, deployment.FeatureArchiveFinalize) {
			emit(map[string]any{"type": "error", "code": "usage", "message": "unknown flag"})
			return runtime.MaintenanceResult{ExitCode: 2}, nil
		}
		fileName := strings.TrimPrefix(args[len(args)-1], deployment.BackupRootInServer+"/")
		source := fileName
		if name == "backup import" {
			source = strings.TrimPrefix(args[4], deployment.BackupRootInServer+"/")
			defer delete(m.Volume, source)
		}
		data, ok := m.Volume[source]
		if !ok {
			emit(map[string]any{"type": "error", "code": "verification_failed", "message": "archive missing"})
			return runtime.MaintenanceResult{ExitCode: 1}, nil
		}
		if bytes.HasPrefix(data, []byte("corrupt")) {
			emit(map[string]any{"type": "error", "code": "verification_failed", "message": "checksum mismatch"})
			return runtime.MaintenanceResult{ExitCode: 1}, nil
		}
		if finalize {
			final := strings.TrimSuffix(fileName, deployment.PartialSuffix)
			delete(m.Volume, fileName)
			m.Volume[final] = data
			fileName = final
		}
		if register {
			m.Registered = append(m.Registered, fileName)
		}
		entry := archive(fileName, data, schemaOf(data))
		if name == "backup import" {
			if schemaOf(data) == 0 || schemaOf(data) > build.Schema {
				emit(map[string]any{"type": "error", "code": "verification_failed", "message": "invalid archive"})
				return runtime.MaintenanceResult{ExitCode: 1}, nil
			}
			if _, exists := m.Volume[fileName]; exists {
				emit(map[string]any{"type": "error", "code": "archive_exists", "message": "archive already exists"})
				return runtime.MaintenanceResult{ExitCode: 1}, nil
			}
			m.Volume[fileName] = data
			entry["id"] = "a9d2c686-3ef2-4a88-a82d-9230309c399d"
			entry["status"] = "complete"
			entry["kind"] = "imported"
			entry["verification"] = "verified"
			m.Imported[fileName] = entry
		}
		result := map[string]any{"type": "result", "archive": entry, "currentInstallationId": m.CurrentInstallationID, "currentSchemaVersion": m.Schema, "binarySchemaVersion": build.Schema}
		if name == "restore verify" && slices.Contains(build.Features, deployment.FeatureUnreadableSecrets) {
			missing := append([]string{}, m.MissingSecretKeys...)
			result["pluginSecrets"] = map[string]any{"requiredKekIds": missing, "missingKekIds": missing, "unreadable": []any{}}
		}
		emit(result)
	case "restore apply":
		fileName := strings.TrimPrefix(args[len(args)-1], deployment.BackupRootInServer+"/")
		data, ok := m.Volume[fileName]
		if !ok {
			emit(map[string]any{"type": "error", "code": "restore_failed", "message": "archive missing"})
			return runtime.MaintenanceResult{ExitCode: 1}, nil
		}
		m.RestoreArgs = slices.Clone(args)
		for _, arg := range args {
			if arg == "--force" || arg == "--confirm-identity-mismatch" {
				return runtime.MaintenanceResult{}, errors.New("a restore must never be forced")
			}
		}
		if len(m.MissingSecretKeys) > 0 && !slices.Contains(args, "--confirm-unreadable-secrets") {
			emit(map[string]any{"type": "error", "code": "unreadable_secrets", "message": "the archive's plugin secrets need keys this server does not hold"})
			return runtime.MaintenanceResult{ExitCode: 1}, nil
		}
		installation := InstallationID
		if id, ok := m.Archives[fileName]; ok {
			installation = id
		}
		if index := slices.Index(args, "--expect-installation-id"); index >= 0 {
			if !slices.Contains(build.Features, deployment.FeatureExpectedIdentity) {
				emit(map[string]any{"type": "error", "code": "usage", "message": "unknown flag"})
				return runtime.MaintenanceResult{ExitCode: 2}, nil
			}
			if args[index+1] != installation {
				emit(map[string]any{"type": "error", "code": "unexpected_identity", "message": "archive is not of the expected installation"})
				return runtime.MaintenanceResult{ExitCode: 1}, nil
			}
			if m.Accounts {
				emit(map[string]any{"type": "error", "code": "installation_in_use", "message": "only an installation without accounts"})
				return runtime.MaintenanceResult{ExitCode: 1}, nil
			}
		} else if installation != InstallationID {
			emit(map[string]any{"type": "error", "code": "identity_mismatch", "message": "archive belongs to a different installation"})
			return runtime.MaintenanceResult{ExitCode: 1}, nil
		}
		m.Schema = schemaOf(data)
		m.Restores++
		m.CurrentInstallationID = installation
		if m.OnRestore != nil {
			m.OnRestore(installation)
		}
		if m.LoseRestoreResult {
			return runtime.MaintenanceResult{}, errors.New("lost restore response")
		}
		emit(map[string]any{"type": "result", "archive": archive(fileName, data, m.Schema)})
	case "backup list":
		entries := []any{}
		for _, entry := range m.Imported {
			entries = append(entries, entry)
		}
		emit(map[string]any{"type": "result", "archives": entries})
	default:
		return runtime.MaintenanceResult{ExitCode: 2}, nil
	}
	return runtime.MaintenanceResult{}, nil
}

func schemaOf(data []byte) int64 {
	var schema int64
	_, _ = fmt.Sscanf(string(data), "archive schema=%d", &schema)
	return schema
}

// ImagePresent implements supervisor.Maintenance.
func (m *Maintenance) ImagePresent(context.Context, string) (bool, error) { return true, nil }

// VolumeSizes implements supervisor.Maintenance.
func (m *Maintenance) VolumeSizes(context.Context, string, []string) (map[string]int64, error) {
	return map[string]int64{"tilecast_data": 1 << 20, "postgres_data": 1 << 20}, nil
}

// CopyArchiveFrom implements supervisor.Maintenance.
func (m *Maintenance) CopyArchiveFrom(_ context.Context, _, archive string) (io.ReadCloser, int64, error) {
	m.record("copy-from " + archive)
	m.mu.Lock()
	defer m.mu.Unlock()
	data, ok := m.Volume[archive]
	if !ok {
		return nil, 0, runtime.ErrArchiveMissing
	}
	return io.NopCloser(bytes.NewReader(data)), int64(len(data)), nil
}

// CopyArchiveTo implements supervisor.Maintenance.
func (m *Maintenance) CopyArchiveTo(_ context.Context, _, archive string, size int64, content io.Reader) error {
	m.record("copy-to " + archive)
	data, err := io.ReadAll(io.LimitReader(content, size))
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.Volume[archive] = data
	m.mu.Unlock()
	return nil
}

// Releases is a scripted release source.
type Releases struct {
	mu                  sync.Mutex
	Offered             release.Inventory
	Listed              map[string]release.Inventory
	Err                 error
	VerifyErr           error
	PackageVerifyErrors map[string]error
	Resolves            int
}

// CandidateInventory is a signed release 0.28.0 for linux/amd64 that keeps
// the installed PostgreSQL image.
func CandidateInventory() release.Inventory {
	installed := Desired()
	return release.Inventory{
		SchemaVersion: 1, Version: "0.28.0", Channel: deployment.ChannelStable,
		Commit: strings.Repeat("abcdef0123", 4), ServerCommit: CandidateServerCommit,
		Server: release.Image{Image: CandidateServerImage, Platforms: []string{"linux/amd64"}},
		Services: release.Services{
			Postgres: release.Image{Image: installed.Images.Postgres, Platforms: []string{"linux/amd64"}},
			Proxy:    &release.Image{Image: ProxyImage, Platforms: []string{"linux/amd64"}},
			Tunnel:   &release.Image{Image: TunnelImage, Platforms: []string{"linux/amd64"}},
		},
		Supervisor: release.Supervisor{Packages: []release.Package{{
			Platform: "linux/amd64", Format: "deb", URL: release.SupervisorPackageURL("0.28.0", "linux/amd64"),
			SHA256: strings.Repeat("d", 64), SizeBytes: 1024,
		}}},
		Compatibility: release.Compatibility{DeploymentSchema: 2, SupervisorProtocol: 1, MinimumUpgradeFrom: "0.26.0"},
		Notes:         &release.Notes{Summary: "Bug fixes.", URL: "https://github.com/gbyo/tilecast/releases/tag/v0.28.0"},
	}
}

// Resolve implements supervisor.ReleaseSource.
func (r *Releases) Resolve(_ context.Context, _, pinned string) (release.Inventory, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Resolves++
	if r.Err != nil {
		return release.Inventory{}, r.Err
	}
	if pinned != "" {
		if inventory, ok := r.Listed[pinned]; ok {
			return inventory, nil
		}
		if pinned == r.Offered.Version {
			return r.Offered, nil
		}
		return release.Inventory{}, release.ErrUnknownRelease
	}
	return r.Offered, nil
}

// Inventory implements supervisor.ReleaseSource.
func (r *Releases) Inventory(ctx context.Context, version string) (release.Inventory, error) {
	return r.Resolve(ctx, "", version)
}

// VerifyServer implements supervisor.ReleaseSource.
func (r *Releases) VerifyServer(context.Context, release.Inventory) (release.Provenance, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.VerifyErr != nil {
		return release.Provenance{}, r.VerifyErr
	}
	return release.Provenance{Signer: "https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main"}, nil
}

// Hold makes command wait until gate closes.
func (m *Maintenance) Hold(command string, gate chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Block[command] = gate
}

// ReleaseHolds removes every hold for later calls.
func (m *Maintenance) ReleaseHolds() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Block = map[string]chan struct{}{}
}

// SetFailure scripts or clears a failure of command.
func (m *Maintenance) SetFailure(command, code string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if code == "" {
		delete(m.Fail, command)
		return
	}
	m.Fail[command] = code
}

// RestoreCount returns the number of completed restores.
func (m *Maintenance) RestoreCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.Restores
}

// VerifyPackage implements supervisor.ReleaseSource.
func (r *Releases) VerifyPackage(_ context.Context, inventory release.Inventory, _ string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.PackageVerifyErrors[inventory.Version]
}
