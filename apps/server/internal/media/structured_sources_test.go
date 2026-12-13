package media

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
)

// TestUploadedCSVContentDrivesRecords documents why saved Data Sources must be
// previewed by id: the uploaded CSV payload parses into records, but the API
// strips that payload from detail responses, so re-parsing a stripped config
// (as an older Layout preview did) yields nothing — hence "No items available".
func TestUploadedCSVContentDrivesRecords(t *testing.T) {
	body := "title,option_2\nGrilled Cheese,Veggie Wrap\n"
	config := StructuredSourceConfig{
		MaxItems: 10,
		Sort:     "source",
		Mapping: &StructuredMapping{
			Title:       "title",
			ValueFields: map[string]string{"option_2": "option_2"},
		},
	}
	records, err := parseCSVRecords([]byte(body), config)
	if err != nil || len(records) != 1 || records[0].Title != "Grilled Cheese" ||
		records[0].Values["option_2"] != "Veggie Wrap" {
		t.Fatalf("records=%#v err=%v", records, err)
	}

	raw, _ := json.Marshal(StructuredSourceConfig{Uploaded: true, UploadedContent: body})
	stripped := stripUploadedContent("csv", raw)
	var got StructuredSourceConfig
	if err := json.Unmarshal(stripped, &got); err != nil {
		t.Fatal(err)
	}
	if got.UploadedContent != "" {
		t.Fatalf("expected uploadedContent to be stripped, got %q", got.UploadedContent)
	}
	if !got.Uploaded {
		t.Fatal("expected uploaded flag to be retained after stripping")
	}
}

func TestStructuredSourceParsers(t *testing.T) {
	config := StructuredSourceConfig{MaxItems: 10, Sort: "source", Mapping: &StructuredMapping{RootList: "/items", Title: "/name", Subtitle: "/room"}}
	jsonRecords, err := parseJSONRecords([]byte(`{"items":[{"name":"Lunch","room":"Cafeteria"}]}`), config)
	if err != nil || len(jsonRecords) != 1 || jsonRecords[0].Title != "Lunch" || jsonRecords[0].Subtitle != "Cafeteria" {
		t.Fatalf("json records=%#v err=%v", jsonRecords, err)
	}
	config.Mapping = &StructuredMapping{Title: "name", Subtitle: "room"}
	csvRecords, err := parseCSVRecords([]byte("name,room\nLunch,Cafeteria\n"), config)
	if err != nil || len(csvRecords) != 1 || csvRecords[0].Title != "Lunch" {
		t.Fatalf("csv records=%#v err=%v", csvRecords, err)
	}
	feedRecords, err := parseFeed([]byte(`<?xml version="1.0"?><rss><channel><item><title>Board news</title><description><![CDATA[<b>Approved</b>]]></description><link>https://example.com/news</link></item></channel></rss>`), config)
	if err != nil || len(feedRecords) != 1 || feedRecords[0].Description != "Approved" || !strings.HasPrefix(feedRecords[0].Link, "https://") {
		t.Fatalf("feed records=%#v err=%v", feedRecords, err)
	}
}

func TestCSVParserIgnoresLeadingByteOrderMark(t *testing.T) {
	config := StructuredSourceConfig{MaxItems: 10, Sort: "source", Mapping: &StructuredMapping{Title: "Name", Subtitle: "Room"}}
	for _, body := range []string{
		"\ufeffName,Room\nLunch,Cafeteria\n",
		"\ufeff\"Name\",\"Room\"\nLunch,Cafeteria\n",
	} {
		records, err := parseCSVRecords([]byte(body), config)
		if err != nil || len(records) != 1 || records[0].Title != "Lunch" || records[0].Subtitle != "Cafeteria" {
			t.Fatalf("body=%q records=%#v err=%v", body, records, err)
		}
	}
}

func TestCSVBOMHeaderMatchesNewAndSavedMappings(t *testing.T) {
	body := []byte("\ufeffName,Room\nLunch,Cafeteria\n")
	inspection, err := inspectCSV(body, StructuredSourceConfig{})
	if err != nil || len(inspection.Fields) == 0 || inspection.Fields[0].Key != "Name" {
		t.Fatalf("inspection=%#v err=%v", inspection, err)
	}
	// A mapping saved before the mark was removed names the first header with
	// the mark attached; it must keep working.
	for _, title := range []string{"Name", "\ufeffName"} {
		config := StructuredSourceConfig{MaxItems: 10, Sort: "source", Mapping: &StructuredMapping{Title: title, Subtitle: "Room"}}
		records, err := parseCSVRecords(body, config)
		if err != nil || len(records) != 1 || records[0].Title != "Lunch" {
			t.Fatalf("title mapping %q: records=%#v err=%v", title, records, err)
		}
	}
}

func TestFeedParserNormalizesAtomMediaAndDeduplicatesEntries(t *testing.T) {
	config := StructuredSourceConfig{MaxItems: 10, Sort: "source"}
	raw := []byte(`<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Example Wire</title>
  <entry><id>story-1</id><title>First story</title><summary>Summary</summary><updated>2026-08-08T12:30:00Z</updated><author><name>Reporter</name></author><link href="https://example.com/first"/><media:thumbnail url="https://cdn.example.com/first.jpg"/></entry>
  <entry><id>story-1</id><title>Duplicate story</title></entry>
</feed>`)
	records, err := parseFeed(raw, config)
	if err != nil || len(records) != 1 {
		t.Fatalf("records=%#v err=%v", records, err)
	}
	record := records[0]
	if record.ID == "" || record.Title != "First story" || record.Description != "Summary" || record.Author != "Reporter" || record.Date != "2026-08-08T12:30:00Z" || record.Source != "Example Wire" || record.ImageURL != "https://cdn.example.com/first.jpg" {
		t.Fatalf("record=%#v", record)
	}
}

func TestFeedParserBoundsEntriesAndRejectsMalformedXML(t *testing.T) {
	var items strings.Builder
	for index := 0; index < structuredMaxItems+25; index++ {
		items.WriteString(fmt.Sprintf(`<item><guid>story-%d</guid><title>Story %d</title></item>`, index, index))
	}
	records, err := parseFeed([]byte(`<rss><channel><title>Wire</title>`+items.String()+`</channel></rss>`), StructuredSourceConfig{MaxItems: structuredMaxItems, Sort: "source"})
	if err != nil || len(records) != structuredMaxItems {
		t.Fatalf("count=%d err=%v", len(records), err)
	}
	if _, err = parseFeed([]byte(`<rss><channel><item>`), StructuredSourceConfig{MaxItems: 10}); err == nil {
		t.Fatal("malformed XML was accepted")
	}
}

func TestJSONPointerIsConstrained(t *testing.T) {
	value, err := jsonPointer(map[string]any{"a/b": []any{"ok"}}, "/a~1b/0")
	if err != nil || value != "ok" {
		t.Fatalf("value=%v err=%v", value, err)
	}
	if _, err = jsonPointer(map[string]any{}, "$.items"); err == nil {
		t.Fatal("expected non-pointer path to fail")
	}
}

func TestSelectStructuredRecordsUsesConfiguredLocalDate(t *testing.T) {
	records := []StructuredRecord{
		{ID: "monday", Date: "2026-11-02"},
		{ID: "sunday", Date: "2026-11-01"},
	}
	selection := DateSelection{
		Enabled:         true,
		Timezone:        "America/New_York",
		Mode:            "today",
		NoMatchBehavior: "empty",
	}

	selected := selectStructuredRecords(records, selection, "2026-11-01")
	if len(selected) != 1 || selected[0].ID != "sunday" {
		t.Fatalf("selected=%#v", selected)
	}
}

func TestSelectStructuredRecordsDoesNotReusePastByDefault(t *testing.T) {
	records := []StructuredRecord{{ID: "yesterday", Date: "2026-08-02"}}
	selection := DateSelection{
		Enabled:         true,
		Timezone:        "America/New_York",
		Mode:            "today",
		NoMatchBehavior: "empty",
	}

	if selected := selectStructuredRecords(records, selection, "2026-08-03"); len(selected) != 0 {
		t.Fatalf("expected empty selection, got %#v", selected)
	}
	selection.NoMatchBehavior = "last_known_good"
	selected := selectStructuredRecords(records, selection, "2026-08-03")
	if len(selected) != 1 || selected[0].ID != "yesterday" {
		t.Fatalf("selected=%#v", selected)
	}
}

func TestStructuredDateParsingSupportsExplicitOrderAndSafeAutoDetection(t *testing.T) {
	cases := []struct {
		name, value, format, want string
	}{
		{name: "ISO date", value: "2026-04-03", format: "auto", want: "2026-04-03"},
		{name: "RFC3339 datetime", value: "2026-04-03T12:30:00+02:00", format: "auto", want: "2026-04-03T10:30:00Z"},
		{name: "named month", value: "Apr 3, 2026", format: "auto", want: "2026-04-03"},
		{name: "unambiguous day first", value: "13/04/2026", format: "auto", want: "2026-04-13"},
		{name: "unambiguous month first", value: "04/13/2026", format: "auto", want: "2026-04-13"},
		{name: "legacy month first zero padded", value: "03/04/2026", format: "us_date", want: "2026-03-04"},
		{name: "legacy month first short", value: "3/4/2026", format: "us_short", want: "2026-03-04"},
		{name: "explicit day first zero padded", value: "03/04/2026", format: "day_first_date", want: "2026-04-03"},
		{name: "explicit day first short", value: "3/4/2026", format: "day_first_short", want: "2026-04-03"},
		{name: "existing named month id", value: "03-Apr-2026", format: "day_month_name", want: "2026-04-03"},
		{name: "ambiguous auto remains text", value: "03/04/2026", format: "auto", want: "03/04/2026"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got := normalizeStructuredDate(test.value, DateSelection{DateFormat: test.format})
			if got != test.want {
				t.Fatalf("normalizeStructuredDate(%q, %q) = %q, want %q", test.value, test.format, got, test.want)
			}
		})
	}
}

func TestStructuredDateParsingAcceptsRFC822Variants(t *testing.T) {
	cases := []struct{ value, want string }{
		{value: "Thu, 03 Dec 2026 10:00:00 +0100", want: "2026-12-03T09:00:00Z"},
		{value: "Thu, 03 Dec 2026 10:00:00 GMT", want: "2026-12-03T10:00:00Z"},
		{value: "Thu, 3 Dec 2026 10:00:00 +0000", want: "2026-12-03T10:00:00Z"},
		{value: "3 Dec 2026 10:00:00 -0230", want: "2026-12-03T12:30:00Z"},
		{value: "Thu, 03 Dec 2026 10:00:00 EST", want: "2026-12-03T15:00:00Z"},
		{value: "Thu, 3 Dec 2026 10:00:00 EDT", want: "2026-12-03T14:00:00Z"},
		{value: "3 Dec 2026 10:00:00 CST", want: "2026-12-03T16:00:00Z"},
		{value: "Thu, 3 Dec 2026 10:00:00 PDT", want: "2026-12-03T17:00:00Z"},
		{value: "Thu, 3 Dec 2026 10:00:00 PST", want: "2026-12-03T18:00:00Z"},
		{value: "03 Dec 26 10:00 MDT", want: "2026-12-03T16:00:00Z"},
		{value: "Thu, 3 Dec 2026 10:00:00 UT", want: "2026-12-03T10:00:00Z"},
		{value: "2026-12-03 10:00 EST", want: "2026-12-03 10:00 EST"},
	}
	for _, test := range cases {
		if got := normalizeRecordDate(test.value); got != test.want {
			t.Errorf("normalizeRecordDate(%q) = %q, want %q", test.value, got, test.want)
		}
	}
}

func TestStructuredDateSortsPlaceUnparsedDatesLast(t *testing.T) {
	records := []StructuredRecord{
		{ID: "text", Date: "sometime soon"},
		{ID: "old", Date: "2026-12-01T10:00:00Z"},
		{ID: "empty"},
		{ID: "new", Date: "2026-12-03"},
	}
	for sortOrder, want := range map[string]string{"newest": "new,old,text,empty", "oldest": "old,new,empty,text"} {
		result := applyStructuredOptions(append([]StructuredRecord(nil), records...), StructuredSourceConfig{MaxItems: 10, Sort: sortOrder})
		ids := make([]string, 0, len(result))
		for _, record := range result {
			ids = append(ids, record.ID)
		}
		if got := strings.Join(ids, ","); got != want {
			t.Errorf("sort %s = %s, want %s", sortOrder, got, want)
		}
	}
}

func TestStructuredCurrentWeekUsesRegionalFirstDay(t *testing.T) {
	records := []StructuredRecord{
		{ID: "sunday", Date: "2026-07-12"},
		{ID: "monday", Date: "2026-07-13"},
		{ID: "friday", Date: "2026-07-17"},
		{ID: "next-sunday", Date: "2026-07-19"},
	}
	selection := DateSelection{Enabled: true, Timezone: "UTC", Mode: "current_week"}
	cases := []struct {
		locale string
		want   []string
	}{
		{locale: "en-US", want: []string{"sunday", "monday", "friday"}},
		{locale: "en-GB", want: []string{"monday", "friday", "next-sunday"}},
		{locale: "de-DE", want: []string{"monday", "friday", "next-sunday"}},
		{locale: "dv-MV", want: []string{"sunday", "monday"}},
	}
	for _, test := range cases {
		t.Run(test.locale, func(t *testing.T) {
			firstDay := firstDayForRegionalSettings("locale", test.locale)
			selected := selectStructuredRecords(records, selection, "2026-07-15", firstDay)
			got := make([]string, 0, len(selected))
			for _, record := range selected {
				got = append(got, record.ID)
			}
			if strings.Join(got, ",") != strings.Join(test.want, ",") {
				t.Fatalf("selected=%v, want %v", got, test.want)
			}
		})
	}
}

func TestStructuredSourceParsersAllowDataOnlyMappings(t *testing.T) {
	mapping := StructuredMapping{Date: "date", ValueFields: map[string]string{"option_1": "option_1", "option_2": "option_2"}}
	if err := validateStructuredMapping(mapping, "csv"); err != nil {
		t.Fatalf("data-only mapping rejected: %v", err)
	}
	config := StructuredSourceConfig{MaxItems: 10, Sort: "source", Mapping: &mapping, DateSelection: DateSelection{Enabled: true, DateFormat: "iso_date", Timezone: "America/New_York", Mode: "today", NoMatchBehavior: "empty"}}
	records, err := parseCSVRecords([]byte("date,option_1,option_2\n2026-08-03,Chicken tenders,Cheeseburger\n"), config)
	if err != nil || len(records) != 1 {
		t.Fatalf("records=%#v err=%v", records, err)
	}
	if records[0].Title != "" || records[0].Values["option_1"] != "Chicken tenders" || records[0].Values["option_2"] != "Cheeseburger" {
		t.Fatalf("unexpected data-only record: %#v", records[0])
	}
}

// A typed value is what a Widget binds to, so the fields a Source advertises have to carry
// the type the author declared. Reported as text, a mapped start time is invisible to
// every picker that asks for a datetime — the Widget's dropdown is simply empty.
func TestStructuredValueFieldsAdvertiseTheirDeclaredType(t *testing.T) {
	config := StructuredSourceConfig{Mapping: &StructuredMapping{
		Title:           "/title",
		ValueFields:     map[string]string{"startTime": "/startTime", "endTime": "/endTime", "room": "/room"},
		ValueFieldTypes: map[string]string{"startTime": "datetime", "endTime": "datetime"},
	}, Fields: StructuredFields{Title: true}}
	raw, _ := json.Marshal(config)
	catalog, err := contentdefs.New(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{}
	service.SetContentDefinitions(catalog)
	fields := service.availableDataSourceFields("json", raw)
	types := map[string]string{}
	keys := []string{}
	for _, field := range fields {
		types[field.Key] = field.Type
		keys = append(keys, field.Key)
	}
	if types["startTime"] != "datetime" || types["endTime"] != "datetime" || types["room"] != "text" {
		t.Fatalf("fields=%#v", fields)
	}
	// Map iteration is random; a picker whose options reorder between requests is not.
	if strings.Join(keys, ",") != "title,endTime,room,startTime" {
		t.Fatalf("field order=%q", strings.Join(keys, ","))
	}
}

// Feed records share one normalized contract: every fixed feed field declares
// its semantic role (§5.8), so News and Ticker map by role instead of by
// column name. The unified Feed provider advertises the same contract as RSS
// and Atom.
func TestFeedFieldsAdvertiseSemanticRoles(t *testing.T) {
	config := StructuredSourceConfig{Fields: StructuredFields{Title: true, Date: true, Author: true, Description: true, Image: true, Link: true}}
	raw, _ := json.Marshal(config)
	catalog, err := contentdefs.New(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{}
	service.SetContentDefinitions(catalog)
	for _, provider := range []string{"rss", "atom", "feed"} {
		roles := map[string]string{}
		for _, field := range service.availableDataSourceFields(provider, raw) {
			roles[field.Key] = field.Role
		}
		want := map[string]string{
			"title": "headline", "description": "summary", "date": "published_at",
			"source": "source_name", "author": "author", "link": "link", "imageUrl": "image",
		}
		for key, role := range want {
			if roles[key] != role {
				t.Fatalf("%s: field %q role=%q, want %q (all=%#v)", provider, key, roles[key], role, roles)
			}
		}
	}
}

func TestStructuredMappingRejectsUnusableValueTypes(t *testing.T) {
	unmapped := StructuredMapping{Title: "title", ValueFieldTypes: map[string]string{"startTime": "datetime"}}
	if err := validateStructuredMapping(unmapped, "csv"); err == nil {
		t.Fatal("expected a type naming an unmapped value to be rejected")
	}
	unknown := StructuredMapping{Title: "title", ValueFields: map[string]string{"startTime": "startTime"}, ValueFieldTypes: map[string]string{"startTime": "instant"}}
	if err := validateStructuredMapping(unknown, "csv"); err == nil {
		t.Fatal("expected an unknown value type to be rejected")
	}
}

// RSS2 publishers may carry authorship as Dublin Core (the New York Times
// preset publishes dc:creator instead of author). The unified Feed provider
// normalizes it into the same author slot as author/name.
func TestFeedParserNormalizesDublinCoreCreator(t *testing.T) {
	raw := []byte(`<?xml version="1.0"?>
<rss xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0">
  <channel><title>NYT &gt; Top Stories</title>
    <item><title>First story</title><link>https://example.com/first</link><dc:creator>Reporter</dc:creator><pubDate>Sun, 27 Sep 2026 15:16:23 +0000</pubDate><guid>https://example.com/first</guid></item>
  </channel>
</rss>`)
	records, err := parseFeed(raw, StructuredSourceConfig{MaxItems: 10, Sort: "source"})
	if err != nil || len(records) != 1 {
		t.Fatalf("records=%#v err=%v", records, err)
	}
	record := records[0]
	if record.Author != "Reporter" || record.Source != "NYT > Top Stories" || record.Link != "https://example.com/first" || record.Date == "" {
		t.Fatalf("record=%#v", record)
	}
}

// A datetime value reaches the Player as an instant whatever spelling the feed used, and a
// value that cannot be read stays as text rather than failing the whole refresh.
func TestStructuredDatetimeValuesNormalizeBestEffort(t *testing.T) {
	mapping := StructuredMapping{
		Title:           "title",
		ValueFields:     map[string]string{"startTime": "start", "endTime": "end"},
		ValueFieldTypes: map[string]string{"startTime": "datetime", "endTime": "datetime"},
	}
	config := StructuredSourceConfig{MaxItems: 10, Sort: "source", Mapping: &mapping}
	records, err := parseCSVRecords([]byte("title,start,end\nPeriod 1,2026-07-30 08:25,first bell\n"), config)
	if err != nil || len(records) != 1 {
		t.Fatalf("records=%#v err=%v", records, err)
	}
	if records[0].Values["startTime"] != "2026-07-30T08:25:00Z" {
		t.Fatalf("startTime=%q", records[0].Values["startTime"])
	}
	if records[0].Values["endTime"] != "first bell" {
		t.Fatalf("endTime=%q", records[0].Values["endTime"])
	}
}

// dailyMenuCSV is a two-month daily menu: one row a day from 2026-11-01.
func dailyMenuCSV(days int) string {
	var body strings.Builder
	body.WriteString("title,date\n")
	start := time.Date(2026, time.November, 1, 0, 0, 0, 0, time.UTC)
	for day := 0; day < days; day++ {
		date := start.AddDate(0, 0, day).Format("2006-01-02")
		fmt.Fprintf(&body, "Menu %s,%s\n", date, date)
	}
	return body.String()
}

// A date-aware Source keeps every cached day until selection runs, so the newest-first
// default and a 20-item limit cannot drop today's row from a two-month menu (#2365). The
// maximum item count applies to the selected records instead.
func TestDateSelectionAppliesMaxItemsAfterSelection(t *testing.T) {
	body := dailyMenuCSV(60)
	selection := DateSelection{Enabled: true, DateFormat: "iso_date", Timezone: "UTC", Mode: "today", NoMatchBehavior: "empty"}
	config := StructuredSourceConfig{MaxItems: 20, Sort: "newest", Mapping: &StructuredMapping{Title: "title", Date: "date"}, DateSelection: selection}

	cached, err := parseCSVRecords([]byte(body), config)
	if err != nil || len(cached) != 60 {
		t.Fatalf("date-aware cache kept %d records, err=%v", len(cached), err)
	}

	undated := config
	undated.DateSelection = DateSelection{}
	limited, err := parseCSVRecords([]byte(body), undated)
	if err != nil || len(limited) != 20 || limited[0].Date != "2026-12-30" || limited[19].Date != "2026-12-11" {
		t.Fatalf("a Source without date selection keeps the 20 newest records, got %d err=%v", len(limited), err)
	}

	service := NewService(nil, nil, Config{SourceFetch: SourceFetchPolicy{MaximumBytes: 1 << 20, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})
	preview := func(t *testing.T, selection DateSelection, previewDate string) []StructuredRecord {
		t.Helper()
		raw, _ := json.Marshal(StructuredSourceConfig{
			UploadedContent: body, MaxItems: 20, Sort: "newest",
			Mapping: &StructuredMapping{Title: "title", Date: "date"}, DateSelection: selection,
		})
		result, err := service.StructuredPreview(context.Background(), "csv", raw, previewDate)
		if err != nil {
			t.Fatal(err)
		}
		return result.Configuration.Data.Records
	}

	today := preview(t, selection, "2026-11-30")
	if len(today) != 1 || today[0].Title != "Menu 2026-11-30" {
		t.Fatalf("today selected %#v", today)
	}
	selection.Mode = "custom_range"
	selection.CustomStartDate, selection.CustomEndDate = "2026-11-01", "2026-12-30"
	if ranged := preview(t, selection, "2026-11-30"); len(ranged) != 20 {
		t.Fatalf("custom range kept %d records, want the maximum of 20", len(ranged))
	}
}

func TestNearestDatedRecordsBoundsTheDateAwareCache(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	records := make([]StructuredRecord, 0, 120)
	for day := 119; day >= 0; day-- {
		date := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day).Format("2006-01-02")
		records = append(records, StructuredRecord{ID: date, Title: date, Date: date})
	}
	selection := DateSelection{Enabled: true, Timezone: "UTC", Mode: "today"}

	// Small records all fit: every one is kept, in its sorted order.
	if kept := nearestDatedRecords(records, selection, now, 20, structuredMaxItems, structuredDateCacheBytes); len(kept) != len(records) || kept[0].ID != records[0].ID {
		t.Fatalf("kept %d records, first %q", len(kept), kept[0].ID)
	}

	// Larger records stop at the byte budget, nearest to today first, and keep their
	// newest-first order.
	for index := range records {
		records[index].Description = strings.Repeat("x", 1000)
	}
	kept := nearestDatedRecords(records, selection, now, 20, structuredMaxItems, structuredDateCacheBytes)
	encoded, _ := json.Marshal(kept)
	if len(kept) <= 20 || len(kept) >= len(records) || len(encoded) > structuredDateCacheBytes+len(kept)+2 {
		t.Fatalf("kept %d records in %d bytes", len(kept), len(encoded))
	}
	found := false
	for index, record := range kept {
		found = found || record.Date == "2026-11-30"
		if index > 0 && kept[index-1].Date < record.Date {
			t.Fatalf("kept records lost their newest-first order at %d", index)
		}
	}
	if !found {
		t.Fatal("today's record was dropped")
	}

	// Records too large for the budget still keep the maximum item count.
	for index := range records {
		records[index].Description = strings.Repeat("x", 8000)
	}
	if kept := nearestDatedRecords(records, selection, now, 20, structuredMaxItems, structuredDateCacheBytes); len(kept) != 20 {
		t.Fatalf("oversized records kept %d, want the maximum of 20", len(kept))
	}
	if kept := nearestDatedRecords(records, selection, now, 20, 20, 0); len(kept) != 20 || kept[0].Date != "2026-12-10" || kept[19].Date != "2026-11-21" {
		t.Fatalf("nearest 20 = %d records from %s to %s", len(kept), kept[0].Date, kept[len(kept)-1].Date)
	}

	// Records inside a custom range rank before nearer records outside it.
	selection.Mode, selection.CustomStartDate, selection.CustomEndDate = "custom_range", "2026-10-01", "2026-10-05"
	ranged := nearestDatedRecords(records, selection, now, 5, 5, 0)
	if len(ranged) != 5 || ranged[0].Date != "2026-10-05" || ranged[4].Date != "2026-10-01" {
		t.Fatalf("custom range kept %#v", ranged)
	}
}

// The pruned cache and the v11 projection keep the records that the selection shows,
// before nearer records it cannot show: Tomorrow keeps tomorrow's row over today's, and
// Next available keeps an upcoming event that many recent past rows would crowd out.
func TestNearestDatedRecordsKeepsTheSelectedRecords(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	lunch := []StructuredRecord{{ID: "tue", Title: "Tuesday", Date: "2026-12-01"}, {ID: "mon", Title: "Monday", Date: "2026-11-30"}}
	tomorrow := DateSelection{Enabled: true, Timezone: "UTC", Mode: "tomorrow", NoMatchBehavior: "empty"}
	if kept := nearestDatedRecords(lunch, tomorrow, now, 1, 1, 0); len(kept) != 1 || kept[0].ID != "tue" {
		t.Fatalf("a one-item Tomorrow projection kept %#v", kept)
	}

	// The shown records keep the source's sorted order: Oldest first with a Monday to
	// Friday range keeps Monday on Wednesday, as the preview shows it.
	week := []StructuredRecord{}
	for day := 0; day < 5; day++ {
		date := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day).Format("2006-01-02")
		week = append(week, StructuredRecord{ID: date, Title: date, Date: date})
	}
	ranged := DateSelection{Enabled: true, Timezone: "UTC", Mode: "custom_range", CustomStartDate: "2026-11-30", CustomEndDate: "2026-12-04", NoMatchBehavior: "empty"}
	wednesday := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	if kept := nearestDatedRecords(week, ranged, wednesday, 1, 1, 0); len(kept) != 1 || kept[0].ID != "2026-11-30" {
		t.Fatalf("an Oldest first range kept %#v, want Monday", kept)
	}
	if shown := limitSelectedRecords(selectStructuredRecords(week, ranged, "2026-12-02"), 1); len(shown) != 1 || shown[0].ID != "2026-11-30" {
		t.Fatalf("the preview shows %#v", shown)
	}

	records := []StructuredRecord{}
	for day := 1; day <= 200; day++ {
		date := now.AddDate(0, 0, -day).Format("2006-01-02")
		records = append(records, StructuredRecord{ID: date, Title: date, Description: strings.Repeat("x", 2500), Date: date})
	}
	records = append([]StructuredRecord{{ID: "event", Title: "Open house", Description: strings.Repeat("x", 2500), Date: "2026-12-30"}}, records...)
	next := DateSelection{Enabled: true, Timezone: "UTC", Mode: "next_available", NoMatchBehavior: "empty"}
	kept := nearestDatedRecords(records, next, now, 20, structuredMaxItems, structuredDateCacheBytes)
	if len(kept) >= len(records) {
		t.Fatalf("the byte budget kept all %d records", len(kept))
	}
	if kept[0].ID != "event" {
		t.Fatalf("Next available lost the upcoming event; first kept %q", kept[0].ID)
	}
	if shown := selectStructuredRecords(kept, next, "2026-11-30"); len(shown) != 1 || shown[0].ID != "event" {
		t.Fatalf("the Player would show %#v", shown)
	}
}

// A preview selects from every parsed record, so a date far from today still shows its
// row when larger rows fill the cache budget long before it.
func TestStructuredPreviewSelectsBeforeTheCacheBudget(t *testing.T) {
	var body strings.Builder
	body.WriteString("title,date,a,b,c,d,e,f\n")
	start := time.Date(2027, time.March, 1, 0, 0, 0, 0, time.UTC)
	filler := strings.Repeat("y", 400)
	for day := 0; day < 60; day++ {
		date := start.AddDate(0, 0, day).Format("2006-01-02")
		fmt.Fprintf(&body, "Menu %s,%s,%s,%s,%s,%s,%s,%s\n", date, date, filler, filler, filler, filler, filler, filler)
	}
	columns := map[string]string{"A": "a", "B": "b", "C": "c", "D": "d", "E": "e", "F": "f"}
	selection := DateSelection{Enabled: true, DateFormat: "iso_date", Timezone: "UTC", Mode: "today", NoMatchBehavior: "empty"}
	config := StructuredSourceConfig{
		UploadedContent: body.String(), MaxItems: 20, Sort: "newest",
		Mapping: &StructuredMapping{Title: "title", Date: "date", ValueFields: columns}, DateSelection: selection,
	}
	if pruned := nearestDatedRecords(mustParseCSV(t, config), selection, time.Now(), 20, structuredMaxItems, structuredDateCacheBytes); len(pruned) >= 60 {
		t.Fatalf("the cache budget kept all %d rows, so the test proves nothing", len(pruned))
	}
	raw, _ := json.Marshal(config)
	service := NewService(nil, nil, Config{SourceFetch: SourceFetchPolicy{MaximumBytes: 1 << 20, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})
	result, err := service.StructuredPreview(context.Background(), "csv", raw, "2027-04-29")
	if err != nil {
		t.Fatal(err)
	}
	if records := result.Configuration.Data.Records; len(records) != 1 || records[0].Title != "Menu 2027-04-29" {
		t.Fatalf("the preview of the last day showed %d records", len(records))
	}
}

func mustParseCSV(t *testing.T, config StructuredSourceConfig) []StructuredRecord {
	t.Helper()
	records, err := parseCSVRecords([]byte(config.UploadedContent), config)
	if err != nil {
		t.Fatal(err)
	}
	return records
}
