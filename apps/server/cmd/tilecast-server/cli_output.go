package main

import (
	"encoding/json"
	"fmt"
	"os"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/version"
)

// MaintenanceInterface is the version of the JSON events below. Tilecast
// Managed refuses a Server image whose interface it does not know.
const MaintenanceInterface = 1

// cliOutput writes human text, or one JSON event on each line when json is
// set. A JSON reader gets exactly one "result" or one "error" event, and the
// process exit status agrees with it.
type cliOutput struct {
	json bool
}

var out = &cliOutput{}

func (o *cliOutput) event(value map[string]any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		encoded = []byte(`{"type":"error","code":"internal","message":"event encoding failed"}`)
	}
	fmt.Fprintln(os.Stdout, string(encoded))
}

func (o *cliOutput) text(line string) {
	if !o.json {
		fmt.Println(line)
	}
}

func (o *cliOutput) progress(phase string, percent int) {
	if o.json {
		o.event(map[string]any{"type": "progress", "phase": phase, "percent": min(max(percent, 0), 100)})
		return
	}
	fmt.Printf("  %-40s %3d%%\n", phase, percent)
}

func (o *cliOutput) result(data map[string]any) {
	data["type"] = "result"
	o.event(data)
}

// fail reports an error with a stable code and exits with status 1.
func (o *cliOutput) fail(code, message string, err error) {
	if o.json {
		detail := message
		if err != nil {
			detail = message + ": " + err.Error()
		}
		o.event(map[string]any{"type": "error", "code": code, "message": truncate(detail, 2000)})
		os.Exit(1)
	}
	fmt.Fprintf(os.Stderr, "error: %s: %v\n", message, err)
	os.Exit(1)
}

// usage reports a command line error and exits with status 2.
func (o *cliOutput) usage(message string) {
	if o.json {
		o.event(map[string]any{"type": "error", "code": "usage", "message": message})
	} else {
		fmt.Fprintln(os.Stderr, message)
	}
	os.Exit(2)
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit]
}

func archiveEvent(fileName string, size int64, sha string, manifest backup.Manifest, kind backup.Kind) map[string]any {
	event := map[string]any{
		"archive": map[string]any{
			"fileName":        fileName,
			"sizeBytes":       size,
			"archiveSha256":   sha,
			"kind":            string(kind),
			"tilecastVersion": manifest.TilecastVersion,
			"serverChannel":   manifest.ServerChannel,
			"buildCommit":     manifest.BuildCommit,
			"schemaVersion":   manifest.SchemaVersion,
			"installationId":  manifest.InstallationID,
			"createdAt":       manifest.CreatedAt.UTC().Format(time.RFC3339),
			"components":      manifest.Components,
		},
	}
	return event
}

func restorePlanEvent(plan backup.RestorePlan) map[string]any {
	event := archiveEvent(plan.ArchivePath, plan.SizeBytes, "", plan.Manifest, "")
	event["currentInstallationId"] = plan.CurrentInstallationID
	event["identityMismatch"] = plan.IdentityMismatch
	event["currentSchemaVersion"] = plan.CurrentSchemaVersion
	event["binarySchemaVersion"] = plan.BinarySchemaVersion
	return event
}

// cliMaintenanceInfo reports what this build offers to a host supervisor:
// the event interface, the build, and the newest database schema. It needs
// no database.
func cliMaintenanceInfo(args []string) {
	for _, arg := range args {
		if arg == "--json" {
			out.json = true
		}
	}
	build := version.CurrentBuild()
	schema, err := database.LatestMigrationVersion()
	if err != nil {
		out.fail("internal", "read the schema version", err)
	}
	info := map[string]any{
		"interface":     MaintenanceInterface,
		"version":       build.Version,
		"channel":       build.Channel,
		"commit":        build.Commit,
		"schemaVersion": schema,
		"backupFormat":  backup.FormatVersion,
		"kinds":         []string{string(backup.KindManual), string(backup.KindPreUpdate)},
		// Features are additions to interface 1 that a Supervisor may
		// require. They are never removed within an interface version.
		"features": []string{"restore-expected-identity", "restore-outcome", "backup-staged-import", "archive-finalize", "restore-unreadable-secrets"},
	}
	if out.json {
		out.result(info)
		return
	}
	for _, key := range []string{"interface", "version", "channel", "commit", "schemaVersion", "backupFormat"} {
		fmt.Printf("%s: %v\n", key, info[key])
	}
}
