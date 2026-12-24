package playlists

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

type directoryFixture struct {
	linkFixture
	source, widget uuid.UUID
}

func setupDirectoryFixture(t *testing.T) directoryFixture {
	t.Helper()
	f := directoryFixture{linkFixture: setupLinkFixture(t)}
	f.layouts.SetContentDefinitions(f.service.definitions)
	source, err := f.media.CreateDataSource(f.ctx, f.user, media.DataSourceInput{
		Provider: "manual", Name: "Staff",
		Configuration: json.RawMessage(`{"columns":[{"key":"name","label":"Name","type":"text"}],"rows":[]}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	f.source = source.ID
	f.widget = f.createWidget(t, "list", map[string]any{"dataSourceId": source.ID.String(), "primaryField": "name"})
	return f
}

func (f directoryFixture) createWidget(t *testing.T, provider string, configuration map[string]any) uuid.UUID {
	t.Helper()
	raw, _ := json.Marshal(configuration)
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: provider, Name: provider, Configuration: raw})
	if err != nil {
		t.Fatal(err)
	}
	return widget.ID
}

func widgetPage(widget uuid.UUID, on map[string]layouts.InteractionAction) layouts.Document {
	document := pageDocument()
	placement := document.Placements[0]
	placement.ID, placement.Name, placement.Type, placement.Primitive, placement.WidgetID = uuid.New(), "Staff", "widget", nil, &widget
	placement.WidgetInput = &layouts.WidgetInput{Label: "Staff", On: on}
	document.Placements = append(document.Placements, placement)
	return document
}

func (f directoryFixture) detailsPage(actions ...*layouts.InteractionAction) layouts.Document {
	document := pageDocument(actions...)
	document.Interaction = &layouts.DocumentInteraction{Record: &layouts.DetailsRecord{DataSourceID: f.source}}
	name := document.Placements[0]
	name.ID, name.Name = uuid.New(), "Name"
	name.Primitive = &layouts.Primitive{Kind: "text", Binding: &layouts.Binding{DataSourceID: f.source, Field: "name", Record: "selected"}}
	document.Placements = append(document.Placements, name)
	return document
}

// submit publishes a draft as the HTTP API does.
func (f directoryFixture) submit(contentType string, id uuid.UUID, revision int64) error {
	workflow := approvals.NewService(f.pool, editorialTestSettings{values: map[string]any{"content.review_policy": "off"}})
	workflow.SetProvider(approvals.TypeLayout, f.layouts)
	workflow.SetProvider(approvals.TypePlaylist, f.service)
	authority, _ := auth.BuiltinCapabilities(auth.RoleOwner)
	_, err := workflow.SubmitAndPublish(f.ctx, f.user, authority, contentType, id, revision)
	return err
}

func opensRecord(id uuid.UUID) map[string]layouts.InteractionAction {
	return map[string]layouts.InteractionAction{"select": {Action: "open_record", LayoutID: &id}}
}

func TestWidgetInputReachesOnlyACapablePlayer(t *testing.T) {
	f := setupDirectoryFixture(t)
	home, person, map_ := f.page(t, "Home"), f.page(t, "Person"), f.page(t, "Map")
	f.publish(t, map_, pageDocument())
	f.publish(t, person, f.detailsPage(opens("layout", map_)))
	f.publish(t, home, widgetPage(f.widget, opensRecord(person)))
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"widget.tilecast.list": 1, interactionSessionCapability: 1})
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}

	manifest := f.manifest(t)
	expectLayouts(t, manifest, home)
	if hasActions(manifest) || onlyWidget(t, manifest).Presentation.Component.Interaction != nil {
		t.Fatal("a Player without interaction.widget received Widget input")
	}

	f.reportCapabilities(t, "{1,2,3}", map[string]int{"widget.tilecast.list": 1, interactionSessionCapability: 1, interactionWidgetCapability: 1})
	manifest = f.manifest(t)
	expectLayouts(t, manifest, home, person, map_)
	if !hasActions(manifest) {
		t.Fatal("the capable Player did not receive the Widget input")
	}
	interaction := onlyWidget(t, manifest).Presentation.Component.Interaction
	if interaction == nil || !slices.Equal(interaction.Events, []string{"select"}) || !slices.Equal(interaction.Input, []string{"select", "scroll"}) {
		t.Fatalf("component interaction = %+v", interaction)
	}
	if !slices.ContainsFunc(manifest.DataSources, func(source ManifestDataSource) bool { return source.ID == f.source }) {
		t.Fatal("the manifest does not carry the records of the details page")
	}
}

// A page whose Widget only scrolls has no link, but a visitor can still use it.
func TestWidgetInputWithoutLinksIsInteractive(t *testing.T) {
	f := setupDirectoryFixture(t)
	home := f.page(t, "Home")
	f.publish(t, home, widgetPage(f.widget, nil))
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"widget.tilecast.list": 1})
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &home, f.user); err != nil {
		t.Fatal(err)
	}
	assignment, err := f.service.Assignment(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if assignment.Interaction == nil {
		t.Fatal("the assignment is not interactive")
	}
}

func TestPublishChecksWidgetInput(t *testing.T) {
	f := setupDirectoryFixture(t)
	person := f.page(t, "Person")
	clock := f.createWidget(t, "clock", map[string]any{"timezone": "", "format": "locale", "showSeconds": false, "foregroundColor": "#F5F7FA", "backgroundColor": "#0E141B"})
	for name, test := range map[string]struct {
		document layouts.Document
		want     string
	}{
		"display-only Widget": {widgetPage(clock, nil), "does not take input"},
		"unknown event":       {widgetPage(f.widget, map[string]layouts.InteractionAction{"swipe": {Action: "home"}}), "does not send the event"},
	} {
		page := f.page(t, name)
		revision := f.draft(t, page, test.document)
		if _, err := f.layouts.Publish(f.ctx, page, f.user, revision); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: %v", name, err)
		}
		if err := f.submit(approvals.TypeLayout, page, revision); !errors.Is(err, approvals.ErrValidation) || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s through the approval service: %v", name, err)
		}
	}
	f.publish(t, f.page(t, "Directory"), widgetPage(f.widget, opensRecord(person)))
}

func TestDetailsPageNeverPlaysByItself(t *testing.T) {
	f := setupDirectoryFixture(t)
	person := f.page(t, "Person")
	f.publish(t, person, f.detailsPage())
	// The draft of an ordinary page can become a details page, and back.
	tour := f.page(t, "Tour")
	f.publish(t, tour, pageDocument())
	f.draft(t, tour, f.detailsPage())
	f.draft(t, person, pageDocument())
	rows, err := f.layouts.List(f.ctx, "", false, 1, 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows.Items {
		if row.PublishedDetailsPage != (row.ID == person) || (row.RecordDataSourceID != nil) != (row.ID == tour) {
			t.Fatalf("a row describes the wrong revision: %+v", row)
		}
	}
	if err := f.service.ValidatePresentation(f.ctx, "layout", person, time.Now()); !errors.Is(err, ErrDetailsPageAlone) || !errors.Is(err, ErrPresentationNotReady) {
		t.Fatalf("a details page can be assigned: %v", err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "Loop", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(5000)
	if _, err = f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{LayoutID: &person, DurationMS: &duration}); !errors.Is(err, ErrDetailsPageAlone) {
		t.Fatalf("a details page can be a playlist item: %v", err)
	}
	if _, err = f.service.SetInteraction(f.ctx, playlist.ID, f.user, InteractionInput{StartLayoutID: &person}); !errors.Is(err, ErrDetailsPageAlone) {
		t.Fatalf("a details page can be a start page: %v", err)
	}

	// A Layout that a screen shows cannot become a details page.
	assigned := f.page(t, "Assigned")
	f.publish(t, assigned, pageDocument())
	if _, err = f.service.AssignPresentation(f.ctx, f.screen, nil, &assigned, f.user); err != nil {
		t.Fatal(err)
	}
	var inUse *layouts.DetailsPageInUseError
	revision := f.draft(t, assigned, f.detailsPage())
	if _, err = f.layouts.Publish(f.ctx, assigned, f.user, revision); !errors.As(err, &inUse) {
		t.Fatalf("a Layout in use became a details page: %v", err)
	}
	if err = f.submit(approvals.TypeLayout, assigned, revision); !errors.As(err, &inUse) {
		t.Fatalf("a Layout in use became a details page through the approval service: %v", err)
	}

	// Quick Present counts while it runs.
	presented := f.page(t, "Presented")
	f.publish(t, presented, pageDocument())
	present := uuid.New()
	if _, err = f.pool.Exec(f.ctx, `INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds,created_by)VALUES($1,$2,'screen',$3,'layout',$4,0,$5)`, present, f.org, f.screen, presented, f.user); err != nil {
		t.Fatal(err)
	}
	revision = f.draft(t, presented, f.detailsPage())
	if err = f.submit(approvals.TypeLayout, presented, revision); !errors.As(err, &inUse) {
		t.Fatalf("a Layout in Quick Present became a details page: %v", err)
	}
	if _, err = f.pool.Exec(f.ctx, `UPDATE presentation_overrides SET stopped_at=now() WHERE id=$1`, present); err != nil {
		t.Fatal(err)
	}
	if err = f.submit(approvals.TypeLayout, presented, revision); err != nil {
		t.Fatalf("a stopped Quick Present still counts: %v", err)
	}
}

func TestRestoredStartPageCannotBeADetailsPage(t *testing.T) {
	f := setupDirectoryFixture(t)
	home := f.page(t, "Home")
	f.publish(t, home, pageDocument())
	loop := f.loop(t, "Lobby", &home)
	first, err := f.service.Get(f.ctx, loop)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.SetInteraction(f.ctx, loop, f.user, InteractionInput{}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, loop, f.user)
	f.publish(t, home, f.detailsPage())
	restored, err := f.service.RestoreRevision(f.ctx, loop, first.Revision, f.user)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.submit(approvals.TypePlaylist, loop, restored.Playlist.DraftRevision); err == nil || !strings.Contains(err.Error(), ErrDetailsPageAlone.Error()) {
		t.Fatalf("a restored playlist opens a details page: %v", err)
	}
	// A deleted start page does not block a publication.
	if err = f.layouts.Delete(f.ctx, home, f.user); err != nil {
		t.Fatal(err)
	}
	if err = f.submit(approvals.TypePlaylist, loop, restored.Playlist.DraftRevision); err != nil {
		t.Fatal(err)
	}
}
