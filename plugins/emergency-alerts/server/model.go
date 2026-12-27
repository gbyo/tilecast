package server

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Settings is the organization settings document: what the monitor
// watches and how often.
type Settings struct {
	Enabled             bool      `json:"enabled"`
	Connection          uuid.UUID `json:"connection"`
	Areas               []string  `json:"areas"`
	Zones               []string  `json:"zones"`
	PollIntervalSeconds int       `json:"pollIntervalSeconds"`
}

// pollInterval is the delay to the next poll. A document that predates a
// value, or a value out of range, falls back to two minutes.
func (s Settings) pollInterval() time.Duration {
	if s.PollIntervalSeconds < 60 || s.PollIntervalSeconds > 3600 {
		return 2 * time.Minute
	}
	return time.Duration(s.PollIntervalSeconds) * time.Second
}

// validate applies the rules a field schema cannot state: the code
// alphabets, and that monitoring has something to watch and a way to reach
// the NWS.
func (s Settings) validate() error {
	if _, err := normalizeCodes(s.Areas, 2, "area"); err != nil {
		return plugin.Invalidf("%v", err)
	}
	if _, err := normalizeCodes(s.Zones, 6, "zone"); err != nil {
		return plugin.Invalidf("%v", err)
	}
	if s.Enabled && len(s.Areas)+len(s.Zones) == 0 {
		return plugin.Invalidf("select at least one state, territory, county, or forecast zone")
	}
	if s.Enabled && s.Connection == uuid.Nil {
		return plugin.Invalidf("choose the National Weather Service connection")
	}
	return nil
}

// Rule is the configuration of one alert rule instance.
//
// A rule answers a matching alert in one of two ways. `takeover` replaces
// what is playing with fullscreen alert content and restores playback when
// the alert clears. `ticker` leaves playback running and shows the alert as
// a bar in the bottom strip.
type Rule struct {
	EventNames             []string   `json:"eventNames"`
	MinimumSeverity        string     `json:"minimumSeverity"`
	MinimumUrgency         string     `json:"minimumUrgency"`
	ResponseMode           string     `json:"responseMode"`
	PresentationMode       string     `json:"presentationMode"`
	PlaylistID             *uuid.UUID `json:"playlistId,omitempty"`
	MaximumDurationMinutes int        `json:"maximumDurationMinutes"`
	TickerDisplayMode      string     `json:"tickerDisplayMode"`
	TickerHeightPX         int        `json:"tickerHeightPx"`
	TickerSpeed            string     `json:"tickerSpeed"`
}

// ticker reports whether the rule answers with a bar.
func (r Rule) ticker() bool { return r.ResponseMode == "ticker" }

// builtin reports whether a takeover rule shows the built-in presentation.
func (r Rule) builtin() bool { return !r.ticker() && r.PresentationMode != "playlist" }

// validate applies the rules a field schema cannot state. maximum is the
// longest Takeover this installation allows.
func (r Rule) validate(maximum time.Duration) error {
	// Ticker rules ignore dormant takeover settings. Keeping those values
	// lets an operator switch response modes without losing their playlist.
	if !r.ticker() && r.PresentationMode == "playlist" && (r.PlaylistID == nil || *r.PlaylistID == uuid.Nil) {
		return plugin.Invalidf("select a ready, non-empty playlist")
	}
	if limit := int(maximum / time.Minute); r.MaximumDurationMinutes > limit {
		return plugin.Invalidf("maximum duration must be between 5 and %d minutes", limit)
	}
	return nil
}

// matches reports whether an alert meets the rule's thresholds and events.
func (r Rule) matches(event, severity, urgency string) bool {
	if severityRank[severity] < severityRank[r.MinimumSeverity] || urgencyRank[urgency] < urgencyRank[r.MinimumUrgency] {
		return false
	}
	if len(r.EventNames) == 0 {
		return true
	}
	for _, name := range r.EventNames {
		if strings.EqualFold(strings.TrimSpace(name), strings.TrimSpace(event)) {
			return true
		}
	}
	return false
}

var severityRank = map[string]int{"Minor": 1, "Moderate": 2, "Severe": 3, "Extreme": 4}
var urgencyRank = map[string]int{"Unknown": 0, "Future": 1, "Expected": 2, "Immediate": 3}

// normalizeCodes upper-cases, deduplicates, and sorts NWS codes of one
// length.
func normalizeCodes(values []string, length int, label string) ([]string, error) {
	seen := map[string]bool{}
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.ToUpper(strings.TrimSpace(value))
		if value == "" {
			continue
		}
		if len(value) != length {
			return nil, fmt.Errorf("%s code %q must be %d characters", label, value, length)
		}
		for _, char := range value {
			if (char < 'A' || char > 'Z') && (char < '0' || char > '9') {
				return nil, fmt.Errorf("%s code %q is invalid", label, value)
			}
		}
		if !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	sort.Strings(result)
	return result, nil
}

// Zone is one county or forecast zone of the NWS catalog.
type Zone struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	State string `json:"state"`
	Type  string `json:"type"`
}

type nwsCollection struct {
	Features []struct {
		ID         string        `json:"id"`
		Properties nwsProperties `json:"properties"`
	} `json:"features"`
}

type nwsProperties struct {
	ID              string     `json:"id"`
	Event           string     `json:"event"`
	Headline        string     `json:"headline"`
	Description     string     `json:"description"`
	Instruction     string     `json:"instruction"`
	Severity        string     `json:"severity"`
	Urgency         string     `json:"urgency"`
	Certainty       string     `json:"certainty"`
	AreaDescription string     `json:"areaDesc"`
	SenderName      string     `json:"senderName"`
	Effective       *time.Time `json:"effective"`
	Expires         *time.Time `json:"expires"`
	Ends            *time.Time `json:"ends"`
	Status          string     `json:"status"`
	MessageType     string     `json:"messageType"`
	References      []struct {
		ID         string `json:"@id"`
		Identifier string `json:"identifier"`
	} `json:"references"`
}

// replaces lists the identifiers of the alerts this one updates.
func (a nwsProperties) replaces() []string {
	if !strings.EqualFold(a.MessageType, "Update") {
		return nil
	}
	ids := []string{}
	for _, reference := range a.References {
		for _, id := range []string{reference.Identifier, reference.ID} {
			if id = bounded(id, 2048); id != "" {
				ids = append(ids, id)
			}
		}
	}
	return ids
}

// bounded trims the alert text an activation stores to its column limits.
func (a nwsProperties) bounded() nwsProperties {
	a.Event = bounded(a.Event, 200)
	a.Headline = bounded(a.Headline, 1000)
	a.Description = bounded(a.Description, 8000)
	a.Instruction = bounded(a.Instruction, 4000)
	a.Severity = bounded(a.Severity, 32)
	a.Urgency = bounded(a.Urgency, 32)
	a.Certainty = bounded(a.Certainty, 32)
	a.AreaDescription = bounded(a.AreaDescription, 2000)
	a.SenderName = bounded(a.SenderName, 500)
	return a
}

// nwsAlertActive reports whether an alert is in force. The feed also lists
// alerts that were cancelled or replaced by another one. Those keep their
// original end and carry the urgency "Past".
func nwsAlertActive(alert nwsProperties, now time.Time) bool {
	if alert.Urgency == "Past" {
		return false
	}
	end := alertEnd(alert)
	return end == nil || end.After(now)
}

// alertEnd is the end the publisher stated, if any. `ends` is the
// authoritative one when both are present.
func alertEnd(alert nwsProperties) *time.Time {
	if alert.Ends != nil {
		return alert.Ends
	}
	return alert.Expires
}

// alertExpiry is when an activation ends on its own: the publisher's end,
// bounded by the rule's maximum duration.
func alertExpiry(alert nwsProperties, now time.Time, maxMinutes int) time.Time {
	maximum := now.Add(time.Duration(maxMinutes) * time.Minute)
	candidate := alertEnd(alert)
	if candidate == nil || !candidate.After(now) || candidate.After(maximum) {
		return maximum
	}
	return *candidate
}

// earliest is at, bounded by limit.
func earliest(at *time.Time, limit time.Time) time.Time {
	if at == nil || at.After(limit) {
		return limit
	}
	return *at
}

func bounded(value string, limit int) string {
	value = strings.TrimSpace(value)
	if len(value) <= limit {
		return value
	}
	for limit > 0 && !utf8.ValidString(value[:limit]) {
		limit--
	}
	return value[:limit]
}

// displayedAlert is what an activation puts on screen now. A ticker carries
// it in Player state, so it is compared with the polled alert to decide
// whether the screens need new state.
type displayedAlert struct {
	event           string
	headline        string
	areaDescription string
	instruction     string
	severity        string
	expiresAt       *time.Time
}

// differsFrom reports whether the polled alert would put anything new on
// screen.
//
// The expiry counts, because an offline Player uses it to take the bar
// down: a warning the office extends has to reach the screen. It is compared
// only when the stored expiry is the publisher's own end. When the rule
// ceiling supplied it, the value is `now + maximum duration` again on every
// poll, and comparing it would send new state each poll for a bar that
// reads the same.
func (d displayedAlert) differsFrom(alert nwsProperties, expires time.Time) bool {
	if d.event != alert.Event || d.headline != alert.Headline ||
		d.areaDescription != alert.AreaDescription || d.instruction != alert.Instruction ||
		d.severity != alert.Severity {
		return true
	}
	end := alertEnd(alert)
	if end == nil || !expires.Equal(*end) {
		return false
	}
	return d.expiresAt == nil || !d.expiresAt.Equal(expires)
}

// builtinAlertDocuments returns the configuration and the cached payload of
// the built-in presentation's Data Source for one alert.
func builtinAlertDocuments(alert nwsProperties, expires, updatedAt time.Time) (string, string) {
	messageParts := []string{}
	for _, value := range []string{alert.Event, alert.Headline, alert.AreaDescription, alert.Instruction} {
		value = strings.TrimSpace(value)
		if value != "" {
			messageParts = append(messageParts, value)
		}
	}
	message := strings.Join(messageParts, " — ")
	if message == "" {
		message = "Waiting for an active NWS alert"
	}
	expiresAt := ""
	if !expires.IsZero() {
		expiresAt = expires.UTC().Format(time.RFC3339)
	}
	configuration := map[string]any{
		"message": message, "severity": alert.Severity, "instructions": alert.Instruction,
		"contact": alert.SenderName, "expiresAt": expiresAt,
	}
	configJSON, _ := json.Marshal(configuration)
	fields := []map[string]string{
		{"key": "message", "label": "Message", "type": "text"},
		{"key": "severity", "label": "Severity", "type": "text"},
		{"key": "instructions", "label": "Instructions", "type": "text"},
		{"key": "contact", "label": "Contact", "type": "text"},
		{"key": "expiresAt", "label": "Expiration time", "type": "datetime"},
		{"key": "updatedAt", "label": "Updated time", "type": "datetime"},
	}
	values := map[string]string{
		"message": message, "severity": alert.Severity, "instructions": alert.Instruction,
		"contact": alert.SenderName, "expiresAt": expiresAt,
		"updatedAt": updatedAt.UTC().Format(time.RFC3339),
	}
	payload := map[string]any{"datasets": []any{map[string]any{
		"id": "object", "kind": "object", "fields": fields, "values": values,
		"cachedAt": updatedAt.UTC(), "staleAt": expires.UTC(),
	}}}
	payloadJSON, _ := json.Marshal(payload)
	return string(configJSON), string(payloadJSON)
}

// TickerState is the Player state of a ticker rule with a live alert, and
// the configuration of its Plugin API 1 entry. The two are the same.
type TickerState struct {
	Name        string    `json:"name"`
	Message     string    `json:"message"`
	Severity    string    `json:"severity"`
	Event       string    `json:"event"`
	DisplayMode string    `json:"displayMode"`
	HeightPX    int       `json:"heightPx"`
	Speed       string    `json:"speed"`
	Priority    int       `json:"priority"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

// tickerMessage is the bar's text for one alert.
func tickerMessage(event, headline, area, instruction string) string {
	parts := []string{}
	for _, value := range []string{event, headline, area, instruction} {
		if value = strings.TrimSpace(value); value != "" {
			parts = append(parts, value)
		}
	}
	if len(parts) == 0 {
		return "Active NWS weather alert"
	}
	return bounded(strings.Join(parts, " — "), 1000)
}
