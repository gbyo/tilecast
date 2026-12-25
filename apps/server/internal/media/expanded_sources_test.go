package media

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

func TestManualSourceNormalizesTypedRows(t *testing.T) {
	raw, _ := json.Marshal(ManualSourceConfig{
		Columns: []ManualColumn{
			{Key: "title", Label: "Title", Type: "text"},
			{Key: "price", Label: "Price", Type: "currency", Currency: "usd"},
			{Key: "active", Label: "Active", Type: "boolean"},
		},
		Rows: []ManualRow{{ID: "d43f00ab-b7d9-4c39-a67b-24f7649c558d", Values: map[string]string{
			"title": "  Soup  ", "price": "5.50", "active": "TRUE",
		}}},
	})
	normalized, err := (manualSourceProvider{}).Normalize(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	config := normalized.(ManualSourceConfig)
	if config.Columns[1].Currency != "USD" || config.Rows[0].Values["price"] != "5.5" || config.Rows[0].Values["active"] != "true" {
		t.Fatalf("unexpected normalized manual data: %#v", config)
	}
}

func TestManualPreviewSelectsRowsForThePreviewDate(t *testing.T) {
	raw, _ := json.Marshal(ManualSourceConfig{
		Columns: []ManualColumn{
			{Key: "title", Label: "Title", Type: "text"},
			{Key: "date", Label: "Date", Type: "date"},
		},
		Rows: []ManualRow{
			{ID: "d43f00ab-b7d9-4c39-a67b-24f7649c558d", Values: map[string]string{"title": "Earlier", "date": "2026-09-23"}},
			{ID: "e53f00ab-b7d9-4c39-a67b-24f7649c558e", Values: map[string]string{"title": "Selected", "date": "2026-09-24"}},
		},
		DateField:     "date",
		DateSelection: DateSelection{Enabled: true, DateFormat: "iso_date", Timezone: "UTC", Mode: "today", NoMatchBehavior: "empty"},
	})
	normalized, err := (manualSourceProvider{}).Normalize(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	data := manualPreviewData(normalized.(ManualSourceConfig), "2026-09-24", time.Monday)
	if len(data.Records) != 1 || data.Records[0].Values["title"] != "Selected" {
		t.Fatalf("manual preview records = %+v", data.Records)
	}
}

func TestManualSourceAllowsLegacyCurrencyWithoutMetadata(t *testing.T) {
	raw, _ := json.Marshal(ManualSourceConfig{
		Columns: []ManualColumn{{Key: "price", Label: "Price", Type: "currency"}},
		Rows:    []ManualRow{{ID: "d43f00ab-b7d9-4c39-a67b-24f7649c558d", Values: map[string]string{"price": "5.5"}}},
	})
	normalized, err := (manualSourceProvider{}).Normalize(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	if normalized.(ManualSourceConfig).Columns[0].Currency != "" {
		t.Fatal("legacy currency metadata should remain empty")
	}
}

func TestManualCurrencyMetadataIsRequiredForNewFieldsAndPreservesLegacyFields(t *testing.T) {
	if err := validateManualCurrencyMetadata([]ManualColumn{{Key: "price", Label: "Price", Type: "currency"}}, nil); err == nil {
		t.Fatal("new currency columns must declare their ISO 4217 code")
	}
	legacy := []ManualColumn{{Key: "price", Label: "Price", Type: "currency"}}
	if err := validateManualCurrencyMetadata(legacy, legacy); err != nil {
		t.Fatalf("legacy metadata-less currency field should remain editable: %v", err)
	}
	saved := []ManualColumn{{Key: "price", Label: "Price", Type: "currency", Currency: "EUR"}}
	if err := validateManualCurrencyMetadata(saved, saved); err != nil {
		t.Fatalf("saved currency code should be preserved: %v", err)
	}
	if err := validateManualCurrencyMetadata(legacy, saved); err == nil {
		t.Fatal("clearing a saved explicit code must be rejected")
	}
}

func TestManualSourceRequiresRecognizedISOCurrencyWhenProvided(t *testing.T) {
	for _, code := range []string{"ABC", "XXX"} {
		t.Run(code, func(t *testing.T) {
			raw, _ := json.Marshal(ManualSourceConfig{
				Columns: []ManualColumn{{Key: "price", Label: "Price", Type: "currency", Currency: code}},
				Rows:    []ManualRow{{ID: "d43f00ab-b7d9-4c39-a67b-24f7649c558d", Values: map[string]string{"price": "5.5"}}},
			})
			if _, err := (manualSourceProvider{}).Normalize(context.Background(), raw); err == nil {
				t.Fatalf("currency code %q was accepted", code)
			}
		})
	}
}

func TestManualSourceRejectsUnknownRowFields(t *testing.T) {
	raw, _ := json.Marshal(ManualSourceConfig{
		Columns: []ManualColumn{{Key: "title", Label: "Title", Type: "text"}},
		Rows:    []ManualRow{{ID: "d43f00ab-b7d9-4c39-a67b-24f7649c558d", Values: map[string]string{"missing": "value"}}},
	})
	if _, err := (manualSourceProvider{}).Normalize(context.Background(), raw); err == nil {
		t.Fatal("expected an unknown manual field to be rejected")
	}
}

func TestNormalizeWeatherForecastProducesCurrentAndDailyRecords(t *testing.T) {
	var forecast metForecast
	for index, at := range []string{"2026-07-16T12:00:00Z", "2026-07-17T12:00:00Z"} {
		var point struct {
			Time time.Time `json:"time"`
			Data struct {
				Instant struct {
					Details map[string]float64 `json:"details"`
				} `json:"instant"`
				Next1 struct {
					Summary struct {
						SymbolCode string `json:"symbol_code"`
					} `json:"summary"`
					Details map[string]float64 `json:"details"`
				} `json:"next_1_hours"`
				Next6 struct {
					Summary struct {
						SymbolCode string `json:"symbol_code"`
					} `json:"summary"`
					Details map[string]float64 `json:"details"`
				} `json:"next_6_hours"`
			} `json:"data"`
		}
		point.Time, _ = time.Parse(time.RFC3339, at)
		point.Data.Instant.Details = map[string]float64{"air_temperature": 20 + float64(index), "relative_humidity": 55, "wind_speed": 3}
		point.Data.Next1.Details = map[string]float64{"precipitation_amount": 1}
		point.Data.Next1.Summary.SymbolCode = "partlycloudy_day"
		point.Data.Next6.Summary.SymbolCode = "partlycloudy_day"
		forecast.Properties.Timeseries = append(forecast.Properties.Timeseries, point)
	}
	data, err := normalizeWeatherForecast(forecast, WeatherSourceConfig{LocationLabel: "Town Hall", Timezone: "UTC", Units: "metric", ForecastDays: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(data.Records) != 3 || data.Records[0].Values["condition"] != "Partly Cloudy" || data.Records[1].Values["high"] != "20" || data.Records[0].Values["humidity"] != "0.55" {
		t.Fatalf("unexpected weather records: %#v", data.Records)
	}
	if len(data.Series) != 1 || data.Series[0].ID != "hourly" || len(data.Series[0].Points) != 2 {
		t.Fatalf("unexpected hourly series: %#v", data.Series)
	}
	first := data.Series[0].Points[0]
	if first.Values["temperature"] != "20" || first.Values["precipitation"] != "1" || first.Values["daylight"] != "true" {
		t.Fatalf("unexpected first hour: %#v", first)
	}

	// 2026-07-16 in Chicago: sunrise 5:31 AM and sunset 8:23 PM, to the minute.
	forecast.Properties.Timeseries[0].Data.Next1.Details["probability_of_precipitation"] = 56.1
	data, err = normalizeWeatherForecast(forecast, WeatherSourceConfig{Latitude: 41.88, Longitude: -87.63, Timezone: "America/Chicago", Units: "metric", ForecastDays: 2})
	if err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]string{"sunrise": "2026-07-16T10:31:00Z", "sunset": "2026-07-17T01:23:00Z"} {
		got, parseErr := time.Parse(time.RFC3339, data.Records[0].Values[key])
		expected, _ := time.Parse(time.RFC3339, want)
		if parseErr != nil || got.Sub(expected).Abs() > 3*time.Minute {
			t.Errorf("%s=%q, want about %s", key, data.Records[0].Values[key], want)
		}
	}
	if data.Records[1].Values["precipitationChance"] != "0.561" {
		t.Errorf("chance=%q", data.Records[1].Values["precipitationChance"])
	}
	if _, ok := data.Records[2].Values["precipitationChance"]; ok {
		t.Error("a day without a probability must not claim one")
	}

	// An hour with only a six-hour summary is not an hourly point, and a night
	// symbol is not daylight.
	forecast.Properties.Timeseries[0].Data.Next1.Summary.SymbolCode = "clearsky_night"
	forecast.Properties.Timeseries[1].Data.Next1.Summary.SymbolCode = ""
	data, err = normalizeWeatherForecast(forecast, WeatherSourceConfig{Timezone: "UTC", Units: "imperial", ForecastDays: 2})
	if err != nil {
		t.Fatal(err)
	}
	points := data.Series[0].Points
	if len(points) != 1 || points[0].Values["daylight"] != "false" || points[0].Values["temperature"] != "68" {
		t.Fatalf("unexpected hourly points: %#v", points)
	}
}

func TestSunTimesAreEmptyInPolarNight(t *testing.T) {
	december := time.Date(2026, time.December, 21, 12, 0, 0, 0, time.UTC)
	if rise, set := sunTimes(WeatherSourceConfig{Latitude: 78.22, Longitude: 15.65}, december); rise != "" || set != "" {
		t.Fatalf("sunrise=%q sunset=%q", rise, set)
	}
}

func TestWeatherConditionLabel(t *testing.T) {
	for code, want := range map[string]string{
		"":                                   "",
		"clearsky_day":                       "Clear Sky",
		"fair_polartwilight":                 "Fair",
		"cloudy":                             "Cloudy",
		"fog":                                "Fog",
		"heavyrain":                          "Heavy Rain",
		"lightrainshowers_night":             "Light Rain Showers",
		"lightsleet":                         "Light Sleet",
		"lightsnowandthunder":                "Light Snow and Thunder",
		"lightssnowshowersandthunder_day":    "Light Snow Showers and Thunder",
		"heavyrainshowersandthunder_day":     "Heavy Rain Showers and Thunder",
		"lightssleetshowersandthunder_night": "Light Sleet Showers and Thunder",
	} {
		if got := weatherConditionLabel(code); got != want {
			t.Errorf("weatherConditionLabel(%q) = %q, want %q", code, got, want)
		}
	}
}

func TestWeatherPreviewSelectsForecastForThePreviewDate(t *testing.T) {
	data := TypedRecordData{Records: []TypedRecord{
		{ID: "current", Values: map[string]string{"kind": "current", "date": "2026-07-16"}},
		{ID: "day-2026-07-16", Values: map[string]string{"kind": "forecast", "date": "2026-07-16"}},
		{ID: "day-2026-07-17", Values: map[string]string{"kind": "forecast", "date": "2026-07-17"}},
	}}
	preview := weatherPreviewForDate(data, "2026-07-17", "UTC")
	if len(preview.Records) != 1 || preview.Records[0].ID != "day-2026-07-17" {
		t.Fatalf("weather preview records = %+v", preview.Records)
	}
}

func TestParseHTTPExpiryPrefersCacheControl(t *testing.T) {
	date := time.Date(2026, time.July, 16, 12, 0, 0, 0, time.UTC)
	header := http.Header{
		"Date":          []string{date.Format(http.TimeFormat)},
		"Cache-Control": []string{"public, max-age=900"},
		"Expires":       []string{date.Add(time.Hour).Format(http.TimeFormat)},
	}
	expires := parseHTTPExpiry(header)
	if expires == nil || !expires.Equal(date.Add(15*time.Minute)) {
		t.Fatalf("expiry=%v", expires)
	}
}

func TestNextDataSourceRefreshHonorsUpstreamExpiry(t *testing.T) {
	upstream := time.Now().Add(2 * time.Hour)
	next := nextDataSourceRefresh(300, &upstream)
	if !next.Equal(upstream) {
		t.Fatalf("next=%v want=%v", next, upstream)
	}
}

func TestStructuredRecordValuesAddPictureOnlyWhenStored(t *testing.T) {
	mapped := map[string]string{}
	for _, key := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
		mapped[key] = key
	}
	values := structuredRecordValues(StructuredRecord{ID: "1", Title: "Row", Values: mapped})
	if _, ok := values["picture"]; ok || len(values) != 16 {
		t.Fatalf("a record without a stored picture has %d values, picture present %v", len(values), ok)
	}
	values = structuredRecordValues(StructuredRecord{ID: "1", ImageAssetID: "asset", Values: mapped})
	if values["picture"] != "asset" {
		t.Fatalf("stored picture = %q", values["picture"])
	}
}

func TestWeatherKeepsAnUnsetZoneApartFromAChosenUTC(t *testing.T) {
	normalize := func(zone string) string {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"locationLabel": "Oslo", "latitude": 59.91, "longitude": 10.75, "timezone": zone, "contact": "ops@example.com"})
		normalized, err := (weatherSourceProvider{}).Normalize(t.Context(), raw)
		if err != nil {
			t.Fatal(err)
		}
		return normalized.(WeatherSourceConfig).Timezone
	}
	for zone, want := range map[string]string{"": "", "UTC": "Etc/UTC", "utc": "Etc/UTC", "Europe/Oslo": "Europe/Oslo"} {
		if got := normalize(zone); got != want {
			t.Errorf("zone %q saved as %q, want %q", zone, got, want)
		}
	}
}
