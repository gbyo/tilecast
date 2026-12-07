package media

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"io"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// uploadPoolService returns a media service whose pool holds exactly maxConns
// connections, so a path that needs a second one while it keeps the first hangs.
func uploadPoolService(t *testing.T, maxConns int32) (*Service, *pgxpool.Pool, uuid.UUID, []byte) {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lockPool.Close)
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lock.Release)
	if _, err := lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) }) //nolint:errcheck
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = maxConns
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, `TRUNCATE media_jobs,upload_sessions,asset_variants,assets,audit_logs,users,organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Upload Pool", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	storage, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var content bytes.Buffer
	if err := png.Encode(&content, image.NewRGBA(image.Rect(0, 0, 16, 9))); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, storage, Config{MaxUploadBytes: 1 << 20, ReservedFreeBytes: 1, Workers: 1})
	return service, pool, owner.User.ID, content.Bytes()
}

func TestUploadsThatFinishTogetherDoNotDeadlockThePool(t *testing.T) {
	service, _, owner, content := uploadPoolService(t, 2)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const uploads = 8
	ids := make([]uuid.UUID, uploads)
	for i := range ids {
		upload, err := service.CreateUpload(ctx, owner, FullAccess(owner), nil, "poster.png", "image/png", int64(len(content)))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := service.AppendUpload(ctx, upload.ID, owner, 0, bytes.NewReader(content)); err != nil {
			t.Fatal(err)
		}
		ids[i] = upload.ID
	}
	var group sync.WaitGroup
	results := make([]error, uploads)
	for i, id := range ids {
		group.Add(1)
		go func() {
			defer group.Done()
			_, results[i] = service.FinalizeUpload(ctx, id, owner)
		}()
	}
	group.Wait()
	for i, err := range results {
		if err != nil {
			t.Fatalf("upload %d: %v", i, err)
		}
	}
}

func TestSlowUploadHoldsNoDatabaseConnection(t *testing.T) {
	service, pool, owner, content := uploadPoolService(t, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	upload, err := service.CreateUpload(ctx, owner, FullAccess(owner), nil, "poster.png", "image/png", int64(len(content)))
	if err != nil {
		t.Fatal(err)
	}
	reader, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		_, err := service.AppendUpload(ctx, upload.ID, owner, 0, reader)
		done <- err
	}()
	// The write returns once the append reads it, so the transfer is in progress.
	if _, err := writer.Write(content[:1]); err != nil {
		t.Fatal(err)
	}
	queryCtx, cancelQuery := context.WithTimeout(ctx, 3*time.Second)
	defer cancelQuery()
	var one int
	if err := pool.QueryRow(queryCtx, `SELECT 1`).Scan(&one); err != nil {
		t.Fatalf("the only connection is held during the transfer: %v", err)
	}
	if _, err := writer.Write(content[1:]); err != nil {
		t.Fatal(err)
	}
	_ = writer.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := service.FinalizeUpload(ctx, upload.ID, owner); err != nil {
		t.Fatal(err)
	}
	cancelled, err := service.CreateUpload(ctx, owner, FullAccess(owner), nil, "poster.png", "image/png", int64(len(content)))
	if err != nil {
		t.Fatal(err)
	}
	if err := service.CancelUpload(ctx, cancelled.ID, owner); err != nil {
		t.Fatal(err)
	}
}

func TestChunkThatOutlivesItsCancellationLeavesNoFile(t *testing.T) {
	service, _, owner, content := uploadPoolService(t, 2)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	upload, err := service.CreateUpload(ctx, owner, FullAccess(owner), nil, "poster.png", "image/png", int64(len(content)))
	if err != nil {
		t.Fatal(err)
	}
	reader, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		_, err := service.AppendUpload(ctx, upload.ID, owner, 0, reader)
		done <- err
	}()
	if _, err := writer.Write(content[:1]); err != nil {
		t.Fatal(err)
	}
	if err := service.CancelUpload(ctx, upload.ID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Write(content[1:]); err != nil {
		t.Fatal(err)
	}
	_ = writer.Close()
	if err := <-done; !errors.Is(err, ErrUploadUnavailable) {
		t.Fatalf("append after cancel = %v, want ErrUploadUnavailable", err)
	}
	if _, err := service.storage.Stat(UploadKey(upload.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temporary file after cancel: %v", err)
	}
}

func TestLongAccentedFilenameFinalizes(t *testing.T) {
	service, _, owner, content := uploadPoolService(t, 2)
	ctx := context.Background()
	// Byte 180 falls inside a two-byte character.
	name := "a" + strings.Repeat("é", 120) + ".png"
	upload, err := service.CreateUpload(ctx, owner, FullAccess(owner), nil, name, "image/png", int64(len(content)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.AppendUpload(ctx, upload.ID, owner, 0, bytes.NewReader(content)); err != nil {
		t.Fatal(err)
	}
	asset, err := service.FinalizeUpload(ctx, upload.ID, owner)
	if err != nil {
		t.Fatal(err)
	}
	if want := "a" + strings.Repeat("é", 89); asset.Name != want {
		t.Fatalf("name = %q", asset.Name)
	}
}
