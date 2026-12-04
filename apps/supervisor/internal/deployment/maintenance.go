package deployment

import (
	"fmt"
	"github.com/google/uuid"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/docker/compose/v5/pkg/api"
)

// A maintenance container runs one fixed Tilecast Server command with the
// verified Server image of a generation: a backup, an archive check, or a
// restore. It exists because the database and media are consistent only
// through the Server's own backup engine, and a restore must not run while
// a Server holds the database. It is not a general command channel: the
// command set is closed, every argument is typed, and the container is the
// Server service with less access.

// MaintenanceLabel marks a maintenance container.
const MaintenanceLabel = "org.tilecast.maintenance"

// MaintenanceService is the service a maintenance container runs as.
const MaintenanceService = ServiceServer

// BackupRootInServer is the archive directory in the Server container.
const BackupRootInServer = "/data/backups"

// ArchiveKind is the kind a maintenance backup records.
type ArchiveKind string

// Archive kinds the Supervisor may request.
const (
	ArchiveManual    ArchiveKind = "manual"
	ArchivePreUpdate ArchiveKind = "pre_update"
)

// archiveNamePattern is the name the Server gives an archive. A name from
// a request or a snapshot must match it before it becomes a path.
var archiveNamePattern = regexp.MustCompile(`^tilecast-backup-[0-9]{8}T[0-9]{6}Z(-pre-restore|-pre-update)?\.tar$`)

// ValidArchiveName reports whether name is an archive name the Server
// writes. It never contains a directory.
func ValidArchiveName(name string) bool { return archiveNamePattern.MatchString(name) }

// MaintenanceCommand is one command of the closed set.
type MaintenanceCommand struct {
	name string
	args []string
}

// Name is the operation, for logs and job records.
func (c MaintenanceCommand) Name() string { return c.name }

// Args are the arguments after the image entry point.
func (c MaintenanceCommand) Args() []string { return slices.Clone(c.args) }

// MaintenanceInfo reads the maintenance interface of the image.
func MaintenanceInfo() MaintenanceCommand {
	return MaintenanceCommand{name: "maintenance-info", args: []string{"maintenance", "info", "--json"}}
}

func DatabaseStatus() MaintenanceCommand {
	return MaintenanceCommand{name: "database-status", args: []string{"maintenance", "database-status", "--json"}}
}

func RecoverRestore() MaintenanceCommand {
	return MaintenanceCommand{name: "recover-restore", args: []string{"maintenance", "recover-restore", "--json"}}
}

// ImportStageName reserves a private filename in the backup workspace.
func ImportStageName() string { return "tmp/import-" + uuid.NewString() + ".partial" }

var importStagePattern = regexp.MustCompile(`^tmp/import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.partial$`)

// ValidImportStageName accepts only the Supervisor's temporary import paths.
func ValidImportStageName(name string) bool { return importStagePattern.MatchString(name) }

// BackupImport verifies a staged archive, publishes it without replacing
// an existing archive, and registers it in the catalog.
func BackupImport(archive, stage string) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) || !ValidImportStageName(stage) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive or import stage name", ErrInvalid)
	}
	return MaintenanceCommand{name: "backup-import", args: []string{"backup", "import", "--json", "--staged", BackupRootInServer + "/" + stage, BackupRootInServer + "/" + archive}}, nil
}

// BackupCreate makes a full archive with the Server's backup engine.
func BackupCreate(kind ArchiveKind) (MaintenanceCommand, error) {
	switch kind {
	case ArchiveManual, ArchivePreUpdate:
	default:
		return MaintenanceCommand{}, fmt.Errorf("%w: archive kind %q", ErrInvalid, kind)
	}
	return MaintenanceCommand{name: "backup-create", args: []string{"backup", "create", "--json", "--kind", string(kind)}}, nil
}

// BackupList lists the archive catalog. It reconciles the catalog with
// the backup root first, so an archive placed there appears.
func BackupList() MaintenanceCommand {
	return MaintenanceCommand{name: "backup-list", args: []string{"backup", "list", "--json"}}
}

// BackupVerify checks every checksum of an archive in the backup root.
func BackupVerify(archive string) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive name %q", ErrInvalid, archive)
	}
	return MaintenanceCommand{name: "backup-verify", args: []string{"backup", "verify", "--json", BackupRootInServer + "/" + archive}}, nil
}

// PartialSuffix marks an archive that is still being copied into the
// backup root. The Server catalog ignores such a file, so an interrupted
// copy never appears as an archive.
const PartialSuffix = ".partial"

// FeatureArchiveFinalize is the maintenance feature of BackupFinalize.
const FeatureArchiveFinalize = "archive-finalize"

// ValidPartialName reports whether name is the partial name of an archive.
func ValidPartialName(name string) bool {
	archive, ok := strings.CutSuffix(name, PartialSuffix)
	return ok && ValidArchiveName(archive)
}

// BackupFinalize verifies the partial copy of archive and, only when every
// checksum passes, renames it to the archive name. register also records
// it in the catalog as a verified archive, so Studio can restore it. It
// needs the Server feature FeatureArchiveFinalize.
func BackupFinalize(archive string, register bool) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive name %q", ErrInvalid, archive)
	}
	args := []string{"backup", "verify", "--json", "--finalize"}
	if register {
		args = append(args, "--register")
	}
	return MaintenanceCommand{name: "backup-finalize", args: append(args, BackupRootInServer+"/"+archive+PartialSuffix)}, nil
}

// RestorePlan verifies an archive and compares it with the database.
func RestorePlan(archive string) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive name %q", ErrInvalid, archive)
	}
	return MaintenanceCommand{name: "restore-plan", args: []string{"restore", "verify", "--json", BackupRootInServer + "/" + archive}}, nil
}

// RestoreApply restores an archive. It never passes --force, so the
// restore refuses while a Server holds the database advisory lock, and
// never --confirm-identity-mismatch, so an archive of another installation
// is refused. preRestoreBackup keeps the Server's own safety archive of
// the state it replaces.
func RestoreApply(archive string, preRestoreBackup bool) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive name %q", ErrInvalid, archive)
	}
	args := []string{"restore", "apply", "--json", "--yes"}
	if !preRestoreBackup {
		args = append(args, "--skip-pre-restore-backup")
	}
	return MaintenanceCommand{name: "restore-apply", args: append(args, BackupRootInServer+"/"+archive)}, nil
}

// RestoreOntoFresh restores the archive of installation onto an
// installation without accounts, which takes the archive's identity. It
// is the restore of a replacement host. The Server refuses it when the
// archive is of another installation or the current one has accounts, so
// it never replaces an installation in use. It needs the Server feature
// FeatureExpectedIdentity. acceptUnreadableSecrets lets the restore go on
// when the archive's plugin secrets need keys the replacement host does not
// hold; those secrets then need new values. It needs the Server feature
// FeatureUnreadableSecrets.
func RestoreOntoFresh(archive, installation string, acceptUnreadableSecrets bool) (MaintenanceCommand, error) {
	if !ValidArchiveName(archive) {
		return MaintenanceCommand{}, fmt.Errorf("%w: archive name %q", ErrInvalid, archive)
	}
	if _, err := uuid.Parse(installation); err != nil {
		return MaintenanceCommand{}, fmt.Errorf("%w: installation ID", ErrInvalid)
	}
	args := []string{"restore", "apply", "--json", "--yes", "--skip-pre-restore-backup", "--expect-installation-id", installation}
	if acceptUnreadableSecrets {
		args = append(args, "--confirm-unreadable-secrets")
	}
	return MaintenanceCommand{name: "restore-onto-fresh", args: append(args, BackupRootInServer+"/"+archive)}, nil
}

// FeatureExpectedIdentity is the maintenance feature of RestoreOntoFresh.
const FeatureExpectedIdentity = "restore-expected-identity"
const FeatureRestoreOutcome = "restore-outcome"
const FeatureStagedImport = "backup-staged-import"

// FeatureUnreadableSecrets is the maintenance feature that reports the
// plugin secret keys an archive needs and accepts
// --confirm-unreadable-secrets on a restore onto a fresh installation.
const FeatureUnreadableSecrets = "restore-unreadable-secrets"

// maintenanceCommands is the closed set, checked again on the rendered
// project, so a constructed command cannot reach the Engine.
func validMaintenanceArgs(args []string) bool {
	switch {
	case slices.Equal(args, MaintenanceInfo().args), slices.Equal(args, BackupList().args), slices.Equal(args, DatabaseStatus().args), slices.Equal(args, RecoverRestore().args):
		return true
	case len(args) == 5 && args[0] == "backup" && args[1] == "create" && args[2] == "--json" && args[3] == "--kind":
		return args[4] == string(ArchiveManual) || args[4] == string(ArchivePreUpdate)
	case len(args) == 6 && args[0] == "backup" && args[1] == "import" && args[2] == "--json" && args[3] == "--staged":
		stage, ok := strings.CutPrefix(args[4], BackupRootInServer+"/")
		return ok && ValidImportStageName(stage) && archivePath(args[5])
	case len(args) == 4 && (args[0] == "backup" && args[1] == "verify" || args[0] == "restore" && args[1] == "verify") && args[2] == "--json":
		return archivePath(args[3])
	case (len(args) == 5 || len(args) == 6) && args[0] == "backup" && args[1] == "verify" && args[2] == "--json" && args[3] == "--finalize":
		if len(args) == 6 && args[4] != "--register" {
			return false
		}
		name, ok := strings.CutPrefix(args[len(args)-1], BackupRootInServer+"/")
		return ok && ValidPartialName(name)
	case len(args) >= 5 && args[0] == "restore" && args[1] == "apply" && args[2] == "--json" && args[3] == "--yes":
		rest := args[4:]
		if len(rest) >= 2 && rest[0] == "--skip-pre-restore-backup" {
			rest = rest[1:]
			if len(rest) >= 3 && rest[0] == "--expect-installation-id" {
				if _, err := uuid.Parse(rest[1]); err != nil || len(rest[1]) != 36 {
					return false
				}
				rest = rest[2:]
				if len(rest) == 2 && rest[0] == "--confirm-unreadable-secrets" {
					rest = rest[1:]
				}
			}
		}
		return len(rest) == 1 && archivePath(rest[0])
	}
	return false
}

func archivePath(path string) bool {
	name, ok := strings.CutPrefix(path, BackupRootInServer+"/")
	return ok && ValidArchiveName(name)
}

// MaintenanceProject derives the project of a maintenance container from
// a rendered project. The Server service keeps its image, user, secrets,
// and data volume. It loses its published ports, the Supervisor socket
// mount, every network except the internal backend network, its health
// check, and its restart policy. The optional ingress services are
// removed. The result is checked before it is returned.
func MaintenanceProject(project *types.Project, desired DesiredState, policy Policy, command MaintenanceCommand) (*types.Project, error) {
	if !validMaintenanceArgs(command.args) {
		return nil, fmt.Errorf("%w: maintenance command is not in the managed set", ErrInvalid)
	}
	if err := checkProject(project, desired, policy, true); err != nil {
		return nil, err
	}
	derived, err := project.WithSelectedServices([]string{ServicePostgres, ServiceServer})
	if err != nil {
		return nil, err
	}
	derived.DisabledServices = nil
	server := derived.Services[MaintenanceService]
	server.Ports = nil
	server.Networks = map[string]*types.ServiceNetworkConfig{"backend": nil}
	server.HealthCheck = &types.HealthCheckConfig{Disable: true}
	server.Restart = types.RestartPolicyNo
	server.DependsOn = nil
	volumes := server.Volumes[:0:0]
	for _, volume := range server.Volumes {
		if volume.Type == types.VolumeTypeVolume && volume.Source == "tilecast_data" {
			volumes = append(volumes, volume)
		}
	}
	server.Volumes = volumes
	// The maintenance command needs no Supervisor socket.
	delete(server.Environment, "TILECAST_SUPERVISOR_SOCKET")
	delete(server.Environment, "TILECAST_SUPERVISOR_TOKEN_FILE")
	secrets := server.Secrets[:0:0]
	for _, secret := range server.Secrets {
		if secret.Source != "supervisor_token" {
			secrets = append(secrets, secret)
		}
	}
	server.Secrets = secrets
	server.Labels = server.Labels.Add(MaintenanceLabel, command.name)
	server.CustomLabels = maps.Clone(server.CustomLabels)
	server.CustomLabels[api.OneoffLabel] = "True"
	server.Command = command.Args()
	derived.Services[MaintenanceService] = server
	derived = derived.WithoutUnnecessaryResources()
	derived.Environment = maps.Clone(project.Environment)
	delete(derived.Environment, secretVariables["supervisor_token"])
	delete(derived.Environment, secretVariables["tunnel_token"])
	if err := CheckMaintenanceProject(derived, desired, policy); err != nil {
		return nil, err
	}
	return derived, nil
}

// CheckMaintenanceProject refuses a maintenance project with anything more
// than the derivation allows.
func CheckMaintenanceProject(project *types.Project, desired DesiredState, policy Policy) error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	if project.Name != desired.ProjectName {
		add("project name %q does not match %q", project.Name, desired.ProjectName)
	}
	if names := slices.Sorted(maps.Keys(project.Services)); !slices.Equal(names, []string{ServicePostgres, ServiceServer}) {
		add("services %v are not the maintenance set", names)
	}
	if names := slices.Sorted(maps.Keys(project.Networks)); !slices.Equal(names, []string{"backend"}) {
		add("networks %v are not the maintenance set", names)
	}
	if network := project.Networks["backend"]; !network.Internal {
		add("the backend network must be internal")
	}
	server, ok := project.Services[MaintenanceService]
	if !ok {
		return fmt.Errorf("%w: maintenance project has no server", ErrInvalid)
	}
	if server.Image != desired.Images.Server || Repository(server.Image) != policy.Repositories[ServiceServer] {
		add("maintenance image %q is not the desired Server image", server.Image)
	}
	if !validMaintenanceArgs(server.Command) {
		add("maintenance command is not in the managed set")
	}
	if server.Entrypoint != nil || server.User != "" || server.Privileged || len(server.CapAdd) > 0 || len(server.Devices) > 0 {
		add("maintenance container must use the image entry point and user without privileges")
	}
	if !slices.Equal(server.CapDrop, []string{"ALL"}) || !slices.Equal(server.SecurityOpt, []string{"no-new-privileges:true"}) {
		add("maintenance container must drop every capability")
	}
	if server.NetworkMode != "" || server.Pid != "" || server.Ipc != "" || len(server.VolumesFrom) > 0 || len(server.ExtraHosts) > 0 || len(server.Tmpfs) > 0 {
		add("maintenance container uses a field the managed project does not allow")
	}
	if len(server.Ports) > 0 || len(server.Expose) > 0 {
		add("maintenance container must not publish ports")
	}
	if names := slices.Sorted(maps.Keys(server.Networks)); !slices.Equal(names, []string{"backend"}) {
		add("maintenance networks %v are not allowed", names)
	}
	if len(server.Volumes) != 1 || server.Volumes[0].Type != types.VolumeTypeVolume || server.Volumes[0].Source != "tilecast_data" || server.Volumes[0].Target != "/data" {
		add("maintenance container may mount only the Tilecast data volume")
	}
	for _, secret := range server.Secrets {
		if secret.Source == "supervisor_token" || secret.Source == "tunnel_token" || secret.Source == "postgres_password" {
			add("maintenance container must not receive the %s secret", secret.Source)
		}
	}
	for key, value := range server.Environment {
		if want, carried := desired.Settings[key]; carried {
			if value == nil || *value != want {
				add("maintenance setting %s does not match the desired state", key)
			}
			continue
		}
		if !slices.Contains(serverEnvironment, key) || key == "TILECAST_SUPERVISOR_SOCKET" || key == "TILECAST_SUPERVISOR_TOKEN_FILE" {
			add("maintenance environment variable %s is not allowed", key)
		}
	}
	if server.Labels[ManagedLabel] != "true" || server.Labels[MaintenanceLabel] == "" {
		add("maintenance container is missing its labels")
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: maintenance project refused: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	return nil
}
