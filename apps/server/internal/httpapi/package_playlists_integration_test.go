package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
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
			env.server.playlists.SetApprovalGate(env.server.approvals)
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
		// Exercise the real settings reader with the only pool connection held
		// by the caller: a second acquisition used to stall this gate.
		config := env.pool.Config().Copy()
		config.MaxConns = 1
		one, err := pgxpool.NewWithConfig(ctx, config)
		if err != nil {
			t.Fatal(err)
		}
		defer one.Close()
		realSettings := settings.NewService(one, nil, settings.HardLimits{})
		if _, err := realSettings.Organization(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `UPDATE organization_runtime_settings SET settings=jsonb_set(settings,'{content.review_policy}','"contributors"')`); err != nil {
			t.Fatal(err)
		}
		gateCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		singleReview := approvals.NewService(one, realSettings)
		singlePlaylists := playlists.NewService(one, nil)
		singlePlaylists.SetApprovalGate(singleReview)
		if err := singlePlaylists.ValidatePresentation(gateCtx, "playlist", parent.ID, time.Now()); !errors.Is(err, approvals.ErrNotApproved) {
			t.Fatalf("single-connection managed gate = %v, want ErrNotApproved", err)
		}

		// An existing screen can have a healthy fallback Layout as well as a
		// scheduled composition created while the policy was off.
		layoutService := layouts.NewService(env.pool)
		layoutService.SetApprovalGate(env.server.approvals.GateTx)
		fallback, err := layoutService.Create(ctx, owner, "Independent fallback", "", "landscape", 1920, 1080)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := layoutService.Publish(ctx, fallback.ID, owner, fallback.DraftRevision); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,layout_id) VALUES($1,$2,$3)`, uuid.New(), env.screenID, fallback.ID); err != nil {
			t.Fatal(err)
		}
		scheduler := scheduling.NewService(env.pool, nil, scheduling.Limits{MaxSchedules: 100, MaxTargetsPerSchedule: 100, MaxGroupsPerScreen: 10, PrefetchDays: 7, ActivationGraceSeconds: 60})
		env.server.playlists.SetScheduling(scheduler)
		start, end := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)
		scheduled, err := scheduler.Create(ctx, owner, scheduling.Input{Name: "Managed loop", PlaylistID: parent.ID, Type: scheduling.OneTime, Timezone: "UTC", Priority: 500, Enabled: true, OneTimeStart: &start, OneTimeEnd: &end, Targets: []scheduling.Target{{Type: "screen", ID: env.screenID}}})
		if err != nil {
			t.Fatal(err)
		}
		healthy, err := scheduler.Create(ctx, owner, scheduling.Input{Name: "Independent schedule", LayoutID: &fallback.ID, Type: scheduling.OneTime, Timezone: "UTC", Priority: 100, Enabled: true, OneTimeStart: &start, OneTimeEnd: &end, Targets: []scheduling.Target{{Type: "screen", ID: env.screenID}}})
		if err != nil {
			t.Fatal(err)
		}
		planner := playbackplan.NewSnapshotCurrent(env.pool, env.server.playlists, scheduler, presentations.NewService(env.pool, nil))
		assertSelection := func(source string, id uuid.UUID) {
			t.Helper()
			plan, err := planner.At(ctx, env.screenID, time.Now())
			if err != nil || plan.Selected == nil || plan.Selected.Source != source || plan.Selected.ContentID != id {
				t.Fatalf("Playback Plan = %#v, %v; want %s %s", plan.Selected, err, source, id)
			}
		}
		assertSelection("schedule", parent.ID)

		policy.policy = "contributors"
		playerManifest, _, err := env.server.playlists.BuildManifest(ctx, env.screenID)
		if err != nil || playerManifest.DirectFallbackLayout == nil || playerManifest.DirectFallbackLayout.ID != fallback.ID || len(playerManifest.Schedules) != 1 || playerManifest.Schedules[0].ID != healthy.ID || len(playerManifest.Widgets) != 0 {
			t.Fatalf("manifest with unapproved composition = %#v, %v", playerManifest, err)
		}
		assertSelection("schedule", fallback.ID)

		// An eligible Takeover remains active behind the stronger one.
		// Both manifest aliases and current inspection must select it
		// when managed review refuses the stronger candidate.
		takeoverPlaylist, err := env.server.playlists.Create(ctx, owner, "Independent takeover", "", "static")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = env.pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,layout_id,position,duration_ms,fit_mode,transition,audio_enabled,volume,delivery_policy)
			VALUES($1,$2,$3,0,30000,'contain','none',FALSE,0,'stream')`, uuid.New(), takeoverPlaylist.ID, fallback.ID); err != nil {
			t.Fatal(err)
		}
		strongTakeover, weakTakeover := uuid.New(), uuid.New()
		for _, candidate := range []struct {
			id, playlist uuid.UUID
			class        string
		}{{strongTakeover, parent.ID, "emergency"}, {weakTakeover, takeoverPlaylist.ID, "operator"}} {
			if _, err = env.pool.Exec(ctx, `INSERT INTO takeovers(id,organization_id,name,playlist_id,class,status,activated_by,activated_at,expires_at)
				VALUES($1,(SELECT id FROM organization_settings WHERE singleton),'Test takeover',$2,$3,'active',$4,$5,$6)`, candidate.id, candidate.playlist, candidate.class, owner, start, end); err != nil {
				t.Fatal(err)
			}
			if _, err = env.pool.Exec(ctx, `INSERT INTO takeover_screen_states(takeover_id,screen_id,manifest_version,state) VALUES($1,$2,1,'pending')`, candidate.id, env.screenID); err != nil {
				t.Fatal(err)
			}
		}
		policy.policy = "off"
		assertSelection("takeover", parent.ID)
		policy.policy = "contributors"
		playerManifest, _, err = env.server.playlists.BuildManifest(ctx, env.screenID)
		if err != nil || playerManifest.Takeover == nil || playerManifest.Takeover.ID != weakTakeover ||
			playerManifest.LegacyTakeover == nil || playerManifest.LegacyTakeover.ID != weakTakeover || len(playerManifest.Widgets) != 0 {
			t.Fatalf("manifest with refused stronger takeover = %#v, %v", playerManifest, err)
		}
		assertSelection("takeover", takeoverPlaylist.ID)
		if _, err = env.pool.Exec(ctx, `DELETE FROM takeovers WHERE id=ANY($1::uuid[])`, []uuid.UUID{strongTakeover, weakTakeover}); err != nil {
			t.Fatal(err)
		}
		// A due playlist publication uses the same gate as a due Layout.
		env.server.approvals.SetProvider(approvals.TypePlaylist, env.server.playlists)
		authority, _ := auth.BuiltinCapabilities("owner")
		duration := int64(30000)
		if _, err = env.server.playlists.AddItem(ctx, takeoverPlaylist.ID, owner, playlists.ItemInput{AssetID: widgetID, DurationMS: &duration}); err != nil {
			t.Fatal(err)
		}
		rejectedPublication := func(kind string, id uuid.UUID) {
			t.Helper()
			submission, err := env.server.approvals.Submit(ctx, owner, authority, kind, id, nil)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = env.server.approvals.Schedule(ctx, owner, authority, submission.ID, time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			if _, err = env.pool.Exec(ctx, `UPDATE content_submissions SET requested_publication_at=now()-interval '1 minute' WHERE id=$1`, submission.ID); err != nil {
				t.Fatal(err)
			}
			if err = env.server.approvals.ReconcileScheduled(ctx); err != nil {
				t.Fatal(err)
			}
			submission, err = env.server.approvals.GetSubmission(ctx, submission.ID)
			if err != nil || submission.Status != "publication_failed" || !strings.Contains(submission.PublicationFailureReason, "approve the managed presentation") {
				t.Fatalf("due managed publication = %#v, %v", submission, err)
			}
		}
		rejectedPublication(approvals.TypePlaylist, takeoverPlaylist.ID)
		published, err := env.server.playlists.Get(ctx, takeoverPlaylist.ID)
		if err != nil || published.Revision != takeoverPlaylist.Revision || len(published.Items) != 1 || published.Items[0].LayoutID == nil || *published.Items[0].LayoutID != fallback.ID {
			t.Fatalf("failed scheduled playlist publication replaced previous playback = %#v, %v", published, err)
		}
		if err := env.server.playlists.Delete(ctx, takeoverPlaylist.ID, owner); err != nil {
			t.Fatal(err)
		}
		if err := scheduler.Delete(ctx, scheduled.ID, owner); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `UPDATE screen_playlist_assignments SET layout_id=NULL,playlist_id=$2 WHERE screen_id=$1`, env.screenID, parent.ID); err != nil {
			t.Fatal(err)
		}

		// A publisher under Contributors policy cannot publish a snapshot
		// that would introduce the unapproved dependency.
		if status, body := client.call("owner", http.MethodPost, "/api/v1/playlists/"+parent.ID.String()+"/publish", true, "{}"); status != http.StatusConflict || errorCode(body) != "content_not_approved" {
			t.Fatalf("publish unapproved composition = %d %v", status, body)
		}
		playerManifest, _, err = env.server.playlists.BuildManifest(ctx, env.screenID)
		if err != nil || playerManifest.DirectFallbackPlaylist != nil || len(playerManifest.Schedules) != 1 || playerManifest.Schedules[0].ID != healthy.ID || len(playerManifest.Layouts) != 1 || playerManifest.Layouts[0].ID != fallback.ID || len(playerManifest.Widgets) != 0 {
			t.Fatalf("manifest with refused assigned composition = %#v, %v", playerManifest, err)
		}
		manifestCtx, cancelManifest := context.WithTimeout(ctx, 5*time.Second)
		defer cancelManifest()
		if playerManifest, _, err := singlePlaylists.BuildManifest(manifestCtx, env.screenID); err != nil || playerManifest.DirectFallbackPlaylist != nil || len(playerManifest.Widgets) != 0 {
			t.Fatalf("single-connection managed manifest = %#v, %v", playerManifest, err)
		}
		if err := scheduler.Delete(ctx, healthy.ID, owner); err != nil {
			t.Fatal(err)
		}
		if plan, err := planner.At(ctx, env.screenID, time.Now()); err != nil || plan.Selected != nil {
			t.Fatalf("Playback Plan selected blocked fallback = %#v, %v", plan.Selected, err)
		}
		if _, err := env.pool.Exec(ctx, `DELETE FROM screen_playlist_assignments WHERE screen_id=$1`, env.screenID); err != nil {
			t.Fatal(err)
		}

		zone, err := layoutService.Create(ctx, owner, "Managed zone", "", "landscape", 1920, 1080)
		if err != nil {
			t.Fatal(err)
		}
		zone.Draft.Placements = append(zone.Draft.Placements,
			layouts.Placement{ID: uuid.New(), Type: "playlistZone", Name: "Managed", Width: 400, Height: 300, Opacity: 1, Visible: false, PlaylistID: &playlistID},
			layouts.Placement{ID: uuid.New(), Type: "widget", Name: "Hidden Widget", X: 400, Width: 400, Height: 300, Layer: 1, Opacity: 1, Visible: false, WidgetID: &widgetID},
			layouts.Placement{ID: uuid.New(), Type: "primitive", Name: "Visible heading", Width: 400, Height: 100, Layer: 2, Opacity: 1, Visible: true, Primitive: &layouts.Primitive{Kind: "text", Text: "Welcome", FontFamily: "Inter", FontSize: 48, Color: "#FFFFFF"}},
		)
		zone, err = layoutService.SaveDraft(ctx, zone.ID, owner, zone.DraftRevision, zone.Draft)
		if err != nil {
			t.Fatal(err)
		}
		// Publish under review without approving the hidden content. It stays
		// in the authoring revision and deletion index but not on the Player.
		hiddenRevision, err := layoutService.Publish(ctx, zone.ID, owner, zone.DraftRevision)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = env.pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,layout_id) VALUES($1,$2,$3)`, uuid.New(), env.screenID, zone.ID); err != nil {
			t.Fatal(err)
		}
		playerManifest, _, err = env.server.playlists.BuildManifest(ctx, env.screenID)
		if err != nil || playerManifest.DirectFallbackLayout == nil || playerManifest.DirectFallbackLayout.ID != zone.ID ||
			len(playerManifest.DirectFallbackLayout.Document.Placements) != 1 || !playerManifest.DirectFallbackLayout.Document.Placements[0].Visible ||
			len(playerManifest.Playlists) != 0 || len(playerManifest.Widgets) != 0 {
			t.Fatalf("manifest with hidden managed content = %#v, %v", playerManifest, err)
		}
		assertSelection("assignment", zone.ID)
		if err := installService.Remove(ctx, "example.repository-status", owner); !errors.As(err, &inUse) {
			t.Fatalf("removal while hidden managed content is referenced = %v, want InUseError", err)
		}

		// Making the zone visible changes eligibility. A due editorial
		// submission must fail without replacing the last playable revision.
		zone.Draft.Placements[0].Visible = true
		zone, err = layoutService.SaveDraft(ctx, zone.ID, owner, zone.DraftRevision, zone.Draft)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := layoutService.Publish(ctx, zone.ID, owner, zone.DraftRevision); !errors.Is(err, approvals.ErrNotApproved) {
			t.Fatalf("publish unapproved Layout composition = %v", err)
		}
		env.server.approvals.SetProvider(approvals.TypeLayout, layoutService)
		rejectedPublication(approvals.TypeLayout, zone.ID)
		playerManifest, _, err = env.server.playlists.BuildManifest(ctx, env.screenID)
		if err != nil || playerManifest.DirectFallbackLayout == nil || playerManifest.DirectFallbackLayout.RevisionID != hiddenRevision.ID || len(playerManifest.Widgets) != 0 {
			t.Fatalf("failed scheduled publication replaced previous playback = %#v, %v", playerManifest, err)
		}
		if _, err := env.pool.Exec(ctx, `DELETE FROM screen_playlist_assignments WHERE screen_id=$1`, env.screenID); err != nil {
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

		// The live Layout protects the managed playlist, but the retained
		// draft and revision rows of a soft-deleted Layout must not block removal.
		draftOnly, err := layoutService.Create(ctx, owner, "Draft-only zone", "", "landscape", 1920, 1080)
		if err != nil {
			t.Fatal(err)
		}
		draftOnly, err = layoutService.SaveDraft(ctx, draftOnly.ID, owner, draftOnly.DraftRevision, zone.Draft)
		if err != nil {
			t.Fatal(err)
		}
		if err := installService.Remove(ctx, "example.repository-status", owner); !errors.As(err, &inUse) {
			t.Fatalf("removal while referenced by live drafts = %v, want InUseError", err)
		}
		if err := layoutService.Delete(ctx, draftOnly.ID, owner); err != nil {
			t.Fatal(err)
		}
		if _, err := layoutService.Publish(ctx, zone.ID, owner, zone.DraftRevision); err != nil {
			t.Fatal(err)
		}
		if err := installService.Remove(ctx, "example.repository-status", owner); !errors.As(err, &inUse) {
			t.Fatalf("removal while referenced by live Layout = %v, want InUseError", err)
		}
		if err := layoutService.Delete(ctx, zone.ID, owner); err != nil {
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

func (s *reviewPolicySettings) OrganizationInTx(ctx context.Context, _ pgx.Tx) (settings.Document, error) {
	return s.Organization(ctx)
}
