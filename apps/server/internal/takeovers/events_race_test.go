package takeovers

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/coreevents"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// orderSink records the core events in the order producers emit them.
type orderSink struct {
	mu    sync.Mutex
	order []string
}

func (s *orderSink) Emit(_ context.Context, _ pgx.Tx, event coreevents.Event) error {
	payload, _ := event.Payload.(coreevents.Takeover)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.order = append(s.order, event.Name+" "+payload.TakeoverID.String())
	return nil
}

// TestCancelDuringActivationNeverSuspendsAnEndedTakeover cancels a Takeover
// while a stronger activation on its screen has read where it shows but has
// not finished. The test holds the activation there with a lock on the
// screen row that its target insert must check. The cancellation waits for
// the activation, so takeover.suspended@1 never follows the Takeover's
// takeover.ended@1.
func TestCancelDuringActivationNeverSuspendsAnEndedTakeover(t *testing.T) {
	f := newTakeoverFixture(t)
	ctx := context.Background()
	now := time.Now().UTC()
	weak, _ := f.activate(t, plugin.ScreenTargets{ScreenIDs: []uuid.UUID{f.screenA}}, f.playlist, now, now.Add(time.Hour))
	sink := &orderSink{}
	f.service.SetEvents(sink)

	blocker, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer blocker.Rollback(ctx) //nolint:errcheck
	if _, err = blocker.Exec(ctx, `SELECT id FROM screens WHERE id=$1 FOR UPDATE`, f.screenA); err != nil {
		t.Fatal(err)
	}
	activated := make(chan error, 1)
	go func() {
		tx, err := f.pool.Begin(ctx)
		if err != nil {
			activated <- err
			return
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		if _, _, err = f.service.ActivateInTx(ctx, tx, plugin.TakeoverRequest{
			Class: plugin.TakeoverEmergency, Name: "Strong", PlaylistID: f.playlist,
			Targets: plugin.ScreenTargets{ScreenIDs: []uuid.UUID{f.screenA}}, ActivatedBy: f.userID,
			ActivatedAt: now, ExpiresAt: now.Add(time.Hour),
		}); err != nil {
			activated <- err
			return
		}
		activated <- tx.Commit(ctx)
	}()
	// Wait until the activation is held at its target insert.
	for deadline := time.Now().Add(10 * time.Second); ; {
		var held bool
		if err := f.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO takeover_targets%')`).Scan(&held); err != nil {
			t.Fatal(err)
		}
		if held {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the activation never reached its target insert")
		}
		time.Sleep(10 * time.Millisecond)
	}

	cancelled := make(chan error, 1)
	go func() {
		tx, err := f.pool.Begin(ctx)
		if err != nil {
			cancelled <- err
			return
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		if _, err = f.service.CancelInTx(ctx, tx, weak.ID, f.userID, "Done"); err != nil {
			cancelled <- err
			return
		}
		cancelled <- tx.Commit(ctx)
	}()
	// A cancellation that can commit now does so well inside this wait.
	waited := false
	select {
	case err := <-cancelled:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		waited = true
	}
	if err := blocker.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-activated; err != nil {
		t.Fatal(err)
	}
	if waited {
		if err := <-cancelled; err != nil {
			t.Fatal(err)
		}
	}

	sink.mu.Lock()
	defer sink.mu.Unlock()
	ended := -1
	for i, entry := range sink.order {
		switch entry {
		case plugin.CoreTakeoverEnded + " " + weak.ID.String():
			ended = i
		case plugin.CoreTakeoverSuspended + " " + weak.ID.String():
			if ended >= 0 {
				t.Fatalf("takeover.suspended@1 followed takeover.ended@1: %v", sink.order)
			}
		}
	}
	if ended < 0 {
		t.Fatalf("the cancellation emitted no takeover.ended@1: %v", sink.order)
	}
}
