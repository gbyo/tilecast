package playlists

import (
	"encoding/json"
	"sort"
	"strings"
	"time"
)

// legacyTypedRecordData prepares a date-aware typed-record projection for a v12
// Player. The v12 schema has no maxItems, and a v12 Player applies no item count
// after date selection. So the projection keeps only the maxItems records whose
// dates are nearest to now, in their sorted order, and drops the key. A v13 Player
// gets the wider cache instead and applies the count after selection.
func legacyTypedRecordData(raw json.RawMessage, now time.Time) (json.RawMessage, error) {
	var document map[string]json.RawMessage
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, err
	}
	rawMax, ok := document["maxItems"]
	if !ok {
		return raw, nil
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
		var selection struct {
			Timezone        string `json:"timezone"`
			Mode            string `json:"mode"`
			CustomStartDate string `json:"customStartDate"`
			CustomEndDate   string `json:"customEndDate"`
		}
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
		todayAt, _ := time.Parse("2006-01-02", now.In(loc).Format("2006-01-02"))
		type ranked struct{ index, distance, past int }
		order := make([]ranked, len(records))
		for i, rawRecord := range records {
			var record struct {
				Values map[string]string `json:"values"`
			}
			_ = json.Unmarshal(rawRecord, &record)
			date := legacyRecordDate(record.Values[dateField], loc)
			item := ranked{index: i, distance: 1 << 30, past: 1}
			if at, err := time.Parse("2006-01-02", date); err == nil {
				days := int(at.Sub(todayAt).Hours() / 24)
				item.distance, item.past = days, 0
				if days < 0 {
					item.distance, item.past = -days, 1
				}
				if selection.Mode == "custom_range" && date >= selection.CustomStartDate && date <= selection.CustomEndDate {
					item.distance, item.past = -1, 0
				}
			}
			order[i] = item
		}
		sort.SliceStable(order, func(i, j int) bool {
			if order[i].distance != order[j].distance {
				return order[i].distance < order[j].distance
			}
			return order[i].past < order[j].past
		})
		kept := make([]int, 0, maxItems)
		for _, item := range order[:maxItems] {
			kept = append(kept, item.index)
		}
		sort.Ints(kept)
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
