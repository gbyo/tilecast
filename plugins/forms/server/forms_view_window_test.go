package server_test

import (
	"fmt"
	"testing"
	"time"

	formserver "github.com/tilecast/tilecast/plugins/forms/server"
)

// A View carries the response priority, filters on it, and sorts by it as a number.
func TestViewUsesResponsePriority(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Priority", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{
		Key: "high", Name: "High", IncludedStates: []string{"approved"},
		FieldFilters: []formserver.FieldFilter{{Field: "priority", Operator: "greater_than", Value: "3"}},
		Sort:         []formserver.SortRule{{Field: "priority", Direction: "asc"}},
		OutputFields: []string{"title", "priority"}, RecordLimit: 10,
	}); err != nil {
		t.Fatal(err)
	}
	for _, priority := range []int{10, 1, 9} {
		record, err := e.service.CreateRecord(e.ctx, form.ID, e.owner, formserver.RecordInput{
			Values: map[string]any{"title": "Notice"}, Priority: formserver.Optional[int]{Set: true, Value: &priority}})
		if err != nil {
			t.Fatal(err)
		}
		for _, state := range []string{"submitted", "approved"} {
			if record, err = e.service.Transition(e.ctx, form.ID, record.ID, e.owner, state, "", record.Version); err != nil {
				t.Fatal(err)
			}
		}
	}
	dataset, _ := datasetByID(e.readPayload(t, form.ID), "high")
	got := []string{}
	for _, record := range dataset.Records {
		got = append(got, record.Values["priority"])
	}
	if fmt.Sprint(got) != "[9 10]" {
		t.Fatalf("priorities = %v, want [9 10]", got)
	}
}

// A date question used as the end of a time window includes that whole day where the organization is.
func TestViewShowsResponseThroughItsLastDay(t *testing.T) {
	e := setupForms(t)
	// Kiritimati is 14 hours ahead of UTC, so its day differs from the UTC day for most of the day.
	for _, zone := range []string{"UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"} {
		if _, err := e.pool.Exec(e.ctx, `UPDATE organization_settings SET default_timezone=$1`, zone); err != nil {
			t.Fatal(err)
		}
		location, err := time.LoadLocation(zone)
		if err != nil {
			t.Fatal(err)
		}
		form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: zone, DraftSchema: formserver.FormSchema{Fields: []formserver.FormField{
			{Key: "title", Label: "Title", Control: formserver.ControlShortText},
			{Key: "first", Label: "First day", Control: formserver.ControlDate},
			{Key: "last", Label: "Last day", Control: formserver.ControlDate}}}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{
			Key: "active", Name: "Active", IncludedStates: []string{"approved"},
			TimeFilter:   formserver.TimeFilter{Enabled: true, StartField: "first", StartBeforeNow: true, EndField: "last", EndAfterNow: true},
			OutputFields: []string{"title"}, RecordLimit: 10,
		}); err != nil {
			t.Fatal(err)
		}
		today := time.Now().In(location)
		day := func(offset int) string { return today.AddDate(0, 0, offset).Format("2006-01-02") }
		e.submitAndApprove(t, form.ID, map[string]any{"title": "today only", "first": day(0), "last": day(0)})
		e.submitAndApprove(t, form.ID, map[string]any{"title": "ended", "first": day(-2), "last": day(-1)})
		e.submitAndApprove(t, form.ID, map[string]any{"title": "not yet", "first": day(1), "last": day(2)})
		dataset, _ := datasetByID(e.readPayload(t, form.ID), "active")
		if len(dataset.Records) != 1 || dataset.Records[0].Values["title"] != "today only" {
			t.Fatalf("%s: records = %+v", zone, dataset.Records)
		}
		// The next rebuild is the coming midnight, when both dates change what shows.
		var next time.Time
		if err := e.pool.QueryRow(e.ctx, `SELECT next_refresh_at FROM data_source_refresh_states WHERE data_source_id=$1`, form.ID).Scan(&next); err != nil {
			t.Fatal(err)
		}
		midnight := time.Date(today.Year(), today.Month(), today.Day()+1, 0, 0, 0, 0, location)
		if !next.Equal(midnight) {
			t.Fatalf("%s: next rebuild %s, want %s", zone, next, midnight)
		}
	}
}
