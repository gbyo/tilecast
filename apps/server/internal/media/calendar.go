package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	ical "github.com/emersion/go-ical"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	calendarConfigVersion = 1
	calendarWindowDays    = 90
	calendarMaxFeeds      = 8
	calendarMaxEvents     = 100
	// calendarMaxParsedEvents bounds the occurrences kept from one feed.
	calendarMaxParsedEvents = 2000
)

type SourceFetchPolicy struct {
	AllowPrivateNetworks bool
	Timeout              time.Duration
	MaximumBytes         int64
	MaximumRedirects     int
	MinimumRefresh       time.Duration
	MaximumRefresh       time.Duration
}

type calendarSourceProvider struct{ service *Service }

func (p calendarSourceProvider) Normalize(ctx context.Context, raw json.RawMessage) (any, error) {
	var config CalendarConfig
	if err := decodeConfig(raw, &config); err != nil {
		return nil, err
	}
	if len(config.Calendars) < 1 || len(config.Calendars) > calendarMaxFeeds {
		return nil, fmt.Errorf("calendar source must contain between 1 and %d calendars", calendarMaxFeeds)
	}
	seen := map[string]bool{}
	for index := range config.Calendars {
		feed := &config.Calendars[index]
		feed.Name = sanitizeCalendarText(feed.Name, 120)
		feed.URL = strings.TrimSpace(feed.URL)
		if feed.Name == "" || seen[strings.ToLower(feed.Name)] {
			return nil, errors.New("calendar names must be unique and non-empty")
		}
		seen[strings.ToLower(feed.Name)] = true
		if _, err := p.service.validateSourceURL(ctx, feed.URL); err != nil {
			return nil, err
		}
	}
	if config.DisplayMode == "" {
		config.DisplayMode = "upcoming"
	}
	if config.DisplayMode != "today" && config.DisplayMode != "upcoming" && config.DisplayMode != "this_week" && config.DisplayMode != "agenda" {
		return nil, errors.New("calendar display mode is invalid")
	}
	if config.MaxEvents == 0 {
		config.MaxEvents = 10
	}
	if config.MaxEvents < 1 || config.MaxEvents > calendarMaxEvents {
		return nil, fmt.Errorf("calendar maximum event count must be between 1 and %d", calendarMaxEvents)
	}
	if !config.Fields.Title && !config.Fields.StartTime && !config.Fields.EndTime && !config.Fields.Date && !config.Fields.Location && !config.Fields.DescriptionExcerpt {
		config.Fields = CalendarFields{Title: true, StartTime: true, Date: true}
	}
	config.FilterKeyword = sanitizeCalendarText(config.FilterKeyword, 120)
	for _, name := range config.FilterCalendars {
		if !seen[strings.ToLower(strings.TrimSpace(name))] {
			return nil, errors.New("calendar filter references an unknown calendar")
		}
	}
	if config.Timezone == "" {
		config.Timezone = "UTC"
	}
	if _, err := time.LoadLocation(config.Timezone); err != nil {
		return nil, errors.New("calendar timezone is invalid")
	}
	minimum := int(p.service.cfg.SourceFetch.MinimumRefresh / time.Second)
	maximum := int(p.service.cfg.SourceFetch.MaximumRefresh / time.Second)
	if config.RefreshIntervalSeconds == 0 {
		config.RefreshIntervalSeconds = 900
	}
	if config.RefreshIntervalSeconds < minimum || config.RefreshIntervalSeconds > maximum {
		return nil, fmt.Errorf("calendar refresh interval must be between %d and %d seconds", minimum, maximum)
	}
	if config.StalenessLimitHours == 0 {
		config.StalenessLimitHours = 168
	}
	if config.StalenessLimitHours < 1 || config.StalenessLimitHours > 24*90 {
		return nil, errors.New("calendar staleness limit must be between 1 and 2160 hours")
	}
	config.EmptyState = sanitizeCalendarText(config.EmptyState, 240)
	if config.EmptyState == "" {
		config.EmptyState = "No events scheduled"
	}
	return config, nil
}

func (s *Service) validateSourceURL(ctx context.Context, raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return nil, errors.New("Source URL is invalid")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, errors.New("Source URL must use HTTP or HTTPS")
	}
	if port := u.Port(); port != "" && !((u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80")) {
		host := strings.ToLower(u.Hostname())
		ip := net.ParseIP(host)
		localName := host == "localhost" || strings.HasSuffix(host, ".local")
		if !s.cfg.SourceFetch.AllowPrivateNetworks || (!localName && (ip == nil || !isPrivateSourceIP(ip))) {
			return nil, errors.New("public Source URL uses a disallowed port")
		}
	}
	if u.Scheme == "http" {
		host := strings.ToLower(u.Hostname())
		ip := net.ParseIP(host)
		localName := host == "localhost" || strings.HasSuffix(host, ".local")
		if !s.cfg.SourceFetch.AllowPrivateNetworks || (!localName && (ip == nil || !isPrivateSourceIP(ip))) {
			return nil, errors.New("public Source URLs must use HTTPS")
		}
	}
	addresses, err := net.DefaultResolver.LookupIPAddr(ctx, u.Hostname())
	if err != nil || len(addresses) == 0 {
		return nil, errors.New("Source URL host could not be resolved")
	}
	if !s.cfg.SourceFetch.AllowPrivateNetworks {
		for _, address := range addresses {
			if isPrivateSourceIP(address.IP) {
				return nil, errors.New("Source URL resolves to a private network")
			}
		}
	}
	return u, nil
}

var (
	sharedAddressSpace = mustCIDR("100.64.0.0/10")
	// nat64Prefix translates its last four bytes to IPv4 (RFC 6052), and
	// nat64LocalPrefix is for a network's own translators (RFC 8215).
	nat64Prefix      = mustCIDR("64:ff9b::/96")
	nat64LocalPrefix = mustCIDR("64:ff9b:1::/48")
	// sixToFourPrefix carries an IPv4 address in bytes 2 to 5 (RFC 3056).
	sixToFourPrefix = mustCIDR("2002::/16")
)

func mustCIDR(cidr string) *net.IPNet {
	_, network, err := net.ParseCIDR(cidr)
	if err != nil {
		panic(err)
	}
	return network
}

// isPrivateSourceIP reports an address a Source request must not reach,
// including an IPv6 address that a translator turns into a private IPv4 one.
func isPrivateSourceIP(ip net.IP) bool {
	if ip == nil || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() || !ip.IsGlobalUnicast() {
		return true
	}
	if sharedAddressSpace.Contains(ip) || nat64LocalPrefix.Contains(ip) {
		return true
	}
	if ip.To4() == nil {
		if nat64Prefix.Contains(ip) {
			return isPrivateSourceIP(net.IP(ip[12:16]))
		}
		if sixToFourPrefix.Contains(ip) {
			return isPrivateSourceIP(net.IP(ip[2:6]))
		}
	}
	return false
}

func (s *Service) sourceHTTPClient() *http.Client {
	return &http.Client{
		Transport: sourceHTTPTransport(s.cfg.SourceFetch, net.DefaultResolver.LookupIPAddr, (&net.Dialer{Timeout: s.cfg.SourceFetch.Timeout}).DialContext),
		Timeout:   s.cfg.SourceFetch.Timeout,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= s.cfg.SourceFetch.MaximumRedirects {
				return errors.New("Source redirect limit exceeded")
			}
			_, err := s.validateSourceURL(request.Context(), request.URL.String())
			return err
		},
	}
}

// sourceHTTPTransport pins each connection to a checked DNS result. Callers can
// impose a narrower URL policy without inheriting installation LAN permission.
func sourceHTTPTransport(policy SourceFetchPolicy, lookup func(context.Context, string) ([]net.IPAddr, error), dial func(context.Context, string, string) (net.Conn, error)) *http.Transport {
	return &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			addresses, err := lookup(ctx, host)
			if err != nil {
				return nil, err
			}
			for _, resolved := range addresses {
				if !policy.AllowPrivateNetworks && isPrivateSourceIP(resolved.IP) {
					continue
				}
				connection, dialErr := dial(ctx, network, net.JoinHostPort(resolved.IP.String(), port))
				if dialErr == nil {
					return connection, nil
				}
			}
			return nil, errors.New("Source URL has no permitted address")
		},
		TLSHandshakeTimeout:   policy.Timeout,
		ResponseHeaderTimeout: policy.Timeout,
		IdleConnTimeout:       30 * time.Second,
	}
}

func (s *Service) fetchCalendar(ctx context.Context, feed CalendarFeed) ([]byte, string, error) {
	u, err := s.validateSourceURL(ctx, feed.URL)
	if err != nil {
		return nil, "blocked", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "invalid_request", err
	}
	request.Header.Set("Accept", "text/calendar, application/ics;q=0.9, text/plain;q=0.5")
	request.Header.Set("User-Agent", "Tilecast-Source-Refresh/1")
	response, err := s.sourceHTTPClient().Do(request)
	if err != nil {
		return nil, "network_error", err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Sprintf("http_%d", response.StatusCode), errors.New("calendar server returned an unsuccessful status")
	}
	contentType := strings.ToLower(strings.Split(response.Header.Get("Content-Type"), ";")[0])
	if contentType != "text/calendar" && contentType != "application/ics" && contentType != "text/plain" && contentType != "application/octet-stream" {
		return nil, "unsupported_content_type", errors.New("calendar response content type is not supported")
	}
	limited := io.LimitReader(response.Body, s.cfg.SourceFetch.MaximumBytes+1)
	body, err := io.ReadAll(limited)
	if err != nil {
		return nil, "read_error", err
	}
	if int64(len(body)) > s.cfg.SourceFetch.MaximumBytes {
		return nil, "response_too_large", errors.New("calendar response exceeds the configured size limit")
	}
	if !bytesContainsCalendar(body) {
		return nil, "invalid_calendar", errors.New("calendar response is not iCalendar data")
	}
	return body, "success", nil
}

func bytesContainsCalendar(body []byte) bool {
	prefix := strings.ToUpper(strings.TrimSpace(string(body[:min(len(body), 256)])))
	return strings.Contains(prefix, "BEGIN:VCALENDAR")
}

// errCalendarRecurrences reports a feed whose every event has an unreadable
// recurrence rule, so the refresh fails and the last good events stay cached.
var errCalendarRecurrences = errors.New("no calendar event could be read: every recurrence rule is invalid")

func ParseCalendar(body []byte, calendarName string, loc *time.Location, windowStart, windowEnd time.Time) ([]CalendarEvent, error) {
	return parseCalendarMatching(body, calendarName, loc, windowStart, windowEnd, nil)
}

// parseCalendarMatching parses a feed and keeps only the occurrences that keep
// accepts. The parse cap applies after keep, so events that a filter would
// drop cannot push matching events out of the result.
func parseCalendarMatching(body []byte, calendarName string, loc *time.Location, windowStart, windowEnd time.Time, keep func(CalendarEvent) bool) ([]CalendarEvent, error) {
	calendar, err := ical.NewDecoder(bytes.NewReader(bytes.TrimPrefix(body, []byte(csvByteOrderMark)))).Decode()
	if err != nil {
		return nil, err
	}
	result := []CalendarEvent{}
	readable, unreadableRecurrences := 0, 0
	events := calendar.Events()
	normalizeCalendarDates(calendar, events, loc)
	overridden := map[string]bool{}
	for _, event := range events {
		recurrenceID := event.Props.Get(ical.PropRecurrenceID)
		uid, _ := event.Props.Text(ical.PropUID)
		if recurrenceID != nil {
			if original, recurrenceErr := recurrenceID.DateTime(loc); recurrenceErr == nil {
				overridden[uid+"\x00"+original.UTC().Format(time.RFC3339Nano)] = true
			}
		}
	}
	for _, event := range events {
		status, statusErr := event.Status()
		if statusErr == nil && status == ical.EventCancelled {
			readable++
			continue
		}
		start, err := event.DateTimeStart(loc)
		if err != nil {
			continue
		}
		startProperty := event.Props.Get(ical.PropDateTimeStart)
		allDay := startProperty != nil && startProperty.ValueType() == ical.ValueDate
		end, endErr := event.DateTimeEnd(loc)
		if endErr != nil {
			end = start
			if duration := event.Props.Get(ical.PropDuration); duration != nil {
				if parsed, durationErr := duration.Duration(); durationErr == nil {
					end = start.Add(parsed)
				}
			}
			if !end.After(start) {
				if allDay {
					end = start.AddDate(0, 0, 1)
				} else {
					end = start.Add(time.Hour)
				}
			}
		}
		title, _ := event.Props.Text(ical.PropSummary)
		location, _ := event.Props.Text(ical.PropLocation)
		description, _ := event.Props.Text(ical.PropDescription)
		uid, _ := event.Props.Text(ical.PropUID)
		duration := end.Sub(start)
		occurrences := []time.Time{start}
		if event.Props.Get(ical.PropRecurrenceRule) != nil {
			set, recurrenceErr := event.RecurrenceSet(loc)
			if recurrenceErr != nil {
				// One unreadable recurrence must not discard the rest of the feed.
				slog.Warn("calendar event skipped because its recurrence is invalid", "calendar", calendarName, "uid", uid, "error", recurrenceErr)
				unreadableRecurrences++
				continue
			}
			// An occurrence that began before the window can still be under way.
			occurrences = set.Between(windowStart.Add(-duration), windowEnd, true)
		} else if event.Props.Get(ical.PropRecurrenceDates) != nil {
			occurrences = listedOccurrences(event, start, loc)
		}
		readable++
		for _, occurrence := range occurrences {
			if event.Props.Get(ical.PropRecurrenceID) == nil && overridden[uid+"\x00"+occurrence.UTC().Format(time.RFC3339Nano)] {
				continue
			}
			occurrenceEnd := occurrence.Add(duration)
			if allDay {
				// Whole days, which are 23 or 25 hours long when clocks change.
				occurrenceEnd = occurrence.AddDate(0, 0, int(math.Round(duration.Hours()/24)))
			}
			if occurrenceEnd.Before(windowStart) || occurrence.After(windowEnd) {
				continue
			}
			hash := sha256.Sum256([]byte(uid + "\x00" + calendarName + "\x00" + occurrence.UTC().Format(time.RFC3339Nano)))
			parsed := CalendarEvent{
				ID:                 hex.EncodeToString(hash[:12]),
				Calendar:           sanitizeCalendarText(calendarName, 120),
				Title:              sanitizeCalendarText(title, 300),
				Start:              occurrence.UTC(),
				End:                occurrenceEnd.UTC(),
				AllDay:             allDay,
				Location:           sanitizeCalendarText(location, 300),
				DescriptionExcerpt: markupText(description, 500),
			}
			if keep != nil && !keep(parsed) {
				continue
			}
			result = append(result, parsed)
			if len(result) >= 2*calendarMaxParsedEvents {
				result = earliestCalendarEvents(result)
			}
		}
	}
	// A feed with events left, even outside the window, or with no events at
	// all, is a real answer. A feed whose every event failed only on its
	// recurrence rule is not, and must not replace the cached events.
	if readable == 0 && unreadableRecurrences > 0 {
		return nil, errCalendarRecurrences
	}
	return earliestCalendarEvents(result), nil
}

// normalizeCalendarDates rewrites the date properties of a feed into the forms
// the iCalendar library reads: one value for each exception or extra date, and
// IANA time zone names.
func normalizeCalendarDates(calendar *ical.Calendar, events []ical.Event, loc *time.Location) {
	zones := map[string]string{}
	for _, child := range calendar.Children {
		if child.Name != ical.CompTimezone {
			continue
		}
		id, location := child.Props.Get(ical.PropTimezoneID), child.Props.Get("X-LIC-LOCATION")
		if id != nil && location != nil {
			zones[id.Value] = location.Value
		}
	}
	for _, event := range events {
		for _, name := range []string{ical.PropExceptionDates, ical.PropRecurrenceDates} {
			split := []ical.Prop{}
			for _, property := range event.Props.Values(name) {
				for _, value := range strings.Split(property.Value, ",") {
					// A period is a start with an end or a duration.
					value, _, period := strings.Cut(strings.TrimSpace(value), "/")
					if value == "" {
						continue
					}
					single := ical.Prop{Name: property.Name, Params: ical.Params{}, Value: value}
					for key, values := range property.Params {
						if key != ical.ParamValue || !period {
							single.Params[key] = values
						}
					}
					split = append(split, single)
				}
			}
			if len(split) > 0 {
				event.Props[name] = split
			}
		}
		for _, name := range []string{ical.PropDateTimeStart, ical.PropDateTimeEnd, ical.PropRecurrenceID, ical.PropExceptionDates, ical.PropRecurrenceDates} {
			for _, property := range event.Props.Values(name) {
				id := property.Params.Get(ical.PropTimezoneID)
				if id == "" {
					continue
				}
				if zone := calendarTimeZone(id, zones[id]); zone != "" {
					property.Params.Set(ical.PropTimezoneID, zone)
				} else {
					slog.Warn("calendar time zone is unknown, using the source time zone", "timeZone", id)
					property.Params.Set(ical.PropTimezoneID, loc.String())
				}
			}
		}
	}
}

// calendarTimeZone resolves the time zone name of a feed to an IANA name, or
// "" when it is unknown. Feeds write an IANA name, a Windows name, or an IANA
// name with a vendor prefix such as "/mozilla.org/20050126_1/Europe/Paris".
func calendarTimeZone(id, location string) string {
	for _, name := range []string{id, location} {
		name = strings.Trim(strings.TrimSpace(name), `"`)
		if zone, ok := windowsTimeZones[strings.ToLower(name)]; ok {
			return zone
		}
		for name != "" {
			if _, err := time.LoadLocation(name); err == nil {
				return name
			}
			_, rest, found := strings.Cut(name, "/")
			if !found || !strings.Contains(rest, "/") {
				break
			}
			name = rest
		}
	}
	return ""
}

// listedOccurrences returns the dates of an event that repeats on listed dates
// and has no recurrence rule.
func listedOccurrences(event ical.Event, start time.Time, loc *time.Location) []time.Time {
	excluded := map[int64]bool{}
	for _, property := range event.Props.Values(ical.PropExceptionDates) {
		if date, err := property.DateTime(loc); err == nil {
			excluded[date.Unix()] = true
		}
	}
	occurrences := []time.Time{}
	add := func(date time.Time) {
		if !excluded[date.Unix()] {
			excluded[date.Unix()] = true
			occurrences = append(occurrences, date)
		}
	}
	add(start)
	for _, property := range event.Props.Values(ical.PropRecurrenceDates) {
		if date, err := property.DateTime(loc); err == nil {
			add(date)
		}
	}
	return occurrences
}

// earliestCalendarEvents sorts events by start and keeps the earliest ones up to
// the parse cap, so the cap drops the events furthest in the future instead of
// the events that come last in the file.
func earliestCalendarEvents(events []CalendarEvent) []CalendarEvent {
	sort.Slice(events, func(i, j int) bool {
		if events[i].Start.Equal(events[j].Start) {
			return events[i].ID < events[j].ID
		}
		return events[i].Start.Before(events[j].Start)
	})
	if len(events) > calendarMaxParsedEvents {
		events = events[:calendarMaxParsedEvents]
	}
	return events
}

var calendarTagPattern = regexp.MustCompile(`<[^>]{0,500}>`)

func sanitizeCalendarText(value string, maximum int) string {
	return boundedPlainText(calendarTagPattern.ReplaceAllString(value, " "), maximum)
}

// markupText converts HTML content, such as a feed description, to plain text.
// Character references are read after the tags are gone, so "&lt;b&gt;" stays
// readable text and never becomes a tag.
func markupText(value string, maximum int) string {
	return boundedPlainText(html.UnescapeString(calendarTagPattern.ReplaceAllString(value, " ")), maximum)
}

func boundedPlainText(value string, maximum int) string {
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, value)
	value = strings.Join(strings.Fields(value), " ")
	if utf8.RuneCountInString(value) <= maximum {
		return value
	}
	runes := []rune(value)
	return strings.TrimSpace(string(runes[:maximum]))
}

// calendarEventMatcher reports whether an event passes the configured calendar
// and keyword filters.
func calendarEventMatcher(config CalendarConfig) func(CalendarEvent) bool {
	keyword := strings.ToLower(config.FilterKeyword)
	calendars := map[string]bool{}
	for _, name := range config.FilterCalendars {
		calendars[strings.ToLower(name)] = true
	}
	return func(event CalendarEvent) bool {
		if len(calendars) > 0 && !calendars[strings.ToLower(event.Calendar)] {
			return false
		}
		return keyword == "" || strings.Contains(strings.ToLower(event.Title+" "+event.Location+" "+event.DescriptionExcerpt), keyword)
	}
}

func filterCalendarEvents(events []CalendarEvent, config CalendarConfig) []CalendarEvent {
	matches := calendarEventMatcher(config)
	filtered := make([]CalendarEvent, 0, len(events))
	for _, event := range events {
		if matches(event) {
			filtered = append(filtered, event)
		}
	}
	return filtered
}

func calendarPreviewWindow(now time.Time, config CalendarConfig, previewDate string) (time.Time, time.Time) {
	location, _ := time.LoadLocation(config.Timezone)
	windowAt := now.In(location)
	if target, ok := previewDateAt(previewDate, config.Timezone); ok {
		windowAt = target
	}
	return windowAt.AddDate(0, 0, -1), windowAt.AddDate(0, 0, calendarWindowDays)
}

func (s *Service) refreshCalendar(ctx context.Context, assetID uuid.UUID, config CalendarConfig, previewDates ...string) (CalendarPreparedData, DataSourceDiagnostics, error) {
	now := time.Now().UTC()
	previewDate := ""
	if len(previewDates) > 0 {
		previewDate = previewDates[0]
	}
	windowStart, windowEnd := calendarPreviewWindow(now, config, previewDate)
	loc, _ := time.LoadLocation(config.Timezone)
	all := []CalendarEvent{}
	failed := []string{}
	httpCategory := "success"
	parseStatus := "not_attempted"
	successfulFeeds := 0
	for _, feed := range config.Calendars {
		body, category, err := s.fetchCalendar(ctx, feed)
		if err != nil {
			httpCategory = category
			failed = append(failed, feed.Name)
			continue
		}
		events, err := parseCalendarMatching(body, feed.Name, loc, windowStart, windowEnd, calendarEventMatcher(config))
		if err != nil {
			parseStatus = "failed"
			failed = append(failed, feed.Name)
			continue
		}
		if parseStatus == "not_attempted" {
			parseStatus = "success"
		}
		successfulFeeds++
		all = append(all, events...)
	}
	if successfulFeeds == 0 {
		return CalendarPreparedData{}, DataSourceDiagnostics{DataSourceID: assetID, HTTPResultCategory: &httpCategory, ParseStatus: parseStatus}, errors.New("no calendar could be refreshed")
	}
	var feedsCachedAt map[string]time.Time
	if len(failed) > 0 {
		parseStatus = "partial"
		httpCategory = "partial_failure"
		var kept []CalendarEvent
		kept, feedsCachedAt = keepCalendarEvents(s.cachedCalendar(ctx, assetID), failed, windowStart, now.Add(-time.Duration(config.StalenessLimitHours)*time.Hour))
		all = append(all, kept...)
	}
	all = filterCalendarEvents(all, config)
	sort.Slice(all, func(i, j int) bool { return all[i].Start.Before(all[j].Start) })
	prepared := CalendarPreparedData{Events: all, FeedsCachedAt: feedsCachedAt, CachedAt: now, StaleAt: now.Add(time.Duration(config.StalenessLimitHours) * time.Hour)}
	diagnostics := DataSourceDiagnostics{DataSourceID: assetID, HTTPResultCategory: &httpCategory, ParseStatus: parseStatus, AvailableEventCount: len(all), CacheUpdatedAt: &prepared.CachedAt, CacheExpiresAt: &prepared.StaleAt}
	return prepared, diagnostics, nil
}

func (s *Service) cachedCalendar(ctx context.Context, assetID uuid.UUID) CalendarPreparedData {
	var cached CalendarPreparedData
	if assetID == uuid.Nil || s.db == nil {
		return cached
	}
	var payload []byte
	if err := s.db.QueryRow(ctx, `SELECT cached_payload FROM data_source_refresh_states WHERE data_source_id=$1`, assetID).Scan(&payload); err != nil ||
		json.Unmarshal(payload, &cached) != nil {
		return CalendarPreparedData{}
	}
	return cached
}

// keepCalendarEvents returns the last good events of the calendars that failed
// to refresh while the others succeeded, and when each was last read. It drops
// events that ended before the window and calendars last read before oldest.
func keepCalendarEvents(cached CalendarPreparedData, failed []string, windowStart, oldest time.Time) ([]CalendarEvent, map[string]time.Time) {
	kept, readAt := []CalendarEvent{}, map[string]time.Time{}
	for _, name := range failed {
		at, ok := cached.FeedsCachedAt[name]
		if !ok {
			at = cached.CachedAt
		}
		if at.Before(oldest) {
			continue
		}
		readAt[name] = at
		for _, event := range cached.Events {
			if event.Calendar == name && !event.End.Before(windowStart) {
				kept = append(kept, event)
			}
		}
	}
	return kept, readAt
}

func (s *Service) CalendarPreview(ctx context.Context, raw json.RawMessage, previewDates ...string) (CalendarPreview, error) {
	normalized, err := (calendarSourceProvider{s}).Normalize(ctx, raw)
	if err != nil {
		return CalendarPreview{}, err
	}
	config := normalized.(CalendarConfig)
	prepared, diagnostics, err := s.refreshCalendar(ctx, uuid.Nil, config, previewDates...)
	if err != nil {
		return CalendarPreview{}, err
	}
	return CalendarPreview{Configuration: CalendarPlayerConfig{DisplayMode: config.DisplayMode, MaxEvents: config.MaxEvents, Fields: config.Fields, Timezone: config.Timezone, EmptyState: config.EmptyState, Data: prepared}, Diagnostics: diagnostics}, nil
}

func (s *Service) DataSourceRefreshDiagnostics(ctx context.Context, id uuid.UUID) (DataSourceDiagnostics, error) {
	var diagnostics DataSourceDiagnostics
	diagnostics.DataSourceID = id
	err := s.db.QueryRow(ctx, `SELECT last_success_at,last_attempt_at,http_result_category,parse_status,available_event_count,available_item_count,using_cached_data,cache_updated_at,cache_expires_at,error_code FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&diagnostics.LastSuccessfulAt, &diagnostics.LastAttemptedAt, &diagnostics.HTTPResultCategory, &diagnostics.ParseStatus, &diagnostics.AvailableEventCount, &diagnostics.AvailableItemCount, &diagnostics.UsingCachedData, &diagnostics.CacheUpdatedAt, &diagnostics.CacheExpiresAt, &diagnostics.ErrorCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return DataSourceDiagnostics{}, ErrNotFound
	}
	return diagnostics, err
}

func (s *Service) PlayerDataSourceConfiguration(ctx context.Context, assetID uuid.UUID, provider string, raw json.RawMessage) (json.RawMessage, error) {
	if provider != "calendar" && provider != "rss" && provider != "atom" && provider != "feed" && provider != "json" && provider != "csv" {
		return raw, nil
	}
	if provider != "calendar" {
		var config StructuredSourceConfig
		if err := json.Unmarshal(raw, &config); err != nil {
			return nil, err
		}
		prepared := StructuredPreparedData{Records: []StructuredRecord{}}
		var payload json.RawMessage
		var expires *time.Time
		var usingCache bool
		var errorCode *string
		err := s.db.QueryRow(ctx, `SELECT cached_payload,cache_expires_at,using_cached_data,error_code FROM data_source_refresh_states WHERE data_source_id=$1`, assetID).Scan(&payload, &expires, &usingCache, &errorCode)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if err == nil && expires != nil && expires.After(time.Now()) {
			if err = json.Unmarshal(payload, &prepared); err != nil {
				return nil, err
			}
			prepared.UsingCachedData = usingCache
		} else if errorCode != nil {
			prepared.Unavailable = true
		}
		if config.DateSelection.Enabled {
			// A Player that predates maxItems keeps every record it is sent, so the v11
			// projection carries only the maximum item count, the records the
			// selection shows today first.
			prepared.Records = nearestDatedRecords(prepared.Records, config.DateSelection, time.Now(), config.MaxItems, config.MaxItems, 0, s.organizationFirstDayOfWeek(ctx))
		}
		player := StructuredPlayerConfig{Presentation: config.Presentation, Fields: config.Fields, EmptyState: config.EmptyState, DateSelection: config.DateSelection, Data: prepared}
		if config.DateSelection.Enabled {
			player.MaxItems = config.MaxItems
		}
		return json.Marshal(player)
	}
	var config CalendarConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, err
	}
	prepared := CalendarPreparedData{Events: []CalendarEvent{}}
	var payload json.RawMessage
	var expires *time.Time
	var usingCache bool
	var errorCode *string
	err := s.db.QueryRow(ctx, `SELECT cached_payload,cache_expires_at,using_cached_data,error_code FROM data_source_refresh_states WHERE data_source_id=$1`, assetID).Scan(&payload, &expires, &usingCache, &errorCode)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if err == nil && expires != nil && expires.After(time.Now()) {
		if unmarshalErr := json.Unmarshal(payload, &prepared); unmarshalErr != nil {
			return nil, unmarshalErr
		}
		// The cache was filtered when it was refreshed. A filter saved since then
		// must hold even while refreshes fail and the cache is still served.
		prepared.Events = filterCalendarEvents(prepared.Events, config)
		prepared.UsingCachedData = usingCache
	} else if errorCode != nil {
		prepared.Unavailable = true
	}
	player := CalendarPlayerConfig{DisplayMode: config.DisplayMode, MaxEvents: config.MaxEvents, Fields: config.Fields, Timezone: config.Timezone, EmptyState: config.EmptyState, Data: prepared}
	return json.Marshal(player)
}
