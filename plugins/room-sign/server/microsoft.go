package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// The Microsoft Graph calendarView client. Every request goes through
// http.fetch@1 on the room's oauth2 connection: the host adds the bearer
// token, and this code never sees it. A calendar view already has the
// occurrences of recurring meetings, and it holds only the look-ahead, so
// each sync reads it in full.

// Graph bounds: at most maxGraphPages pages of graphPageSize events.
const (
	graphPageSize = 100
	maxGraphPages = 10
)

// graphError is a Graph answer other than 200.
type graphError struct{ Status int }

func (e *graphError) Error() string { return fmt.Sprintf("microsoft: status %d", e.Status) }

type graphTime struct {
	DateTime string `json:"dateTime"`
}

type graphEvent struct {
	ID          string    `json:"id"`
	Subject     string    `json:"subject"`
	ShowAs      string    `json:"showAs"`
	Sensitivity string    `json:"sensitivity"`
	IsAllDay    bool      `json:"isAllDay"`
	IsCancelled bool      `json:"isCancelled"`
	Start       graphTime `json:"start"`
	End         graphTime `json:"end"`
}

type graphPage struct {
	Value    []graphEvent `json:"value"`
	NextLink string       `json:"@odata.nextLink"`
}

// listCalendarView reads the events of a calendar between two times. Graph's
// next link is used as it is; the host refuses one that leaves Graph.
func listCalendarView(ctx context.Context, client fetcher, config Config, from, until time.Time) ([]graphEvent, error) {
	fields := "id,showAs,sensitivity,isAllDay,isCancelled,start,end"
	if config.ShowTitles {
		fields += ",subject"
	}
	query := url.Values{"startDateTime": {from.UTC().Format(time.RFC3339)}, "endDateTime": {until.UTC().Format(time.RFC3339)},
		"$select": {fields}, "$orderby": {"start/dateTime"}, "$top": {fmt.Sprint(graphPageSize)}}
	next := "/v1.0/users/" + url.PathEscape(strings.TrimSpace(config.CalendarID)) + "/calendar/calendarView?" + query.Encode()
	events := []graphEvent{}
	for range maxGraphPages {
		response, err := client.Fetch(ctx, plugin.HTTPRequest{Connection: config.MicrosoftConnection, Method: http.MethodGet, URL: next,
			Headers: []plugin.HTTPHeader{{Name: "Prefer", Value: `outlook.timezone="UTC"`}}})
		if err != nil {
			return nil, err
		}
		if response.Status != http.StatusOK {
			return nil, &graphError{Status: response.Status}
		}
		var page graphPage
		if err := json.Unmarshal(response.Body, &page); err != nil {
			return nil, fmt.Errorf("microsoft: decode events: %w", err)
		}
		events = append(events, page.Value...)
		if page.NextLink == "" {
			return events, nil
		}
		next = page.NextLink
	}
	return nil, errIncompleteRead
}

// graphInstant reads a time that Graph answers in UTC without an offset. An
// all-day event has midnights that name dates, not instants: they are
// midnights in the room's zone.
func graphInstant(value string, allDay bool, zone *time.Location) (time.Time, bool) {
	at, err := time.Parse("2006-01-02T15:04:05.9999999", value)
	if err != nil {
		return time.Time{}, false
	}
	if allDay && at.Equal(at.Truncate(24*time.Hour)) {
		return time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, zone), true
	}
	return at, true
}

// syncMicrosoft replaces the state with one full read of the look-ahead.
func syncMicrosoft(ctx context.Context, client fetcher, config Config, state *roomState, now time.Time) error {
	until := now.Add(time.Duration(config.LookAheadDays) * 24 * time.Hour)
	// A day on each side holds an all-day meeting of any time zone.
	events, err := listCalendarView(ctx, client, config, now.Add(-24*time.Hour), until.Add(24*time.Hour))
	if err != nil {
		return err
	}
	zone := location(config.Timezone)
	next := roomState{CalendarID: config.CalendarID, Connection: config.MicrosoftConnection, Titles: config.ShowTitles, TimeZone: config.Timezone,
		Coverage: until.UnixMilli(), Events: map[string]storedEvent{}, ReadAt: now.UnixMilli(), PublishedUntil: state.PublishedUntil}
	for _, event := range events {
		start, okStart := graphInstant(event.Start.DateTime, event.IsAllDay, zone)
		end, okEnd := graphInstant(event.End.DateTime, event.IsAllDay, zone)
		if event.IsCancelled || event.ShowAs == "free" || !okStart || !okEnd || !end.After(start) || !start.Before(until) {
			continue
		}
		stored := storedEvent{Start: start.UnixMilli(), End: end.UnixMilli(), AllDay: event.IsAllDay, Status: "confirmed"}
		if event.ShowAs == "tentative" {
			stored.Status = "tentative"
		}
		// A meeting its organizer marked private shows as Busy.
		if config.ShowTitles && (event.Sensitivity == "" || event.Sensitivity == "normal") {
			stored.Title = event.Subject
		}
		next.Events[recordID(event.ID)] = stored
	}
	next.prune(now)
	*state = next
	return nil
}
