package media

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestParseCalendarExpandsRecurrenceAcrossDST(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	ics := `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:daily-briefing
DTSTART;TZID=America/New_York:20260307T090000
DTEND;TZID=America/New_York:20260307T100000
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:Morning <b>briefing</b>
LOCATION:Main Hall
DESCRIPTION:Line one\nLine two
END:VEVENT
END:VCALENDAR`
	events, err := ParseCalendar([]byte(strings.ReplaceAll(ics, "\n", "\r\n")), "District", loc, time.Date(2026, 3, 6, 0, 0, 0, 0, loc), time.Date(2026, 3, 11, 0, 0, 0, 0, loc))
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 {
		t.Fatalf("events=%#v", events)
	}
	if events[0].Start.Hour() != 14 || events[1].Start.Hour() != 13 {
		t.Fatalf("DST was not preserved: %s %s", events[0].Start, events[1].Start)
	}
	if events[0].Title != "Morning briefing" || events[0].DescriptionExcerpt != "Line one Line two" {
		t.Fatalf("text was not sanitized: %#v", events[0])
	}
}

func TestParseCalendarSupportsAllDayEvents(t *testing.T) {
	ics := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:holiday\r\nDTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226\r\nSUMMARY:Holiday\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	events, err := ParseCalendar([]byte(ics), "Closures", time.UTC, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || len(events) != 1 || !events[0].AllDay || events[0].End.Sub(events[0].Start) != 24*time.Hour {
		t.Fatalf("events=%#v err=%v", events, err)
	}
}

func TestParseCalendarSkipsEventWithInvalidRecurrence(t *testing.T) {
	ics := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
		"BEGIN:VEVENT\r\nUID:broken\r\nDTSTART:20261202T090000Z\r\nRRULE:FREQ=SOMETIMES\r\nSUMMARY:Broken\r\nEND:VEVENT\r\n" +
		"BEGIN:VEVENT\r\nUID:assembly\r\nDTSTART:20261203T090000Z\r\nDTEND:20261203T100000Z\r\nSUMMARY:Assembly\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	events, err := ParseCalendar([]byte(ics), "District", time.UTC, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || len(events) != 1 || events[0].Title != "Assembly" {
		t.Fatalf("events=%#v err=%v", events, err)
	}
}

func TestParseCalendarCapKeepsEarliestEvents(t *testing.T) {
	// The busy recurring event comes first in the file and alone exceeds the cap.
	ics := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
		"BEGIN:VEVENT\r\nUID:later\r\nDTSTART:20270201T000000Z\r\nDURATION:PT1M\r\nRRULE:FREQ=MINUTELY;COUNT=2500\r\nSUMMARY:Later\r\nEND:VEVENT\r\n" +
		"BEGIN:VEVENT\r\nUID:soon\r\nDTSTART:20261202T090000Z\r\nDTEND:20261202T100000Z\r\nSUMMARY:Soon\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	events, err := ParseCalendar([]byte(ics), "District", time.UTC, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != calendarMaxParsedEvents {
		t.Fatalf("got %d events, want %d", len(events), calendarMaxParsedEvents)
	}
	if events[0].Title != "Soon" {
		t.Fatalf("first event = %#v, want the earliest event", events[0])
	}
	if want := time.Date(2027, 2, 1, 0, calendarMaxParsedEvents-2, 0, 0, time.UTC); !events[len(events)-1].Start.Equal(want) {
		t.Fatalf("last event starts %s, want %s", events[len(events)-1].Start, want)
	}
}

func TestCalendarURLBlocksPrivateNetworksByDefault(t *testing.T) {
	service := &Service{cfg: Config{SourceFetch: SourceFetchPolicy{Timeout: time.Second}}}
	if _, err := service.validateSourceURL(context.Background(), "http://127.0.0.1/calendar.ics"); err == nil || !strings.Contains(err.Error(), "public Source URLs") {
		t.Fatalf("private HTTP URL was accepted: %v", err)
	}
	if _, err := service.validateSourceURL(context.Background(), "https://127.0.0.1/calendar.ics"); err == nil || !strings.Contains(err.Error(), "private network") {
		t.Fatalf("private HTTPS URL was accepted: %v", err)
	}
}

func TestCalendarURLAllowsPrivateNetworkOnlyWhenConfigured(t *testing.T) {
	service := &Service{cfg: Config{SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: time.Second}}}
	if _, err := service.validateSourceURL(context.Background(), "http://127.0.0.1/calendar.ics"); err != nil {
		t.Fatalf("configured private URL was rejected: %v", err)
	}
}

func TestParseCalendarFailsWhenEveryRecurrenceIsInvalid(t *testing.T) {
	ics := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
		"BEGIN:VEVENT\r\nUID:broken-a\r\nDTSTART:20261202T090000Z\r\nRRULE:FREQ=SOMETIMES\r\nSUMMARY:Broken A\r\nEND:VEVENT\r\n" +
		"BEGIN:VEVENT\r\nUID:broken-b\r\nDTSTART:20261203T090000Z\r\nRRULE:FREQ=NEVER\r\nSUMMARY:Broken B\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	events, err := ParseCalendar([]byte(ics), "District", time.UTC, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC))
	if err == nil {
		t.Fatalf("a feed with no readable event succeeded with %#v", events)
	}
}

func TestParseCalendarKeepsEmptyAnswersThatAreReal(t *testing.T) {
	window := []time.Time{time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)}
	for name, ics := range map[string]string{
		"empty calendar": "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nEND:VCALENDAR\r\n",
		"valid event outside the window": "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
			"BEGIN:VEVENT\r\nUID:broken\r\nDTSTART:20261202T090000Z\r\nRRULE:FREQ=SOMETIMES\r\nSUMMARY:Broken\r\nEND:VEVENT\r\n" +
			"BEGIN:VEVENT\r\nUID:spring\r\nDTSTART:20270401T090000Z\r\nDTEND:20270401T100000Z\r\nSUMMARY:Spring\r\nEND:VEVENT\r\n" +
			"END:VCALENDAR\r\n",
	} {
		events, err := ParseCalendar([]byte(ics), "District", time.UTC, window[0], window[1])
		if err != nil || len(events) != 0 {
			t.Fatalf("%s: events=%#v err=%v", name, events, err)
		}
	}
}

func TestCalendarRefreshFailsWhenEveryRecurrenceIsInvalid(t *testing.T) {
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/calendar")
		_, _ = io.WriteString(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"+
			"BEGIN:VEVENT\r\nUID:broken\r\nDTSTART:20261202T090000Z\r\nRRULE:FREQ=SOMETIMES\r\nSUMMARY:Broken\r\nEND:VEVENT\r\n"+
			"END:VCALENDAR\r\n")
	}))
	defer feed.Close()
	service := &Service{cfg: Config{SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 5 * time.Second, MaximumBytes: 1 << 20}}}
	config := CalendarConfig{Timezone: "UTC", Calendars: []CalendarFeed{{Name: "District", URL: feed.URL}}}
	// An error leaves the cached events in place; an empty success would
	// replace them with nothing.
	if _, _, err := service.refreshCalendar(context.Background(), uuid.Nil, config); err == nil {
		t.Fatal("a refresh with no readable event succeeded")
	}
}

func TestCalendarFilterRunsBeforeTheParseCap(t *testing.T) {
	// The non-matching recurring event comes first and alone exceeds the cap.
	ics := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
		"BEGIN:VEVENT\r\nUID:noise\r\nDTSTART:20261201T000000Z\r\nDURATION:PT1M\r\nRRULE:FREQ=MINUTELY;COUNT=5000\r\nSUMMARY:Bus duty\r\nEND:VEVENT\r\n" +
		"BEGIN:VEVENT\r\nUID:board\r\nDTSTART:20261220T180000Z\r\nDTEND:20261220T190000Z\r\nSUMMARY:Board meeting\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	matches := calendarEventMatcher(CalendarConfig{FilterKeyword: "board"})
	events, err := parseCalendarMatching([]byte(ics), "District", time.UTC, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC), matches)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].Title != "Board meeting" {
		t.Fatalf("events=%#v, want only the board meeting", events)
	}
}

func TestPrivateSourceIPsIncludeTranslatedAddresses(t *testing.T) {
	for address, private := range map[string]bool{
		"93.184.216.34":        false,
		"10.0.0.1":             true,
		"100.64.0.1":           true,
		"2606:4700::1111":      false,
		"64:ff9b::5db8:d822":   false,
		"64:ff9b::a00:1":       true,
		"64:ff9b::7f00:1":      true,
		"64:ff9b::a9fe:a9fe":   true,
		"64:ff9b:1::5db8:d822": true,
		"2002:5db8:d822::1":    false,
		"2002:c0a8:101::1":     true,
		"::ffff:192.168.1.1":   true,
		"fd00::1":              true,
	} {
		if got := isPrivateSourceIP(net.ParseIP(address)); got != private {
			t.Errorf("%s: private %v, want %v", address, got, private)
		}
	}
}
