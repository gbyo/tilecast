package opstatus

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/google/uuid"
)

const attentionFixture = "../../../../packages/api-schema/operations/fleet-attention.json"

type attentionCorpus struct {
	Cases []struct {
		Name    string `json:"name"`
		Screens []struct {
			ID          uuid.UUID `json:"id"`
			Name        string    `json:"name"`
			Status      string    `json:"status"`
			UpdateError string    `json:"updateError"`
		} `json:"screens"`
		Incidents []struct {
			PrimaryScreenID *uuid.UUID `json:"primaryScreenId"`
			IncidentType    string     `json:"incidentType"`
			Severity        string     `json:"severity"`
			Status          string     `json:"status"`
		} `json:"incidents"`
		Expected []struct {
			ScreenID uuid.UUID         `json:"screenId"`
			Reasons  []AttentionReason `json:"reasons"`
		} `json:"expected"`
	} `json:"cases"`
}

func TestAttentionMatchesSharedCorpus(t *testing.T) {
	raw, err := os.ReadFile(attentionFixture)
	if err != nil {
		t.Fatal(err)
	}
	var corpus attentionCorpus
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	if len(corpus.Cases) == 0 {
		t.Fatal("the corpus has no cases")
	}
	for _, testCase := range corpus.Cases {
		t.Run(testCase.Name, func(t *testing.T) {
			screens := make([]AttentionScreen, 0, len(testCase.Screens))
			for _, screen := range testCase.Screens {
				screens = append(screens, AttentionScreen{ID: screen.ID, Name: screen.Name, Status: screen.Status, UpdateError: screen.UpdateError})
			}
			incidents := make([]AttentionIncident, 0, len(testCase.Incidents))
			for _, incident := range testCase.Incidents {
				incidents = append(incidents, AttentionIncident(incident))
			}
			got := Attention(screens, incidents)
			if len(got) != len(testCase.Expected) {
				t.Fatalf("got %d items, want %d: %+v", len(got), len(testCase.Expected), got)
			}
			for index, want := range testCase.Expected {
				if got[index].ScreenID != want.ScreenID {
					t.Fatalf("item %d is %s, want %s", index, got[index].ScreenID, want.ScreenID)
				}
				if !reflect.DeepEqual(got[index].Reasons, want.Reasons) {
					t.Fatalf("item %d reasons %+v, want %+v", index, got[index].Reasons, want.Reasons)
				}
			}
		})
	}
}
