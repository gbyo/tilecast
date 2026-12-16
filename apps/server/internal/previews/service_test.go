package previews

import (
	"bytes"
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

type recordingNotifier struct {
	screenID uuid.UUID
	message  map[string]any
	calls    int
}

func (n *recordingNotifier) Notify(screenID uuid.UUID, message map[string]any) bool {
	n.calls++
	n.screenID = screenID
	n.message = message
	return true
}

func TestValidateUploadBounds(t *testing.T) {
	valid := Upload{
		CapturedAt:    time.Now(),
		PlayerVersion: "0.10.1",
		Width:         MaxWidth,
		Height:        MaxHeight,
		ContentType:   "image/jpeg",
		Data:          []byte{1},
	}
	if err := validateUpload(valid); err != nil {
		t.Fatalf("valid preview rejected: %v", err)
	}
	valid.Width = MaxWidth + 1
	if err := validateUpload(valid); !errors.Is(err, ErrInvalidUpload) {
		t.Fatalf("oversize dimensions error = %v", err)
	}
	valid.Width = MaxWidth
	valid.Data = make([]byte, MaxImageBytes+1)
	if err := validateUpload(valid); !errors.Is(err, ErrInvalidUpload) {
		t.Fatalf("oversize image error = %v", err)
	}
	failure := Upload{PlayerVersion: "0.10.1", FailureStatus: "sensitive_admin"}
	if err := validateUpload(failure); err != nil {
		t.Fatalf("failure report rejected: %v", err)
	}
}

func TestStartupFailureDoesNotExposeCachedPreview(t *testing.T) {
	for _, reason := range []string{"drm_display_unavailable", "renderer_startup_failed"} {
		if err := validateUpload(Upload{PlayerVersion: "0.26.0", FailureStatus: reason}); err != nil {
			t.Fatalf("startup failure report rejected: %v", err)
		}
		if previewImageVisible(reason) {
			t.Fatalf("startup failure %q exposes a previous preview", reason)
		}
	}
}

func TestPreviewLifecyclePostgreSQL(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer lockPool.Close()
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}

	organizationID := uuid.New()
	screenID := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(true,'Preview Test',$1)`, organizationID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Preview screen','android-tv','Test','Test','14','0.10.1',1920,1080,1,'en-US','UTC')`, screenID, organizationID, uuid.NewString()); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	notifier := &recordingNotifier{}
	service := NewService(pool, notifier)
	service.now = func() time.Time { return now }
	var historyTriggers []CaptureTrigger
	service.SetHistoryRecorder(func(_ context.Context, _ uuid.UUID, _ Upload, trigger CaptureTrigger) {
		historyTriggers = append(historyTriggers, trigger)
	})

	session, err := service.Renew(ctx, screenID, true)
	if err != nil {
		t.Fatalf("renew: %v", err)
	}
	if !session.Active || !session.CaptureNow || session.ExpiresAt == nil || !session.ExpiresAt.Equal(now.Add(LeaseDuration)) {
		t.Fatalf("unexpected session: %#v", session)
	}
	if notifier.screenID != screenID || notifier.message["type"] != "preview.session_changed" {
		t.Fatalf("preview notification was not sent: %#v", notifier)
	}
	playerSession, err := service.PlayerSession(ctx, screenID)
	if err != nil || !playerSession.Active || !playerSession.CaptureNow {
		t.Fatalf("player session = %#v, %v", playerSession, err)
	}

	image := []byte("bounded-preview-image")
	if err = service.RecordUpload(ctx, screenID, Upload{
		CapturedAt:    now,
		PlayerVersion: "0.10.1",
		Width:         960,
		Height:        540,
		ContentType:   "image/jpeg",
		Data:          image,
	}); err != nil {
		t.Fatalf("upload: %v", err)
	}
	if len(historyTriggers) != 1 || historyTriggers[0] != CaptureTriggerScheduled {
		t.Fatalf("initial history trigger = %#v, want scheduled", historyTriggers)
	}
	metadata, err := service.GetMetadata(ctx, screenID)
	if err != nil {
		t.Fatalf("metadata: %v", err)
	}
	if metadata.Status != "available" || !metadata.ImageAvailable || metadata.FileSize != len(image) || metadata.CapturedAt == nil {
		t.Fatalf("unexpected metadata: %#v", metadata)
	}
	stored, err := service.GetImage(ctx, screenID)
	if err != nil || !bytes.Equal(stored.Data, image) || stored.ContentType != "image/jpeg" {
		t.Fatalf("stored image = %#v, %v", stored, err)
	}

	// A healthy lease renewal does not force another capture.
	now = now.Add(10 * time.Second)
	if _, err = service.Renew(ctx, screenID, false); err != nil {
		t.Fatalf("healthy renewal: %v", err)
	}
	if notifier.calls != 1 {
		t.Fatalf("healthy renewal sent %d notifications, want 1", notifier.calls)
	}
	playerSession, err = service.PlayerSession(ctx, screenID)
	if err != nil || playerSession.CaptureNow {
		t.Fatalf("healthy renewal unexpectedly requested capture: %#v %v", playerSession, err)
	}

	// An overdue image is automatically re-requested. Repeated renewals do
	// not reset the request timestamp or storm a player that hasn't answered.
	now = now.Add(CaptureFreshness)
	if _, err = service.Renew(ctx, screenID, false); err != nil {
		t.Fatalf("overdue renewal: %v", err)
	}
	if notifier.calls != 2 {
		t.Fatalf("overdue renewal should send a wake, got %d", notifier.calls)
	}
	playerSession, err = service.PlayerSession(ctx, screenID)
	if err != nil || !playerSession.CaptureNow {
		t.Fatalf("overdue image was not re-requested: %#v %v", playerSession, err)
	}
	var requestedAt time.Time
	if err = pool.QueryRow(ctx, `SELECT capture_requested_at FROM screen_previews WHERE screen_id=$1`, screenID).Scan(&requestedAt); err != nil {
		t.Fatal(err)
	}
	now = now.Add(5 * time.Second)
	if _, err = service.Renew(ctx, screenID, false); err != nil {
		t.Fatalf("duplicate renewal: %v", err)
	}
	var duplicateRequestedAt time.Time
	if err = pool.QueryRow(ctx, `SELECT capture_requested_at FROM screen_previews WHERE screen_id=$1`, screenID).Scan(&duplicateRequestedAt); err != nil {
		t.Fatal(err)
	}
	if !requestedAt.Equal(duplicateRequestedAt) {
		t.Fatalf("duplicate renewals reset capture request: %s -> %s", requestedAt, duplicateRequestedAt)
	}
	if notifier.calls != 2 {
		t.Fatalf("duplicate renewal sent a wake, got %d", notifier.calls)
	}

	now = now.Add(CaptureRetryInterval)
	if _, err = service.Renew(ctx, screenID, false); err != nil {
		t.Fatalf("retry renewal: %v", err)
	}
	var retriedAt time.Time
	if err = pool.QueryRow(ctx, `SELECT capture_requested_at FROM screen_previews WHERE screen_id=$1`, screenID).Scan(&retriedAt); err != nil {
		t.Fatal(err)
	}
	if !retriedAt.After(requestedAt) {
		t.Fatalf("overdue pending request not retried: %s", retriedAt)
	}

	// Simulate the player responding to the retried request.
	if err = service.RecordUpload(ctx, screenID, Upload{
		CapturedAt:    now,
		PlayerVersion: "0.10.1",
		Width:         960,
		Height:        540,
		ContentType:   "image/jpeg",
		Data:          image,
	}); err != nil {
		t.Fatalf("recovery upload: %v", err)
	}
	if _, err = service.Renew(ctx, screenID, false); err != nil {
		t.Fatalf("post-recovery renewal: %v", err)
	}
	playerSession, err = service.PlayerSession(ctx, screenID)
	if err != nil || playerSession.CaptureNow {
		t.Fatalf("successful upload did not clear requested state: %#v %v", playerSession, err)
	}

	now = now.Add(CaptureInterval)
	if err = service.RecordUpload(ctx, screenID, Upload{PlayerVersion: "0.10.1", FailureStatus: "pixel_copy_failed"}); err != nil {
		t.Fatalf("failure upload: %v", err)
	}
	metadata, err = service.GetMetadata(ctx, screenID)
	if err != nil || metadata.Status != "capture_error" || !metadata.ImageAvailable || metadata.CaptureFailureStatus != "pixel_copy_failed" {
		t.Fatalf("failure metadata = %#v, %v", metadata, err)
	}
	assertListAgrees(t, service, screenID, metadata)
	if stored, err = service.GetImage(ctx, screenID); err != nil || !bytes.Equal(stored.Data, image) {
		t.Fatalf("a transient capture failure must retain the last successful image, got %#v %v", stored, err)
	}
	for _, reason := range []string{"drm_display_unavailable", "renderer_startup_failed"} {
		if err = service.RecordUpload(ctx, screenID, Upload{PlayerVersion: "0.10.1", FailureStatus: reason}); err != nil {
			t.Fatal(err)
		}
		metadata, err = service.GetMetadata(ctx, screenID)
		if err != nil || metadata.Status != "capture_error" || metadata.ImageAvailable || metadata.CaptureFailureStatus != reason {
			t.Fatalf("startup failure metadata = %#v, %v", metadata, err)
		}
		assertListAgrees(t, service, screenID, metadata)
		if _, err = service.GetImage(ctx, screenID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("startup failure leaked the cached image: %v", err)
		}
	}
	if err = service.RecordUpload(ctx, screenID, Upload{PlayerVersion: "0.10.1", FailureStatus: "unavailable"}); err != nil {
		t.Fatal(err)
	}
	metadata, err = service.GetMetadata(ctx, screenID)
	if err != nil || metadata.ImageAvailable {
		t.Fatalf("ambiguous legacy failure must hide the cached image: %#v %v", metadata, err)
	}
	assertListAgrees(t, service, screenID, metadata)
	if _, err = service.GetImage(ctx, screenID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ambiguous failure leaked the cached image: %v", err)
	}
	if err = service.RecordUpload(ctx, screenID, Upload{PlayerVersion: "0.10.1", FailureStatus: "sensitive_admin"}); err != nil {
		t.Fatal(err)
	}
	if _, err = service.GetImage(ctx, screenID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("protected failure leaked the cached image: %v", err)
	}
	if metadata, err = service.GetMetadata(ctx, screenID); err != nil || metadata.Status != "unavailable" {
		t.Fatalf("protected metadata = %#v, %v", metadata, err)
	}
	assertListAgrees(t, service, screenID, metadata)
	if listed, err := service.ListMetadata(ctx, []uuid.UUID{uuid.New()}); err != nil || len(listed) != 0 {
		t.Fatalf("an unknown screen must have no entry: %#v %v", listed, err)
	}

	now = now.Add(time.Second)
	if _, err = service.RenewManual(ctx, screenID, true); err != nil {
		t.Fatalf("manual renew: %v", err)
	}
	if err = service.RecordUpload(ctx, screenID, Upload{
		CapturedAt:    now,
		PlayerVersion: "0.10.1",
		Width:         960,
		Height:        540,
		ContentType:   "image/jpeg",
		Data:          image,
	}); err != nil {
		t.Fatalf("manual upload: %v", err)
	}
	if got := historyTriggers[len(historyTriggers)-1]; got != CaptureTriggerManual {
		t.Fatalf("manual history trigger = %q, want manual", got)
	}

	var rows int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM screen_previews WHERE screen_id=$1`, screenID).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("preview row count=%d err=%v", rows, err)
	}
	if _, err = service.Renew(ctx, uuid.New(), true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown screen renew error = %v", err)
	}
}

// assertListAgrees checks that the screen list's bulk read classifies a
// screen exactly as the single read does.
func assertListAgrees(t *testing.T, service *Service, screenID uuid.UUID, single Metadata) {
	t.Helper()
	listed, err := service.ListMetadata(context.Background(), []uuid.UUID{screenID})
	if err != nil {
		t.Fatalf("list metadata: %v", err)
	}
	got, ok := listed[screenID]
	if !ok {
		t.Fatalf("list metadata has no entry for %s", screenID)
	}
	if got.Status != single.Status || got.ImageAvailable != single.ImageAvailable ||
		got.CaptureFailureStatus != single.CaptureFailureStatus || !equalTime(got.CapturedAt, single.CapturedAt) {
		t.Fatalf("list metadata %#v differs from single read %#v", got, single)
	}
}

func equalTime(a, b *time.Time) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Equal(*b)
}
