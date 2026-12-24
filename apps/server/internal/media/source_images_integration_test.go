package media

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

// TestFeedPicturesAreStoredServedAndDiscarded follows one picture from the feed to
// a Player's download, and back to nothing after the feed drops its story.
func TestFeedPicturesAreStoredServedAndDiscarded(t *testing.T) {
	ctx, pool, userID := setupContributionDB(t)
	storage, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, storage, Config{MaxUploadBytes: 1 << 20, SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 5 * time.Second, MaximumBytes: 1 << 20, MaximumRedirects: 3, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})

	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 64, 36))); err != nil {
		t.Fatal(err)
	}
	var downloads atomic.Int32
	publisher := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		if r.URL.Path == "/page.png" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = io.WriteString(w, "<html>not a picture</html>")
			return
		}
		_, _ = w.Write(picture.Bytes())
	}))
	defer publisher.Close()
	service.imageTLS = publisher.Client().Transport.(*http.Transport).TLSClientConfig

	var body atomic.Value
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/rss+xml")
		_, _ = io.WriteString(w, body.Load().(string))
	}))
	defer feed.Close()
	item := func(title, address string) string {
		return fmt.Sprintf(`<item><title>%s</title><enclosure url="%s" type="image/png"/></item>`, title, address)
	}
	rss := func(items ...string) string {
		return `<rss version="2.0"><channel><title>City Wire</title>` + strings.Join(items, "") + `</channel></rss>`
	}
	body.Store(rss(item("Trail", publisher.URL+"/trail.png"), item("Trail again", publisher.URL+"/trail.png"), item("Broken", publisher.URL+"/page.png")))

	config := StructuredSourceConfig{URL: feed.URL, Presentation: "list", MaxItems: 10, Fields: StructuredFields{Title: true}, Sort: "source", RefreshIntervalSeconds: 3600, StalenessLimitHours: 168, EmptyState: "No items", DownloadImages: true}
	raw, _ := json.Marshal(config)
	if _, err := service.CreateDataSource(ctx, userID, DataSourceInput{Provider: "json", Name: "Records", Configuration: raw}); err == nil {
		t.Fatal("a JSON source accepted downloadImages")
	}
	source, err := service.CreateDataSource(ctx, userID, DataSourceInput{Provider: "rss", Name: "News", Configuration: raw})
	if err != nil {
		t.Fatal(err)
	}
	worker := NewDataSourceRefreshWorker(service, nil)
	refresh := func() {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE data_source_refresh_states SET next_refresh_at=now() WHERE data_source_id=$1`, source.ID); err != nil {
			t.Fatal(err)
		}
		if worked, err := worker.runOne(ctx); err != nil || !worked {
			t.Fatalf("refresh worked=%t err=%v", worked, err)
		}
	}
	records := func() TypedRecordData {
		t.Helper()
		projected, err := service.PlayerTypedDataSourceConfiguration(ctx, source.ID, "rss", source.Configuration)
		if err != nil {
			t.Fatal(err)
		}
		var typed TypedRecordData
		if err := json.Unmarshal(projected, &typed); err != nil {
			t.Fatal(err)
		}
		return typed
	}

	refresh()
	var assetID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT asset_id FROM data_source_images WHERE data_source_id=$1 AND asset_id IS NOT NULL`, source.ID).Scan(&assetID); err != nil {
		t.Fatal(err)
	}
	var failure string
	if err := pool.QueryRow(ctx, `SELECT failure_code FROM data_source_images WHERE data_source_id=$1 AND asset_id IS NULL`, source.ID).Scan(&failure); err != nil || failure != "invalid_image" {
		t.Fatalf("failure %q, err %v", failure, err)
	}
	if got := records().Records[0].Values["picture"]; got != "" {
		t.Fatalf("an unprocessed picture was projected: %q", got)
	}
	var soon bool
	if err := pool.QueryRow(ctx, `SELECT next_refresh_at BETWEEN now()+interval '4 minutes' AND now()+interval '6 minutes' FROM data_source_refresh_states WHERE data_source_id=$1`, source.ID).Scan(&soon); err != nil || !soon {
		t.Fatalf("the refresh does not look again at the minimum refresh interval: %v", err)
	}

	// Media processing gives up on the picture. A refresh tries it again, but
	// only after the retry delay.
	if _, err := pool.Exec(ctx, `UPDATE assets SET processing_status='failed' WHERE id=$1`, assetID); err != nil {
		t.Fatal(err)
	}
	refresh()
	if got := downloads.Load(); got != 2 {
		t.Fatalf("%d downloads: a failed picture has no retry delay", got)
	}
	if _, err := pool.Exec(ctx, `UPDATE data_source_images SET attempted_at=attempted_at-interval '7 hours' WHERE asset_id=$1`, assetID); err != nil {
		t.Fatal(err)
	}
	refresh()
	failed := assetID
	if err := pool.QueryRow(ctx, `SELECT asset_id FROM data_source_images WHERE data_source_id=$1 AND asset_id IS NOT NULL`, source.ID).Scan(&assetID); err != nil || assetID == failed {
		t.Fatalf("a failed picture was not stored again: %v", err)
	}
	var discarded bool
	if err := pool.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM assets WHERE id=$1`, failed).Scan(&discarded); err != nil || !discarded {
		t.Fatalf("the failed picture stays: %v", err)
	}

	for _, status := range []string{"inspecting", "processing", "ready"} {
		if _, err := pool.Exec(ctx, `UPDATE assets SET processing_status=$2 WHERE id=$1`, assetID, status); err != nil {
			t.Fatal(err)
		}
	}
	refresh()
	typed := records()
	if typed.Records[0].Values["picture"] != assetID.String() || typed.Records[1].Values["picture"] != assetID.String() || typed.Records[2].Values["picture"] != "" {
		t.Fatalf("projected pictures: %+v", typed.Records)
	}
	if got := downloads.Load(); got != 3 {
		t.Fatalf("%d downloads for two addresses, one of them again", got)
	}
	previewed, err := service.PreviewDataSourceByID(ctx, source.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := previewed.(StructuredPreview).Configuration.Data.Records; got[0].ImageAssetID != assetID.String() || got[2].ImageAssetID != "" {
		t.Fatalf("previewed pictures: %+v", got)
	}
	if got := downloads.Load(); got != 3 {
		t.Fatalf("the preview downloaded pictures: %d", got)
	}
	var variantID uuid.UUID
	if err := pool.QueryRow(ctx, `UPDATE asset_variants SET player_compatible=TRUE WHERE asset_id=$1 RETURNING id`, assetID).Scan(&variantID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Delivery(ctx, assetID, variantID); err != nil {
		t.Fatalf("a Player cannot fetch the picture: %v", err)
	}
	if _, err := service.GetAsset(ctx, assetID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the picture is visible in the Media library: %v", err)
	}

	// The story leaves the feed. The picture stays for a day, then goes.
	body.Store(rss(`<item><title>No picture</title></item>`))
	refresh()
	if discarded, err := service.CollectSourceImages(ctx); err != nil || discarded != 0 {
		t.Fatalf("discarded %d within the grace period, err %v", discarded, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE data_source_images SET orphaned_at=orphaned_at-interval '2 days'`); err != nil {
		t.Fatal(err)
	}
	// A refresh on another Server names the picture again while the collector
	// is at work. The collector must leave the picture alone.
	other, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback(ctx) //nolint:errcheck
	if _, err := other.Exec(ctx, `UPDATE data_source_images SET orphaned_at=NULL WHERE asset_id=$1`, assetID); err != nil {
		t.Fatal(err)
	}
	type collected struct {
		discarded int
		err       error
	}
	collector := make(chan collected, 1)
	go func() {
		discarded, err := service.CollectSourceImages(ctx)
		collector <- collected{discarded, err}
	}()
	waiting := false
	for deadline := time.Now().Add(10 * time.Second); !waiting && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'DELETE FROM data_source_images%')`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
	}
	if !waiting {
		t.Fatal("the collector did not wait for the refresh")
	}
	if err := other.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-collector; got.err != nil || got.discarded != 0 {
		t.Fatalf("discarded %d pictures in use again, err %v", got.discarded, got.err)
	}
	if _, err := service.Delivery(ctx, assetID, variantID); err != nil {
		t.Fatalf("the collector discarded a picture in use again: %v", err)
	}

	if _, err := pool.Exec(ctx, `UPDATE data_source_images SET orphaned_at=now()-interval '2 days'`); err != nil {
		t.Fatal(err)
	}
	if discarded, err := service.CollectSourceImages(ctx); err != nil || discarded != 1 {
		t.Fatalf("discarded %d, err %v", discarded, err)
	}
	if _, err := service.Delivery(ctx, assetID, variantID); err == nil {
		t.Fatal("a discarded picture is still served")
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM data_source_images`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d picture rows left, err %v", left, err)
	}
}

func TestSourceImageAddressesStayOnHTTPS(t *testing.T) {
	service := &Service{cfg: Config{SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: time.Second, MaximumRedirects: 3}}}
	plain := httptest.NewServer(http.NotFoundHandler())
	defer plain.Close()
	if _, code := service.fetchSourceImage(t.Context(), plain.URL+"/a.png"); code != "address_refused" {
		t.Fatalf("plain HTTP: %q", code)
	}
	secure := httptest.NewTLSServer(http.RedirectHandler(plain.URL+"/a.png", http.StatusFound))
	defer secure.Close()
	service.imageTLS = secure.Client().Transport.(*http.Transport).TLSClientConfig
	if _, code := service.fetchSourceImage(t.Context(), secure.URL+"/a.png"); code != "fetch_failed" {
		t.Fatalf("redirect to plain HTTP: %q", code)
	}
	service.cfg.SourceFetch.AllowPrivateNetworks = false
	if _, code := service.fetchSourceImage(t.Context(), secure.URL+"/a.png"); code != "address_refused" {
		t.Fatalf("private address: %q", code)
	}
}
