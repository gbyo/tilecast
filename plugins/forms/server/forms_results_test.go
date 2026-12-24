package server_test

import (
	"context"
	"errors"
	"fmt"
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

func choiceSchema() formserver.FormSchema {
	return formserver.FormSchema{Fields: []formserver.FormField{
		{Key: "name", Label: "Name", Control: formserver.ControlShortText},
		{Key: "lunch", Label: "Lunch", Control: formserver.ControlSelect, Options: []formserver.SelectOption{{Value: "pizza", Label: "Pizza"}, {Value: "soup", Label: "Soup"}, {Value: "salad", Label: "Salad"}}},
		{Key: "days", Label: "Days", Control: formserver.ControlMultiSelect, Options: []formserver.SelectOption{{Value: "mon", Label: "Monday"}, {Value: "tue", Label: "Tuesday"}}},
		{Key: "going", Label: "Going?", Control: formserver.ControlBoolean},
	}}
}

func pollSchema() formserver.FormSchema {
	return formserver.FormSchema{Fields: []formserver.FormField{{Key: "vote", Label: "Vote", Control: formserver.ControlSelect, Required: true,
		Options: []formserver.SelectOption{{Value: "Yes", Label: "Yes"}, {Value: "No", Label: "No"}}}}}
}

// results reads a results dataset as "choice responses percent" lines.
func (e formTestEnv) results(t *testing.T, formID uuid.UUID, question string) []string {
	t.Helper()
	dataset, ok := datasetByID(e.readPayload(t, formID), "results."+question)
	if !ok {
		return nil
	}
	lines := []string{}
	for _, record := range dataset.Records {
		if len(record.Values) != 3 {
			t.Fatalf("a result holds more than its totals: %v", record.Values)
		}
		lines = append(lines, fmt.Sprintf("%s %s %s", record.Values["result-choice"], record.Values["result-responses"], record.Values["result-percent"]))
	}
	return lines
}

func (e formTestEnv) expectResults(t *testing.T, formID uuid.UUID, question string, want ...string) {
	t.Helper()
	if got := e.results(t, formID, question); !slices.Equal(got, want) {
		t.Fatalf("results of %s: got %q, want %q", question, got, want)
	}
}

// vote sends a response of a form that has no review.
func (e formTestEnv) vote(formID, user uuid.UUID, values map[string]any) error {
	record, err := e.service.CreateRecord(e.ctx, formID, user, formserver.RecordInput{Values: values})
	if err != nil {
		return err
	}
	_, err = e.service.Transition(e.ctx, formID, record.ID, user, "approved", "", record.Version)
	return err
}

func TestResultsCountResponsesThatAreReadyToUse(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Lunch", DraftSchema: choiceSchema()})
	if err != nil {
		t.Fatal(err)
	}
	e.expectResults(t, form.ID, "lunch", "Pizza 0 0.0000", "Soup 0 0.0000", "Salad 0 0.0000")

	e.submitAndApprove(t, form.ID, map[string]any{"name": "A", "lunch": "pizza", "days": []any{"mon", "tue"}, "going": true})
	e.submitAndApprove(t, form.ID, map[string]any{"name": "B", "lunch": "pizza", "days": []any{"tue"}, "going": false})
	third := e.submitAndApprove(t, form.ID, map[string]any{"name": "C", "lunch": "soup"})
	// This one still waits for a reviewer.
	waiting, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{Values: map[string]any{"lunch": "salad"}})
	if err != nil {
		t.Fatal(err)
	}
	e.move(t, form.ID, waiting.ID, "submitted")

	e.expectResults(t, form.ID, "lunch", "Pizza 2 0.6667", "Soup 1 0.3333", "Salad 0 0.0000")
	// The share is of the people who answered, so choices of one person can pass 100% together.
	e.expectResults(t, form.ID, "days", "Monday 1 0.5000", "Tuesday 2 1.0000")
	e.expectResults(t, form.ID, "going", "Yes 1 0.5000", "No 1 0.5000")
	if e.results(t, form.ID, "name") != nil {
		t.Fatal("a text question has no results")
	}
	// Studio says how many responses the source has, not how many datasets.
	if detail, err := e.harness.Media.GetDataSourceDetail(e.ctx, form.ID); err != nil || detail.CachedRecords != 3 {
		t.Fatalf("source reports %d records, want 3 (%v)", detail.CachedRecords, err)
	}
	// A Widget that names no dataset reads the first one, so the view stays first.
	if first := e.readPayload(t, form.ID).Datasets[0].ID; first != "approved" {
		t.Fatalf("first dataset is %q", first)
	}

	t.Run("a view limit does not limit the count", func(t *testing.T) {
		if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{Key: "approved", Name: "Approved", IncludedStates: []string{"approved"}, RecordLimit: 1}); err != nil {
			t.Fatal(err)
		}
		e.expectResults(t, form.ID, "lunch", "Pizza 2 0.6667", "Soup 1 0.3333", "Salad 0 0.0000")
	})
	t.Run("dates", func(t *testing.T) {
		later := time.Now().Add(time.Hour)
		if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET display_at=$2 WHERE id=$1`, third.ID, later); err != nil {
			t.Fatal(err)
		}
		// Without a view, only the count knows about this start date.
		views, err := e.service.GetForm(e.ctx, form.ID, e.owner)
		if err != nil {
			t.Fatal(err)
		}
		if err := e.service.DeleteView(e.ctx, form.ID, views.Views[0].ID, e.owner); err != nil {
			t.Fatal(err)
		}
		e.expectResults(t, form.ID, "lunch", "Pizza 2 1.0000", "Soup 0 0.0000", "Salad 0 0.0000")
		outputs, err := e.service.GetOutputs(e.ctx, form.ID)
		if err != nil {
			t.Fatal(err)
		}
		if outputs.NextRefreshAt == nil || outputs.NextRefreshAt.Sub(later).Abs() > time.Second {
			t.Fatalf("next refresh %v, want the start of the third response %v", outputs.NextRefreshAt, later)
		}
		if len(outputs.Views) != 0 || len(outputs.Results) != 3 || outputs.Results[0].Name != "Lunch" || outputs.Results[0].Key != "lunch" {
			t.Fatalf("outputs: %+v", outputs)
		}
	})
	t.Run("changed choices", func(t *testing.T) {
		schema := choiceSchema()
		schema.Fields[1].Options = []formserver.SelectOption{{Value: "soup", Label: "Tomato soup"}, {Value: "pizza", Label: "Pizza"}}
		if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET display_at=NULL`); err != nil {
			t.Fatal(err)
		}
		if err := e.publishSchema(t, form.ID, schema); err != nil {
			t.Fatal(err)
		}
		e.expectResults(t, form.ID, "lunch", "Tomato soup 1 0.3333", "Pizza 2 0.6667")
		schema.Fields[1].Options = schema.Fields[1].Options[:1]
		if err := e.publishSchema(t, form.ID, schema); err != nil {
			t.Fatal(err)
		}
		e.expectResults(t, form.ID, "lunch", "Tomato soup 1 1.0000")
	})
}

// A form without views gives Widgets totals and nothing about one response.
func TestPollPresetSendsOnlyTotals(t *testing.T) {
	e := setupForms(t)
	if _, err := e.service.CreateForm(e.ctx, e.owner, formserver.FormInput{Name: "Poll", Preset: "quiz"}); !errors.Is(err, formserver.ErrValidation) {
		t.Fatalf("an unknown preset: got %v", err)
	}
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Poll", DraftSchema: pollSchema(), Preset: formserver.PresetPoll})
	if err != nil {
		t.Fatal(err)
	}
	if len(form.Views) != 0 || !form.OneResponsePerPerson {
		t.Fatalf("poll starts with %d views and one response %v", len(form.Views), form.OneResponsePerPerson)
	}
	if err := e.vote(form.ID, e.owner, map[string]any{"vote": "Yes"}); err != nil {
		t.Fatal(err)
	}
	payload := e.readPayload(t, form.ID)
	if len(payload.Datasets) != 1 || payload.Datasets[0].ID != "results.vote" {
		t.Fatalf("a poll publishes %+v", payload.Datasets)
	}
	e.expectResults(t, form.ID, "vote", "Yes 1 1.0000", "No 0 0.0000")

	detail, err := e.harness.Media.GetDataSourceDetail(e.ctx, form.ID)
	if err != nil {
		t.Fatal(err)
	}
	keys := []string{}
	for _, field := range detail.Fields {
		keys = append(keys, field.Key)
	}
	want := []string{"result-choice", "result-responses", "result-percent"}
	if !slices.Equal(keys, want) || detail.Fields[0].Role != "label" || detail.Fields[1].Role != "value" {
		t.Fatalf("selectable fields: %+v", detail.Fields)
	}
	if len(detail.Datasets) != 1 || detail.Datasets[0].Label != "Results: Vote" || !slices.Equal(detail.Datasets[0].Fields, want) {
		t.Fatalf("datasets: %+v", detail.Datasets)
	}
	copied, err := e.service.DuplicateForm(e.ctx, form.ID, e.owner, "Copy")
	if err != nil || !copied.OneResponsePerPerson || len(copied.Views) != 0 {
		t.Fatalf("copy of a poll: %+v, %v", copied, err)
	}
}

func TestPublishKeepsResultsThatAWidgetShows(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Poll", DraftSchema: pollSchema()})
	if err != nil {
		t.Fatal(err)
	}
	e.insertChartWidget(t, "Lobby chart", form.ID, "results.vote")
	outputs, err := e.service.GetOutputs(e.ctx, form.ID)
	if err != nil || len(outputs.Results) != 1 || outputs.Results[0].Usage.Widgets != 1 {
		t.Fatalf("usage of the results: %+v, %v", outputs.Results, err)
	}
	// The key stays and holds the same type of answer, but the question has no choices to count.
	schema := pollSchema()
	schema.Fields[0].Control, schema.Fields[0].Options = formserver.ControlShortText, nil
	if err := e.publishSchema(t, form.ID, schema); !errors.Is(err, formserver.ErrValidation) || !strings.Contains(err.Error(), "Lobby chart") {
		t.Fatalf("removing results that a Widget shows: got %v", err)
	}
}

// One Data Source delivers at most 16 datasets, and a Player gets none of them above that.
func TestResultsFitTheDatasetLimit(t *testing.T) {
	e := setupForms(t)
	schema := formserver.FormSchema{}
	for i := range 20 {
		schema.Fields = append(schema.Fields, formserver.FormField{Key: fmt.Sprintf("q%d", i), Label: "Question", Control: formserver.ControlBoolean})
	}
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Long", DraftSchema: schema})
	if err != nil {
		t.Fatal(err)
	}
	if datasets := e.readPayload(t, form.ID).Datasets; len(datasets) != 16 || datasets[0].ID != "approved" || datasets[15].ID != "results.q14" {
		t.Fatalf("%d datasets", len(datasets))
	}

	// Another view takes the place of the last results, so it waits until nothing shows them.
	second := formserver.ViewInput{Key: "second", Name: "Second", IncludedStates: []string{"approved"}}
	chart := e.insertChartWidget(t, "Lobby chart", form.ID, "results.q14")
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, second); !errors.Is(err, formserver.ErrValidation) || !strings.Contains(err.Error(), "Lobby chart") {
		t.Fatalf("a view that ends results a Widget shows: got %v", err)
	}
	if _, err := e.pool.Exec(e.ctx, `DELETE FROM assets WHERE id=$1`, chart); err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, second); err != nil {
		t.Fatal(err)
	}
}

// A Player takes no dataset with more records, and then nothing of the whole source.
func TestResultsLeaveOutAnEndlessChoice(t *testing.T) {
	e := setupForms(t)
	schema := pollSchema()
	big := formserver.FormField{Key: "big", Label: "Big", Control: formserver.ControlSelect}
	for i := range 2001 {
		big.Options = append(big.Options, formserver.SelectOption{Value: fmt.Sprintf("o%d", i), Label: fmt.Sprintf("Option %d", i)})
	}
	schema.Fields = append(schema.Fields, big)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Big", DraftSchema: schema})
	if err != nil {
		t.Fatal(err)
	}
	if e.results(t, form.ID, "big") != nil || len(e.results(t, form.ID, "vote")) != 2 {
		t.Fatal("only the question with too many choices goes without results")
	}
}

func TestOneResponsePerPerson(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Poll", DraftSchema: pollSchema(), Preset: formserver.PresetPoll})
	if err != nil {
		t.Fatal(err)
	}
	alice, bob := e.insertUser(t, "Alice", "alice", "viewer"), e.insertUser(t, "Bob", "bob", "viewer")
	audience := "/data-sources/" + form.ID.String() + "/form/audience"
	records := "/data-sources/" + form.ID.String() + "/records"
	if r := e.harness.ServeAs(e.owner, "owner", http.MethodPut, audience, `{"everyoneCanSubmit":true}`); r.Status != http.StatusOK {
		t.Fatalf("open the form: %d %v", r.Status, r.Body)
	}

	// Two requests at the same time still make one response.
	var wait sync.WaitGroup
	failures := make([]error, 6)
	for i := range failures {
		wait.Add(1)
		go func() { defer wait.Done(); failures[i] = e.vote(form.ID, alice, map[string]any{"vote": "Yes"}) }()
	}
	wait.Wait()
	refused := 0
	for _, err := range failures {
		if errors.Is(err, formserver.ErrAlreadyResponded) {
			refused++
		} else if err != nil {
			t.Fatal(err)
		}
	}
	if refused != len(failures)-1 {
		t.Fatalf("%d of %d responses refused", refused, len(failures))
	}
	if r := e.harness.ServeAs(alice, "viewer", http.MethodPost, records, `{"values":{"vote":"No"}}`); r.Status != http.StatusConflict || r.ErrorCode() != "already_responded" {
		t.Fatalf("second response: %d %v", r.Status, r.Body)
	}
	if err := e.vote(form.ID, bob, map[string]any{"vote": "No"}); err != nil {
		t.Fatalf("another person: %v", err)
	}
	e.expectResults(t, form.ID, "vote", "Yes 1 0.5000", "No 1 0.5000")

	// A manager who deletes a response lets its owner respond again.
	var first uuid.UUID
	if err := e.pool.QueryRow(e.ctx, `SELECT id FROM form_records WHERE submitted_by=$1`, alice).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if err := e.service.DeleteRecord(e.ctx, form.ID, first, e.owner); err != nil {
		t.Fatal(err)
	}
	if err := e.vote(form.ID, alice, map[string]any{"vote": "No"}); err != nil {
		t.Fatalf("after a manager deleted the response: %v", err)
	}
	e.expectResults(t, form.ID, "vote", "Yes 0 0.0000", "No 2 1.0000")

	if r := e.harness.ServeAs(e.owner, "owner", http.MethodPut, audience, `{}`); r.Status != http.StatusUnprocessableEntity {
		t.Fatalf("a change of nothing: %d", r.Status)
	}
	if r := e.harness.ServeAs(e.owner, "owner", http.MethodPut, audience, `{"oneResponsePerPerson":false}`); r.Status != http.StatusOK {
		t.Fatalf("allow more responses: %d %v", r.Status, r.Body)
	}
	open, err := e.service.GetForm(e.ctx, form.ID, e.owner)
	if err != nil || open.OneResponsePerPerson || !open.EveryoneCanSubmit || len(open.DraftSchema.Fields) != 1 {
		t.Fatalf("after one setting changed: %+v, %v", open, err)
	}
	if err := e.vote(form.ID, bob, map[string]any{"vote": "Yes"}); err != nil {
		t.Fatalf("without the limit: %v", err)
	}
}

// Votes that arrive together must all be in the published count.
func TestResultsCountVotesThatArriveTogether(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Poll", DraftSchema: pollSchema(), Preset: formserver.PresetPoll})
	if err != nil {
		t.Fatal(err)
	}
	no := false
	if _, err := e.service.UpdateAudience(e.ctx, form.ID, e.owner, formserver.AudienceInput{OneResponsePerPerson: &no}); err != nil {
		t.Fatal(err)
	}
	const votes = 24
	var wait sync.WaitGroup
	failures := make(chan error, votes)
	for range votes {
		wait.Add(1)
		go func() { defer wait.Done(); failures <- e.vote(form.ID, e.owner, map[string]any{"vote": "Yes"}) }()
	}
	wait.Wait()
	close(failures)
	for err := range failures {
		if err != nil {
			t.Fatal(err)
		}
	}
	e.expectResults(t, form.ID, "vote", fmt.Sprintf("Yes %d 1.0000", votes), "No 0 0.0000")
}

// The upgrade counts the answers that a form already has.
func TestUpgradeCountsExistingAnswers(t *testing.T) {
	choices, plain := uuid.New(), uuid.New()
	h := pluginharness.New(t, newTestPlugin(t, formserver.NewService()), pluginharness.UpgradeFrom(178, func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		org, owner := uuid.New(), uuid.New()
		exec := func(sql string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, sql, args...); err != nil {
				t.Fatal(err)
			}
		}
		exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Upgrade',$1)`, org)
		exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','owner','unused','owner',TRUE)`, owner)
		for id, control := range map[uuid.UUID]string{choices: "boolean", plain: "short_text"} {
			exec(`INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by) VALUES($1,$2,'Form','form','{}',$3)`, id, org, owner)
			exec(`INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at) VALUES($1,now()+interval '100 years')`, id)
			exec(`INSERT INTO form_revisions(id,data_source_id,revision_number,schema) VALUES($1,$2,1,$3::jsonb)`, uuid.New(), id, `{"fields":[{"key":"q","label":"Q","control":"`+control+`"}]}`)
		}
		return org, owner
	}))
	for id, want := range map[uuid.UUID]bool{choices: true, plain: false} {
		var due bool
		if err := h.Pool.QueryRow(h.Ctx, `SELECT next_refresh_at<=now() FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&due); err != nil || due != want {
			t.Fatalf("due after the upgrade: %v, want %v (%v)", due, want, err)
		}
	}
}
