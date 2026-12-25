package media

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	gtfs "github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"github.com/google/uuid"
)

func calendarFeed(blocks ...string) []byte {
	return []byte(strings.ReplaceAll("BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\n"+strings.Join(blocks, "")+"END:VCALENDAR\n", "\n", "\r\n"))
}

func calendarFeedEvent(uid, properties string) string {
	return "BEGIN:VEVENT\nUID:" + uid + "\nDTSTAMP:20260101T000000Z\nSUMMARY:" + uid + "\n" + properties + "END:VEVENT\n"
}

// Feeds from Outlook, Exchange and other exporters write dates in forms that
// differ from Google's. Each case lists every occurrence it must produce.
func TestCalendarFeedDateForms(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 14, 12, 0, 0, 0, loc)
	for name, test := range map[string]struct {
		body []byte
		want []string
	}{
		"Windows time zone name": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;TZID=Central Standard Time:20261015T090000\nDTEND;TZID=Central Standard Time:20261015T100000\n")),
			[]string{"Oct 15 10:00 - Oct 15 11:00"}},
		"vendor time zone prefix": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;TZID=/mozilla.org/20050126_1/America/Chicago:20261015T090000\nDTEND;TZID=/mozilla.org/20050126_1/America/Chicago:20261015T100000\n")),
			[]string{"Oct 15 10:00 - Oct 15 11:00"}},
		"time zone named by its definition": {
			calendarFeed("BEGIN:VTIMEZONE\nTZID:Our zone\nX-LIC-LOCATION:America/Chicago\nBEGIN:STANDARD\nDTSTART:19701101T020000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0600\nEND:STANDARD\nEND:VTIMEZONE\n",
				calendarFeedEvent("a", "DTSTART;TZID=Our zone:20261015T090000\nDTEND;TZID=Our zone:20261015T100000\n")),
			[]string{"Oct 15 10:00 - Oct 15 11:00"}},
		"unknown time zone uses the source time zone": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;TZID=Customized Time Zone:20261015T090000\nDTEND;TZID=Customized Time Zone:20261015T100000\n")),
			[]string{"Oct 15 09:00 - Oct 15 10:00"}},
		"several exceptions on one line": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;TZID=Eastern Standard Time:20261015T090000\nDTEND;TZID=Eastern Standard Time:20261015T100000\nRRULE:FREQ=WEEKLY;COUNT=4\nEXDATE;TZID=Eastern Standard Time:20261022T090000,20261029T090000\n")),
			[]string{"Oct 15 09:00 - Oct 15 10:00", "Nov 5 09:00 - Nov 5 10:00"}},
		"recurring event under way": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;VALUE=DATE:20251012\nDTEND;VALUE=DATE:20251017\nRRULE:FREQ=YEARLY\n")),
			[]string{"Oct 12 00:00 - Oct 17 00:00"}},
		"listed dates without a rule": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;TZID=America/New_York:20261015T090000\nDTEND;TZID=America/New_York:20261015T100000\nRDATE;TZID=America/New_York:20261020T090000,20261022T090000\nEXDATE;TZID=America/New_York:20261020T090000\n")),
			[]string{"Oct 15 09:00 - Oct 15 10:00", "Oct 22 09:00 - Oct 22 10:00"}},
		"listed periods": {
			calendarFeed(calendarFeedEvent("a", "DTSTART:20261015T130000Z\nDTEND:20261015T140000Z\nRDATE;VALUE=PERIOD:20261022T130000Z/PT1H\n")),
			[]string{"Oct 15 09:00 - Oct 15 10:00", "Oct 22 09:00 - Oct 22 10:00"}},
		"whole days that began on a 25-hour day": {
			calendarFeed(calendarFeedEvent("a", "DTSTART;VALUE=DATE:20251102\nDTEND;VALUE=DATE:20251103\nRRULE:FREQ=MONTHLY;COUNT=13\n")),
			[]string{"Nov 2 00:00 - Nov 3 00:00"}},
		"byte order mark": {
			append([]byte("\ufeff"), calendarFeed(calendarFeedEvent("a", "DTSTART:20261015T130000Z\nDTEND:20261015T140000Z\n"))...),
			[]string{"Oct 15 09:00 - Oct 15 10:00"}},
	} {
		t.Run(name, func(t *testing.T) {
			events, err := ParseCalendar(test.body, "Calendar", loc, now.AddDate(0, 0, -1), now.AddDate(0, 0, 90))
			if err != nil {
				t.Fatal(err)
			}
			got := []string{}
			for _, event := range events {
				got = append(got, event.Start.In(loc).Format("Jan 2 15:04")+" - "+event.End.In(loc).Format("Jan 2 15:04"))
			}
			if fmt.Sprint(got) != fmt.Sprint(test.want) {
				t.Fatalf("occurrences = %v, want %v", got, test.want)
			}
		})
	}
}

func TestWindowsTimeZonesAreLoadable(t *testing.T) {
	for name, zone := range windowsTimeZones {
		if _, err := time.LoadLocation(zone); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestKeepCalendarEventsOfAFailedCalendar(t *testing.T) {
	now := time.Date(2026, 10, 14, 12, 0, 0, 0, time.UTC)
	cached := CalendarPreparedData{CachedAt: now.Add(-time.Hour), FeedsCachedAt: map[string]time.Time{"Old": now.Add(-48 * time.Hour)}, Events: []CalendarEvent{
		{ID: "next", Calendar: "Sports", End: now.Add(time.Hour)},
		{ID: "past", Calendar: "Sports", End: now.Add(-48 * time.Hour)},
		{ID: "other", Calendar: "Arts", End: now.Add(time.Hour)},
		{ID: "old", Calendar: "Old", End: now.Add(time.Hour)},
	}}
	kept, readAt := keepCalendarEvents(cached, []string{"Sports", "Old"}, now.Add(-24*time.Hour), now.Add(-24*time.Hour))
	if len(kept) != 1 || kept[0].ID != "next" || len(readAt) != 1 || !readAt["Sports"].Equal(cached.CachedAt) {
		t.Fatalf("kept=%+v readAt=%v", kept, readAt)
	}
}

func TestParseFeedTextAndEncodings(t *testing.T) {
	config := StructuredSourceConfig{MaxItems: 10}
	for name, test := range map[string]struct{ body, title, description string }{
		"HTML in CDATA": {
			`<rss><channel><item><title><![CDATA[Bill &amp; Ted&#8217;s day]]></title><description><![CDATA[<p>It&#8217;s here&nbsp;now [&hellip;]</p>]]></description></item></channel></rss>`,
			"Bill & Ted’s day", "It’s here now […]"},
		"escaped HTML": {
			`<rss><channel><item><title>A &amp;lt;b&amp;gt; tag</title><description>&lt;b&gt;5 &amp;lt; 10&lt;/b&gt;</description></item></channel></rss>`,
			"A <b> tag", "5 < 10"},
		"named reference in XML": {`<rss><channel><item><title>A&nbsp;B</title></item></channel></rss>`, "A B", ""},
		"ISO-8859-1":             {"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><rss><channel><item><title>Caf\xe9</title></item></channel></rss>", "Café", ""},
		"Windows-1252":           {"<?xml version=\"1.0\" encoding=\"windows-1252\"?><rss><channel><item><title>It\x92s on</title></item></channel></rss>", "It’s on", ""},
		"RSS 1.0":                {`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>N</title></channel><item><title>First</title></item></rdf:RDF>`, "First", ""},
	} {
		t.Run(name, func(t *testing.T) {
			records, err := parseFeed([]byte(test.body), config)
			if err != nil || len(records) != 1 {
				t.Fatalf("records=%+v err=%v", records, err)
			}
			if records[0].Title != test.title || records[0].Description != test.description {
				t.Fatalf("title=%q description=%q, want %q and %q", records[0].Title, records[0].Description, test.title, test.description)
			}
		})
	}
	if records, err := parseFeed([]byte(`<rss><channel><title>Quiet</title></channel></rss>`), config); err != nil || len(records) != 0 {
		t.Fatalf("a feed with no items: records=%+v err=%v", records, err)
	}
	if _, err := parseFeed([]byte(`<html><body>Sign in</body></html>`), config); err == nil {
		t.Fatal("a sign-in page was read as a feed with no items")
	}
}

func capMessage(prefix, status, id, kind, references, severity, headline string) []byte {
	if prefix != "" {
		prefix += ":"
	}
	namespace := "xmlns"
	if prefix != "" {
		namespace += ":" + strings.TrimSuffix(prefix, ":")
	}
	body := fmt.Sprintf(`<~alert %s="urn:oasis:names:tc:emergency:cap:1.2"><~identifier>%s</~identifier><~sender>a@example.org</~sender><~status>%s</~status><~msgType>%s</~msgType><~scope>Public</~scope><~references>%s</~references><~info><~event>Flood</~event><~severity>%s</~severity><~expires>%s</~expires><~headline>%s</~headline></~info></~alert>`,
		namespace, id, status, kind, references, severity, time.Now().Add(time.Hour).Format(time.RFC3339), headline)
	return []byte(strings.ReplaceAll(strings.ReplaceAll(body, "</~", "</"+prefix), "<~", "<"+prefix))
}

func TestCAPUpdateReplacesTheAlertItNames(t *testing.T) {
	config := CAPAlertsSourceConfig{MinimumSeverity: "moderate", MaximumAlerts: 20}
	reference := "a@example.org,one,2026-01-01T00:00:00Z"
	first := capDocument{body: capMessage("", "Actual", "one", "Alert", "", "Severe", "Until 5")}
	for name, test := range map[string]struct {
		update []byte
		want   string
	}{
		"update":                {capMessage("", "Actual", "two", "Update", reference, "Severe", "Until 9"), "Until 9"},
		"update below severity": {capMessage("", "Actual", "two", "Update", reference, "Minor", "Easing"), ""},
		"exercise":              {capMessage("", "Exercise", "two", "Cancel", reference, "Severe", "Drill"), "Until 5"},
	} {
		records, _ := normalizeCAPDocuments([]capDocument{first, {body: test.update}}, nil, config, time.Now())
		got := []string{}
		for _, record := range records {
			got = append(got, record.Values["headline"])
		}
		if strings.Join(got, ",") != test.want {
			t.Errorf("%s: alerts = %q, want %q", name, got, test.want)
		}
	}
	// An alert kept from the cache is replaced too.
	kept := []TypedRecord{{ID: "one", Values: map[string]string{"headline": "Until 5", "severity": "severe"}}}
	if records, _ := normalizeCAPDocuments([]capDocument{{body: capMessage("", "Actual", "two", "Update", reference, "Severe", "Until 9")}}, kept, config, time.Now()); len(records) != 1 || records[0].ID != "two" {
		t.Errorf("a cached alert outlived its update: %+v", records)
	}
	config.MinimumSeverity = "extreme"
	if records, _ := normalizeCAPDocuments(nil, kept, config, time.Now()); len(records) != 0 {
		t.Errorf("a cached alert bypassed the severity filter: %+v", records)
	}
}

// A CAP source that cannot be read is not an all-clear.
func TestCAPSourceDoesNotReportUnreadableAlertsAsNone(t *testing.T) {
	// The feed's own page and an entry's web page are not alerts.
	down := map[string]bool{"/home": true, "/page": true}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down[r.URL.Path] {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		switch r.URL.Path {
		case "/index":
			_, _ = fmt.Fprint(w, `<feed xmlns="http://www.w3.org/2005/Atom"><link href="/home"/><entry><link rel="alternate" href="/page"/><link href="/one"/></entry><entry><link href="/two"/></entry></feed>`)
		case "/empty":
			_, _ = fmt.Fprint(w, `<rss><channel><link>/home</link></channel></rss>`)
		case "/sign-in":
			_, _ = fmt.Fprint(w, `<html><body>Sign in</body></html>`)
		default:
			id := strings.TrimPrefix(r.URL.Path, "/")
			_, _ = w.Write(capMessage("cap", "Actual", id, "Alert", "", "Severe", id))
		}
	}))
	defer server.Close()
	service := &Service{cfg: Config{SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 5 * time.Second, MaximumBytes: 1 << 20, MaximumRedirects: 3}}}
	refresh := func(path string) (capAlertsPayload, DataSourceDiagnostics, error) {
		return service.refreshCAPAlerts(context.Background(), uuid.Nil, CAPAlertsSourceConfig{URL: server.URL + path, FeedMode: "auto", MinimumSeverity: "minor", MaximumAlerts: 20, StalenessLimitHours: 24})
	}
	for path, want := range map[string]int{"/index": 2, "/empty": 0, "/one": 1} {
		payload, diagnostics, err := refresh(path)
		if err != nil || len(payload.Datasets[0].Records) != want || diagnostics.ParseStatus != "success" {
			t.Fatalf("%s: payload=%+v status=%s err=%v, want %d alerts", path, payload, diagnostics.ParseStatus, err, want)
		}
	}
	if _, _, err := refresh("/sign-in"); err == nil {
		t.Fatal("a sign-in page was read as no alerts")
	}
	down["/two"] = true
	if payload, diagnostics, err := refresh("/index"); err != nil || len(payload.Datasets[0].Records) != 1 || diagnostics.ParseStatus != "partial" {
		t.Fatalf("one unreadable alert: payload=%+v status=%s err=%v", payload, diagnostics.ParseStatus, err)
	}
	down["/one"] = true
	if _, _, err := refresh("/index"); err == nil {
		t.Fatal("a feed whose every alert failed was read as no alerts")
	}
}

func TestKeepCAPAlertsOfUnreadLinks(t *testing.T) {
	now := time.Now().UTC()
	record := func(id string, expires time.Time) TypedRecord {
		return TypedRecord{ID: id, Values: map[string]string{"expires": expires.Format(time.RFC3339)}}
	}
	cached := capAlertsPayload{TypedDatasetPayload: TypedDatasetPayload{Datasets: []TypedDataset{{Records: []TypedRecord{
		record("unread", now.Add(time.Hour)), record("expired", now.Add(-time.Hour)), record("delisted", now.Add(time.Hour)),
	}}}}, RecordLinks: map[string]string{"unread": "/unread", "expired": "/expired", "delisted": "/delisted"}}
	kept := keepCAPAlerts(cached, map[string]bool{"/unread": true, "/expired": true}, now)
	if len(kept) != 1 || kept[0].ID != "unread" {
		t.Fatalf("kept = %+v", kept)
	}
}

func TestGTFSByteOrderMarkAndStopSequence(t *testing.T) {
	var archive bytes.Buffer
	writer := zip.NewWriter(&archive)
	for name, body := range map[string]string{
		"stops.txt":      "\"stop_id\",stop_name\nS1,Central\nS2,North\n",
		"routes.txt":     "route_id,route_short_name\nR1,10\n",
		"trips.txt":      "route_id,trip_id,trip_headsign\nR1,T1,Library\n",
		"stop_times.txt": "trip_id,departure_time,stop_id,stop_sequence\nT1,24:05:00,S1,1\nT1,24:15:00,S2,2\n",
	} {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte("\ufeff" + body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	static, err := parseGTFSStatic(archive.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	trip, id, sequence, delay := "T1", "entity", uint32(2), int32(60)
	entities := []*gtfs.FeedEntity{{Id: &id, TripUpdate: &gtfs.TripUpdate{Trip: &gtfs.TripDescriptor{TripId: &trip},
		StopTimeUpdate: []*gtfs.TripUpdate_StopTimeUpdate{{StopSequence: &sequence, Departure: &gtfs.TripUpdate_StopTimeEvent{Delay: &delay}}}}}}
	// Ten past midnight: the trip belongs to the day before.
	now := time.Date(2026, 10, 15, 0, 10, 0, 0, time.UTC)
	departures := normalizeTransitDepartures(entities, static, TransitSourceConfig{StopIDs: []string{"S2"}, Timezone: "UTC", MaximumDepartures: 10}, now)
	if len(departures) != 1 {
		t.Fatalf("departures = %+v", departures)
	}
	values := departures[0].Values
	if values["stopName"] != "North" || values["route"] != "10" || values["headsign"] != "Library" || values["predictedTime"] != "2026-10-15T00:16:00Z" {
		t.Fatalf("departure = %+v", values)
	}
}
