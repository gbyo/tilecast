package server

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

func TestBuiltinAlertDocumentsContainLiveNWSDetails(t *testing.T) {
	now := time.Date(2026, 7, 28, 12, 0, 0, 0, time.UTC)
	expires := now.Add(time.Hour)
	configurationJSON, payloadJSON := builtinAlertDocuments(nwsProperties{
		Event:           "Tornado Warning",
		Headline:        "Tornado observed near Columbus",
		Severity:        "Extreme",
		AreaDescription: "Franklin County",
		Instruction:     "Move to an interior room.",
		SenderName:      "NWS Wilmington OH",
	}, expires, now)
	var configuration map[string]any
	if err := json.Unmarshal([]byte(configurationJSON), &configuration); err != nil {
		t.Fatal(err)
	}
	message, _ := configuration["message"].(string)
	for _, want := range []string{"Tornado Warning", "Tornado observed", "Franklin County", "interior room"} {
		if !strings.Contains(message, want) {
			t.Fatalf("built-in message %q does not contain %q", message, want)
		}
	}
	if configuration["severity"] != "Extreme" ||
		configuration["contact"] != "NWS Wilmington OH" ||
		configuration["expiresAt"] != expires.Format(time.RFC3339) {
		t.Fatalf("unexpected built-in configuration: %#v", configuration)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload["datasets"].([]any)) != 1 {
		t.Fatalf("unexpected built-in payload: %#v", payload)
	}
}

func TestNormalizeCodes(t *testing.T) {
	got, err := normalizeCodes([]string{" oh ", "PA", "OH"}, 2, "area")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"OH", "PA"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("normalizeCodes() = %#v, want %#v", got, want)
	}
	if _, err = normalizeCodes([]string{"O!"}, 2, "area"); err == nil {
		t.Fatal("normalizeCodes accepted punctuation")
	}
}

func TestMatchesUsesClosedSeverityAndUrgencyOrdering(t *testing.T) {
	rule := Rule{
		EventNames:      []string{"Tornado Warning"},
		MinimumSeverity: "Severe",
		MinimumUrgency:  "Expected",
	}
	if !rule.matches("tornado warning", "Extreme", "Immediate") {
		t.Fatal("expected stronger, case-insensitive alert to match")
	}
	if rule.matches("Tornado Watch", "Extreme", "Immediate") {
		t.Fatal("unexpected event name match")
	}
	if rule.matches("Tornado Warning", "Moderate", "Immediate") {
		t.Fatal("unexpected lower-severity match")
	}
	if rule.matches("Tornado Warning", "Extreme", "Future") {
		t.Fatal("unexpected lower-urgency match")
	}
}

func TestAlertExpiryIsBoundedAndPrefersEnds(t *testing.T) {
	now := time.Date(2026, 7, 28, 12, 0, 0, 0, time.UTC)
	expires := now.Add(2 * time.Hour)
	ends := now.Add(90 * time.Minute)
	if got := alertExpiry(nwsProperties{Expires: &expires, Ends: &ends}, now, 360); !got.Equal(ends) {
		t.Fatalf("alertExpiry() = %s, want ends %s", got, ends)
	}
	tooLate := now.Add(12 * time.Hour)
	if got := alertExpiry(nwsProperties{Expires: &tooLate}, now, 360); !got.Equal(now.Add(6 * time.Hour)) {
		t.Fatalf("alertExpiry() = %s, want six-hour ceiling", got)
	}
}

func TestNWSAlertActiveUsesTheAuthoritativeEnd(t *testing.T) {
	now := time.Date(2026, 7, 28, 12, 0, 0, 0, time.UTC)
	expired := now.Add(-time.Minute)
	future := now.Add(time.Hour)
	if nwsAlertActive(nwsProperties{Expires: &expired}, now) {
		t.Fatal("expired alert was treated as active")
	}
	if !nwsAlertActive(nwsProperties{Expires: &future}, now) {
		t.Fatal("future alert was not treated as active")
	}
}

func TestBoundedPreservesUTF8(t *testing.T) {
	if got := bounded("warning 🌪️", 10); got != "warning " || !utf8.ValidString(got) {
		t.Fatalf("bounded() = %q, want valid UTF-8 at the byte limit", got)
	}
}

func TestSettingsValidation(t *testing.T) {
	connection := uuid.New()
	for name, tc := range map[string]struct {
		settings Settings
		valid    bool
	}{
		"off and empty":         {Settings{}, true},
		"on with an area":       {Settings{Enabled: true, Connection: connection, Areas: []string{"oh"}}, true},
		"on with a zone":        {Settings{Enabled: true, Connection: connection, Zones: []string{"OHC049"}}, true},
		"on with nothing":       {Settings{Enabled: true, Connection: connection}, false},
		"on without connection": {Settings{Enabled: true, Areas: []string{"OH"}}, false},
		"bad area":              {Settings{Areas: []string{"O!"}}, false},
		"short zone":            {Settings{Zones: []string{"OHC04"}}, false},
	} {
		if err := tc.settings.validate(); (err == nil) != tc.valid {
			t.Errorf("%s: validate() = %v, want valid=%v", name, err, tc.valid)
		}
	}
	if got := (Settings{PollIntervalSeconds: 30}).pollInterval(); got != 2*time.Minute {
		t.Fatalf("out-of-range poll interval = %s, want 2m", got)
	}
	if got := (Settings{PollIntervalSeconds: 300}).pollInterval(); got != 5*time.Minute {
		t.Fatalf("poll interval = %s, want 5m", got)
	}
}

func TestRuleValidation(t *testing.T) {
	playlist := uuid.New()
	for name, tc := range map[string]struct {
		rule  Rule
		valid bool
	}{
		"builtin takeover":      {Rule{ResponseMode: "takeover", PresentationMode: "builtin", MaximumDurationMinutes: 60}, true},
		"playlist takeover":     {Rule{ResponseMode: "takeover", PresentationMode: "playlist", PlaylistID: &playlist, MaximumDurationMinutes: 60}, true},
		"playlist without one":  {Rule{ResponseMode: "takeover", PresentationMode: "playlist", MaximumDurationMinutes: 60}, false},
		"ticker with playlist":  {Rule{ResponseMode: "ticker", PresentationMode: "playlist", PlaylistID: &playlist, MaximumDurationMinutes: 60}, false},
		"ticker":                {Rule{ResponseMode: "ticker", PresentationMode: "builtin", MaximumDurationMinutes: 60}, true},
		"longer than the limit": {Rule{ResponseMode: "takeover", PresentationMode: "builtin", MaximumDurationMinutes: 25 * 60}, false},
	} {
		if err := tc.rule.validate(24 * time.Hour); (err == nil) != tc.valid {
			t.Errorf("%s: validate() = %v, want valid=%v", name, err, tc.valid)
		}
	}
}

func TestDisplayedAlertComparesThePublishersEndOnly(t *testing.T) {
	now := time.Date(2026, 7, 28, 12, 0, 0, 0, time.UTC)
	end := now.Add(time.Hour)
	alert := nwsProperties{Event: "Tornado Warning", Headline: "Take shelter", Severity: "Extreme", Ends: &end}
	shown := displayedAlert{event: alert.Event, headline: alert.Headline, severity: alert.Severity, expiresAt: &end}
	if shown.differsFrom(alert, end) {
		t.Fatal("an unchanged alert differs")
	}
	later := end.Add(30 * time.Minute)
	extended := alert
	extended.Ends = &later
	if !shown.differsFrom(extended, later) {
		t.Fatal("an extended alert does not differ")
	}
	open := alert
	open.Ends = nil
	ceiling := now.Add(6 * time.Hour)
	shown.expiresAt = &ceiling
	if shown.differsFrom(open, now.Add(7*time.Hour)) {
		t.Fatal("a moving rule ceiling differs")
	}
}
