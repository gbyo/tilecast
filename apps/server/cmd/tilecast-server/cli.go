package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/hostrecovery"
	"github.com/tilecast/tilecast/apps/server/internal/version"
	"golang.org/x/term"
)

func printUsage() {
	fmt.Print(usageText)
}

const usageText = `Tilecast server administration

This is the local server and recovery utility. It runs on the server host
with direct database access. Remote management from an operator machine is
the tilecast CLI, which is a separate application.

Usage:
  tilecast-server                          Run the Tilecast server (default)
  tilecast-server serve                    Run the Tilecast server
  tilecast-server backup create            Create a full backup into TILECAST_BACKUP_ROOT
  tilecast-server maintenance info         Show the maintenance interface of this build
  tilecast-server backup list              List the archives of the backup catalog
  tilecast-server backup verify <file>     Fully verify a backup archive (--register adds it to the catalog)
  tilecast-server backup import <file>     Verify and register an archive in the backup root
  tilecast-server backup inspect <file>    Show a backup archive's manifest
  tilecast-server restore verify <file>    Verify an archive and show the restore plan
  tilecast-server restore apply <file>     Restore a backup (stop the server first)
  tilecast-server mfa reset <username>     Clear a user's multi-factor enrollment
  tilecast-server user set-password <username>  Set a new password for an account
  tilecast-server secrets status           Show plugin secret keys and migration state
  tilecast-server secrets rotate-kek       Add a key encryption key and rewrap every DEK
  tilecast-server secrets rotate-dek       Start a new data encryption key for new secrets
  tilecast-server secrets export-kek <file>  Write the key encryption keys to a new file
  tilecast-server secrets import-kek <file>  Add the keys of an export to this installation
  tilecast-server secrets prune-keks       Remove key encryption keys no DEK uses

Every backup, restore, and maintenance command accepts --json. It writes one
JSON event on each line of standard output: "progress", then one "result" or
one "error" with a stable code. Tilecast Managed reads these events.

Backup flags (tilecast-server backup create):
  --kind manual|pre_update          Classify the archive (default manual)

Restore flags (tilecast-server restore apply):
  --yes                             Skip the interactive confirmation
  --confirm-identity-mismatch       Restore an archive from a different installation
  --expect-installation-id ID       Restore only an archive of installation ID onto an
                                    installation without accounts (host recovery)
  --skip-pre-restore-backup         Do not create a pre-restore backup first
  --force                           Proceed even if a running server holds the database lock
  --confirm-unreadable-secrets      Restore although some plugin secrets need keys this server lacks

Multi-factor reset flags (tilecast-server mfa reset):
  --yes                             Skip the interactive confirmation

Plugin secrets are encrypted with keys in TILECAST_SECRETS_KEY_FILE, which is
never part of a backup. Export the keys after the first start and after every
rotate-kek, and store the export apart from backups. Without the keys, a
restored installation asks for each secret again. The server can keep running
during rotate-kek and rotate-dek; it moves secrets to a new DEK in the
background.

Use "mfa reset" only when no Owner or Administrator can perform the reset in
Studio. It clears the account's authenticator, passkeys, and recovery codes,
signs the account out everywhere, and records an audit entry.

Use "user set-password" when nobody who can manage the account can sign in,
for example when the only Owner forgot the password. It asks for the new
password twice on a terminal, or reads one line from standard input in a
script. The password is never a command-line argument. The account is signed
out everywhere, keeps its second factors, and an audit entry is recorded.

These commands read the same TILECAST_* environment variables as the server.
`

// cliCommands are the first arguments that runCLI handles instead of starting
// the server. Every command in printUsage must be listed here.
var cliCommands = map[string]bool{"backup": true, "restore": true, "mfa": true, "maintenance": true, "secrets": true, "user": true}

func runCLI(command string, args []string) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	ctx, stop := signalContext()
	defer stop()

	switch {
	case command == "backup" && len(args) > 0 && args[0] == "create":
		cliBackupCreate(ctx, logger, args[1:])
	case command == "backup" && len(args) > 0 && args[0] == "list":
		cliBackupList(ctx, args[1:])
	case command == "backup" && len(args) > 1 && args[0] == "verify":
		cliArchiveVerify(ctx, args[1:])
	case command == "backup" && len(args) > 1 && args[0] == "import":
		cliArchiveImport(ctx, args[1:])
	case command == "backup" && len(args) > 1 && args[0] == "inspect":
		cliArchiveInspect(ctx, args[1:])
	case command == "restore" && len(args) > 1 && args[0] == "verify":
		cliRestoreVerify(ctx, args[1:])
	case command == "restore" && len(args) > 0 && args[0] == "apply":
		cliRestoreApply(ctx, logger, args[1:])
	case command == "maintenance" && len(args) > 0 && args[0] == "info":
		cliMaintenanceInfo(args[1:])
	case command == "maintenance" && len(args) == 2 && args[1] == "--json" && (args[0] == "database-status" || args[0] == "recover-restore"):
		cliDatabaseStatus(ctx, logger, args[0] == "recover-restore")
	case command == "mfa" && len(args) > 1 && args[0] == "reset":
		cliMFAReset(ctx, args[1:])
	case command == "user" && len(args) > 1 && args[0] == "set-password":
		cliUserSetPassword(ctx, args[1:])
	case command == "secrets" && len(args) > 0:
		cliSecrets(ctx, logger, args)
	default:
		printUsage()
		os.Exit(2)
	}
}

func signalContext() (context.Context, context.CancelFunc) {
	return context.WithCancel(context.Background())
}

func cliFail(message string, err error) {
	out.fail("failed", message, err)
}

func loadCLIConfig() config.Config {
	cfg, err := config.Load()
	if err != nil {
		out.fail("config_invalid", "configuration is invalid", err)
	}
	return cfg
}

func cliLimits(cfg config.Config) backup.Limits {
	return backup.Limits{MaxFiles: cfg.Backup.MaxArchiveFiles, MaxExpandedBytes: cfg.Backup.MaxArchiveBytes}
}

func cliBackupCreate(ctx context.Context, logger *slog.Logger, args []string) {
	flags := flag.NewFlagSet("backup create", flag.ExitOnError)
	jsonOutput := flags.Bool("json", false, "write JSON events")
	kindName := flags.String("kind", string(backup.KindManual), "manual or pre_update")
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 {
		out.usage("usage: tilecast-server backup create [--json] [--kind manual|pre_update]")
	}
	out.json = *jsonOutput
	kind, ok := backup.ParseKind(*kindName)
	if !ok {
		out.usage("--kind must be manual or pre_update")
	}
	cfg := loadCLIConfig()
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer db.Close()

	guard := backup.NewGuard()
	service, err := backup.NewService(db, cfg.Backup.Root, guard)
	if err != nil {
		out.fail("backup_failed", "initialize backup service", err)
	}
	jobID, err := service.BeginExternalJob(ctx, "backup")
	if err != nil {
		if errors.Is(err, backup.ErrJobActive) {
			out.fail("job_active", "cannot start", errors.New("another backup or restore job is already running"))
		}
		out.fail("backup_failed", "record backup job", err)
	}

	out.text("Creating backup...")
	result, err := backup.Create(ctx, backup.CreateOptions{
		DB:                db,
		MediaRoot:         cfg.Media.Root,
		UpdatesRoot:       cfg.Updates.Root,
		BackupRoot:        cfg.Backup.Root,
		Kind:              kind,
		Build:             version.CurrentBuild(),
		ReservedFreeBytes: cfg.Backup.ReservedFreeBytes,
		Limits:            cliLimits(cfg),
		Progress: func(phase string, percent int) {
			service.TouchExternalJob(ctx, jobID)
			out.progress(phase, percent)
		},
	})
	service.CompleteExternalJob(ctx, jobID, err)
	if err != nil {
		code := "backup_failed"
		if errors.Is(err, backup.ErrInsufficientSpace) {
			code = "insufficient_space"
		}
		out.fail(code, "backup failed", err)
	}
	if err := registerCLIResult(ctx, service, result, kind); err != nil {
		logger.Warn("backup finished but registering it in the catalog failed", "error", err)
	}
	if out.json {
		out.result(archiveEvent(result.FileName, result.SizeBytes, result.ArchiveSHA256, result.Manifest, kind))
		return
	}
	fmt.Printf("\nBackup complete: %s (%d bytes)\n", result.Path, result.SizeBytes)
	fmt.Printf("  Tilecast version: %s\n  Server channel: %s\n  Build commit: %s\n  Schema version: %d\n  Files: %d\n", result.Manifest.TilecastVersion, result.Manifest.ServerChannel, result.Manifest.BuildCommit, result.Manifest.SchemaVersion, len(result.Manifest.Files))
}

func registerCLIResult(ctx context.Context, service *backup.Service, result backup.CreateResult, kind backup.Kind) error {
	now := time.Now().UTC()
	return service.RegisterArchive(ctx, backup.Archive{
		FileName:         result.FileName,
		Kind:             kind,
		Status:           "complete",
		SizeBytes:        result.SizeBytes,
		ArchiveSHA256:    result.ArchiveSHA256,
		TilecastVersion:  result.Manifest.TilecastVersion,
		SchemaVersion:    result.Manifest.SchemaVersion,
		InstallationID:   result.Manifest.InstallationID,
		OrganizationName: result.Manifest.OrganizationName,
		Components:       result.Manifest.Components,
		Verification:     "verified",
		VerifiedAt:       &now,
		CreatedAt:        result.Manifest.CreatedAt,
	})
}

func cliArchiveVerify(ctx context.Context, args []string) {
	flags := flag.NewFlagSet("backup verify", flag.ExitOnError)
	jsonOutput := flags.Bool("json", false, "write JSON events")
	register := flags.Bool("register", false, "record the verified archive in the catalog")
	finalize := flags.Bool("finalize", false, "rename a verified "+backup.PartialSuffix+" file to its archive name")
	if err := flags.Parse(args); err != nil || flags.NArg() != 1 {
		out.usage("usage: tilecast-server backup verify [--json] [--register] [--finalize] <file>")
	}
	out.json = *jsonOutput
	path := flags.Arg(0)
	limits := backup.Limits{}
	if databaseConfigured() {
		limits = cliLimits(loadCLIConfig())
	}
	out.text(fmt.Sprintf("Verifying %s...", path))
	out.progress("verifying_archive", 10)
	result, err := backup.Verify(ctx, path, limits)
	if err != nil {
		out.fail("verification_failed", "verification failed", err)
	}
	kind := backup.Kind("")
	if *finalize {
		if path, err = backup.FinalizePartial(path); err != nil {
			out.fail("finalize_failed", "finalize failed", err)
		}
	}
	if *register {
		cfg := loadCLIConfig()
		db, err := database.Open(ctx, cfg.DatabaseURL)
		if err != nil {
			out.fail("database_unavailable", "database connection failed", err)
		}
		defer db.Close()
		service, err := backup.NewService(db, cfg.Backup.Root, backup.NewGuard())
		if err != nil {
			out.fail("backup_failed", "initialize backup service", err)
		}
		if err := service.RegisterVerified(ctx, filepath.Base(path), result); err != nil {
			out.fail("backup_failed", "register the archive", err)
		}
		kind = backup.KindImported
	}
	if out.json {
		out.result(archiveEvent(filepath.Base(path), result.SizeBytes, result.ArchiveSHA256, result.Manifest, kind))
		return
	}
	fmt.Printf("Archive is valid.\n")
	printManifestSummary(result.Manifest, result.SizeBytes)
	fmt.Printf("  Archive SHA-256: %s\n", result.ArchiveSHA256)
}

// Import a verified archive into the catalog. Managed host imports arrive
// in the private backup workspace and must not replace existing archives.
func cliArchiveImport(ctx context.Context, args []string) {
	flags := flag.NewFlagSet("backup import", flag.ExitOnError)
	jsonOutput := flags.Bool("json", false, "write JSON events")
	staged := flags.String("staged", "", "publish a verified staged archive without overwriting an existing archive")
	if err := flags.Parse(args); err != nil || flags.NArg() != 1 {
		out.usage("usage: tilecast-server backup import [--json] [--staged <file>] <archive>")
	}
	out.json = *jsonOutput
	path := flags.Arg(0)
	cfg := loadCLIConfig()
	name := filepath.Base(path)
	if filepath.Clean(path) != filepath.Join(cfg.Backup.Root, name) {
		out.fail("invalid_archive", "archive must be in the backup root", nil)
	}
	if *staged != "" && !validStagedImport(cfg.Backup.Root, *staged, path) {
		out.fail("invalid_archive", "invalid staged archive or destination", nil)
	}
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer db.Close()
	service, err := backup.NewService(db, cfg.Backup.Root, backup.NewGuard())
	if err != nil {
		out.fail("backup_failed", "initialize backup service", err)
	}
	var result backup.VerifyResult
	if *staged != "" {
		result, err = publishStagedImport(ctx, db, *staged, path, cliLimits(cfg))
	} else {
		result, err = backup.Verify(ctx, path, cliLimits(cfg))
	}
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			out.fail("archive_exists", "an archive with that name already exists; nothing was replaced", err)
		}
		out.fail("verification_failed", "archive import failed", err)
	}
	if err := registerCLIResult(ctx, service, backup.CreateResult{
		FileName: name, SizeBytes: result.SizeBytes, ArchiveSHA256: result.ArchiveSHA256, Manifest: result.Manifest,
	}, backup.KindImported); err != nil {
		out.fail("registration_failed", "register archive", err)
	}
	if out.json {
		out.result(archiveEvent(name, result.SizeBytes, result.ArchiveSHA256, result.Manifest, backup.KindImported))
		return
	}
	fmt.Printf("Archive verified and registered: %s\n", name)
}

// Read the actual database rather than the image's maximum schema. In
// recovery mode settle the Server's interrupted restore first, while
// holding the same exclusive lock as restore apply.
func cliDatabaseStatus(ctx context.Context, logger *slog.Logger, recoverRestore bool) {
	out.json = true
	cfg := loadCLIConfig()
	conn, err := pgx.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer conn.Close(context.Background())
	var free bool
	if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", backup.ServerAdvisoryLockID).Scan(&free); err != nil || !free {
		out.fail("database_busy", "database is in use", err)
	}
	if recoverRestore {
		if _, err := backup.RecoverInterrupted(ctx, cfg.DatabaseURL, cfg.Media.Root, cfg.Updates.Root, logger); err != nil {
			out.fail("restore_recovery_failed", "settle interrupted restore", err)
		}
	} else {
		var pending bool
		if err := conn.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'tilecast_prerestore')").Scan(&pending); err != nil || pending {
			out.fail("restore_recovery_failed", "database has an unresolved restore", err)
		}
	}
	var id string
	var schema int64
	// Before first-run setup the singleton row does not yet exist.
	if err := conn.QueryRow(ctx, "SELECT COALESCE((SELECT installation_id FROM organization_settings WHERE singleton), '')").Scan(&id); err != nil {
		out.fail("database_unavailable", "read installation identity", err)
	}
	if err := conn.QueryRow(ctx, "SELECT version_id FROM goose_db_version WHERE is_applied ORDER BY id DESC LIMIT 1").Scan(&schema); err != nil {
		out.fail("database_unavailable", "read current schema", err)
	}
	binary, err := database.LatestMigrationVersion()
	if err != nil {
		out.fail("database_unavailable", "read binary schema", err)
	}
	out.result(map[string]any{"currentInstallationId": id, "currentSchemaVersion": schema, "binarySchemaVersion": binary})
}

func cliArchiveInspect(ctx context.Context, args []string) {
	path := archiveArgument("backup inspect", args)
	limits := backup.Limits{}
	if databaseConfigured() {
		limits = cliLimits(loadCLIConfig())
	}
	manifest, size, err := backup.Inspect(ctx, path, limits)
	if err != nil {
		out.fail("inspect_failed", "inspect failed", err)
	}
	if out.json {
		out.result(archiveEvent(filepath.Base(path), size, "", manifest, ""))
		return
	}
	printManifestSummary(manifest, size)
	fmt.Println("\nNote: inspect reads only the manifest. Run 'tilecast backup verify' to check every checksum.")
}

func cliBackupList(ctx context.Context, args []string) {
	for _, arg := range args {
		if arg != "--json" {
			out.usage("usage: tilecast-server backup list [--json]")
		}
		out.json = true
	}
	cfg := loadCLIConfig()
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer db.Close()
	service, err := backup.NewService(db, cfg.Backup.Root, backup.NewGuard())
	if err != nil {
		out.fail("backup_failed", "initialize backup service", err)
	}
	if err := service.ReconcileDisk(ctx); err != nil {
		out.fail("backup_failed", "read the backup root", err)
	}
	archives, err := service.List(ctx)
	if err != nil {
		out.fail("backup_failed", "list backups", err)
	}
	if out.json {
		if archives == nil {
			archives = []backup.Archive{}
		}
		out.result(map[string]any{"archives": archives})
		return
	}
	for _, archive := range archives {
		fmt.Printf("%s  %-12s %-12s %12d bytes  %s\n", archive.CreatedAt.Format("2006-01-02 15:04"), archive.Kind, archive.Verification, archive.SizeBytes, archive.FileName)
	}
}

// archiveArgument parses [--json] <file> and sets the output mode.
func archiveArgument(name string, args []string) string {
	flags := flag.NewFlagSet(name, flag.ExitOnError)
	jsonOutput := flags.Bool("json", false, "write JSON events")
	if err := flags.Parse(args); err != nil || flags.NArg() != 1 {
		out.usage("usage: tilecast-server " + name + " [--json] <file>")
	}
	out.json = *jsonOutput
	return flags.Arg(0)
}

// databaseConfigured reports whether the server configuration names a
// database, either directly or through a secret file.
func databaseConfigured() bool {
	return os.Getenv("TILECAST_DATABASE_URL") != "" || os.Getenv("TILECAST_DATABASE_URL_FILE") != ""
}

func printManifestSummary(manifest backup.Manifest, size int64) {
	fmt.Printf("  Organization: %s\n", manifest.OrganizationName)
	fmt.Printf("  Installation: %s\n", manifest.InstallationID)
	fmt.Printf("  Created: %s\n", manifest.CreatedAt.Format("2006-01-02 15:04:05 MST"))
	fmt.Printf("  Tilecast version: %s\n  Server channel: %s\n  Build commit: %s\n", manifest.TilecastVersion, manifest.ServerChannel, manifest.BuildCommit)
	fmt.Printf("  Schema version: %d\n", manifest.SchemaVersion)
	fmt.Printf("  Archive size: %d bytes\n", size)
	fmt.Printf("  Components:\n")
	for _, component := range manifest.Components {
		fmt.Printf("    %-18s %6d files  %12d bytes\n", component.Name, component.FileCount, component.TotalBytes)
	}
}

func cliRestoreVerify(ctx context.Context, args []string) {
	path := archiveArgument("restore verify", args)
	cfg := loadCLIConfig()
	out.text(fmt.Sprintf("Verifying %s...", path))
	out.progress("verifying_archive", 10)
	if _, err := backup.Verify(ctx, path, cliLimits(cfg)); err != nil {
		out.fail("verification_failed", "verification failed", err)
	}
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer db.Close()
	plan, err := backup.Plan(ctx, db, path, cliLimits(cfg))
	if err != nil {
		out.fail("plan_failed", "restore plan failed", err)
	}
	if out.json {
		event := restorePlanEvent(plan)
		// A Supervisor restoring onto a replacement host reads this to
		// decide whether the archive's plugin secrets stay readable.
		event["pluginSecrets"] = plan.Manifest.CheckSecrets(cliSecretKEKIDs(cfg))
		out.result(event)
		return
	}
	fmt.Println("Archive is valid and restorable.")
	printManifestSummary(plan.Manifest, plan.SizeBytes)
	fmt.Printf("  Current installation: %s\n", plan.CurrentInstallationID)
	if plan.IdentityMismatch {
		fmt.Println("\nWARNING: this archive belongs to a DIFFERENT installation.")
		fmt.Println("Restoring it replaces this installation's identity; existing players will not reconnect.")
	} else {
		fmt.Println("\nInstallation identity matches. Players can reconnect after restore.")
	}
	if check := plan.Manifest.CheckSecrets(cliSecretKEKIDs(cfg)); check.NeedsConfirmation() {
		printSecretCheck(check)
	} else if len(check.RequiredKEKIDs) > 0 {
		fmt.Println("This server holds every key the archive's plugin secrets need.")
	}
}

func cliRestoreApply(ctx context.Context, logger *slog.Logger, args []string) {
	flags := flag.NewFlagSet("restore apply", flag.ExitOnError)
	yes := flags.Bool("yes", false, "skip the interactive confirmation")
	confirmMismatch := flags.Bool("confirm-identity-mismatch", false, "restore an archive from a different installation")
	expectIdentity := flags.String("expect-installation-id", "", "restore only an archive of this installation, onto an installation without accounts")
	skipPreRestore := flags.Bool("skip-pre-restore-backup", false, "do not create a pre-restore backup first")
	force := flags.Bool("force", false, "proceed even if a running server holds the database lock")
	confirmSecrets := flags.Bool("confirm-unreadable-secrets", false, "restore although some plugin secrets need keys this server lacks")
	jsonOutput := flags.Bool("json", false, "write JSON events")
	if err := flags.Parse(args); err != nil {
		os.Exit(2)
	}
	out.json = *jsonOutput
	if flags.NArg() != 1 {
		out.usage("usage: tilecast-server restore apply [flags] <file>")
	}
	if out.json && !*yes {
		// JSON output has no terminal for the typed confirmation.
		out.usage("--json requires --yes")
	}
	path := flags.Arg(0)
	cfg := loadCLIConfig()

	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer db.Close()

	// Refuse to restore underneath a running server. The session lock is
	// held until this process exits, so a Server cannot start during the
	// restore either.
	lockConn, err := pgx.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		out.fail("database_unavailable", "database connection failed", err)
	}
	defer lockConn.Close(context.Background())
	var free bool
	if err := lockConn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, backup.ServerAdvisoryLockID).Scan(&free); err != nil {
		out.fail("database_unavailable", "check server lock", err)
	}
	if !free && !*force {
		out.fail("server_running", "cannot restore", errors.New("the Tilecast server appears to be running; stop it first (or pass --force if you are certain it is stopped)"))
	}

	plan, err := backup.Plan(ctx, db, path, cliLimits(cfg))
	if err != nil {
		out.fail("plan_failed", "restore plan failed", err)
	}
	if !out.json {
		fmt.Println("Restore plan:")
		printManifestSummary(plan.Manifest, plan.SizeBytes)
		fmt.Printf("  Current installation: %s\n", plan.CurrentInstallationID)
	}
	if *expectIdentity != "" {
		if _, err := uuid.Parse(*expectIdentity); err != nil || *confirmMismatch {
			out.usage("--expect-installation-id takes an installation ID and excludes --confirm-identity-mismatch")
		}
		if plan.Manifest.InstallationID != *expectIdentity {
			out.fail("unexpected_identity", "cannot restore", backup.ErrUnexpectedIdentity)
		}
	} else if plan.IdentityMismatch {
		out.text("\nWARNING: this archive belongs to a DIFFERENT installation.")
		if !*confirmMismatch {
			out.fail("identity_mismatch", "cannot restore", errors.New("pass --confirm-identity-mismatch to restore an archive from a different installation"))
		}
	}
	availableKEKs := cliSecretKEKIDs(cfg)
	if check := plan.Manifest.CheckSecrets(availableKEKs); check.NeedsConfirmation() {
		printSecretCheck(check)
		if !*confirmSecrets {
			out.fail("unreadable_secrets", "cannot restore", errors.New("import the exported keys with tilecast-server secrets import-kek, or pass --confirm-unreadable-secrets"))
		}
	}

	if !*yes {
		fmt.Print("\nThis REPLACES the current database and all Tilecast-managed files.\nType RESTORE to continue: ")
		reader := bufio.NewReader(os.Stdin)
		line, _ := reader.ReadString('\n')
		if strings.TrimSpace(line) != "RESTORE" {
			fmt.Println("Restore cancelled.")
			os.Exit(1)
		}
	}

	guard := backup.NewGuard()
	service, err := backup.NewService(db, cfg.Backup.Root, guard)
	if err != nil {
		out.fail("restore_failed", "initialize backup service", err)
	}

	out.text("Restoring...")
	result, err := backup.Apply(ctx, backup.ApplyOptions{
		DB:                       db,
		DatabaseURL:              cfg.DatabaseURL,
		MediaRoot:                cfg.Media.Root,
		UpdatesRoot:              cfg.Updates.Root,
		BackupRoot:               cfg.Backup.Root,
		ArchivePath:              path,
		Build:                    version.CurrentBuild(),
		ReservedFreeBytes:        cfg.Backup.ReservedFreeBytes,
		Limits:                   cliLimits(cfg),
		SkipPreRestoreBackup:     *skipPreRestore,
		ConfirmIdentityMismatch:  *confirmMismatch,
		ExpectInstallationID:     *expectIdentity,
		AvailableKEKIDs:          availableKEKs,
		ConfirmUnreadableSecrets: *confirmSecrets,
		Progress:                 out.progress,
		Logger:                   logger,
	})
	if err != nil {
		code := "restore_failed"
		switch {
		case errors.Is(err, backup.ErrIdentityMismatch):
			code = "identity_mismatch"
		case errors.Is(err, backup.ErrUnexpectedIdentity):
			code = "unexpected_identity"
		case errors.Is(err, backup.ErrNotFresh):
			code = "installation_in_use"
		case errors.Is(err, backup.ErrRollbackFailed):
			code = "restore_rollback_failed"
		case errors.Is(err, backup.ErrUnreadableSecrets):
			code = "unreadable_secrets"
		}
		out.fail(code, "restore failed", err)
	}
	db.Reset()
	if err := service.ReconcileDisk(ctx); err != nil {
		logger.Warn("post-restore catalog reconciliation failed", "error", err)
	}
	if out.json {
		event := restorePlanEvent(plan)
		event["preRestoreBackup"] = result.PreRestoreBackup
		out.result(event)
		return
	}
	fmt.Println("\nRestore complete.")
	if result.PreRestoreBackup != "" {
		fmt.Printf("A pre-restore backup was saved as %s in the backup root.\n", result.PreRestoreBackup)
	}
	fmt.Println("All browser sessions were signed out. Start the server and check /healthz and /readyz.")
}

// cliMFAReset is the break-glass path for an installation whose only Owner has
// lost every factor. It is deliberately a local command: it requires shell
// access to the server and the database credentials, which is a materially
// higher bar than a password.
func cliMFAReset(ctx context.Context, args []string) {
	flags := flag.NewFlagSet("mfa reset", flag.ExitOnError)
	yes := flags.Bool("yes", false, "skip the interactive confirmation")
	if err := flags.Parse(args); err != nil {
		os.Exit(2)
	}
	if flags.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: tilecast mfa reset [--yes] <username>")
		os.Exit(2)
	}
	username := strings.ToLower(strings.TrimSpace(flags.Arg(0)))
	cfg := loadCLIConfig()

	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		cliFail("database connection failed", err)
	}
	defer db.Close()

	var id uuid.UUID
	var name, role string
	err = db.QueryRow(ctx, `SELECT id,name,role FROM users WHERE lower(username)=$1`, username).Scan(&id, &name, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		cliFail("cannot reset", fmt.Errorf("no account with username %q", username))
	}
	if err != nil {
		cliFail("look up account", err)
	}

	fmt.Printf("Account: %s (%s, %s)\n", name, username, role)
	if !*yes {
		fmt.Print("\nThis removes the authenticator, every passkey, and all recovery codes,\nand signs the account out everywhere.\nType RESET to continue: ")
		reader := bufio.NewReader(os.Stdin)
		line, _ := reader.ReadString('\n')
		if strings.TrimSpace(line) != "RESET" {
			fmt.Println("Reset cancelled.")
			os.Exit(1)
		}
	}

	service := auth.NewService(db, cfg.SessionTTL)
	if err := service.ResetFactors(ctx, id, nil); err != nil {
		cliFail("reset multi-factor enrollment", err)
	}
	fmt.Println("Multi-factor enrollment cleared. The account can sign in with its password and enroll again.")
}

// cliUserSetPassword is the recovery path for an installation where nobody who
// could change the password in Studio can sign in. Like mfa reset, it needs
// shell access to the server and the database credentials.
func cliUserSetPassword(ctx context.Context, args []string) {
	flags := flag.NewFlagSet("user set-password", flag.ExitOnError)
	if err := flags.Parse(args); err != nil {
		os.Exit(2)
	}
	if flags.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: tilecast-server user set-password <username>")
		os.Exit(2)
	}
	username := strings.ToLower(strings.TrimSpace(flags.Arg(0)))
	cfg := loadCLIConfig()

	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		cliFail("database connection failed", err)
	}
	defer db.Close()

	var id uuid.UUID
	var name, role string
	var active bool
	err = db.QueryRow(ctx, `SELECT id,name,role,active FROM users WHERE lower(username)=$1`, username).Scan(&id, &name, &role, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		cliFail("cannot set password", fmt.Errorf("no account with username %q", username))
	}
	if err != nil {
		cliFail("look up account", err)
	}

	password, err := readNewPassword(os.Stdin, os.Stderr, name, username, role)
	if err != nil {
		cliFail("read password", err)
	}
	if err := hostrecovery.SetPasswordFromHost(ctx, db, id, password); err != nil {
		cliFail("set password", err)
	}
	fmt.Println("Password set. The account was signed out everywhere and keeps its second factors.")
	if !active {
		fmt.Println("This account is deactivated. An Owner or Administrator must reactivate it before it can sign in.")
	}
}

// readNewPassword asks twice without echo on a terminal. Otherwise it reads
// one line, so a script can pipe the password in without putting it in the
// process list or shell history.
func readNewPassword(in *os.File, prompt io.Writer, name, username, role string) (string, error) {
	if !term.IsTerminal(int(in.Fd())) {
		line, err := bufio.NewReader(in).ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", err
		}
		return strings.TrimRight(line, "\r\n"), nil
	}
	fmt.Fprintf(prompt, "Account: %s (%s, %s)\nNew password (at least 12 characters): ", name, username, role)
	first, err := term.ReadPassword(int(in.Fd()))
	fmt.Fprintln(prompt)
	if err != nil {
		return "", err
	}
	fmt.Fprint(prompt, "Repeat the new password: ")
	second, err := term.ReadPassword(int(in.Fd()))
	fmt.Fprintln(prompt)
	if err != nil {
		return "", err
	}
	if string(first) != string(second) {
		return "", errors.New("the passwords do not match")
	}
	return string(first), nil
}
