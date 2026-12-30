package server_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	formserver "github.com/tilecast/tilecast/plugins/forms/server"
)

// "NaN" and "Infinity" parse as numbers, but no answer can store them.
func TestNumberAnswerMustBeFinite(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Budget", DraftSchema: formserver.FormSchema{Fields: []formserver.FormField{
		{Key: "amount", Label: "Amount", Control: formserver.ControlNumber},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	for _, amount := range []string{"NaN", "Infinity", "-inf"} {
		_, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{Values: map[string]any{"amount": amount}})
		if !errors.Is(err, formserver.ErrValidation) {
			t.Errorf("%s = %v, want ErrValidation", amount, err)
		}
	}
}

// Two answers can use different UTC offsets, so their text does not sort by time.
func TestViewSortsDateAndTimeAnswersByInstant(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Events", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{
		Key: "agenda", Name: "Agenda", IncludedStates: []string{"approved"}, OutputFields: []string{"title"},
		Sort: []formserver.SortRule{{Field: "startAt", Direction: "asc"}},
	}); err != nil {
		t.Fatal(err)
	}
	e.submitAndApprove(t, form.ID, map[string]any{"title": "Second", "startAt": "2027-03-01T09:00:00-05:00"})
	e.submitAndApprove(t, form.ID, map[string]any{"title": "First", "startAt": "2027-03-01T10:00:00Z"})
	if got := e.titlesOnScreens(t, form.ID, "agenda"); !slices.Equal(got, []string{"First", "Second"}) {
		t.Fatalf("got %v, want the earlier start first", got)
	}
}

// A form that cannot be written must not keep the other due forms from their update, whichever of
// them the worker takes first.
func TestOneFailingFormDoesNotHoldBackTheOthers(t *testing.T) {
	names := []string{"One", "Two", "Three"}
	for failing, name := range names {
		t.Run(name, func(t *testing.T) {
			e := setupForms(t)
			forms := make([]uuid.UUID, 0, len(names))
			for _, each := range names {
				form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: each, DraftSchema: announcementSchema()})
				if err != nil {
					t.Fatal(err)
				}
				e.approveWithExpiry(t, form.ID, each, time.Now().UTC().Add(time.Hour))
				forms = append(forms, form.ID)
			}
			if _, err := e.pool.Exec(e.ctx, `ALTER TABLE data_source_refresh_states ADD CONSTRAINT test_refuse_form
				CHECK (data_source_id<>'`+forms[failing].String()+`' OR available_item_count>0) NOT VALID`); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_, _ = e.pool.Exec(e.ctx, `ALTER TABLE data_source_refresh_states DROP CONSTRAINT test_refuse_form`)
			})
			if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET expires_at=now()-interval '1 second'`); err != nil {
				t.Fatal(err)
			}
			for _, form := range forms {
				e.forceDue(t, form)
			}
			if err := e.service.RunDue(e.ctx); err == nil {
				t.Fatal("the failing form must be reported")
			}
			for index, form := range forms {
				if index == failing {
					continue
				}
				if got := e.titlesOnScreens(t, form, "approved"); len(got) != 0 {
					t.Errorf("%q still shows after its end date", names[index])
				}
			}
		})
	}
}
