package playlists

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func TestLegacyTypedRecordDataKeepsTheNearestMaximum(t *testing.T) {
	records := make([]map[string]any, 0, 60)
	for day := 59; day >= 0; day-- {
		date := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day).Format("2006-01-02")
		records = append(records, map[string]any{"id": date, "values": map[string]string{"date": date, "title": "Menu " + date}})
	}
	raw, _ := json.Marshal(map[string]any{
		"fields": []any{}, "records": records, "usingCachedData": false, "unavailable": false,
		"dateSelection": map[string]any{"enabled": true, "timezone": "UTC", "mode": "today"},
		"dateField":     "date", "maxItems": 20,
	})
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	out, err := legacyTypedRecordData(raw, now)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]json.RawMessage
	if err := json.Unmarshal(out, &document); err != nil {
		t.Fatal(err)
	}
	if _, ok := document["maxItems"]; ok {
		t.Fatal("the v12 projection still carries maxItems, which the v12 schema rejects")
	}
	var kept []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(document["records"], &kept); err != nil {
		t.Fatal(err)
	}
	if len(kept) != 20 || kept[0].ID != "2026-12-10" || kept[19].ID != "2026-11-21" {
		t.Fatalf("kept %d records: %s", len(kept), fmt.Sprint(kept))
	}

	// A projection without maxItems passes through unchanged.
	plain, _ := json.Marshal(map[string]any{"fields": []any{}, "records": records})
	if out, err := legacyTypedRecordData(plain, now); err != nil || string(out) != string(plain) {
		t.Fatalf("plain projection changed: err=%v", err)
	}
}
