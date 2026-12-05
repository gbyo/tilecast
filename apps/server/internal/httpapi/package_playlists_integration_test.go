package httpapi

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// A package's managed playlist is listed for the assignment pickers, is
// assigned and unassigned through the ordinary routes, and refuses every
// playlist change route.
func TestPackagePlaylistsAPI(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		installService := installer.NewService(env.pool, "1.0.0", installer.WithUnsignedDevelopmentAllowed())
		client := newMarketplaceTestClient(t, env, func() {
			env.server.installer = installService
			env.server.playlists = playlists.NewService(env.pool, nil)
		})
		errorCode := func(body map[string]any) string {
			err, _ := body["error"].(map[string]any)
			code, _ := err["code"].(string)
			return code
		}
		items := func(body map[string]any) []any {
			data, _ := body["data"].(map[string]any)
			list, _ := data["items"].([]any)
			return list
		}

		// The list needs screen.assign: a Viewer cannot assign, so it
		// cannot list either.
		if status, _ := client.call("viewer", http.MethodGet, "/api/v1/package-playlists", false, ""); status != http.StatusForbidden {
			t.Fatalf("viewer list = %d, want 403", status)
		}
		if status, body := client.call("owner", http.MethodGet, "/api/v1/package-playlists", false, ""); status != http.StatusOK || items(body) == nil || len(items(body)) != 0 {
			t.Fatalf("empty list = %d %v", status, body)
		}

		raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "package-samples", "repository-status", "tilecast.package.json"))
		if err != nil {
			t.Fatal(err)
		}
		manifest, err := packagemanifest.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		var owner uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT id FROM users WHERE role='owner' LIMIT 1`).Scan(&owner); err != nil {
			t.Fatal(err)
		}
		if _, err := installService.Activate(ctx, installer.Activation{Manifest: manifest, Digest: "sha256:" + "ab0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd",
			SourceKind: installer.SourceCustom, SourceReference: manifest.Repository, RegistryReference: manifest.Distribution.OCI,
			Trust: installer.TrustUnsignedDevelopment, InstalledBy: owner,
			Contributions: []installer.Contribution{{Kind: packagemanifest.ContributionDataSource, ID: manifest.PackageID + ".repositories", Path: "./data-sources/repositories"}}}); err != nil {
			t.Fatal(err)
		}
		// Installed, before the first job: nothing to assign yet.
		if status, body := client.call("owner", http.MethodGet, "/api/v1/package-playlists", false, ""); status != http.StatusOK || len(items(body)) != 0 {
			t.Fatalf("list before the first job = %d %v", status, body)
		}

		// The rows managed-presentations.manage@1 creates: a ready system
		// Widget in a system playlist, recorded for the package.
		playlistID, widgetID := uuid.New(), uuid.New()
		for _, statement := range []struct {
			sql  string
			args []any
		}{
			{`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,system_managed)
				VALUES($1,(SELECT id FROM organization_settings WHERE singleton),'Repository status','widget','','application/vnd.tilecast.widget+json',''::bytea,0,'ready',TRUE)`, []any{widgetID}},
			{`INSERT INTO widgets(asset_id,provider,configuration) VALUES($1,'clock','{"timezone":"UTC","format":"24","showSeconds":true,"foregroundColor":"#ffffff","backgroundColor":"#111111"}'::jsonb)`, []any{widgetID}},
			{`INSERT INTO playlists(id,organization_id,name,description,system_managed) VALUES($1,(SELECT id FROM organization_settings WHERE singleton),'Repository status','',TRUE)`, []any{playlistID}},
			{`INSERT INTO playlist_items(id,playlist_id,asset_id,position,fit_mode,transition,audio_enabled,volume,delivery_policy) VALUES($1,$2,$3,0,'contain','none',FALSE,0,'stream')`, []any{uuid.New(), playlistID, widgetID}},
			{`INSERT INTO external_package_managed_presentations(organization_id,package_id,data_source_id,widget_id,playlist_id)
				VALUES((SELECT id FROM organization_settings WHERE singleton),'example.repository-status',$1,$2,$3)`, []any{uuid.New(), widgetID, playlistID}},
		} {
			if _, err := env.pool.Exec(ctx, statement.sql, statement.args...); err != nil {
				t.Fatal(err)
			}
		}
		status, body := client.call("owner", http.MethodGet, "/api/v1/package-playlists", false, "")
		list := items(body)
		if status != http.StatusOK || len(list) != 1 {
			t.Fatalf("list = %d %v", status, body)
		}
		entry, _ := list[0].(map[string]any)
		if entry["playlistId"] != playlistID.String() || entry["packageId"] != "example.repository-status" ||
			entry["packageName"] != "Repository Status" || entry["name"] != "Repository status" || entry["packageVersion"] != "1.0.0" {
			t.Fatalf("entry = %v", entry)
		}
		// The library list still hides it.
		if _, body := client.call("owner", http.MethodGet, "/api/v1/playlists", false, ""); len(items(body)) != 0 {
			t.Fatalf("library list shows the managed playlist: %v", body)
		}

		// Every change route refuses the managed playlist; reads work.
		base := "/api/v1/playlists/" + playlistID.String()
		for _, route := range []struct{ method, path, body string }{
			{http.MethodPatch, base, `{"name":"Renamed","description":""}`},
			{http.MethodDelete, base, ``},
			{http.MethodPost, base + "/duplicate", ``},
			{http.MethodPost, base + "/items", `{"assetId":"` + widgetID.String() + `"}`},
			{http.MethodPut, base + "/items/bulk", `{}`},
			{http.MethodPatch, base + "/items/" + uuid.NewString(), `{}`},
			{http.MethodDelete, base + "/items/" + uuid.NewString(), ``},
			{http.MethodPut, base + "/items/order", `{"itemIds":[]}`},
			{http.MethodPut, base + "/tag-rule", `{}`},
			{http.MethodPost, base + "/publish", `{}`},
			{http.MethodPost, base + "/revisions/1/restore", ``},
		} {
			if status, body := client.call("owner", route.method, route.path, true, route.body); status != http.StatusConflict || errorCode(body) != "playlist_managed" {
				t.Fatalf("%s %s = %d %v, want 409 playlist_managed", route.method, route.path, status, body)
			}
		}
		if status, _ := client.call("owner", http.MethodGet, base, false, ""); status != http.StatusOK {
			t.Fatalf("read managed playlist = %d", status)
		}

		// Assignment uses the ordinary route and is audited like any other.
		assignment := "/api/v1/screens/" + env.screenID.String() + "/playlist-assignment"
		if status, body := client.call("owner", http.MethodPut, assignment, true, `{"playlistId":"`+playlistID.String()+`"}`); status != http.StatusOK {
			t.Fatalf("assign = %d %v", status, body)
		}
		var assigned, audited int
		if err := env.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM screen_playlist_assignments WHERE screen_id=$1 AND playlist_id=$2),
			(SELECT count(*) FROM audit_logs WHERE action='screen.playlist_assigned' AND resource_id=$1::text)`, env.screenID, playlistID).Scan(&assigned, &audited); err != nil || assigned != 1 || audited != 1 {
			t.Fatalf("assignment rows %d, audit rows %d, %v", assigned, audited, err)
		}
		if status, body := client.call("owner", http.MethodDelete, assignment, true, ""); status != http.StatusOK {
			t.Fatalf("unassign = %d %v", status, body)
		}

		// After removal the playlist is gone: not listed, not assignable.
		if err := installService.Remove(ctx, "example.repository-status", owner); err != nil {
			t.Fatal(err)
		}
		if _, body := client.call("owner", http.MethodGet, "/api/v1/package-playlists", false, ""); len(items(body)) != 0 {
			t.Fatalf("list after removal = %v", body)
		}
		if status, body := client.call("owner", http.MethodPut, assignment, true, `{"playlistId":"`+playlistID.String()+`"}`); status != http.StatusNotFound || errorCode(body) != "playlist_not_found" {
			t.Fatalf("assign after removal = %d %v", status, body)
		}
	})
}
