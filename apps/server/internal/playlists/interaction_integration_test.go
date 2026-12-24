package playlists

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

type linkFixture struct {
	*capabilityFixture
	layouts *layouts.Service
}

func setupLinkFixture(t *testing.T) linkFixture {
	t.Helper()
	f := linkFixture{capabilityFixture: setupCapabilityFixture(t)}
	f.layouts = layouts.NewService(f.pool)
	f.layouts.SetManifestInvalidator(f.service)
	return f
}

func opens(kind string, id uuid.UUID) *layouts.InteractionAction {
	if kind == "playlist" {
		return &layouts.InteractionAction{Action: "open_playlist", PlaylistID: &id}
	}
	return &layouts.InteractionAction{Action: "open_layout", LayoutID: &id}
}

func pageDocument(actions ...*layouts.InteractionAction) layouts.Document {
	document := layouts.Document{SchemaVersion: 2, Canvas: layouts.Canvas{Width: 1920, Height: 1080, Orientation: "landscape", BackgroundColor: "#000000"}}
	document.Placements = []layouts.Placement{{ID: uuid.New(), Type: "primitive", Name: "Title", Width: 100, Height: 100, Opacity: 1, Visible: true, Primitive: &layouts.Primitive{Kind: "rectangle"}}}
	for _, action := range actions {
		placement := document.Placements[0]
		placement.ID, placement.Name = uuid.New(), "Button"
		placement.Interaction = &layouts.PlacementInteraction{Label: "Open", On: layouts.InteractionEvents{Activate: action}}
		document.Placements = append(document.Placements, placement)
	}
	return document
}

func (f linkFixture) page(t *testing.T, name string) uuid.UUID {
	t.Helper()
	layout, err := f.layouts.Create(f.ctx, f.user, name, "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	return layout.ID
}

func (f linkFixture) draft(t *testing.T, id uuid.UUID, document layouts.Document) int64 {
	t.Helper()
	current, err := f.layouts.Get(f.ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := f.layouts.SaveDraft(f.ctx, id, f.user, current.DraftRevision, document)
	if err != nil {
		t.Fatal(err)
	}
	return saved.DraftRevision
}

func (f linkFixture) publish(t *testing.T, id uuid.UUID, document layouts.Document) {
	t.Helper()
	if _, err := f.layouts.Publish(f.ctx, id, f.user, f.draft(t, id, document)); err != nil {
		t.Fatal(err)
	}
}

func (f linkFixture) manifest(t *testing.T) Manifest {
	t.Helper()
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	return manifest
}

func layoutIDs(manifest Manifest) []uuid.UUID {
	ids := []uuid.UUID{}
	for _, layout := range manifest.Layouts {
		ids = append(ids, layout.ID)
	}
	return ids
}

func expectLayouts(t *testing.T, manifest Manifest, want ...uuid.UUID) {
	t.Helper()
	if got := layoutIDs(manifest); !slices.Equal(got, want) {
		t.Fatalf("manifest Layouts = %v, want %v", got, want)
	}
}

func hasActions(manifest Manifest) bool {
	for _, layout := range append(slices.Clone(manifest.Layouts), *manifest.Layout) {
		if layout.Document.Interaction != nil || slices.ContainsFunc(layout.Document.Placements, func(p layouts.Placement) bool { return p.Interaction != nil || p.WidgetInput != nil }) {
			return true
		}
	}
	return false
}

var interactive = map[string]int{interactionSessionCapability: 1}

func TestInteractiveManifestCarriesTheReachablePages(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor, room, unpublished := f.page(t, "Home"), f.page(t, "Floor"), f.page(t, "Room"), f.page(t, "Unpublished")
	image, _ := insertReadinessImage(t, f.capabilityFixture)
	video, err := f.service.Create(f.ctx, f.user, "Tour", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(5000)
	if _, err = f.service.AddItem(f.ctx, video.ID, f.user, ItemInput{AssetID: image, DurationMS: &duration}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, video.ID, f.user)

	// Home, Floor and Room form a cycle.
	idle := 30
	start := pageDocument(opens("layout", floor), opens("playlist", video.ID), opens("layout", unpublished))
	start.Interaction = &layouts.DocumentInteraction{IdleSeconds: &idle}
	f.publish(t, room, pageDocument(opens("layout", home), &layouts.InteractionAction{Action: "back"}))
	f.publish(t, floor, pageDocument(opens("layout", room), opens("layout", home)))
	f.publish(t, home, start)
	if _, err = f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}

	// An older Player plays the start page as display-only content.
	f.reportCapabilities(t, "{1,2,3}", nil)
	older := f.manifest(t)
	expectLayouts(t, older, home)
	if hasActions(older) || len(older.Playlists) != 0 || len(older.Assets) != 0 {
		t.Fatalf("older Player received interaction data: %+v", older)
	}

	f.reportCapabilities(t, "{1,2,3}", interactive)
	manifest := f.manifest(t)
	expectLayouts(t, manifest, home, floor, room)
	if !hasActions(manifest) || manifest.Layout.ID != home || manifest.Layout.Document.Interaction == nil || *manifest.Layout.Document.Interaction.IdleSeconds != idle {
		t.Fatalf("start page lost its interaction data: %+v", manifest.Layout)
	}
	if len(manifest.Playlists) != 1 || manifest.Playlists[0].ID != video.ID || len(manifest.Assets) != 1 {
		t.Fatalf("linked playlist is incomplete: %+v", manifest.Playlists)
	}
	if manifest.SchemaVersion != older.SchemaVersion || manifest.Layouts[0].DocumentSHA256 != older.Layouts[0].DocumentSHA256 {
		t.Fatal("interaction data changed the manifest version or the revision digest")
	}

	// A page that nobody can reach any more leaves the manifest. A page that
	// becomes available enters it.
	version := manifest.ManifestVersion
	f.publish(t, unpublished, pageDocument())
	manifest = f.manifest(t)
	expectLayouts(t, manifest, home, floor, unpublished, room)
	if manifest.ManifestVersion <= version {
		t.Fatal("first publication of a linked page did not refresh the screen")
	}

	// A hidden button opens nothing.
	hidden := pageDocument(opens("layout", floor), opens("layout", unpublished))
	hidden.Placements[2].Visible = false
	f.publish(t, home, hidden)
	expectLayouts(t, f.manifest(t), home, floor, room)
}

func TestLinkedPageChangesRefreshTheScreen(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor, room := f.page(t, "Home"), f.page(t, "Floor"), f.page(t, "Room")
	f.publish(t, room, pageDocument())
	f.publish(t, floor, pageDocument(opens("layout", room)))
	f.publish(t, home, pageDocument(opens("layout", floor)))
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	version := f.manifest(t).ManifestVersion
	refreshed := func(change string) {
		t.Helper()
		next := f.manifest(t).ManifestVersion
		if next <= version {
			t.Fatalf("%s did not refresh the screen", change)
		}
		version = next
	}

	image, _ := insertReadinessImage(t, f.capabilityFixture)
	withImage := pageDocument()
	withImage.Placements = append(withImage.Placements, layouts.Placement{ID: uuid.New(), Type: "asset", Name: "Map", Width: 100, Height: 100, Opacity: 1, Visible: true, AssetID: &image})
	f.publish(t, room, withImage)
	refreshed("a revision two links away")
	if assets := f.manifest(t).Assets; len(assets) != 1 || assets[0].AssetID != image {
		t.Fatalf("media of a linked page is missing: %+v", assets)
	}

	// The start page looks the same, so it keeps its preview image.
	if _, err := f.pool.Exec(f.ctx, `UPDATE layouts SET preview_image=$1,preview_content_type='image/jpeg',preview_width=960,preview_height=540,preview_updated_at=now(),preview_capture_version=1`, []byte{1}); err != nil {
		t.Fatal(err)
	}
	if err := f.service.AssetChanged(f.ctx, image, "test.media.changed"); err != nil {
		t.Fatal(err)
	}
	refreshed("media on a linked page")
	if _, err := f.layouts.PreviewImage(f.ctx, home); err != nil {
		t.Fatalf("the start page lost its preview: %v", err)
	}
	if _, err := f.layouts.PreviewImage(f.ctx, room); !errors.Is(err, layouts.ErrNotFound) {
		t.Fatalf("the changed page kept its preview: %v", err)
	}

	// A link does not block deletion. Studio names the linking page first.
	target, err := f.layouts.Get(f.ctx, room)
	if err != nil {
		t.Fatal(err)
	}
	if len(target.Usage.LinkedFrom) != 1 || target.Usage.LinkedFrom[0].Name != "Floor" {
		t.Fatalf("linkedFrom = %+v", target.Usage.LinkedFrom)
	}
	if err = f.layouts.Delete(f.ctx, room, f.user); err != nil {
		t.Fatal(err)
	}
	refreshed("deletion of a linked page")
	expectLayouts(t, f.manifest(t), home, floor)

	// The dead link does not block an unrelated edit, a copy, or a new
	// publication. A new link to the deleted page is refused.
	f.publish(t, floor, pageDocument(opens("layout", room), opens("layout", home)))
	if _, err = f.layouts.Duplicate(f.ctx, floor, f.user, layouts.Copy{}); err != nil {
		t.Fatal(err)
	}
	current, err := f.layouts.Get(f.ctx, home)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.layouts.SaveDraft(f.ctx, home, f.user, current.DraftRevision, pageDocument(opens("layout", room))); !errors.Is(err, layouts.ErrLinkTargetNotFound) {
		t.Fatalf("new link to a deleted page: %v", err)
	}
}

func TestDeletedLinkedPlaylistRefreshesTheScreen(t *testing.T) {
	f := setupLinkFixture(t)
	home := f.page(t, "Home")
	image, _ := insertReadinessImage(t, f.capabilityFixture)
	playlist, err := f.service.Create(f.ctx, f.user, "Tour", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(5000)
	if _, err = f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: image, DurationMS: &duration}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)
	f.publish(t, home, pageDocument(opens("playlist", playlist.ID)))
	if _, err = f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	before := f.manifest(t)
	if detail, err := f.service.Get(f.ctx, playlist.ID); err != nil || len(detail.Usage.LinkedFrom) != 1 {
		t.Fatalf("playlist linkedFrom: %+v, %v", detail.Usage.LinkedFrom, err)
	}
	if err = f.service.Delete(f.ctx, playlist.ID, f.user); err != nil {
		t.Fatal(err)
	}
	after := f.manifest(t)
	if len(before.Playlists) != 1 || len(after.Playlists) != 0 || after.ManifestVersion <= before.ManifestVersion {
		t.Fatalf("before %d playlists, after %d, versions %d and %d", len(before.Playlists), len(after.Playlists), before.ManifestVersion, after.ManifestVersion)
	}
}

func TestBrokenLinkedPageDoesNotStopTheStartPage(t *testing.T) {
	f := setupLinkFixture(t)
	home, broken, other := f.page(t, "Home"), f.page(t, "Broken"), f.page(t, "Other")
	image, _ := insertReadinessImage(t, f.capabilityFixture)
	withImage := pageDocument()
	withImage.Placements = append(withImage.Placements, layouts.Placement{ID: uuid.New(), Type: "asset", Name: "Map", Width: 100, Height: 100, Opacity: 1, Visible: true, AssetID: &image})
	f.publish(t, broken, withImage)
	f.publish(t, other, pageDocument())
	f.publish(t, home, pageDocument(opens("layout", broken), opens("layout", other)))
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	expectLayouts(t, f.manifest(t), home, broken, other)
	if _, err := f.pool.Exec(f.ctx, `UPDATE assets SET deleted_at=now() WHERE id=$1`, image); err != nil {
		t.Fatal(err)
	}
	expectLayouts(t, f.manifest(t), home, other)
}

func TestSynchronizedGroupStaysDisplayOnly(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor := f.page(t, "Home"), f.page(t, "Floor")
	f.publish(t, floor, pageDocument())
	f.publish(t, home, pageDocument(opens("layout", floor)))
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	group := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Lobby wall',$3)`, group, f.org, f.user); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, f.screen); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_group_playlist_assignments(screen_group_id,layout_id,assigned_by) VALUES($1,$2,$3)`, group, home, f.user); err != nil {
		t.Fatal(err)
	}
	manifest := f.manifest(t)
	if manifest.SyncGroup == nil {
		t.Fatal("the screen is not in the group")
	}
	expectLayouts(t, manifest, home)
	if hasActions(manifest) {
		t.Fatal("a synchronized screen received actions")
	}
}

func TestPublishRefusesTooManyLinkedPages(t *testing.T) {
	f := setupLinkFixture(t)
	home, hub := f.page(t, "Home"), f.page(t, "Hub")
	actions := []*layouts.InteractionAction{}
	for index := range 64 {
		id := f.page(t, fmt.Sprintf("Page %d", index))
		f.publish(t, id, pageDocument())
		actions = append(actions, opens("layout", id))
	}
	// Hub links to 63 pages. Home reaches those pages and Hub: 64.
	f.publish(t, hub, pageDocument(actions[:63]...))
	f.publish(t, home, pageDocument(opens("layout", hub)))
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	if got := len(f.manifest(t).Layouts); got != 65 {
		t.Fatalf("%d Layouts at the limit, want 65", got)
	}

	// Hub itself stays inside the limit with one more page. Home does not.
	revision := f.draft(t, hub, pageDocument(actions...))
	_, err := f.layouts.Publish(f.ctx, hub, f.user, revision)
	var limit *layouts.LinkLimitError
	if !errors.As(err, &limit) || limit.StartPage != "Home" {
		t.Fatalf("publication over the limit: %v", err)
	}
	if got := len(f.manifest(t).Layouts); got != 65 {
		t.Fatalf("a refused publication changed the manifest: %d Layouts", got)
	}
}

func (f linkFixture) loop(t *testing.T, name string, start *uuid.UUID) uuid.UUID {
	t.Helper()
	image, _ := insertReadinessImage(t, f.capabilityFixture)
	playlist, err := f.service.Create(f.ctx, f.user, name, "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(5000)
	if _, err = f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: image, DurationMS: &duration}); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.SetInteraction(f.ctx, playlist.ID, f.user, InteractionInput{StartLayoutID: start}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)
	return playlist.ID
}

func startOf(manifest Manifest, playlist uuid.UUID) *uuid.UUID {
	for _, item := range manifest.Playlists {
		if item.ID == playlist && item.Interaction != nil {
			return &item.Interaction.StartLayoutID
		}
	}
	if manifest.Playlist != nil && manifest.Playlist.ID == playlist && manifest.Playlist.Interaction != nil {
		return &manifest.Playlist.Interaction.StartLayoutID
	}
	return nil
}

func TestAttractLoopSendsItsStartPage(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor := f.page(t, "Home"), f.page(t, "Floor")
	f.publish(t, floor, pageDocument())
	loop := f.loop(t, "Lobby", &home)
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, &loop, nil, f.user); err != nil {
		t.Fatal(err)
	}

	// The start page is not published yet, so a touch opens nothing.
	f.reportCapabilities(t, "{1,2,3}", interactive)
	// The Player still learns that the items of the playlist are display-only.
	manifest := f.manifest(t)
	expectLayouts(t, manifest)
	if start := startOf(manifest, loop); start == nil || *start != home {
		t.Fatalf("start page = %v, want the Layout that is not available", start)
	}
	version := manifest.ManifestVersion
	f.publish(t, home, pageDocument(opens("layout", floor)))
	manifest = f.manifest(t)
	expectLayouts(t, manifest, home, floor)
	if start := startOf(manifest, loop); start == nil || *start != home || manifest.ManifestVersion <= version {
		t.Fatalf("start page = %v, version %d after %d", start, manifest.ManifestVersion, version)
	}
	if layout, err := f.layouts.Get(f.ctx, home); err != nil || len(layout.Usage.StartPageOf) != 1 || layout.Usage.StartPageOf[0].Name != "Lobby" {
		t.Fatalf("startPageOf = %+v, %v", layout.Usage.StartPageOf, err)
	}

	// An older Player keeps the plain playlist.
	f.reportCapabilities(t, "{1,2,3}", nil)
	manifest = f.manifest(t)
	expectLayouts(t, manifest)
	if startOf(manifest, loop) != nil {
		t.Fatal("an older Player received a start page")
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)

	// A playlist in a Layout zone is not an attract loop.
	zone := pageDocument()
	zone.Placements = append(zone.Placements, layouts.Placement{ID: uuid.New(), Type: "playlistZone", Name: "Loop", Width: 100, Height: 100, Opacity: 1, Visible: true, PlaylistID: &loop})
	outer := f.page(t, "Outer")
	f.publish(t, outer, zone)
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &outer, f.user); err != nil {
		t.Fatal(err)
	}
	manifest = f.manifest(t)
	expectLayouts(t, manifest, outer)
	if startOf(manifest, loop) != nil {
		t.Fatal("a playlist zone became an attract loop")
	}
}

func TestAttractLoopFollowsTheDraft(t *testing.T) {
	f := setupLinkFixture(t)
	home, other := f.page(t, "Home"), f.page(t, "Other")
	f.publish(t, home, pageDocument())
	f.publish(t, other, pageDocument())
	loop := f.loop(t, "Lobby", &home)
	first, err := f.service.Get(f.ctx, loop)
	if err != nil {
		t.Fatal(err)
	}
	expect := func(playlist Playlist, want uuid.UUID, where string) {
		t.Helper()
		if playlist.Interaction == nil || playlist.Interaction.StartLayoutID != want {
			t.Fatalf("%s: %+v, want %s", where, playlist.Interaction, want)
		}
	}

	draft, err := f.service.SetInteraction(f.ctx, loop, f.user, InteractionInput{StartLayoutID: &other})
	if err != nil {
		t.Fatal(err)
	}
	expect(draft, other, "draft")
	if !draft.HasUnpublishedChanges {
		t.Fatal("the new start page is not an unpublished change")
	}
	if first, err = f.service.Get(f.ctx, loop); err != nil {
		t.Fatal(err)
	}
	expect(first, home, "published")
	copied, err := f.service.Duplicate(f.ctx, loop, f.user)
	if err != nil {
		t.Fatal(err)
	}
	expect(copied, other, "copy")
	publishDraftForTest(t, f.ctx, f.service, loop, f.user)
	restored, err := f.service.RestoreRevision(f.ctx, loop, first.Revision, f.user)
	if err != nil {
		t.Fatal(err)
	}
	expect(restored.Playlist, home, "restored draft")

	// A deleted start page does not block a publication. Studio still shows
	// that one is set.
	if err = f.layouts.Delete(f.ctx, home, f.user); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, loop, f.user)
	published, err := f.service.Get(f.ctx, loop)
	if err != nil {
		t.Fatal(err)
	}
	expect(published, home, "deleted start page")
	if published.Interaction.Published || published.Interaction.StartLayoutName != "" {
		t.Fatalf("a deleted start page looks available: %+v", published.Interaction)
	}
	if _, err = f.service.SetInteraction(f.ctx, loop, f.user, InteractionInput{StartLayoutID: &home}); !errors.Is(err, ErrStartLayoutNotFound) {
		t.Fatalf("a deleted Layout was accepted: %v", err)
	}
	cleared, err := f.service.SetInteraction(f.ctx, loop, f.user, InteractionInput{})
	if err != nil || cleared.Interaction != nil {
		t.Fatalf("cleared: %+v, %v", cleared.Interaction, err)
	}
}

func TestVisitorInputPolicyMakesAScreenDisplayOnly(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor := f.page(t, "Home"), f.page(t, "Floor")
	f.publish(t, floor, pageDocument())
	f.publish(t, home, pageDocument(opens("layout", floor)))
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	policies := settings.NewService(f.pool, nil, settings.HardLimits{MaxUploadBytes: 5 << 30})
	version := f.manifest(t).ManifestVersion
	expect := func(change string, allowed, refreshed bool) {
		t.Helper()
		manifest := f.manifest(t)
		if hasActions(manifest) != allowed || (len(manifest.Layouts) == 2) != allowed {
			t.Fatalf("%s: actions %v, %d Layouts", change, hasActions(manifest), len(manifest.Layouts))
		}
		if (manifest.ManifestVersion > version) != refreshed {
			t.Fatalf("%s: manifest version %d after %d", change, manifest.ManifestVersion, version)
		}
		version = manifest.ManifestVersion
	}
	screen := func(values map[string]any) {
		t.Helper()
		current, err := policies.ScreenPolicy(f.ctx, f.screen)
		if err == nil {
			_, err = policies.PutScreenPolicy(f.ctx, f.user, f.screen, current.Revision, values)
		}
		if err != nil {
			t.Fatal(err)
		}
	}

	screen(map[string]any{settings.VisitorInputKey: false})
	expect("the screen turns input off", false, true)
	screen(map[string]any{settings.VisitorInputKey: false, "player.playback.default_volume": 0.5})
	expect("an unrelated setting", false, false)
	if err := policies.DeleteScreenPolicy(f.ctx, f.user, f.screen); err != nil {
		t.Fatal(err)
	}
	expect("the screen inherits again", true, true)
	organization, err := policies.Organization(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = policies.UpdateOrganization(f.ctx, f.user, organization.Revision, map[string]any{settings.VisitorInputKey: false}); err != nil {
		t.Fatal(err)
	}
	expect("the organization turns input off", false, true)
	screen(map[string]any{settings.VisitorInputKey: true})
	expect("one screen turns it on", true, true)

	// The screens of a Display Group never take input, so a group has no switch.
	if _, err = policies.PutGroupPolicy(f.ctx, f.user, uuid.New(), 0, 0, map[string]any{settings.VisitorInputKey: true}); err == nil || !strings.Contains(err.Error(), "setting_not_allowed_at_scope") {
		t.Fatalf("a Display Group accepted the switch: %v", err)
	}
}

func TestPageMapFollowsTheDrafts(t *testing.T) {
	f := setupLinkFixture(t)
	home, floor, room, gone := f.page(t, "Home"), f.page(t, "Floor"), f.page(t, "Room"), f.page(t, "Gone")
	video, err := f.service.Create(f.ctx, f.user, "Tour", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	f.publish(t, room, pageDocument())
	f.publish(t, floor, pageDocument())
	f.draft(t, floor, pageDocument(opens("layout", room), opens("layout", home)))
	start := pageDocument(opens("layout", floor), opens("layout", floor), opens("playlist", video.ID), opens("layout", gone), opens("layout", room))
	start.Placements[5].Visible = false
	f.draft(t, home, start)
	if err := f.layouts.Delete(f.ctx, gone, f.user); err != nil {
		t.Fatal(err)
	}

	pages, err := f.layouts.PageMap(f.ctx, home)
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, page := range pages.Pages {
		from := []string{}
		for _, link := range page.OpenedFrom {
			from = append(from, map[uuid.UUID]string{home: "home", floor: "floor"}[link.LayoutID]+"/"+link.Label)
		}
		got = append(got, fmt.Sprintf("%s %q %s <- %s", page.Type, page.Name, page.State, strings.Join(from, ",")))
	}
	want := []string{
		`layout "Home" unpublished <- floor/Open`,
		`layout "Floor" changed <- home/Open,home/Open`,
		`playlist "Tour" unpublished <- home/Open`,
		`layout "" deleted <- home/Open`,
		`layout "Room" published <- floor/Open`,
	}
	if !slices.Equal(got, want) || pages.Exceeded {
		t.Fatalf("page map =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if _, err := f.layouts.PageMap(f.ctx, gone); !errors.Is(err, layouts.ErrNotFound) {
		t.Fatalf("page map of a deleted Layout: %v", err)
	}
}

func TestAssignmentSaysWhyTouchDoesNotWork(t *testing.T) {
	f := setupLinkFixture(t)
	home, room := f.page(t, "Home"), f.page(t, "Room")
	f.publish(t, room, pageDocument())
	f.publish(t, home, pageDocument(opens("layout", room)))
	limitation := func() string {
		t.Helper()
		assignment, err := f.service.ReadAssignment(f.ctx, f.screen)
		if err != nil {
			t.Fatal(err)
		}
		if assignment.Interaction == nil {
			return "not interactive"
		}
		return assignment.Interaction.Limitation
	}
	expect := func(want string) {
		t.Helper()
		if got := limitation(); got != want {
			t.Fatalf("limitation = %q, want %q", got, want)
		}
	}
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &room, f.user); err != nil {
		t.Fatal(err)
	}
	expect("not interactive")
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	// A screen that never reported receives no actions either.
	expect(limitationPlayerUnsupported)
	f.reportCapabilities(t, "{1,2,3}", nil)
	expect(limitationPlayerUnsupported)
	f.reportCapabilities(t, "{1,2,3}", interactive)
	expect("")
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_player_policies(screen_id,policy) VALUES($1,jsonb_build_object($2::text,false)) ON CONFLICT(screen_id) DO UPDATE SET policy=EXCLUDED.policy`, f.screen, settings.VisitorInputKey); err != nil {
		t.Fatal(err)
	}
	expect(limitationTurnedOff)

	// The lists mark the content that visitors can use.
	list, err := f.layouts.List(f.ctx, "", false, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range list.Items {
		if item.Interactive != (item.ID == home) {
			t.Fatalf("%s interactive = %v", item.Name, item.Interactive)
		}
	}
	loop, err := f.service.Create(f.ctx, f.user, "Loop", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	marked := func() bool {
		t.Helper()
		found, err := f.service.ListAfter(f.ctx, "Loop", nil, 5)
		if err != nil || len(found) != 1 {
			t.Fatalf("playlists = %+v err=%v", found, err)
		}
		return found[0].Interactive
	}
	if marked() {
		t.Fatal("an empty playlist is not interactive")
	}
	if _, err = f.pool.Exec(f.ctx, `UPDATE playlists SET start_layout_id=$2 WHERE id=$1`, loop.ID, home); err != nil {
		t.Fatal(err)
	}
	if !marked() {
		t.Fatal("an attract loop is interactive")
	}
}

// publishItems replaces the published items of a playlist.
func (f linkFixture) publishItems(t *testing.T, id uuid.UUID, layoutIDs ...uuid.UUID) error {
	t.Helper()
	duration := int64(5000)
	document := playlistSnapshot{Name: "Tour", SourceType: "static", TagMatch: "any", TagImageDurationMS: 10000}
	for _, layout := range layoutIDs {
		document.Items = append(document.Items, playlistSnapshotItem{ID: uuid.New(), LayoutID: &layout, DurationMS: &duration, FitMode: "contain", Transition: "none", DeliveryPolicy: "stream"})
	}
	raw, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := f.pool.Begin(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(f.ctx)
	if _, err = f.service.PublishSnapshotTx(f.ctx, tx, id, raw, 0, f.user); err != nil {
		return err
	}
	return tx.Commit(f.ctx)
}

func TestLayoutsInLinkedPlaylistsCountTowardTheLimit(t *testing.T) {
	f := setupLinkFixture(t)
	home, hub := f.page(t, "Home"), f.page(t, "Hub")
	pages := []uuid.UUID{}
	for index := range 65 {
		id := f.page(t, fmt.Sprintf("Page %d", index))
		f.publish(t, id, pageDocument())
		pages = append(pages, id)
	}
	tour, err := f.service.Create(f.ctx, f.user, "Tour", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	refused := func(err error) {
		t.Helper()
		var limit *layouts.LinkLimitError
		if !errors.As(err, &limit) || limit.StartPage != "Home" {
			t.Fatalf("publication over the limit: %v", err)
		}
	}

	// A new link to a playlist with 65 Layouts exceeds the limit.
	if err = f.publishItems(t, tour.ID, pages...); err != nil {
		t.Fatal(err)
	}
	_, err = f.layouts.Publish(f.ctx, home, f.user, f.draft(t, home, pageDocument(opens("playlist", tour.ID))))
	refused(err)

	// A Layout that is both an item and a link target counts one time.
	if err = f.publishItems(t, tour.ID, pages[:64]...); err != nil {
		t.Fatal(err)
	}
	f.publish(t, home, pageDocument(opens("playlist", tour.ID), opens("layout", pages[0])))

	// The items of a playlist are published separately from the start page.
	refused(f.publishItems(t, tour.ID, pages...))

	// An item can also open more pages than the start page may reach.
	if err = f.publishItems(t, tour.ID, pages[:63]...); err != nil {
		t.Fatal(err)
	}
	f.publish(t, hub, pageDocument(opens("layout", pages[63])))
	refused(f.publishItems(t, tour.ID, append(slices.Clone(pages[:63]), hub)...))

	if _, err = f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", interactive)
	if got := len(f.manifest(t).Layouts); got != 64 {
		t.Fatalf("%d Layouts, want the start page and 63 items", got)
	}
}

func TestConcurrentPublicationsCannotExceedTheLinkLimit(t *testing.T) {
	f := setupLinkFixture(t)
	home, left, right := f.page(t, "Home"), f.page(t, "Left"), f.page(t, "Right")
	actions := []*layouts.InteractionAction{}
	for index := range 63 {
		id := f.page(t, fmt.Sprintf("Page %d", index))
		f.publish(t, id, pageDocument())
		actions = append(actions, opens("layout", id))
	}
	f.publish(t, left, pageDocument())
	f.publish(t, right, pageDocument())
	// Home reaches 61 pages and the two hubs. There is room for one more page.
	f.publish(t, home, pageDocument(append(slices.Clone(actions[:61]), opens("layout", left), opens("layout", right))...))
	drafts := map[uuid.UUID]int64{
		left:  f.draft(t, left, pageDocument(actions[61])),
		right: f.draft(t, right, pageDocument(actions[62])),
	}
	results := make(chan error, len(drafts))
	for id, revision := range drafts {
		go func() {
			_, err := f.layouts.Publish(f.ctx, id, f.user, revision)
			results <- err
		}()
	}
	refused := 0
	for range drafts {
		var limit *layouts.LinkLimitError
		if err := <-results; errors.As(err, &limit) {
			refused++
		} else if err != nil {
			t.Fatal(err)
		}
	}
	if refused != 1 {
		t.Fatalf("%d of 2 concurrent publications refused, want 1", refused)
	}
}
