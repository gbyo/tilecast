package api

import (
	"strings"
	"testing"
	"time"
)

func TestLimiterRefundRemovesOnlyItsOwnReservation(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	l := newLimiter(func() time.Time { return now })
	_, repair := l.take("repair")
	if repair == 0 {
		t.Fatal("repair was not reserved")
	}
	now = now.Add(time.Second)
	_, restart := l.take("restart")
	if restart == 0 {
		t.Fatal("restart was not reserved")
	}
	// The repair request is refused after the restart took its use.
	l.refund("repair", repair)
	if len(l.recent) != 1 || l.recent[0].id != restart {
		t.Fatalf("recent = %v, want only the restart reservation", l.recent)
	}
	if _, ok := l.last["repair"]; ok {
		t.Fatal("repair cooldown was not refunded")
	}
	if _, ok := l.last["restart"]; !ok {
		t.Fatal("restart cooldown was removed")
	}
	// A stale token does not remove a later cooldown for the same operation.
	l.refund("restart", restart+100)
	if _, ok := l.last["restart"]; !ok {
		t.Fatal("stale token removed the cooldown")
	}
}

func TestActorNormalizesName(t *testing.T) {
	id := "0b8a4b0e-6f7f-4b2e-9d6b-1d4f2c1a9e11"
	actor, err := (&ActorRequest{ID: id, Name: "  Ana Maria \t\x00 Lopez  "}).actor()
	if err != nil {
		t.Fatal(err)
	}
	if actor.Name != "Ana Maria Lopez" {
		t.Fatalf("name = %q", actor.Name)
	}
	actor, err = (&ActorRequest{ID: id, Name: strings.Repeat("é", 200)}).actor()
	if err != nil || len([]rune(actor.Name)) != 120 {
		t.Fatalf("name length = %d, err = %v", len([]rune(actor.Name)), err)
	}
	if _, err := (&ActorRequest{ID: "nope", Name: "x"}).actor(); err == nil {
		t.Fatal("invalid UUID accepted")
	}
}
