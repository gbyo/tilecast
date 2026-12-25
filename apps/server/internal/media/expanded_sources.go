package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/mail"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"

	"github.com/google/uuid"
	"github.com/nathan-osman/go-sunrise"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	currencydata "golang.org/x/text/currency"
)

var typedFieldTypes = map[string]bool{
	"text": true, "number": true, "integer": true, "percent": true,
	"currency": true, "boolean": true, "date": true, "datetime": true, "url": true,
}

type manualSourceProvider struct{}

func (manualSourceProvider) Normalize(_ context.Context, raw json.RawMessage) (any, error) {
	var c ManualSourceConfig
	if err := decodeConfig(raw, &c); err != nil {
		return nil, err
	}
	if len(c.Columns) < 1 || len(c.Columns) > 12 {
		return nil, errors.New("manual data must define between 1 and 12 columns")
	}
	if len(c.Rows) > 200 {
		return nil, errors.New("manual data is limited to 200 rows")
	}
	columns := map[string]ManualColumn{}
	for index := range c.Columns {
		column := &c.Columns[index]
		column.Key = sanitizeFieldKey(column.Key)
		column.Label = sanitizeCalendarText(column.Label, 80)
		column.Type = strings.ToLower(strings.TrimSpace(column.Type))
		column.Currency = strings.ToUpper(strings.TrimSpace(column.Currency))
		if column.Key == "" || column.Label == "" || !typedFieldTypes[column.Type] {
			return nil, errors.New("manual data column is invalid")
		}
		if _, exists := columns[column.Key]; exists {
			return nil, errors.New("manual data column keys must be unique")
		}
		if column.Type == "currency" {
			currency, err := currencydata.ParseISO(column.Currency)
			if column.Currency != "" && (err != nil || currency == currencydata.XXX) {
				return nil, errors.New("currency columns require a recognized ISO 4217 currency code")
			}
		}
		columns[column.Key] = *column
	}
	seenRows := map[string]bool{}
	for index := range c.Rows {
		row := &c.Rows[index]
		row.ID = strings.TrimSpace(row.ID)
		if row.ID == "" {
			row.ID = uuid.NewString()
		}
		if _, err := uuid.Parse(row.ID); err != nil || seenRows[row.ID] {
			return nil, errors.New("manual data row IDs must be unique UUIDs")
		}
		seenRows[row.ID] = true
		normalized := map[string]string{}
		for key, value := range row.Values {
			column, ok := columns[key]
			if !ok {
				return nil, fmt.Errorf("manual data row references unknown column %q", key)
			}
			clean, err := normalizeTypedValue(value, column)
			if err != nil {
				return nil, fmt.Errorf("manual data row %d column %s: %w", index+1, column.Label, err)
			}
			normalized[key] = clean
		}
		row.Values = normalized
	}
	if c.DateSelection.Enabled {
		dateColumn := false
		for _, column := range c.Columns {
			if column.Key == c.DateField && (column.Type == "date" || column.Type == "datetime") {
				dateColumn = true
				break
			}
		}
		if !dateColumn {
			return nil, errors.New("date-aware manual data requires a date or datetime column")
		}
		if err := normalizeDateSelection(&c.DateSelection); err != nil {
			return nil, err
		}
	}
	return c, nil
}

func sanitizeFieldKey(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 80 {
		value = value[:80]
	}
	var result strings.Builder
	for index, r := range value {
		if (r >= 'a' && r <= 'z') || (index > 0 && r >= 'A' && r <= 'Z') || (index > 0 && r >= '0' && r <= '9') || (index > 0 && r == '_') {
			result.WriteRune(r)
		}
	}
	return result.String()
}

func normalizeTypedValue(value string, column ManualColumn) (string, error) {
	value = sanitizeCalendarText(value, 500)
	if value == "" {
		return "", nil
	}
	switch column.Type {
	case "number", "percent", "currency":
		number, err := strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
			return "", errors.New("value must be a finite number")
		}
		return strconv.FormatFloat(number, 'f', -1, 64), nil
	case "integer":
		number, err := strconv.ParseInt(value, 10, 64)
		if err != nil {
			return "", errors.New("value must be an integer")
		}
		return strconv.FormatInt(number, 10), nil
	case "boolean":
		parsed, err := strconv.ParseBool(strings.ToLower(value))
		if err != nil {
			return "", errors.New("value must be true or false")
		}
		return strconv.FormatBool(parsed), nil
	case "date":
		if _, err := time.Parse("2006-01-02", value); err != nil {
			return "", errors.New("value must use YYYY-MM-DD")
		}
	case "datetime":
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			local, localErr := time.Parse("2006-01-02T15:04", value)
			if localErr != nil {
				return "", errors.New("value must use RFC 3339 or YYYY-MM-DDTHH:MM")
			}
			parsed = local.UTC()
		}
		return parsed.UTC().Format(time.RFC3339), nil
	case "url":
		parsed, err := url.Parse(value)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			return "", errors.New("value must be a credential-free HTTPS URL")
		}
	}
	return value, nil
}

func normalizeDateSelection(selection *DateSelection) error {
	if selection.DateFormat == "" {
		selection.DateFormat = "auto"
	}
	if selection.Timezone == "" {
		selection.Timezone = "UTC"
	}
	if _, err := time.LoadLocation(selection.Timezone); err != nil {
		return errors.New("date selection timezone is invalid")
	}
	if selection.Mode == "" {
		selection.Mode = "today"
	}
	if selection.NoMatchBehavior == "" {
		selection.NoMatchBehavior = "empty"
	}
	validModes := map[string]bool{"today": true, "tomorrow": true, "next_available": true, "current_week": true, "custom_range": true}
	validNoMatch := map[string]bool{"fallback_text": true, "next_available": true, "empty": true, "hide": true, "last_known_good": true}
	if !validModes[selection.Mode] || !validNoMatch[selection.NoMatchBehavior] {
		return errors.New("date selection policy is invalid")
	}
	selection.FallbackText = sanitizeCalendarText(selection.FallbackText, 240)
	if selection.NoMatchBehavior == "fallback_text" && selection.FallbackText == "" {
		return errors.New("date selection fallback text is required")
	}
	if selection.Mode == "custom_range" && (!validISODate(selection.CustomStartDate) || !validISODate(selection.CustomEndDate) || selection.CustomEndDate < selection.CustomStartDate) {
		return errors.New("date selection custom range is invalid")
	}
	return nil
}

// weatherTimezone is the zone a Weather source keeps. An empty zone stays
// empty, so a Widget shows the screen's own hours, and the forecast is
// computed in UTC. A source saved before this rule stored "UTC" for an empty
// zone too, so a Widget still reads a plain "UTC" as unset, and a zone chosen
// as UTC is kept as "Etc/UTC".
func weatherTimezone(zone string) string {
	zone = strings.TrimSpace(zone)
	if strings.EqualFold(zone, "UTC") {
		return "Etc/UTC"
	}
	return zone
}

type weatherSourceProvider struct{}

func (weatherSourceProvider) Normalize(_ context.Context, raw json.RawMessage) (any, error) {
	var c WeatherSourceConfig
	if err := decodeConfig(raw, &c); err != nil {
		return nil, err
	}
	c.LocationLabel = sanitizeCalendarText(c.LocationLabel, 120)
	c.Contact = strings.TrimSpace(c.Contact)
	c.Latitude = math.Round(c.Latitude*10000) / 10000
	c.Longitude = math.Round(c.Longitude*10000) / 10000
	if c.LocationLabel == "" || c.Latitude < -90 || c.Latitude > 90 || c.Longitude < -180 || c.Longitude > 180 {
		return nil, errors.New("weather location is invalid")
	}
	c.Timezone = weatherTimezone(c.Timezone)
	if _, err := time.LoadLocation(c.Timezone); err != nil {
		return nil, errors.New("weather timezone is invalid")
	}
	if c.Units == "" {
		c.Units = "metric"
	}
	if c.Units != "metric" && c.Units != "imperial" {
		return nil, errors.New("weather units are invalid")
	}
	if c.ForecastDays == 0 {
		c.ForecastDays = 5
	}
	if c.ForecastDays < 1 || c.ForecastDays > 7 {
		return nil, errors.New("weather forecast days must be between 1 and 7")
	}
	if c.RefreshIntervalSeconds == 0 {
		c.RefreshIntervalSeconds = 1800
	}
	if c.RefreshIntervalSeconds < 300 || c.RefreshIntervalSeconds > 21600 {
		return nil, errors.New("weather refresh interval must be between 300 and 21600 seconds")
	}
	if c.StalenessLimitHours == 0 {
		c.StalenessLimitHours = 24
	}
	if c.StalenessLimitHours < 1 || c.StalenessLimitHours > 168 {
		return nil, errors.New("weather staleness limit must be between 1 and 168 hours")
	}
	if !validWeatherContact(c.Contact) {
		return nil, errors.New("weather contact must be an email address or HTTPS URL")
	}
	return c, nil
}

func validWeatherContact(value string) bool {
	if address, err := mail.ParseAddress(value); err == nil && address.Address == value {
		return true
	}
	parsed, err := url.Parse(value)
	return err == nil && parsed.Scheme == "https" && parsed.Host != "" && parsed.User == nil
}

type metForecast struct {
	Properties struct {
		Timeseries []struct {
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
		} `json:"timeseries"`
	} `json:"properties"`
}

func (s *Service) refreshWeather(ctx context.Context, id uuid.UUID, c WeatherSourceConfig, lastModified string) (TypedRecordData, DataSourceDiagnostics, string, *time.Time, bool, error) {
	endpoint := fmt.Sprintf("https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=%.4f&lon=%.4f", c.Latitude, c.Longitude)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return TypedRecordData{}, DataSourceDiagnostics{}, "", nil, false, err
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "Tilecast/1 "+c.Contact)
	if lastModified != "" {
		request.Header.Set("If-Modified-Since", lastModified)
	}
	response, err := s.sourceHTTPClient().Do(request)
	diagnostics := DataSourceDiagnostics{DataSourceID: id, ParseStatus: "failed"}
	if err != nil {
		return TypedRecordData{}, diagnostics, "", nil, false, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotModified {
		category := "not_modified"
		diagnostics.HTTPResultCategory = &category
		return TypedRecordData{}, diagnostics, lastModified, parseHTTPExpiry(response.Header), true, nil
	}
	category := fmt.Sprintf("http_%d", response.StatusCode)
	diagnostics.HTTPResultCategory = &category
	if response.StatusCode != http.StatusOK {
		return TypedRecordData{}, diagnostics, "", nil, false, errors.New("weather service returned an unsuccessful status")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, s.cfg.SourceFetch.MaximumBytes+1))
	if err != nil || int64(len(body)) > s.cfg.SourceFetch.MaximumBytes {
		return TypedRecordData{}, diagnostics, "", nil, false, errors.New("weather response could not be read")
	}
	var forecast metForecast
	if err = json.Unmarshal(body, &forecast); err != nil {
		return TypedRecordData{}, diagnostics, "", nil, false, errors.New("weather response is invalid")
	}
	data, err := normalizeWeatherForecast(forecast, c)
	if err != nil {
		return TypedRecordData{}, diagnostics, "", nil, false, err
	}
	now := time.Now().UTC()
	stale := now.Add(time.Duration(c.StalenessLimitHours) * time.Hour)
	data.CachedAt, data.StaleAt = &now, &stale
	data.Attribution = "Data from MET Norway"
	diagnostics.ParseStatus = "success"
	diagnostics.AvailableItemCount = len(data.Records)
	diagnostics.CacheUpdatedAt, diagnostics.CacheExpiresAt = &now, &stale
	return data, diagnostics, response.Header.Get("Last-Modified"), parseHTTPExpiry(response.Header), false, nil
}

func parseHTTPExpiry(header http.Header) *time.Time {
	if directives := header.Values("Cache-Control"); len(directives) > 0 {
		for _, directive := range strings.Split(strings.Join(directives, ","), ",") {
			name, value, found := strings.Cut(strings.TrimSpace(directive), "=")
			if !found || !strings.EqualFold(name, "max-age") {
				continue
			}
			seconds, err := strconv.Atoi(strings.Trim(value, `"`))
			if err == nil && seconds >= 0 {
				base := time.Now().UTC()
				if date := header.Get("Date"); date != "" {
					if parsed, parseErr := http.ParseTime(date); parseErr == nil {
						base = parsed
					}
				}
				expires := base.Add(time.Duration(seconds) * time.Second)
				return &expires
			}
		}
	}
	if value := header.Get("Expires"); value != "" {
		if parsed, err := http.ParseTime(value); err == nil {
			return &parsed
		}
	}
	return nil
}

func normalizeWeatherForecast(forecast metForecast, c WeatherSourceConfig) (TypedRecordData, error) {
	if len(forecast.Properties.Timeseries) == 0 {
		return TypedRecordData{}, errors.New("weather response contains no forecast")
	}
	location, _ := time.LoadLocation(c.Timezone)
	unitTemperature, unitWind, unitPrecipitation := "°C", "m/s", "mm"
	tempMultiplier, tempOffset, windMultiplier, precipMultiplier := 1.0, 0.0, 1.0, 1.0
	if c.Units == "imperial" {
		unitTemperature, unitWind, unitPrecipitation = "°F", "mph", "in"
		tempMultiplier, tempOffset, windMultiplier, precipMultiplier = 9.0/5.0, 32.0, 2.236936, 0.0393701
	}
	fields := []DataSourceField{
		{Key: "kind", Label: "Kind", Type: "text"},
		{Key: "location", Label: "Location", Type: "text"},
		{Key: "date", Label: "Date", Type: "date"},
		{Key: "condition", Label: "Condition", Type: "text"},
		{Key: "temperature", Label: "Temperature", Type: "number"},
		{Key: "temperatureUnit", Label: "Temperature unit", Type: "text"},
		{Key: "high", Label: "High", Type: "number"},
		{Key: "low", Label: "Low", Type: "number"},
		{Key: "humidity", Label: "Humidity", Type: "percent"},
		{Key: "windSpeed", Label: "Wind speed", Type: "number"},
		{Key: "windUnit", Label: "Wind unit", Type: "text"},
		{Key: "precipitation", Label: "Precipitation", Type: "number"},
		{Key: "precipitationUnit", Label: "Precipitation unit", Type: "text"},
		{Key: "precipitationChance", Label: "Chance of precipitation", Type: "percent"},
		{Key: "sunrise", Label: "Sunrise", Type: "datetime"},
		{Key: "sunset", Label: "Sunset", Type: "datetime"},
	}
	first := forecast.Properties.Timeseries[0]
	currentDetails := first.Data.Instant.Details
	currentCondition := first.Data.Next1.Summary.SymbolCode
	if currentCondition == "" {
		currentCondition = first.Data.Next6.Summary.SymbolCode
	}
	records := []TypedRecord{{
		ID: "current",
		Values: map[string]string{
			"kind": "current", "location": c.LocationLabel,
			"date":              first.Time.In(location).Format("2006-01-02"),
			"condition":         weatherConditionLabel(currentCondition),
			"temperature":       formatWeatherNumber(currentDetails["air_temperature"]*tempMultiplier + tempOffset),
			"temperatureUnit":   unitTemperature,
			"humidity":          formatWeatherRatio(currentDetails["relative_humidity"]),
			"windSpeed":         formatWeatherNumber(currentDetails["wind_speed"] * windMultiplier),
			"windUnit":          unitWind,
			"precipitation":     formatWeatherNumber(first.Data.Next1.Details["precipitation_amount"] * precipMultiplier),
			"precipitationUnit": unitPrecipitation,
		},
	}}
	rises, sets := sunTimes(c, first.Time.In(location))
	records[0].Values["sunrise"], records[0].Values["sunset"] = rises, sets
	type aggregate struct {
		date, condition   string
		high, low, precip float64
		chance            float64
		set, hasChance    bool
	}
	days := map[string]*aggregate{}
	order := []string{}
	for _, point := range forecast.Properties.Timeseries {
		date := point.Time.In(location).Format("2006-01-02")
		day := days[date]
		if day == nil {
			day = &aggregate{date: date, high: -math.MaxFloat64, low: math.MaxFloat64}
			days[date] = day
			order = append(order, date)
		}
		temp, ok := point.Data.Instant.Details["air_temperature"]
		if ok {
			temp = temp*tempMultiplier + tempOffset
			day.high, day.low, day.set = max(day.high, temp), min(day.low, temp), true
		}
		day.precip += point.Data.Next1.Details["precipitation_amount"] * precipMultiplier
		// MET Norway publishes probabilities for part of the world only.
		for _, details := range []map[string]float64{point.Data.Next1.Details, point.Data.Next6.Details} {
			if chance, ok := details["probability_of_precipitation"]; ok {
				day.chance, day.hasChance = max(day.chance, chance), true
				break
			}
		}
		localHour := point.Time.In(location).Hour()
		if day.condition == "" || localHour == 12 {
			code := point.Data.Next6.Summary.SymbolCode
			if code == "" {
				code = point.Data.Next1.Summary.SymbolCode
			}
			if code != "" {
				day.condition = weatherConditionLabel(code)
			}
		}
	}
	sort.Strings(order)
	for _, date := range order {
		if len(records) > c.ForecastDays {
			break
		}
		day := days[date]
		if !day.set {
			continue
		}
		values := map[string]string{
			"kind": "forecast", "location": c.LocationLabel, "date": date,
			"condition": day.condition, "high": formatWeatherNumber(day.high),
			"low": formatWeatherNumber(day.low), "temperatureUnit": unitTemperature,
			"precipitation": formatWeatherNumber(day.precip), "precipitationUnit": unitPrecipitation,
		}
		if day.hasChance {
			values["precipitationChance"] = formatWeatherRatio(day.chance)
		}
		records = append(records, TypedRecord{ID: "day-" + date, Values: values})
	}
	data := TypedRecordData{Fields: fields, Records: records}
	if hourly := hourlyWeather(forecast, c.Timezone, unitTemperature, unitPrecipitation, func(celsius float64) float64 {
		return celsius*tempMultiplier + tempOffset
	}, precipMultiplier); len(hourly.Points) > 0 {
		data.Series = []TypedDataset{hourly}
	}
	return data, nil
}

// sunTimes returns the sunrise and sunset of a local day, or empty values on a
// day when the sun does not rise or set there.
func sunTimes(c WeatherSourceConfig, day time.Time) (string, string) {
	rise, set := sunrise.SunriseSunset(c.Latitude, c.Longitude, day.Year(), day.Month(), day.Day())
	if rise.IsZero() || set.IsZero() {
		return "", ""
	}
	return rise.UTC().Format(time.RFC3339), set.UTC().Format(time.RFC3339)
}

// weatherHourlyPoints is a day and a half: the hours a screen can show, plus
// enough for a Player that stays offline overnight.
const weatherHourlyPoints = 36

// hourlyWeather reads the part of the forecast that has one entry for each
// hour. The later six-hour entries have no next_1_hours summary and are left out.
func hourlyWeather(forecast metForecast, timezone, unitTemperature, unitPrecipitation string, temperature func(float64) float64, precipitation float64) TypedDataset {
	dataset := TypedDataset{
		ID: "hourly", Kind: "time_series", Timezone: timezone,
		Fields: []DataSourceField{
			{Key: "condition", Label: "Condition", Type: "text"},
			{Key: "daylight", Label: "Daylight", Type: "boolean"},
			{Key: "temperature", Label: "Temperature", Type: "number"},
			{Key: "precipitation", Label: "Precipitation", Type: "number"},
		},
		Units: map[string]string{"temperature": unitTemperature, "precipitation": unitPrecipitation},
	}
	for _, point := range forecast.Properties.Timeseries {
		if len(dataset.Points) == weatherHourlyPoints {
			break
		}
		celsius, ok := point.Data.Instant.Details["air_temperature"]
		code := point.Data.Next1.Summary.SymbolCode
		if !ok || code == "" {
			continue
		}
		dataset.Points = append(dataset.Points, TypedPoint{At: point.Time.UTC(), Values: map[string]string{
			"condition":     weatherConditionLabel(code),
			"daylight":      strconv.FormatBool(!strings.HasSuffix(code, "_night")),
			"temperature":   formatWeatherNumber(temperature(celsius)),
			"precipitation": formatWeatherNumber(point.Data.Next1.Details["precipitation_amount"] * precipitation),
		}})
	}
	return dataset
}

func formatWeatherNumber(value float64) string {
	return strconv.FormatFloat(math.Round(value*10)/10, 'f', -1, 64)
}

// formatWeatherRatio converts a whole-percent reading such as 62 into the
// ratio 0.62 that percent-typed Data Source fields carry.
func formatWeatherRatio(percent float64) string {
	return strconv.FormatFloat(math.Round(percent*100)/10000, 'f', -1, 64)
}

// weatherWords splits a MET Norway symbol code, which has no spaces. The codes
// for light sleet showers and light snow showers with thunder have a double s.
var weatherWords = strings.NewReplacer(
	"clearsky", "Clear Sky", "partlycloudy", "Partly Cloudy", "cloudy", "Cloudy", "fair", "Fair", "fog", "Fog",
	"lightssleet", "Light Sleet", "lightssnow", "Light Snow", "light", "Light ", "heavy", "Heavy ",
	"rain", "Rain", "sleet", "Sleet", "snow", "Snow", "showers", " Showers", "andthunder", " and Thunder",
)

// weatherConditionLabel names a symbol code such as "heavyrainshowers_night".
func weatherConditionLabel(code string) string {
	code, _, _ = strings.Cut(code, "_")
	return weatherWords.Replace(code)
}

func manualPlayerData(c ManualSourceConfig) TypedRecordData {
	fields := make([]DataSourceField, 0, len(c.Columns))
	for _, column := range c.Columns {
		fields = append(fields, DataSourceField{Key: column.Key, Label: column.Label, Type: column.Type, Currency: column.Currency})
	}
	records := make([]TypedRecord, 0, len(c.Rows))
	for _, row := range c.Rows {
		records = append(records, TypedRecord{ID: row.ID, Values: row.Values})
	}
	now := time.Now().UTC()
	var selection *DateSelection
	if c.DateSelection.Enabled {
		copy := c.DateSelection
		selection = &copy
	}
	return TypedRecordData{Fields: fields, Records: records, CachedAt: &now, StaleAt: &now, DateSelection: selection, DateField: c.DateField}
}

func manualPreviewData(c ManualSourceConfig, previewDate string, firstDays ...time.Weekday) TypedRecordData {
	data := manualPlayerData(c)
	if !c.DateSelection.Enabled {
		return data
	}
	rows := make([]StructuredRecord, 0, len(data.Records))
	for _, record := range data.Records {
		rows = append(rows, StructuredRecord{
			ID: record.ID, Date: normalizeStructuredDate(record.Values[c.DateField], c.DateSelection),
		})
	}
	selected := selectStructuredRecords(rows, c.DateSelection, previewDate, firstDays...)
	selectedIDs := make(map[string]bool, len(selected))
	for _, record := range selected {
		selectedIDs[record.ID] = true
	}
	records := make([]TypedRecord, 0, len(selected))
	for _, record := range data.Records {
		if selectedIDs[record.ID] {
			records = append(records, record)
		}
	}
	data.Records = records
	return data
}

func (s *Service) ManualPreview(ctx context.Context, raw json.RawMessage, previewDates ...string) (TypedRecordData, error) {
	normalized, err := (manualSourceProvider{}).Normalize(ctx, raw)
	if err != nil {
		return TypedRecordData{}, err
	}
	previewDate := ""
	if len(previewDates) > 0 {
		previewDate = previewDates[0]
	}
	return manualPreviewData(normalized.(ManualSourceConfig), previewDate, s.organizationFirstDayOfWeek(ctx)), nil
}

func (s *Service) WeatherPreview(ctx context.Context, raw json.RawMessage, previewDates ...string) (TypedRecordData, error) {
	normalized, err := (weatherSourceProvider{}).Normalize(ctx, raw)
	if err != nil {
		return TypedRecordData{}, err
	}
	config := normalized.(WeatherSourceConfig)
	data, _, _, _, _, err := s.refreshWeather(ctx, uuid.Nil, config, "")
	if err != nil || len(previewDates) == 0 || previewDates[0] == "" {
		return data, err
	}
	return weatherPreviewForDate(data, previewDates[0], config.Timezone), nil
}

func weatherPreviewForDate(data TypedRecordData, previewDate, timezone string) TypedRecordData {
	location, err := time.LoadLocation(timezone)
	if err != nil {
		location = time.UTC
	}
	date, ok := previewDateAt(previewDate, timezone)
	if !ok {
		return data
	}
	selectedDate := date.In(location).Format("2006-01-02")
	filtered := make([]TypedRecord, 0, len(data.Records))
	for _, record := range data.Records {
		if record.Values["date"] == selectedDate {
			filtered = append(filtered, record)
		}
	}
	data.Records = filtered
	return data
}

// expiredTypedDatasets keeps the identity and schema of every dataset in a typed source
// whose cache has expired, and drops the stale values. Without this a Player would receive
// an empty dataset list, which the manifest projection treats as a legacy record payload
// and reports as healthy and empty. When no payload was ever cached, the datasets are
// rebuilt from the provider's declared shape and configuration.
func expiredTypedDatasets(provider string, raw, payload json.RawMessage, definition contentdefs.DataSourceDefinition, unavailable bool) []TypedDataset {
	datasets := []TypedDataset{}
	var cached TypedDatasetPayload
	if len(payload) > 0 && json.Unmarshal(payload, &cached) == nil {
		for _, dataset := range cached.Datasets {
			datasets = append(datasets, TypedDataset{
				ID: dataset.ID, Label: dataset.Label, Kind: dataset.Kind, Fields: dataset.Fields,
				CachedAt: dataset.CachedAt, StaleAt: dataset.StaleAt,
				Attribution: dataset.Attribution, Timezone: dataset.Timezone, Units: dataset.Units,
			})
		}
	}
	if len(datasets) == 0 {
		datasets = typedDatasetSkeleton(provider, raw, definition)
	}
	for index := range datasets {
		datasets[index].Unavailable = unavailable
	}
	return datasets
}

func typedDatasetSkeleton(provider string, raw json.RawMessage, definition contentdefs.DataSourceDefinition) []TypedDataset {
	switch provider {
	case "transit":
		var config TransitSourceConfig
		if json.Unmarshal(raw, &config) != nil {
			return nil
		}
		return []TypedDataset{
			{ID: "departures", Kind: "records", Fields: transitDepartureFields(), Timezone: config.Timezone},
			{ID: "alerts", Kind: "records", Fields: transitAlertFields()},
		}
	case "cap_alerts":
		return []TypedDataset{{ID: "alerts", Kind: "records", Fields: capAlertFields()}}
	case "air_quality":
		var config AirQualitySourceConfig
		if json.Unmarshal(raw, &config) != nil {
			return nil
		}
		fields := airQualityFields(config)
		return []TypedDataset{
			{ID: "current", Kind: "object", Fields: fields, Timezone: config.Timezone},
			{ID: "hourly", Kind: "time_series", Fields: fields, Timezone: config.Timezone},
		}
	}
	if definition.AdapterID != "http_records" {
		return nil
	}
	var configuration map[string]any
	if json.Unmarshal(raw, &configuration) != nil {
		return nil
	}
	return []TypedDataset{{ID: "records", Kind: "records", Fields: outputDataSourceFields(definition.OutputSchema, configuration), Attribution: definition.Attribution}}
}

// projectsTypedPayload reports whether the host or a plugin writes the
// complete typed-dataset payload of a provider: the form_records adapter, and
// every plugin feed.
func (s *Service) projectsTypedPayload(provider string) bool {
	if definition, ok := s.definitions.DataSource(provider); ok && definition.AdapterID == "form_records" {
		return true
	}
	_, feed := s.pluginFeed(provider)
	return feed
}

// pluginFeed returns the provider of a feed that a bundled plugin or an
// installed package publishes. The plugin host owns its Data Source rows.
func (s *Service) pluginFeed(provider string) (plugin.DataSourceProvider, bool) {
	if s == nil {
		return nil, false
	}
	if registered, ok := s.contributed[provider]; ok {
		return registered, plugin.ValidFeedProviderID(provider)
	}
	return s.packageFeed(provider)
}

// expiredFeedPayload keeps the dataset identity and fields of a feed payload
// whose validity ended, empties the records, and marks each dataset
// unavailable.
func expiredFeedPayload(payload json.RawMessage) (json.RawMessage, error) {
	var data TypedDatasetPayload
	if err := json.Unmarshal(payload, &data); err != nil {
		return nil, err
	}
	for index := range data.Datasets {
		data.Datasets[index].Records = nil
		data.Datasets[index].Values = nil
		data.Datasets[index].Points = nil
		data.Datasets[index].Unavailable = true
	}
	return json.Marshal(data)
}

func (s *Service) PlayerTypedDataSourceConfiguration(ctx context.Context, id uuid.UUID, provider string, raw json.RawMessage) (json.RawMessage, error) {
	if provider == "manual" {
		var config ManualSourceConfig
		if err := json.Unmarshal(raw, &config); err != nil {
			return nil, err
		}
		return json.Marshal(manualPlayerData(config))
	}
	if definition, ok := s.definitions.DataSource(provider); ok && (definition.AdapterID == "manual_object" || definition.AdapterID == "manual_records") {
		// Both adapters cache a complete typed payload at save time, and manual_records is
		// re-projected by the refresh worker at each publish-window boundary.
		var payload json.RawMessage
		if err := s.db.QueryRow(ctx, `SELECT cached_payload FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&payload); err != nil {
			return nil, err
		}
		return payload, nil
	}
	if s.projectsTypedPayload(provider) {
		// Plugin-projected sources cache a complete typed-dataset payload. Forms writes one
		// dataset per saved view, and only approved, output-eligible records reach it, so
		// unapproved records and their attachments never enter a manifest. A plugin feed
		// writes its effective records at each publication and override change.
		var payload json.RawMessage
		var expires *time.Time
		if err := s.db.QueryRow(ctx, `SELECT cached_payload,cache_expires_at FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&payload, &expires); err != nil {
			return nil, err
		}
		if len(payload) == 0 {
			return json.RawMessage(`{"datasets":[]}`), nil
		}
		if _, feed := s.pluginFeed(provider); feed && expires != nil && !expires.After(time.Now()) {
			// A feed publication says how long its records stay valid. Past
			// that time the Player shows the datasets as unavailable and
			// never the records.
			return expiredFeedPayload(payload)
		}
		return payload, nil
	}
	var payload json.RawMessage
	var expires *time.Time
	var usingCache bool
	var errorCode *string
	err := s.db.QueryRow(ctx, `SELECT cached_payload,cache_expires_at,using_cached_data,error_code FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&payload, &expires, &usingCache, &errorCode)
	if err != nil {
		return nil, err
	}
	recordsDefinition, fetchesRecords := s.httpRecordsSpec(provider)
	if provider == "transit" || provider == "cap_alerts" || provider == "air_quality" || fetchesRecords {
		data := TypedDatasetPayload{Datasets: []TypedDataset{}}
		if expires != nil && expires.After(time.Now()) {
			if err := json.Unmarshal(payload, &data); err != nil {
				return nil, err
			}
			for index := range data.Datasets {
				data.Datasets[index].UsingCachedData = usingCache
			}
		} else {
			data.Datasets = expiredTypedDatasets(provider, raw, payload, recordsDefinition, errorCode != nil)
		}
		if provider == "air_quality" {
			for index := range data.Datasets {
				data.Datasets[index].Attribution = liveSourceAttributionAirQuality
			}
		}
		return json.Marshal(data)
	}
	if provider == "weather" {
		data := TypedRecordData{Fields: s.availableDataSourceFields(provider, raw), Records: []TypedRecord{}}
		if expires != nil && expires.After(time.Now()) {
			if err := json.Unmarshal(payload, &data); err != nil {
				return nil, err
			}
			data.UsingCachedData = usingCache
			for index := range data.Series {
				data.Series[index].CachedAt, data.Series[index].StaleAt = data.CachedAt, data.StaleAt
				data.Series[index].UsingCachedData = usingCache
				data.Series[index].Attribution = "Data from MET Norway"
			}
		} else if errorCode != nil {
			data.Unavailable = true
		}
		data.Attribution = "Data from MET Norway"
		return json.Marshal(data)
	}
	if provider == "calendar" {
		var config CalendarConfig
		if err := json.Unmarshal(raw, &config); err != nil {
			return nil, err
		}
		prepared := CalendarPreparedData{Events: []CalendarEvent{}}
		if expires != nil && expires.After(time.Now()) {
			if err := json.Unmarshal(payload, &prepared); err != nil {
				return nil, err
			}
			prepared.UsingCachedData = usingCache
		} else if errorCode != nil {
			prepared.Unavailable = true
		}
		fields := s.availableDataSourceFields(provider, raw)
		records := make([]TypedRecord, 0, len(prepared.Events))
		location, _ := time.LoadLocation(config.Timezone)
		for _, event := range prepared.Events {
			values := map[string]string{
				"title": event.Title, "startTime": event.Start.Format(time.RFC3339),
				"endTime": event.End.Format(time.RFC3339), "date": event.Start.In(location).Format("2006-01-02"),
				"location": event.Location, "descriptionExcerpt": event.DescriptionExcerpt,
			}
			records = append(records, TypedRecord{ID: event.ID, Values: values})
		}
		return json.Marshal(TypedRecordData{Fields: fields, Records: records, CachedAt: &prepared.CachedAt, StaleAt: &prepared.StaleAt, UsingCachedData: prepared.UsingCachedData, Unavailable: prepared.Unavailable})
	}
	var config StructuredSourceConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, err
	}
	prepared := StructuredPreparedData{Records: []StructuredRecord{}}
	if expires != nil && expires.After(time.Now()) {
		if err := json.Unmarshal(payload, &prepared); err != nil {
			return nil, err
		}
		prepared.UsingCachedData = usingCache
	} else if errorCode != nil {
		prepared.Unavailable = true
	}
	records := make([]TypedRecord, 0, len(prepared.Records))
	for _, record := range prepared.Records {
		records = append(records, TypedRecord{ID: record.ID, Values: structuredRecordValues(record)})
	}
	var selection *DateSelection
	maxItems := 0
	if config.DateSelection.Enabled {
		copy := config.DateSelection
		selection = &copy
		maxItems = config.MaxItems
	}
	cachedAt, staleAt := prepared.CachedAt, prepared.StaleAt
	return json.Marshal(TypedRecordData{
		Fields: s.availableDataSourceFields(provider, raw), Records: records,
		CachedAt: &cachedAt, StaleAt: &staleAt, UsingCachedData: prepared.UsingCachedData,
		Unavailable: prepared.Unavailable, DateSelection: selection, DateField: "date", MaxItems: maxItems,
	})
}

// structuredRecordValues adds the picture only once one is stored, so a source
// that has no pictures keeps the value count it had before feed pictures.
func structuredRecordValues(record StructuredRecord) map[string]string {
	values := map[string]string{
		"title": record.Title, "subtitle": record.Subtitle, "date": record.Date,
		"author": record.Author, "description": record.Description, "source": record.Source,
		"imageUrl": record.ImageURL, "link": record.Link,
	}
	if record.ImageAssetID != "" {
		values["picture"] = record.ImageAssetID
	}
	for key, value := range record.Values {
		values[key] = value
	}
	return values
}
