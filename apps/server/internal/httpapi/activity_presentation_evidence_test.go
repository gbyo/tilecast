package httpapi

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPresentationEvidenceIsAClosedQualifier(t *testing.T) {
	event := func(value any) playerActivityEventInput {
		return playerActivityEventInput{
			ID: uuid.New(), Sequence: 1, EventType: "content.completed",
			OccurredAt: time.Now().UTC(), Result: "completed", TerminalReason: terminalExpectedItemBoundary,
			ContentID: "item", Metadata: map[string]any{"presentationEvidence": value},
		}
	}
	kept := event("unverifiable")
	if err := normalizePlayerActivity(&kept, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if kept.Metadata["presentationEvidence"] != "unverifiable" {
		t.Fatalf("metadata = %v, want the unverifiable qualifier kept", kept.Metadata)
	}
	for _, value := range []any{"verified", "proven", true, 1} {
		dropped := event(value)
		if err := normalizePlayerActivity(&dropped, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
		if _, present := dropped.Metadata["presentationEvidence"]; present {
			t.Fatalf("value %v was stored", value)
		}
	}
}

func TestProofRecordsSayWhenPresentationWasUnverifiable(t *testing.T) {
	cases := map[string]string{
		`{"presentationEvidence":"unverifiable"}`: "unverifiable",
		`{"presentationEvidence":"verified"}`:     "",
		`{}`:                                      "",
		``:                                        "",
		`not json`:                                "",
	}
	for raw, want := range cases {
		if got := proofPresentationEvidence([]byte(raw)); got != want {
			t.Errorf("proofPresentationEvidence(%q) = %q, want %q", raw, got, want)
		}
	}
}
