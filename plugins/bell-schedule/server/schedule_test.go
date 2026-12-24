package server

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

func school() Config {
	return Config{
		Timezone:    "America/New_York",
		ClosedLabel: "No school",
		DayTypes: []DayType{
			{Name: "Regular", Weekdays: []int{1, 2, 3, 4, 5}},
			{Name: "Early release"},
			{Name: "A day"}, {Name: "B day"},
		},
		Periods: []Period{
			{DayType: "Regular", Name: "2nd Period", Kind: "class", Start: "09:00", End: "09:50"},
			{DayType: "Regular", Name: "1st Period", Kind: "class", Start: "08:00", End: "08:50"},
			{DayType: "Early release", Name: "1st Period", Kind: "class", Start: "08:00", End: "08:30"},
			{DayType: "A day", Name: "Biology", Kind: "class", Start: "08:00", End: "09:30"},
			{DayType: "B day", Name: "History", Kind: "class", Start: "08:00", End: "09:30"},
		},
		RotationDays: []int{1, 2, 3, 4, 5},
	}
}

func TestResolveOrder(t *testing.T) {
	config := school()
	config.Calendar = []CalendarEntry{
		{Start: "2026-12-21", End: "2027-01-01", Label: "Winter break"},
		{Start: "2026-12-22", DayType: "Early release", Label: "Half day"},
	}
	for _, test := range []struct {
		date, dayType, label, source string
		closed                       bool
	}{
		{"2026-12-18", "Regular", "", "weekday", false},
		{"2026-12-19", "", "", "none", true},
		{"2026-12-21", "", "Winter break", "calendar", true},
		// The shorter entry wins inside the longer one.
		{"2026-12-22", "Early release", "Half day", "calendar", false},
		{"2027-01-04", "Regular", "", "weekday", false},
	} {
		day := config.Resolve(test.date, nil)
		if day.DayType != test.dayType || day.Label != test.label || day.Source != test.source || day.Closed != test.closed {
			t.Errorf("%s = %+v", test.date, day)
		}
	}
	changes := map[string]DayChange{"2026-12-18": {Label: "Snow day"}, "2026-12-21": {DayType: "regular"}, "2026-12-17": {DayType: "Deleted"}}
	if day := config.Resolve("2026-12-18", changes); !day.Closed || day.Label != "Snow day" || day.Source != "change" {
		t.Errorf("closed day = %+v", day)
	}
	if day := config.Resolve("2026-12-21", changes); day.DayType != "Regular" || day.Closed {
		t.Errorf("opened day = %+v", day)
	}
	// A change that names a day type someone deleted no longer applies.
	if day := config.Resolve("2026-12-17", changes); day.DayType != "Regular" || day.Source != "weekday" {
		t.Errorf("stale change = %+v", day)
	}
}

func TestRotationSkipsPlannedHolidaysOnly(t *testing.T) {
	config := school()
	config.Rotation = []string{"A day", "B day"}
	config.RotationStart = "2026-09-01" // Tuesday
	config.Calendar = []CalendarEntry{{Start: "2026-09-07", Label: "Labor Day"}}
	want := map[string]string{
		"2026-08-31": "Regular", // before the rotation
		"2026-09-01": "A day", "2026-09-02": "B day", "2026-09-03": "A day", "2026-09-04": "B day",
		"2026-09-05": "", "2026-09-07": "", // weekend, holiday
		"2026-09-08": "A day", "2026-09-09": "B day",
	}
	for date, dayType := range want {
		if got := config.Resolve(date, map[string]DayChange{"2026-09-02": {Label: "Snow day"}}); date != "2026-09-02" && got.DayType != dayType {
			t.Errorf("%s = %q, want %q", date, got.DayType, dayType)
		}
	}
}

func TestPeriodsAreLocalAcrossDaylightSaving(t *testing.T) {
	config := school()
	before := config.Resolve("2026-10-30", nil).Periods[0].Start
	after := config.Resolve("2026-11-02", nil).Periods[0].Start
	if before.Format(time.RFC3339) != "2026-10-30T12:00:00Z" || after.Format(time.RFC3339) != "2026-11-02T13:00:00Z" {
		t.Fatalf("starts = %s, %s", before, after)
	}
}

func TestRecords(t *testing.T) {
	config := school()
	now := time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC)
	records := config.records(config.Days(now, 3, nil))
	if len(records) != 4 {
		t.Fatalf("records = %+v", records)
	}
	if records[0].ID != "2026-12-18-01" || records[0].Values["name"] != "1st Period" || records[0].Values["dayType"] != "Regular" {
		t.Errorf("first = %+v", records[0])
	}
	if records[2].Values["kind"] != "closed" || records[2].Values["name"] != "No school" || records[2].Values["allDay"] != true {
		t.Errorf("Saturday = %+v", records[2])
	}
}

func TestValidate(t *testing.T) {
	for name, test := range map[string]struct {
		edit func(*Config)
		want string
	}{
		"no day types":     {func(c *Config) { c.DayTypes = nil; c.Periods = nil }, "at least one day type"},
		"duplicate name":   {func(c *Config) { c.DayTypes[1].Name = "regular " }, "two day types"},
		"shared weekday":   {func(c *Config) { c.DayTypes[1].Weekdays = []int{5} }, "Friday"},
		"unknown day type": {func(c *Config) { c.Periods[0].DayType = "Gone" }, "does not exist"},
		"ends early":       {func(c *Config) { c.Periods[0].End = "08:59" }, "end after it starts"},
		"rotation start":   {func(c *Config) { c.Rotation = []string{"A day"} }, "rotation starts"},
		"calendar range": {func(c *Config) {
			c.Calendar = []CalendarEntry{{Start: "2026-12-02", End: "2026-12-01"}}
		}, "before it starts"},
	} {
		config := school()
		test.edit(&config)
		if err := config.validate(); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := school().validate(); err != nil {
		t.Fatal(err)
	}
}

func TestDemoIsValid(t *testing.T) {
	demo, err := New(plugin.Bundle{}, nil).DemoInstances(t.Context(), plugin.Demo{})
	if err != nil || len(demo) != 1 {
		t.Fatal(demo, err)
	}
	var config Config
	if err := (plugin.HostedInstance{ID: uuid.New(), Configuration: demo[0].Configuration}).Decode(&config); err != nil {
		t.Fatal(err)
	}
	if err := config.validate(); err != nil {
		t.Fatal(err)
	}
}
