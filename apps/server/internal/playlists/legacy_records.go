package playlists

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/media"
)

// legacyTypedRecordData prepares a date-aware typed-record projection for a v12
// Player. The v12 schema has no maxItems, and a v12 Player applies no item count
// after date selection. So the projection keeps only maxItems records, the ones the
// selection shows today first, in their sorted order, and drops the key. A v13 Player
// gets the wider cache instead and applies the count after selection. The v12 schema
// has one dataset for each Data Source, so the projection drops series too.
func legacyTypedRecordData(raw json.RawMessage, now time.Time) (json.RawMessage, error) {
	var document map[string]json.RawMessage
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, err
	}
	rawMax, limited := document["maxItems"]
	_, hasSeries := document["series"]
	if !limited && !hasSeries {
		return raw, nil
	}
	delete(document, "series")
	if !limited {
		return json.Marshal(document)
	}
	delete(document, "maxItems")
	var maxItems int
	if err := json.Unmarshal(rawMax, &maxItems); err != nil {
		return nil, err
	}
	var records []json.RawMessage
	if rawRecords, ok := document["records"]; ok {
		if err := json.Unmarshal(rawRecords, &records); err != nil {
			return nil, err
		}
	}
	if maxItems > 0 && len(records) > maxItems {
		var selection media.DateSelection
		var dateField string
		if rawSelection, ok := document["dateSelection"]; ok {
			_ = json.Unmarshal(rawSelection, &selection)
		}
		if rawField, ok := document["dateField"]; ok {
			_ = json.Unmarshal(rawField, &dateField)
		}
		loc, err := time.LoadLocation(selection.Timezone)
		if err != nil {
			loc = time.UTC
		}
		dates := make([]string, len(records))
		for i, rawRecord := range records {
			var record struct {
				Values map[string]string `json:"values"`
			}
			_ = json.Unmarshal(rawRecord, &record)
			dates[i] = legacyRecordDate(record.Values[dateField], loc)
		}
		kept := media.SelectionNearestIndexes(dates, make([]int, len(records)), selection, now, maxItems, maxItems, 0)
		trimmed := make([]json.RawMessage, 0, len(kept))
		for _, i := range kept {
			trimmed = append(trimmed, records[i])
		}
		encoded, err := json.Marshal(trimmed)
		if err != nil {
			return nil, err
		}
		document["records"] = encoded
	}
	return json.Marshal(document)
}

// legacyRecordDate reads a record date as the media package's date selection does:
// a leading calendar date, or an RFC 3339 instant in the selection's time zone.
func legacyRecordDate(value string, loc *time.Location) string {
	if len(value) >= 10 && !strings.Contains(value, "T") {
		if _, err := time.Parse("2006-01-02", value[:10]); err == nil {
			return value[:10]
		}
	}
	if parsed, err := time.Parse(time.RFC3339, value); err == nil {
		return parsed.In(loc).Format("2006-01-02")
	}
	return ""
}
