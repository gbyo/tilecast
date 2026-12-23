package playlists

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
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
		if _, err := f.layouts.Publish(f.ctx, page, f.user, f.draft(t, page, test.document)); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	f.publish(t, f.page(t, "Directory"), widgetPage(f.widget, opensRecord(person)))
}

func TestDetailsPageNeverPlaysByItself(t *testing.T) {
	f := setupDirectoryFixture(t)
	person := f.page(t, "Person")
	f.publish(t, person, f.detailsPage())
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
	if _, err = f.layouts.Publish(f.ctx, assigned, f.user, f.draft(t, assigned, f.detailsPage())); !errors.As(err, &inUse) {
		t.Fatalf("a Layout in use became a details page: %v", err)
	}
}
