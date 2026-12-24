package server_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	formserver "github.com/tilecast/tilecast/plugins/forms/server"
)

func ptr[T any](value T) *T { return &value }

func withFields(schema formserver.FormSchema, fields ...formserver.FormField) formserver.FormSchema {
	schema.Fields = append(slices.Clone(schema.Fields), fields...)
	return schema
}

func withoutField(schema formserver.FormSchema, key string) formserver.FormSchema {
	schema.Fields = slices.DeleteFunc(slices.Clone(schema.Fields), func(field formserver.FormField) bool { return field.Key == key })
	return schema
}

// everyone opens a form to every account.
var everyone = true

func (e formTestEnv) publishSchema(t *testing.T, id uuid.UUID, schema formserver.FormSchema) error {
	t.Helper()
	if _, err := e.service.UpdateDraft(e.ctx, id, e.owner, formserver.DraftInput{Schema: schema}); err != nil {
		t.Fatal(err)
	}
	_, err := e.service.PublishRevision(e.ctx, id, e.owner)
	return err
}

func (e formTestEnv) datasetFields(t *testing.T, id uuid.UUID, view string) []string {
	t.Helper()
	dataset, ok := datasetByID(e.readPayload(t, id), view)
	if !ok {
		t.Fatalf("no dataset %q", view)
	}
	keys := []string{}
	for _, field := range dataset.Fields {
		keys = append(keys, field.Key)
	}
	return keys
}

func (e formTestEnv) insertBoundLayout(t *testing.T, name string, formID uuid.UUID, field string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	// The title key must not count as a use of a field named "title".
	document := fmt.Sprintf(`{"title":"x","placements":[{"native":{"binding":{"dataSourceId":%q,"field":%q}}}]}`, formID, field)
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO layouts(id,organization_id,name,orientation,canvas_width,canvas_height,draft_document,created_by)
		SELECT $1,id,$2,'landscape',1920,1080,$3::jsonb,$4 FROM organization_settings WHERE singleton`, id, name, document, e.owner); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO layout_draft_dependencies(layout_id,dependency_type,dependency_id) VALUES($1,'data_source',$2)`, id, formID); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestNewFormStaysADraftUntilPublished(t *testing.T) {
	e := setupForms(t)
	form, err := e.service.CreateForm(e.ctx, e.owner, formserver.FormInput{Name: "Untitled form"})
	if err != nil {
		t.Fatal(err)
	}
	if form.Published != nil || len(form.DraftSchema.Fields) != 0 {
		t.Fatalf("a new form must be an empty draft, got %+v", form)
	}
	if _, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{}); !errors.Is(err, formserver.ErrValidation) {
		t.Fatalf("a draft must refuse submissions, got %v", err)
	}
	if err := e.publishSchema(t, form.ID, announcementSchema()); err != nil {
		t.Fatal(err)
	}
	e.submitAndApprove(t, form.ID, map[string]any{"title": "Winter concert", "body": "Doors at 6"})
	dataset, _ := datasetByID(e.readPayload(t, form.ID), "approved")
	if len(dataset.Records) != 1 || dataset.Records[0].Values["body"] != "Doors at 6" {
		t.Fatalf("the default view must carry the published fields, got %+v", dataset)
	}
}

func TestNewFieldsReachAutomaticViews(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Auto", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	chosen := []string{"title"}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{Key: "short", Name: "Short", IncludedStates: []string{"approved"}, OutputFields: chosen}); err != nil {
		t.Fatal(err)
	}
	location := formserver.FormField{Key: "location", Label: "Location", Control: formserver.ControlShortText}
	if err := e.publishSchema(t, form.ID, withFields(announcementSchema(), location)); err != nil {
		t.Fatal(err)
	}
	if got := e.datasetFields(t, form.ID, "approved"); !slices.Contains(got, "location") || got[0] != "title" {
		t.Fatalf("a new field must join the automatic view in form order, got %v", got)
	}
	if got := e.datasetFields(t, form.ID, "short"); !slices.Equal(got, chosen) {
		t.Fatalf("a chosen field list must not change, got %v", got)
	}

	// A form with more fields than one dataset carries still projects.
	big := announcementSchema()
	for i := range 20 {
		big = withFields(big, formserver.FormField{Key: fmt.Sprintf("extra%d", i), Label: "Extra", Control: formserver.ControlShortText})
	}
	if err := e.publishSchema(t, form.ID, big); err != nil {
		t.Fatal(err)
	}
	if got := e.datasetFields(t, form.ID, "approved"); len(got) != 16 {
		t.Fatalf("an automatic view must stay within the Player limit, got %d fields", len(got))
	}
}

// Older releases wrote the field list of the first revision into the default view. That list was
// never a choice, so it follows the form from the next publish.
func TestSeededViewBecomesAutomatic(t *testing.T) {
	e := setupForms(t)
	seeded := []string{"title", "body", "rank", "startAt", "endAt", "state", "displayTitle", "priority", "submittedAt", "displayAt", "expiresAt"}
	for _, tc := range []struct {
		name      string
		stored    []string
		automatic bool
	}{
		{"untouched", seeded, true},
		{"edited", seeded[:4], false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: tc.name, DraftSchema: announcementSchema()})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := e.pool.Exec(e.ctx, `UPDATE form_views SET output_fields=$2 WHERE data_source_id=$1`, form.ID, tc.stored); err != nil {
				t.Fatal(err)
			}
			location := formserver.FormField{Key: "location", Label: "Location", Control: formserver.ControlShortText}
			if err := e.publishSchema(t, form.ID, withFields(announcementSchema(), location)); err != nil {
				t.Fatal(err)
			}
			if got := slices.Contains(e.datasetFields(t, form.ID, "approved"), "location"); got != tc.automatic {
				t.Fatalf("new field in the view = %v, want %v", got, tc.automatic)
			}
			// The untouched list named every field, so it must not hold a removed one back either.
			err = e.publishSchema(t, form.ID, withoutField(announcementSchema(), "body"))
			if tc.automatic && err != nil || !tc.automatic && !errors.Is(err, formserver.ErrValidation) {
				t.Fatalf("removing a field: %v", err)
			}
		})
	}
}

func TestFieldInUseCannotBeRemoved(t *testing.T) {
	e := setupForms(t)
	view := func(change func(*formserver.ViewInput)) func(uuid.UUID) {
		return func(id uuid.UUID) {
			in := formserver.ViewInput{Key: "extra", Name: "Lobby list", IncludedStates: []string{"approved"}, OutputFields: []string{"title"}}
			change(&in)
			if _, err := e.service.UpsertView(e.ctx, id, e.owner, in); err != nil {
				t.Fatal(err)
			}
		}
	}
	cases := []struct {
		name, field, blocker string
		use                  func(id uuid.UUID)
	}{
		{"widget", "body", "widget Lobby news", func(id uuid.UUID) {
			asset := e.insertChartWidget(t, "Lobby news", id, "approved")
			if _, err := e.pool.Exec(e.ctx, `UPDATE widgets SET configuration=configuration||'{"columns":[{"field":"body"}]}' WHERE asset_id=$1`, asset); err != nil {
				t.Fatal(err)
			}
		}},
		{"website address", "body", "widget Lobby page", func(id uuid.UUID) {
			asset := e.insertChartWidget(t, "Lobby page", id, "")
			if _, err := e.pool.Exec(e.ctx, `UPDATE widgets SET provider='website',configuration=configuration||'{"url":"https://example.org/?message={data.body:0}"}' WHERE asset_id=$1`, asset); err != nil {
				t.Fatal(err)
			}
		}},
		{"layout", "body", "Layout Front desk", func(id uuid.UUID) { e.insertBoundLayout(t, "Front desk", id, "body") }},
		{"view selection", "body", "Lobby list", view(func(in *formserver.ViewInput) { in.OutputFields = []string{"title", "body"} })},
		{"view filter", "body", "Lobby list", view(func(in *formserver.ViewInput) {
			in.FieldFilters = []formserver.FieldFilter{{Field: "body", Operator: "not_empty"}}
		})},
		{"view sort", "rank", "Lobby list", view(func(in *formserver.ViewInput) {
			in.Sort = []formserver.SortRule{{Field: "rank", Direction: "asc"}}
		})},
		{"view time window", "startAt", "Lobby list", view(func(in *formserver.ViewInput) {
			in.TimeFilter = formserver.TimeFilter{Enabled: true, StartField: "startAt", StartBeforeNow: true}
		})},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: tc.name, DraftSchema: announcementSchema()})
			if err != nil {
				t.Fatal(err)
			}
			tc.use(form.ID)
			err = e.publishSchema(t, form.ID, withoutField(announcementSchema(), tc.field))
			if !errors.Is(err, formserver.ErrValidation) || !strings.Contains(err.Error(), tc.blocker) {
				t.Fatalf("the refusal must name %q, got %v", tc.blocker, err)
			}
			// Nothing was published, and another field can still go.
			if current, err := e.service.GetForm(e.ctx, form.ID, e.owner); err != nil || current.Published.RevisionNumber != 1 {
				t.Fatalf("a refused publish must change nothing: %v", err)
			}
			if err := e.publishSchema(t, form.ID, withoutField(announcementSchema(), "endAt")); err != nil {
				t.Fatalf("an unused field must be removable, got %v", err)
			}
		})
	}
}

// Moving questions can push one out of the 16 an automatic view carries. That removes it from the
// Widget as surely as deleting it.
func TestFieldPushedOutOfAutomaticViewIsProtected(t *testing.T) {
	e := setupForms(t)
	schema := formserver.FormSchema{}
	for i := range 16 {
		schema = withFields(schema, formserver.FormField{Key: fmt.Sprintf("f%d", i), Label: "F", Control: formserver.ControlShortText})
	}
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Full", DraftSchema: schema})
	if err != nil {
		t.Fatal(err)
	}
	asset := e.insertChartWidget(t, "Board", form.ID, "approved")
	if _, err := e.pool.Exec(e.ctx, `UPDATE widgets SET configuration=configuration||'{"labelField":"f15"}' WHERE asset_id=$1`, asset); err != nil {
		t.Fatal(err)
	}
	extra := formserver.FormField{Key: "extra", Label: "Extra", Control: formserver.ControlShortText}
	first := formserver.FormSchema{Fields: append([]formserver.FormField{extra}, schema.Fields...)}
	if err := e.publishSchema(t, form.ID, first); !errors.Is(err, formserver.ErrValidation) || !strings.Contains(err.Error(), "widget Board") {
		t.Fatalf("got %v", err)
	}
	if err := e.publishSchema(t, form.ID, withFields(schema, extra)); err != nil {
		t.Fatalf("adding at the end must stay possible, got %v", err)
	}
	// A Widget that reads the field from a view that keeps it does not lose it.
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{Key: "last", Name: "Last", IncludedStates: []string{"approved"}, OutputFields: []string{"f15"}, Position: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(e.ctx, `UPDATE widgets SET configuration=configuration||'{"dataset":"last"}' WHERE asset_id=$1`, asset); err != nil {
		t.Fatal(err)
	}
	if err := e.publishSchema(t, form.ID, first); err != nil {
		t.Fatalf("a Widget on another view must not block, got %v", err)
	}
}

func TestSubmissionTitleFollowsAnswers(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Titles", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	record, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{Values: map[string]any{"title": "Winter concert"}})
	if err != nil || record.DisplayTitle != "Winter concert" {
		t.Fatalf("title %q, %v", record.DisplayTitle, err)
	}
	update := func(value string, title formserver.Optional[string], want string) {
		t.Helper()
		record, err = e.service.UpdateRecord(e.ctx, form.ID, record.ID, e.owner, formserver.RecordInput{Values: map[string]any{"title": value}, DisplayTitle: title}, record.Version)
		if err != nil || record.DisplayTitle != want {
			t.Fatalf("title %q, want %q (%v)", record.DisplayTitle, want, err)
		}
	}
	omitted := formserver.Optional[string]{}
	update("Spring concert", omitted, "Spring concert")
	update("Easter concert", formserver.Optional[string]{Set: true, Value: ptr("Spring concert")}, "Easter concert") // sent back unchanged
	update("Easter concert", formserver.Optional[string]{Set: true, Value: ptr("Front page")}, "Front page")
	update("Easter concert", formserver.Optional[string]{Set: true, Value: ptr("Front page")}, "Front page")
	update("Summer concert", omitted, "Front page") // a title written by hand stays
	update("Front page", omitted, "Front page")
	update("Summer concert", omitted, "Front page") // also after an answer matched it
	update("Summer concert", formserver.Optional[string]{Set: true}, "Summer concert")

	if _, err := e.service.Transition(e.ctx, form.ID, record.ID, e.owner, "submitted", "", record.Version); err != nil {
		t.Fatal(err)
	}
	inbox, err := e.service.PendingApprovals(e.ctx, e.owner, formserver.ApprovalFilter{})
	if err != nil || len(inbox.Items) != 1 || inbox.Items[0].Title != "Summer concert" {
		t.Fatalf("inbox %+v, %v", inbox, err)
	}
}

func TestFormOpenToEveryone(t *testing.T) {
	e := setupForms(t)
	form, err := e.service.CreateForm(e.ctx, e.owner, formserver.FormInput{Name: "Shout-outs", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	ana := e.insertUser(t, "Ana", "ana", "viewer")
	ben := e.insertUser(t, "Ben", "ben", "viewer")
	base := "/data-sources/" + form.ID.String()
	as := func(user uuid.UUID, method, path, body string) int {
		return e.harness.ServeAs(user, "viewer", method, base+path, body).Status
	}
	audience := func(user uuid.UUID, role, body string, want int) {
		t.Helper()
		if r := e.harness.ServeAs(user, role, http.MethodPut, base+"/form/audience", body); r.Status != want {
			t.Fatalf("audience: got %d %v, want %d", r.Status, r.Body, want)
		}
	}
	const values = `{"values":{"title":"Great job"}}`

	audience(ana, "viewer", `{"everyoneCanSubmit":true}`, http.StatusForbidden)
	audience(e.owner, "owner", `{}`, http.StatusUnprocessableEntity)
	audience(e.owner, "owner", `{"everyoneCanSubmit":true}`, http.StatusOK)
	audience(e.owner, "owner", `{"everyoneCanSubmit":true}`, http.StatusOK)

	// Opening a draft shows it to nobody.
	if got := as(ana, http.MethodGet, "/form", ""); got != http.StatusForbidden {
		t.Fatalf("an open draft must stay hidden, got %d", got)
	}
	if forms, err := e.service.ListAccessibleForms(e.ctx, ana); err != nil || len(forms) != 0 {
		t.Fatalf("an open draft must not be listed: %v %v", forms, err)
	}
	if _, err := e.service.PublishRevision(e.ctx, form.ID, e.owner); err != nil {
		t.Fatal(err)
	}

	forms, err := e.service.ListAccessibleForms(e.ctx, ana)
	if err != nil || len(forms) != 1 || !sameCaps(forms[0].Capabilities, []formserver.Capability{formserver.CapSubmit}) {
		t.Fatalf("an open form must be listed with submit only: %+v %v", forms, err)
	}
	if got := as(ana, http.MethodPost, "/records", values); got != http.StatusCreated {
		t.Fatalf("submit to an open form: %d", got)
	}
	mine, err := e.service.ListRecords(e.ctx, form.ID, ana, formserver.RecordFilter{})
	if err != nil || mine.Total != 1 {
		t.Fatalf("a submitter must see their own record: %+v %v", mine, err)
	}
	// Submitting is all it opens: no other person's answers, no review, no management.
	record := "/records/" + mine.Items[0].ID.String()
	if others, err := e.service.ListRecords(e.ctx, form.ID, ben, formserver.RecordFilter{}); err != nil || others.Total != 0 {
		t.Fatalf("another account must not see the record: %+v %v", others, err)
	}
	for _, denied := range []struct {
		user               uuid.UUID
		method, path, body string
		want               int
	}{
		{ben, http.MethodGet, record, "", http.StatusNotFound},
		{ben, http.MethodPatch, record, `{"values":{},"version":1}`, http.StatusNotFound},
		{ana, http.MethodGet, "/access", "", http.StatusForbidden},
		{ana, http.MethodGet, "/outputs", "", http.StatusForbidden},
		{ana, http.MethodPost, "/form/publish", "", http.StatusForbidden},
		{ana, http.MethodDelete, "/form", "", http.StatusForbidden},
	} {
		if got := as(denied.user, denied.method, denied.path, denied.body); got != denied.want {
			t.Fatalf("%s %s: got %d, want %d", denied.method, denied.path, got, denied.want)
		}
	}
	if inbox, err := e.service.PendingApprovals(e.ctx, ana, formserver.ApprovalFilter{}); err != nil || inbox.Total != 0 {
		t.Fatalf("submitters must not get an inbox: %+v %v", inbox, err)
	}

	// Closing keeps the people who were added by name.
	if _, err := e.service.SetGrant(e.ctx, form.ID, e.owner, formserver.GrantInput{UserID: ben, Capability: formserver.CapSubmit}); err != nil {
		t.Fatal(err)
	}
	audience(e.owner, "owner", `{"everyoneCanSubmit":false}`, http.StatusOK)
	if got := as(ana, http.MethodPost, "/records", values); got != http.StatusForbidden {
		t.Fatalf("submit to a closed form: %d", got)
	}
	if got := as(ben, http.MethodPost, "/records", values); got != http.StatusCreated {
		t.Fatalf("submit with a grant: %d", got)
	}
}

func TestDuplicateForm(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Original", Description: "About", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	if err := e.service.ConfigureWorkflow(e.ctx, form.ID, e.owner, formserver.WorkflowInput{Workflow: mutateWorkflow(func(wf *formserver.Workflow) { wf.States[1].Label = "Waiting" })}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{Key: "short", Name: "Short", IncludedStates: []string{"approved"}, OutputFields: []string{"title"},
		Sort: []formserver.SortRule{{Field: "rank", Direction: "desc"}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpdateAudience(e.ctx, form.ID, e.owner, formserver.AudienceInput{EveryoneCanSubmit: &everyone}); err != nil {
		t.Fatal(err)
	}
	e.submitAndApprove(t, form.ID, map[string]any{"title": "Kept with the original"})

	path := "/data-sources/" + form.ID.String() + "/form/duplicate"
	editor := e.insertUser(t, "Eli", "eli", "editor")
	if r := e.harness.ServeAs(editor, "editor", http.MethodPost, path, `{"name":"Copy"}`); r.Status != http.StatusForbidden {
		t.Fatalf("a user who cannot manage the form: got %d", r.Status)
	}
	// Managing one form does not include the right to create another.
	manager := e.insertUser(t, "Mia", "mia", "viewer")
	if _, err := e.service.SetGrant(e.ctx, form.ID, e.owner, formserver.GrantInput{UserID: manager, Capability: formserver.CapManage}); err != nil {
		t.Fatal(err)
	}
	if r := e.harness.ServeAs(manager, "viewer", http.MethodPost, path, `{"name":"Copy"}`); r.Status != http.StatusForbidden || r.ErrorCode() != "insufficient_role" {
		t.Fatalf("a manager who cannot create forms: got %d %v", r.Status, r.Body)
	}
	if r := e.harness.ServeAs(e.owner, "owner", http.MethodPost, path, `{"name":" "}`); r.Status != http.StatusUnprocessableEntity {
		t.Fatalf("an empty name: got %d", r.Status)
	}
	r := e.harness.ServeAs(e.owner, "owner", http.MethodPost, path, `{"name":"Copy"}`)
	if r.Status != http.StatusCreated {
		t.Fatalf("duplicate: got %d %v", r.Status, r.Body)
	}
	duplicate, err := e.service.GetForm(e.ctx, uuid.MustParse(r.Data()["id"].(string)), e.owner)
	if err != nil {
		t.Fatal(err)
	}
	if duplicate.Published != nil || duplicate.EveryoneCanSubmit || duplicate.Name != "Copy" || duplicate.Description != "About" ||
		len(duplicate.DraftSchema.Fields) != 5 || duplicate.Workflow.States[1].Label != "Waiting" || len(duplicate.Views) != 2 {
		t.Fatalf("unexpected duplicate %+v", duplicate)
	}
	if got := e.datasetFields(t, duplicate.ID, "short"); len(got) != 0 {
		t.Fatalf("an unpublished form must output no fields, got %v", got)
	}
	if _, err := e.service.PublishRevision(e.ctx, duplicate.ID, e.owner); err != nil {
		t.Fatalf("a duplicate must publish as it is, got %v", err)
	}
	if page, err := e.service.ListRecords(e.ctx, duplicate.ID, e.owner, formserver.RecordFilter{}); err != nil || page.Total != 0 {
		t.Fatalf("a duplicate must have no submissions: %+v %v", page, err)
	}
	if got := e.datasetFields(t, duplicate.ID, "short"); !slices.Equal(got, []string{"title"}) {
		t.Fatalf("the copied view changed: %v", got)
	}
}

func TestDeleteForm(t *testing.T) {
	e := setupForms(t)
	create := func(name string) (uuid.UUID, string) {
		form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: name, DraftSchema: announcementSchema()})
		if err != nil {
			t.Fatal(err)
		}
		return form.ID, "/data-sources/" + form.ID.String() + "/form"
	}
	remove := func(path string) pluginharness.Response {
		return e.harness.ServeAs(e.owner, "owner", http.MethodDelete, path, "")
	}

	id, path := create("Widget")
	e.insertChartWidget(t, "Lobby news", id, "approved")
	if r := remove(path); r.Status != http.StatusConflict || r.ErrorCode() != "resource_in_use" || !strings.Contains(fmt.Sprint(r.Body), "widget Lobby news") {
		t.Fatalf("a form on a Widget: got %d %v", r.Status, r.Body)
	}
	id, path = create("Layout")
	e.insertBoundLayout(t, "Front desk", id, "title")
	if r := remove(path); r.Status != http.StatusConflict || !strings.Contains(fmt.Sprint(r.Body), "Layout Front desk") {
		t.Fatalf("a form on a Layout: got %d %v", r.Status, r.Body)
	}

	id, path = create("Unused")
	record, err := e.service.CreateRecord(e.ctx, id, e.owner, formserver.RecordInput{Values: map[string]any{"title": "Pending"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.Transition(e.ctx, id, record.ID, e.owner, "submitted", "", record.Version); err != nil {
		t.Fatal(err)
	}
	if r := remove(path); r.Status != http.StatusNoContent {
		t.Fatalf("delete: got %d %v", r.Status, r.Body)
	}
	if r := remove(path); r.Status != http.StatusNotFound {
		t.Fatalf("delete again: got %d", r.Status)
	}
	if inbox, err := e.service.PendingApprovals(e.ctx, e.owner, formserver.ApprovalFilter{}); err != nil || inbox.Total != 0 {
		t.Fatalf("a deleted form must leave the inbox: %+v %v", inbox, err)
	}
	if got := e.harness.AuditCount("form.deleted", id.String()); got != 1 {
		t.Fatalf("audit events = %d", got)
	}
	if r := remove("/data-sources/" + e.insertManualSource(t).String() + "/form"); r.Status != http.StatusNotFound {
		t.Fatalf("another provider's Data Source: got %d", r.Status)
	}
}

// Two publishes of one draft make one revision, and a draft save that runs with them is kept.
func TestConcurrentPublishAndDraftSave(t *testing.T) {
	e := setupForms(t)
	form, err := e.service.CreateForm(e.ctx, e.owner, formserver.FormInput{Name: "Race", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	late := withFields(announcementSchema(), formserver.FormField{Key: "late", Label: "Late", Control: formserver.ControlShortText})
	errs := make([]error, 3)
	var wait sync.WaitGroup
	for i, run := range []func() error{
		func() error { _, err := e.service.PublishRevision(e.ctx, form.ID, e.owner); return err },
		func() error { _, err := e.service.PublishRevision(e.ctx, form.ID, e.owner); return err },
		func() error {
			_, err := e.service.UpdateDraft(e.ctx, form.ID, e.owner, formserver.DraftInput{Schema: late})
			return err
		},
	} {
		wait.Add(1)
		go func() { defer wait.Done(); errs[i] = run() }()
	}
	wait.Wait()
	if errs[2] != nil {
		t.Fatalf("draft save: %v", errs[2])
	}
	for _, err := range errs[:2] {
		if err != nil && !errors.Is(err, formserver.ErrValidation) {
			t.Fatalf("a losing publish must be refused cleanly, got %v", err)
		}
	}
	current, err := e.service.GetForm(e.ctx, form.ID, e.owner)
	if err != nil || len(current.DraftSchema.Fields) != 6 {
		t.Fatalf("the saved draft was lost: %+v %v", current.DraftSchema, err)
	}
}

// Migration 00175 titles older submissions with the rule the Server applies to new ones.
func TestUpgradeTitlesOlderSubmissions(t *testing.T) {
	formID, revisionID := uuid.New(), uuid.New()
	const schema = `{"fields":[
		{"key":"intro","label":"Intro","control":"section"},
		{"key":"kind","label":"Kind","control":"select","options":[{"value":"option_1","label":"Sports"}]},
		{"key":"details","label":"Details","control":"long_text"},
		{"key":"heading","label":"Heading","control":"short_text"}]}`
	records := []struct {
		id                  uuid.UUID
		values, title, want string
	}{
		{uuid.New(), `{"heading":" Winter  concert ","details":"Long","kind":"option_1"}`, "", "Winter concert"},
		{uuid.New(), `{"details":"Doors open\nat 6","kind":"option_1"}`, "", "Doors open at 6"},
		{uuid.New(), `{"kind":"option_1"}`, "", "Sports"},
		{uuid.New(), `{}`, "", ""},
		{uuid.New(), `{"heading":"Answer"}`, "Written by hand", "Written by hand"},
		{uuid.New(), `{"heading":"` + strings.Repeat("é", 200) + `"}`, "", strings.Repeat("é", 120)},
	}
	harness := pluginharness.New(t, newTestPlugin(t, formserver.NewService()), pluginharness.UpgradeFrom(172, func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		org, owner := uuid.New(), uuid.New()
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, query, args...); err != nil {
				t.Fatal(err)
			}
		}
		exec(`TRUNCATE organization_settings,users,plugin_installations CASCADE`)
		exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Old',$1)`, org)
		exec(`INSERT INTO users(id,name,username,password_hash,role) VALUES($1,'Owner','owner','x','owner')`, owner)
		exec(`INSERT INTO data_sources(id,organization_id,name,description,provider,config_version,configuration,created_by) VALUES($1,$2,'Old form','','form',1,'{}',$3)`, formID, org, owner)
		exec(`INSERT INTO form_revisions(id,data_source_id,revision_number,schema) VALUES($1,$2,1,$3::jsonb)`, revisionID, formID, schema)
		exec(`INSERT INTO form_workflow_states(id,data_source_id,state_key,label,is_initial) VALUES(gen_random_uuid(),$1,'draft','Draft',TRUE)`, formID)
		exec(`INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at) VALUES($1,now()+interval '100 years')`, formID)
		for _, record := range records {
			exec(`INSERT INTO form_records(id,data_source_id,revision_id,values,display_title) VALUES($1,$2,$3,$4::jsonb,$5)`, record.id, formID, revisionID, record.values, record.title)
		}
		return org, owner
	}))
	for _, record := range records {
		var got string
		if err := harness.Pool.QueryRow(harness.Ctx, `SELECT display_title FROM form_records WHERE id=$1`, record.id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != record.want {
			t.Errorf("%s: title %q, want %q", record.values, got, record.want)
		}
		var byPerson bool
		if err := harness.Pool.QueryRow(harness.Ctx, `SELECT title_by_person FROM form_records WHERE id=$1`, record.id).Scan(&byPerson); err != nil || byPerson != (record.title != "") {
			t.Errorf("%s: title by a person is %v, %v", record.values, byPerson, err)
		}
	}
	var due bool
	if err := harness.Pool.QueryRow(harness.Ctx, `SELECT next_refresh_at<=now() FROM data_source_refresh_states WHERE data_source_id=$1`, formID).Scan(&due); err != nil || !due {
		t.Errorf("the new titles are not published: due %v, %v", due, err)
	}
}

func TestRecordListCountsEachState(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Counts", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpdateAudience(e.ctx, form.ID, e.owner, formserver.AudienceInput{EveryoneCanSubmit: &everyone}); err != nil {
		t.Fatal(err)
	}
	e.submitAndApprove(t, form.ID, map[string]any{"title": "Winter concert", "body": "Doors at 6"})
	for _, title := range []string{"Winter play", "Book fair"} {
		if _, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{Values: map[string]any{"title": title}}); err != nil {
			t.Fatal(err)
		}
	}
	ana := e.insertUser(t, "Ana", "ana", "viewer")

	for _, tc := range []struct {
		name   string
		viewer uuid.UUID
		filter formserver.RecordFilter
		total  int
		counts map[string]int
	}{
		{"every record", e.owner, formserver.RecordFilter{}, 3, map[string]int{"approved": 1, "draft": 2}},
		{"a state filter keeps the other counts", e.owner, formserver.RecordFilter{States: []string{"approved"}}, 1, map[string]int{"approved": 1, "draft": 2}},
		{"a search narrows the counts", e.owner, formserver.RecordFilter{Search: "winter", States: []string{"draft"}}, 1, map[string]int{"approved": 1, "draft": 1}},
		{"a submitter counts only their own", ana, formserver.RecordFilter{}, 0, map[string]int{}},
	} {
		page, err := e.service.ListRecords(e.ctx, form.ID, tc.viewer, tc.filter)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if page.Total != tc.total || len(page.Items) != tc.total || !maps.Equal(page.StateCounts, tc.counts) {
			t.Fatalf("%s: total %d, %d items, counts %v; want %d and %v", tc.name, page.Total, len(page.Items), page.StateCounts, tc.total, tc.counts)
		}
	}
}

// titlesOnScreens returns the titles a view's dataset carries.
func (e formTestEnv) titlesOnScreens(t *testing.T, id uuid.UUID, view string) []string {
	t.Helper()
	titles := []string{}
	for _, dataset := range e.readPayload(t, id).Datasets {
		if dataset.ID != view {
			continue
		}
		for _, record := range dataset.Records {
			titles = append(titles, record.Values["title"])
		}
	}
	return titles
}

func TestResponseShowsOnlyBetweenItsDates(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Dates", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	record := e.approveWithExpiry(t, form.ID, "Winter concert", time.Now().UTC().Add(48*time.Hour))
	if got := e.titlesOnScreens(t, form.ID, "approved"); !slices.Equal(got, []string{"Winter concert"}) {
		t.Fatalf("a response inside its dates must show, got %v", got)
	}

	start := time.Now().UTC().Add(24 * time.Hour).Truncate(time.Microsecond)
	if _, err := e.service.UpdateRecord(e.ctx, form.ID, record.ID, e.owner, formserver.RecordInput{
		Values:    record.Values,
		DisplayAt: formserver.Optional[time.Time]{Set: true, Value: &start},
	}, record.Version); err != nil {
		t.Fatal(err)
	}
	if got := e.titlesOnScreens(t, form.ID, "approved"); len(got) != 0 {
		t.Fatalf("a response must not show before its start date, got %v", got)
	}
	var next time.Time
	if err := e.pool.QueryRow(e.ctx, `SELECT next_refresh_at FROM data_source_refresh_states WHERE data_source_id=$1`, form.ID).Scan(&next); err != nil {
		t.Fatal(err)
	}
	if !next.Equal(start) {
		t.Fatalf("the form must refresh at the start date %v, got %v", start, next)
	}

	if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET display_at=now()-interval '1 second' WHERE id=$1`, record.ID); err != nil {
		t.Fatal(err)
	}
	e.forceDue(t, form.ID)
	if err := e.service.RunDue(e.ctx); err != nil {
		t.Fatal(err)
	}
	if got := e.titlesOnScreens(t, form.ID, "approved"); !slices.Equal(got, []string{"Winter concert"}) {
		t.Fatalf("the response must show once its start date arrives, got %v", got)
	}
}

func TestEndDateHoldsWithoutTheExpiredState(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "No expired state", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	workflow := formserver.Workflow{}
	for _, state := range form.Workflow.States {
		if state.Key != "expired" {
			workflow.States = append(workflow.States, state)
		}
	}
	for _, transition := range form.Workflow.Transitions {
		if transition.To != "expired" {
			workflow.Transitions = append(workflow.Transitions, transition)
		}
	}
	if err := e.service.ConfigureWorkflow(e.ctx, form.ID, e.owner, formserver.WorkflowInput{Workflow: workflow}); err != nil {
		t.Fatal(err)
	}
	record := e.approveWithExpiry(t, form.ID, "Bake sale", time.Now().UTC().Add(time.Hour))
	if got := e.titlesOnScreens(t, form.ID, "approved"); !slices.Equal(got, []string{"Bake sale"}) {
		t.Fatalf("a response must show until its end date, got %v", got)
	}
	if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET expires_at=now()-interval '1 second' WHERE id=$1`, record.ID); err != nil {
		t.Fatal(err)
	}
	e.forceDue(t, form.ID)
	if err := e.service.RunDue(e.ctx); err != nil {
		t.Fatal(err)
	}
	if got := e.titlesOnScreens(t, form.ID, "approved"); len(got) != 0 {
		t.Fatalf("a response must leave screens at its end date, got %v", got)
	}
}

// An older release published a dated response at once, so the upgrade makes its form due.
func TestUpgradePublishesDatedResponsesAgain(t *testing.T) {
	dated, plain := uuid.New(), uuid.New()
	h := pluginharness.New(t, newTestPlugin(t, formserver.NewService()), pluginharness.UpgradeFrom(175, func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		org, owner := uuid.New(), uuid.New()
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, query, args...); err != nil {
				t.Fatal(err)
			}
		}
		exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Upgrade',$1)`, org)
		exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','owner','unused','owner',TRUE)`, owner)
		for id, starts := range map[uuid.UUID]string{dated: "now()+interval '1 day'", plain: "NULL"} {
			revision := uuid.New()
			exec(`INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by) VALUES($1,$2,'Form','form','{}',$3)`, id, org, owner)
			exec(`INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at) VALUES($1,now()+interval '100 years')`, id)
			exec(`INSERT INTO form_revisions(id,data_source_id,revision_number,schema) VALUES($1,$2,1,'{}')`, revision, id)
			exec(`INSERT INTO form_workflow_states(id,data_source_id,state_key,label,eligible_for_output) VALUES($1,$2,'approved','Approved',TRUE)`, uuid.New(), id)
			exec(`INSERT INTO form_records(id,data_source_id,revision_id,state_key,display_at) VALUES($1,$2,$3,'approved',`+starts+`)`, uuid.New(), id, revision)
		}
		return org, owner
	}))
	for id, want := range map[uuid.UUID]bool{dated: true, plain: false} {
		var due bool
		if err := h.Pool.QueryRow(h.Ctx, `SELECT next_refresh_at<=now() FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&due); err != nil || due != want {
			t.Fatalf("due after the upgrade: %v, want %v (%v)", due, want, err)
		}
	}
}

func TestExpiredStateCanShowOnScreens(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Past events", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	workflow := form.Workflow
	for i := range workflow.States {
		if workflow.States[i].Key == "expired" {
			workflow.States[i].EligibleForOutput = true
		}
	}
	if err := e.service.ConfigureWorkflow(e.ctx, form.ID, e.owner, formserver.WorkflowInput{Workflow: workflow}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{
		Key: "past", Name: "Past", IncludedStates: []string{"expired"}, RecordLimit: 10,
	}); err != nil {
		t.Fatal(err)
	}
	record := e.approveWithExpiry(t, form.ID, "Spring play", time.Now().UTC().Add(-time.Hour))
	for range 2 {
		e.forceDue(t, form.ID)
		if err := e.service.RunDue(e.ctx); err != nil {
			t.Fatal(err)
		}
	}
	if got := e.titlesOnScreens(t, form.ID, "past"); !slices.Equal(got, []string{"Spring play"}) {
		t.Fatalf("a view of the expired state must show it, got %v", got)
	}
	if got := e.titlesOnScreens(t, form.ID, "approved"); len(got) != 0 {
		t.Fatalf("an expired response must leave the approved view, got %v", got)
	}
	if got := e.expiredEventCount(t, record.ID); got != 1 {
		t.Fatalf("a response expires once, got %d events", got)
	}
}
