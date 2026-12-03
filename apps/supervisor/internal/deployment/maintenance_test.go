package deployment

import (
	"context"
	"errors"
	"slices"
	"testing"
)

func TestMaintenanceProjectNarrowsTheServer(t *testing.T) {
	desired := testDesired()
	desired.Network.Remote = RemoteAccess{Mode: RemoteCloudflareTunnel, Hostname: "signage.example.org", TunnelID: "3f2c5a9e-8b1d-4c7e-9a6f-2d4e8b1c0a7f", TokenSet: true}
	desired = desired.WithNetwork(*desired.Network)
	secrets := testSecrets()
	secrets.TunnelToken = "token"
	project, err := Render(context.Background(), desired, secrets, DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	command, err := BackupCreate(ArchivePreUpdate)
	if err != nil {
		t.Fatal(err)
	}
	derived, err := MaintenanceProject(project, desired, DefaultPolicy(), command)
	if err != nil {
		t.Fatalf("MaintenanceProject: %v", err)
	}
	server := derived.Services[MaintenanceService]
	if len(server.Ports) != 0 {
		t.Fatalf("maintenance container publishes %d ports", len(server.Ports))
	}
	if len(server.Volumes) != 1 || server.Volumes[0].Source != "tilecast_data" {
		t.Fatalf("maintenance volumes = %+v", server.Volumes)
	}
	if _, ok := derived.Services[ServiceTunnel]; ok {
		t.Fatal("the tunnel must not run with a maintenance container")
	}
	if _, ok := derived.Environment[secretVariables["tunnel_token"]]; ok {
		t.Fatal("the tunnel token must not reach a maintenance project")
	}
	if _, ok := derived.Environment[secretVariables["supervisor_token"]]; ok {
		t.Fatal("the Server credential must not reach a maintenance project")
	}
	if !slices.Equal([]string(server.Command), []string{"backup", "create", "--json", "--kind", "pre_update"}) {
		t.Fatalf("command = %v", server.Command)
	}
	// The original project is unchanged.
	if len(project.Services[ServiceServer].Ports) == 0 || project.Services[ServiceTunnel].Name == "" {
		t.Fatal("deriving a maintenance project changed the deployment project")
	}
}

func TestMaintenanceCommandsAreClosed(t *testing.T) {
	for _, name := range []string{"../etc/passwd", "/data/backups/x.tar", "tilecast-backup-20261201T120000Z.tar;rm", "x.tar", ""} {
		if _, err := BackupVerify(name); !errors.Is(err, ErrInvalid) {
			t.Errorf("BackupVerify(%q) accepted", name)
		}
		if _, err := RestoreApply(name, false); !errors.Is(err, ErrInvalid) {
			t.Errorf("RestoreApply(%q) accepted", name)
		}
	}
	if _, err := BackupCreate("scheduled"); !errors.Is(err, ErrInvalid) {
		t.Fatal("BackupCreate accepted a kind outside the managed set")
	}
	restore, err := RestoreApply("tilecast-backup-20261201T120000Z-pre-update.tar", false)
	if err != nil {
		t.Fatal(err)
	}
	for _, arg := range restore.Args() {
		if arg == "--force" || arg == "--confirm-identity-mismatch" {
			t.Fatalf("restore passes %s", arg)
		}
	}
	if validMaintenanceArgs([]string{"restore", "apply", "--json", "--yes", "--force", "/data/backups/tilecast-backup-20261201T120000Z.tar"}) {
		t.Fatal("a restore with --force passed the closed set")
	}
	if validMaintenanceArgs([]string{"serve"}) {
		t.Fatal("serve passed the closed set")
	}
}

func TestStagedImportIsInTheClosedSet(t *testing.T) {
	const archive = "tilecast-backup-20261201T120000Z.tar"
	stage := ImportStageName()
	command, err := BackupImport(archive, stage)
	if err != nil || !validMaintenanceArgs(command.Args()) {
		t.Fatalf("safe import refused: %v", err)
	}
	for _, invalid := range []string{archive, "../" + archive, "tmp/import-unknown.partial", "/tmp/" + stage} {
		if _, err := BackupImport(archive, invalid); !errors.Is(err, ErrInvalid) {
			t.Errorf("invalid stage %q accepted", invalid)
		}
		args := command.Args()
		args[4] = BackupRootInServer + "/" + invalid
		if validMaintenanceArgs(args) {
			t.Errorf("invalid stage %q passed the closed set", invalid)
		}
	}
	args := command.Args()
	args[5] = BackupRootInServer + "/../" + archive
	if validMaintenanceArgs(args) {
		t.Fatal("archive destination escaped backup root")
	}
}

func TestMaintenanceFenceIsRendered(t *testing.T) {
	desired := testDesired()
	desired.Maintenance = MaintenanceUpdate
	project, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if value := project.Services[ServiceServer].Environment["TILECAST_MAINTENANCE_MODE"]; value == nil || *value != "update" {
		t.Fatalf("maintenance fence = %v", value)
	}
	desired.Maintenance = "restore"
	if err := desired.Validate(); !errors.Is(err, ErrInvalid) {
		t.Fatal("an unknown maintenance value was accepted")
	}
}

func TestRestoreOntoFreshIsInTheClosedSet(t *testing.T) {
	const id = "5b0b4b0e-1111-4111-8111-111111111111"
	command, err := RestoreOntoFresh("tilecast-backup-20261201T120000Z.tar", id, false)
	if err != nil {
		t.Fatal(err)
	}
	if !validMaintenanceArgs(command.Args()) {
		t.Fatalf("args %v are refused", command.Args())
	}
	if _, err := RestoreOntoFresh("tilecast-backup-20261201T120000Z.tar", "not-an-id", false); err == nil {
		t.Fatal("an invalid installation ID was accepted")
	}
	accepting, err := RestoreOntoFresh("tilecast-backup-20261201T120000Z.tar", id, true)
	if err != nil {
		t.Fatal(err)
	}
	if !validMaintenanceArgs(accepting.Args()) || !slices.Contains(accepting.Args(), "--confirm-unreadable-secrets") {
		t.Fatalf("args %v are refused or do not accept unreadable secrets", accepting.Args())
	}
	for _, args := range [][]string{
		// Only a restore onto a fresh installation accepts unreadable secrets.
		{"restore", "apply", "--json", "--yes", "--confirm-unreadable-secrets", BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
		{"restore", "apply", "--json", "--yes", "--skip-pre-restore-backup", "--confirm-unreadable-secrets", BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
		{"restore", "apply", "--json", "--yes", "--skip-pre-restore-backup", "--confirm-unreadable-secrets", "--expect-installation-id", id, BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
		{"restore", "apply", "--json", "--yes", "--expect-installation-id", id, BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
		{"restore", "apply", "--json", "--yes", "--skip-pre-restore-backup", "--expect-installation-id", "--force", BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
		{"restore", "apply", "--json", "--yes", "--skip-pre-restore-backup", "--confirm-identity-mismatch", id, BackupRootInServer + "/tilecast-backup-20261201T120000Z.tar"},
	} {
		if validMaintenanceArgs(args) {
			t.Fatalf("args %v are accepted", args)
		}
	}
}

func TestBackupFinalizeVerifiesOnlyAPartialArchive(t *testing.T) {
	const archive = "tilecast-backup-20261201T120000Z.tar"
	for _, register := range []bool{false, true} {
		command, err := BackupFinalize(archive, register)
		if err != nil {
			t.Fatal(err)
		}
		args := command.Args()
		if args[len(args)-1] != BackupRootInServer+"/"+archive+PartialSuffix || slices.Contains(args, "--register") != register {
			t.Fatalf("args = %v", args)
		}
		if !validMaintenanceArgs(args) {
			t.Fatalf("%v is not in the closed set", args)
		}
	}
	for _, args := range [][]string{
		{"backup", "verify", "--json", "--finalize", BackupRootInServer + "/" + archive},
		{"backup", "verify", "--json", "--finalize", "--force", BackupRootInServer + "/" + archive + PartialSuffix},
		{"backup", "verify", "--json", "--finalize", BackupRootInServer + "/../" + archive + PartialSuffix},
		{"backup", "verify", "--json", BackupRootInServer + "/" + archive + PartialSuffix},
	} {
		if validMaintenanceArgs(args) {
			t.Errorf("%v passed the closed set", args)
		}
	}
	if _, err := BackupFinalize(archive+PartialSuffix, false); !errors.Is(err, ErrInvalid) {
		t.Fatal("BackupFinalize accepted a partial name as the archive")
	}
}
