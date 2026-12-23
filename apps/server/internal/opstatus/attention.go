// Package opstatus builds the compact operational status projections that
// native clients read: the fleet summary, screen rows and detail, content
// choices, recent activity, and Player update progress.
//
// Every value here is derived from an existing authority. Screen status comes
// from devices, playback health from activityreport, the expected selection
// from playbackplan, and incidents, overrides, commands, and deployments from
// their own tables. This package adds no thresholds and no state of its own;
// it only decides which facts a glance needs and how they rank.
package opstatus

import (
	"sort"
	"strings"

	"github.com/google/uuid"
)

// AttentionScreen is the part of a screen the attention rule reads.
type AttentionScreen struct {
	ID          uuid.UUID
	Name        string
	Status      string
	UpdateError string
}

// AttentionIncident is the part of an incident the attention rule reads.
type AttentionIncident struct {
	PrimaryScreenID *uuid.UUID
	IncidentType    string
	Severity        string
	Status          string
}

// AttentionReason says why a screen needs attention. Kind is "status",
// "updateFailed", or "incident"; the other fields belong to one kind.
type AttentionReason struct {
	Kind         string `json:"kind"`
	Status       string `json:"status,omitempty"`
	IncidentType string `json:"incidentType,omitempty"`
	Severity     string `json:"severity,omitempty"`
}

// AttentionItem is one screen that needs attention and every reason for it,
// most urgent first.
type AttentionItem struct {
	ScreenID uuid.UUID
	Name     string
	Reasons  []AttentionReason
}

// attentionStatuses are the computed statuses that mean a person may need to
// act. `recent` is still inside the reconnect grace window and `disabled` is
// an administrator's own decision, so neither is a fault.
var attentionStatuses = map[string]int{"offline": 0, "stale": 1, "revoked": 3}

// IncidentActive reports whether an incident is still failing. A recovered,
// resolved, or ignored incident is history.
func IncidentActive(status string) bool {
	return status == "open" || status == "acknowledged"
}

func reasonRank(reason AttentionReason) int {
	switch reason.Kind {
	case "status":
		return attentionStatuses[reason.Status]
	case "incident":
		if reason.Severity == "critical" || reason.Severity == "error" {
			return 0
		}
		return 2
	default:
		return 2
	}
}

// Attention is Studio's Needs attention rule, run on the Server so every
// native surface ranks screens the same way. The shared corpus in
// packages/api-schema/operations/fleet-attention.json holds both
// implementations to the same answers.
//
// A connectivity incident on a screen that is already offline, stale, or
// revoked, and an update incident on a screen whose update error is already
// listed, say the same thing twice and are dropped.
func Attention(screens []AttentionScreen, incidents []AttentionIncident) []AttentionItem {
	byScreen := map[uuid.UUID][]AttentionIncident{}
	for _, incident := range incidents {
		if incident.PrimaryScreenID == nil || !IncidentActive(incident.Status) {
			continue
		}
		byScreen[*incident.PrimaryScreenID] = append(byScreen[*incident.PrimaryScreenID], incident)
	}
	items := []AttentionItem{}
	for _, screen := range screens {
		reasons := []AttentionReason{}
		_, statusNeedsAttention := attentionStatuses[screen.Status]
		if statusNeedsAttention {
			reasons = append(reasons, AttentionReason{Kind: "status", Status: screen.Status})
		}
		hasUpdateError := screen.UpdateError != ""
		if hasUpdateError {
			reasons = append(reasons, AttentionReason{Kind: "updateFailed"})
		}
		for _, incident := range byScreen[screen.ID] {
			if incident.IncidentType == "connectivity" && statusNeedsAttention {
				continue
			}
			if incident.IncidentType == "update" && hasUpdateError {
				continue
			}
			duplicate := false
			for _, reason := range reasons {
				if reason.Kind == "incident" && reason.IncidentType == incident.IncidentType {
					duplicate = true
					break
				}
			}
			if !duplicate {
				reasons = append(reasons, AttentionReason{Kind: "incident", IncidentType: incident.IncidentType, Severity: incident.Severity})
			}
		}
		if len(reasons) == 0 {
			continue
		}
		sort.SliceStable(reasons, func(i, j int) bool { return reasonRank(reasons[i]) < reasonRank(reasons[j]) })
		items = append(items, AttentionItem{ScreenID: screen.ID, Name: screen.Name, Reasons: reasons})
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if rankA, rankB := reasonRank(a.Reasons[0]), reasonRank(b.Reasons[0]); rankA != rankB {
			return rankA < rankB
		}
		if len(a.Reasons) != len(b.Reasons) {
			return len(a.Reasons) > len(b.Reasons)
		}
		if order := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); order != 0 {
			return order < 0
		}
		return a.Name < b.Name
	})
	return items
}
