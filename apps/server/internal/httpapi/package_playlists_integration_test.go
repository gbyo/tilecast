package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// reviewPolicySettings is the organization setting the review gate reads,
// changed by the test between requests.
type reviewPolicySettings struct{ policy string }

func (s *reviewPolicySettings) Organization(context.Context) (settings.Document, error) {
	return settings.Document{Values: map[string]any{"content.review_policy": s.policy}}, nil
}

// A package's managed playlist is discoverable and reusable, is
// assigned and unassigned through the ordinary routes, and refuses every
// playlist change route.
func TestPackagePlaylistsAPI(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		installService := installer.NewService(env.pool, "1.0.0", installer.WithUnsignedDevelopmentAllowed())
		policy := &reviewPolicySettings{policy: "off"}
		client := newMarketplaceTestClient(t, env, func() {
			env.server.installer = installService
			env.server.playlists = playlists.NewService(env.pool, nil)
			env.server.media = media.NewService(env.pool, nil, media.Config{})
			env.server.approvals = approvals.NewService(env.pool, policy)
			env.server.playlists.SetApprovalGate(env.server.approvals.GateTx)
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

		// Playlist readers can discover content without assignment authority.
		if status, _ := client.call("viewer", http.MethodGet, "/api/v1/package-playlists", false, ""); status != http.StatusOK {
			t.Fatalf("viewer list = %d, want 200", status)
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
		// A managed playlist has no draft, so the submission workflow and
		// the publication history routes refuse it like the editor does.
		publication := uuid.NewString()
		for _, path := range []string{
			"/api/v1/content-submissions/playlist/" + playlistID.String(),
			"/api/v1/content-history/playlist/" + playlistID.String() + "/publications/" + publication + "/restore-draft",
			"/api/v1/content-history/playlist/" + playlistID.String() + "/publications/" + publication + "/rollback",
		} {
			if status, body := client.call("owner", http.MethodPost, path, true, `{}`); status != http.StatusConflict || errorCode(body) != "playlist_managed" {
				t.Fatalf("POST %s = %d %v, want 409 playlist_managed", path, status, body)
			}
		}

		// Composition reuses the live backing Widget instead of duplicating
		// the package's content.
		parent, err := env.server.playlists.Create(ctx, owner, "Lobby loop", "", "static")
		if err != nil {
			t.Fatal(err)
		}
		parentItems := "/api/v1/playlists/" + parent.ID.String() + "/items"
		status, body = client.call("owner", http.MethodPost, parentItems, true,
			`{"assetId":"`+widgetID.String()+`","durationMs":30000,"fitMode":"contain","transition":"none","audioEnabled":false,"volume":0,"deliveryPolicy":"stream"}`)
		if status != http.StatusCreated {
			t.Fatalf("add managed presentation = %d %v", status, body)
		}
		var references int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM playlist_draft_items WHERE playlist_id=$1 AND asset_id=$2 AND duration_ms=30000`, parent.ID, widgetID).Scan(&references); err != nil || references != 1 {
			t.Fatalf("managed Widget references = %d, %v", references, err)
		}
		var inUse *installer.InUseError
		if err := installService.Remove(ctx, "example.repository-status", owner); !errors.As(err, &inUse) {
			t.Fatalf("removal while referenced by playlist draft = %v, want InUseError", err)
		}
		// A published library playlist's readiness must also check the approval
		// of the managed Widget, not just that of the library playlist itself.
		if _, err := env.pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms,fit_mode,transition,audio_enabled,volume,delivery_policy)
			VALUES($1,$2,$3,0,30000,'contain','none',FALSE,0,'stream')`, uuid.New(), parent.ID, widgetID); err != nil {
			t.Fatal(err)
		}
		policy.policy = "everyone"
		if err := env.server.playlists.ValidatePresentation(ctx, "playlist", parent.ID, time.Now()); !errors.Is(err, playlists.ErrPresentationNotReady) {
			t.Fatalf("composed presentation before source approval = %v, want not ready", err)
		}

		// Content Review applies to the managed playlist with no package
		// exemption. The review queue lists it with its package, and the
		// ordinary decision route approves its current revision.
		policy.policy = "everyone"
		assignment := "/api/v1/screens/" + env.screenID.String() + "/playlist-assignment"
		assignBody := `{"playlistId":"` + playlistID.String() + `"}`
		status, body = client.call("owner", http.MethodPut, assignment, true, assignBody)
		if refusal, _ := body["error"].(map[string]any); status != http.StatusConflict || errorCode(body) != "content_not_approved" ||
			refusal["message"] != "This playlist has not been approved at its current revision. Approve it under Content review first." {
			t.Fatalf("assign before approval = %d %v, want 409 content_not_approved", status, body)
		}
		status, body = client.call("owner", http.MethodGet, "/api/v1/content-reviews?state=pending", false, "")
		var queued map[string]any
		for _, item := range items(body) {
			if entry, _ := item.(map[string]any); entry["contentId"] == playlistID.String() {
				queued = entry
			}
		}
		if status != http.StatusOK || queued["packageId"] != "example.repository-status" || queued["packageName"] != "Repository Status" || queued["state"] != "pending" {
			t.Fatalf("review queue = %d %v", status, body)
		}
		if status, body := client.call("owner", http.MethodPost, "/api/v1/content-reviews/playlist/"+playlistID.String(), true,
			`{"approve":true,"revision":`+strconv.FormatFloat(queued["revision"].(float64), 'f', 0, 64)+`}`); status != http.StatusOK {
			t.Fatalf("approve = %d %v", status, body)
		}
		if err := env.server.playlists.ValidatePresentation(ctx, "playlist", parent.ID, time.Now()); err != nil {
			t.Fatalf("composed presentation after source approval = %v", err)
		}
		var reviewed int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM audit_logs WHERE action='content.review_approved' AND resource_id=$1`, playlistID.String()).Scan(&reviewed); err != nil || reviewed != 1 {
			t.Fatalf("review audit rows %d, %v", reviewed, err)
		}
		policy.policy = "off"

		// Assignment uses the ordinary route and is audited like any other.
		// The approval above holds while review is required.
		policy.policy = "everyone"
		if status, body := client.call("owner", http.MethodPut, assignment, true, assignBody); status != http.StatusOK {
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
		policy.policy = "off"

		if err := env.server.playlists.Delete(ctx, parent.ID, owner); err != nil {
			t.Fatal(err)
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
