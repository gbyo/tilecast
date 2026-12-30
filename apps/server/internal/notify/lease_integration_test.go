package notify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

func newLeaseService(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	if err := database.Migrate(ctx, url); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err = pool.Exec(ctx, `DELETE FROM notification_deliveries`); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO notification_deliveries(id,event_key,category,channel,target,next_attempt_at)
		VALUES($1,'lease-test','backup','webhook','target',now()-interval '1 minute')`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	cfg := DefaultConfig()
	return &Service{db: pool, cfg: cfg, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}, pool
}

// A worker whose lease expired must not overwrite the result of the worker
// that claimed the row after it.
func TestExpiredLeaseCannotOverwriteNewerResult(t *testing.T) {
	s, pool := newLeaseService(t)
	ctx := context.Background()

	stale, err := s.claimDue(ctx)
	if err != nil || len(stale) != 1 {
		t.Fatalf("first claim: %v, %d rows", err, len(stale))
	}
	if again, _ := s.claimDue(ctx); len(again) != 0 {
		t.Fatalf("a leased row was claimed twice")
	}
	// The first worker's lease runs out.
	if _, err = pool.Exec(ctx, `UPDATE notification_deliveries SET next_attempt_at=now()-interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	fresh, err := s.claimDue(ctx)
	if err != nil || len(fresh) != 1 {
		t.Fatalf("second claim: %v, %d rows", err, len(fresh))
	}
	s.markSent(ctx, fresh)

	s.failAll(ctx, stale, errors.New("late failure"), false)
	s.markSent(ctx, stale)
	s.cancel(ctx, stale[0], "late cancel")

	var status, lastError string
	var attempts int
	if err = pool.QueryRow(ctx, `SELECT status,attempts,last_error FROM notification_deliveries`).Scan(&status, &attempts, &lastError); err != nil {
		t.Fatal(err)
	}
	if status != "sent" || attempts != 1 || lastError != "" {
		t.Fatalf("status=%q attempts=%d last_error=%q, want the newer worker's sent result", status, attempts, lastError)
	}
}

// Rows a batch never attempted are due again at once, and only for the worker
// that still holds the lease.
func TestReleaseReturnsUnattemptedRows(t *testing.T) {
	s, _ := newLeaseService(t)
	ctx := context.Background()
	claimed, err := s.claimDue(ctx)
	if err != nil || len(claimed) != 1 {
		t.Fatalf("claim: %v, %d rows", err, len(claimed))
	}
	s.release(claimed)
	again, err := s.claimDue(ctx)
	if err != nil || len(again) != 1 {
		t.Fatalf("released row was not due again: %v, %d rows", err, len(again))
	}
	s.release(claimed) // stale lease: must not release the new claim
	if third, _ := s.claimDue(ctx); len(third) != 0 {
		t.Fatalf("a stale release freed a row held by another worker")
	}
}

type deliveryState struct {
	status, lastError string
	attempts          int
	due               bool
}

func readDelivery(t *testing.T, pool *pgxpool.Pool) deliveryState {
	t.Helper()
	var state deliveryState
	if err := pool.QueryRow(context.Background(), `SELECT status,attempts,last_error,next_attempt_at<=now() FROM notification_deliveries`).
		Scan(&state.status, &state.attempts, &state.lastError, &state.due); err != nil {
		t.Fatal(err)
	}
	return state
}

type postFunc func(context.Context, WebhookTarget, []byte) error

func (f postFunc) Post(ctx context.Context, target WebhookTarget, payload []byte) error {
	return f(ctx, target, payload)
}

// queueWebhook points the queued delivery at a webhook that exists.
func queueWebhook(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	id := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Notify Test',$1) ON CONFLICT DO NOTHING`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO notification_webhooks(id,organization_id,name,url,signing_secret) SELECT $1,id,'Lease test','https://hooks.example.org/x','secret' FROM organization_settings`, id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM notification_webhooks WHERE id=$1`, id) })
	if _, err := pool.Exec(ctx, `UPDATE notification_deliveries SET target=$1`, id.String()); err != nil {
		t.Fatal(err)
	}
}

// The worker context is cancelled when the Server stops. The outcome of a send
// that already finished is still recorded, so no other worker repeats it.
func TestResultIsRecordedAfterShutdown(t *testing.T) {
	for _, test := range []struct {
		name string
		post func(context.CancelFunc) postFunc
		want deliveryState
	}{
		{"a finished send is not repeated", func(stop context.CancelFunc) postFunc {
			return func(context.Context, WebhookTarget, []byte) error { stop(); return nil }
		}, deliveryState{status: "sent", attempts: 1}},
		{"a refused send counts as an attempt", func(stop context.CancelFunc) postFunc {
			return func(context.Context, WebhookTarget, []byte) error { stop(); return errors.New("receiver answered 500") }
		}, deliveryState{status: "pending", attempts: 1, lastError: "receiver answered 500"}},
		{"an interrupted send is due again", func(stop context.CancelFunc) postFunc {
			return func(ctx context.Context, _ WebhookTarget, _ []byte) error {
				stop()
				return fmt.Errorf("posting: %w", ctx.Err())
			}
		}, deliveryState{status: "pending", due: true}},
	} {
		t.Run(test.name, func(t *testing.T) {
			s, pool := newLeaseService(t)
			queueWebhook(t, pool)
			ctx, stop := context.WithCancel(context.Background())
			defer stop()
			s.webhooks = test.post(stop)
			claimed, err := s.claimDue(ctx)
			if err != nil || len(claimed) != 1 {
				t.Fatalf("claim: %v, %d rows", err, len(claimed))
			}
			s.deliverWebhook(ctx, claimed[0])
			got := readDelivery(t, pool)
			if test.want.status == "sent" {
				got.due = false
			}
			if got != test.want {
				t.Fatalf("got %+v, want %+v", got, test.want)
			}
		})
	}
}

// Only a missing or disabled webhook cancels a delivery. A failed lookup says
// nothing about the webhook, so the row is due again.
func TestWebhookLookupErrorDoesNotCancelDelivery(t *testing.T) {
	s, pool := newLeaseService(t)
	queueWebhook(t, pool)
	s.webhooks = postFunc(func(context.Context, WebhookTarget, []byte) error {
		t.Error("nothing must be sent without the webhook's address")
		return nil
	})
	claimed, err := s.claimDue(context.Background())
	if err != nil || len(claimed) != 1 {
		t.Fatalf("claim: %v, %d rows", err, len(claimed))
	}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	s.deliverWebhook(ctx, claimed[0])
	if got := readDelivery(t, pool); got != (deliveryState{status: "pending", due: true}) {
		t.Fatalf("a failed lookup left %+v", got)
	}

	if _, err = pool.Exec(context.Background(), `UPDATE notification_webhooks SET enabled=FALSE`); err != nil {
		t.Fatal(err)
	}
	if claimed, err = s.claimDue(context.Background()); err != nil || len(claimed) != 1 {
		t.Fatalf("second claim: %v, %d rows", err, len(claimed))
	}
	s.deliverWebhook(context.Background(), claimed[0])
	if got := readDelivery(t, pool); got.status != "cancelled" {
		t.Fatalf("a disabled webhook left %+v", got)
	}
}

// A retried notification still says when the condition happened, not when the
// receiver finally answered.
func TestWebhookReportsWhenTheEventHappened(t *testing.T) {
	s, pool := newLeaseService(t)
	queueWebhook(t, pool)
	want := time.Date(2026, 3, 4, 12, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(context.Background(), `UPDATE notification_deliveries SET occurred_at=$1`, want); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		OccurredAt time.Time `json:"occurredAt"`
	}
	s.webhooks = postFunc(func(_ context.Context, _ WebhookTarget, payload []byte) error { return json.Unmarshal(payload, &sent) })
	claimed, err := s.claimDue(context.Background())
	if err != nil || len(claimed) != 1 {
		t.Fatalf("claim: %v, %d rows", err, len(claimed))
	}
	s.deliverWebhook(context.Background(), claimed[0])
	if !sent.OccurredAt.Equal(want) {
		t.Fatalf("occurredAt = %v, want %v", sent.OccurredAt, want)
	}
}
