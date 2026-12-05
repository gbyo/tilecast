package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/outbound/outboundtest"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplemoderation"
)

// promoteCaller routes the one service the sample hook calls to the host,
// with the moderation scope the invocation carries.
type promoteCaller struct{ service *Service }

func (c promoteCaller) CallBundled(ctx context.Context, call BundledCall) (json.RawMessage, error) {
	if call.Operation != "moderation.promote@1/promote" {
		return nil, &plugin.ServiceDenial{Kind: "unknown_operation", Message: call.Operation}
	}
	var input plugin.ModerationPromotion
	if err := json.Unmarshal(call.Input, &input); err != nil {
		return nil, err
	}
	asset, err := c.service.PromoteModeration(ctx, call.PluginID, input, call.Moderation)
	if err != nil {
		return nil, &plugin.ServiceError{Code: "refused", Message: err.Error()}
	}
	return json.Marshal(asset)
}

func moderationState(t *testing.T, env installationEnvironment, itemID string) (state string, pending bool) {
	t.Helper()
	if err := env.pool.QueryRow(env.ctx, `SELECT state,takedown_pending FROM plugin_moderation_items WHERE plugin_id=$1 AND item_id=$2`,
		samplemoderation.ID, itemID).Scan(&state, &pending); err != nil {
		t.Fatal(err)
	}
	return state, pending
}

// Moderation end to end: submission bounds, image import, a decision that
// is recorded only after the hook succeeds, promotion inside the hook,
// takedown with revocation and a retried hook, expiry, and retention.
func TestModerationQueue(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_moderation_items, plugin_feed_blobs, plugin_revoked_feed_digests, plugin_deliveries CASCADE`); err != nil {
			t.Fatal(err)
		}
		ring, _, err := pluginsecrets.LoadOrCreate(filepath.Join(t.TempDir(), "kek.json"))
		if err != nil {
			t.Fatal(err)
		}
		storage, err := media.NewLocalStorage(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		library := media.NewService(env.pool, storage, media.Config{})
		network := outboundtest.NewNetwork(t, "photos.example.com")
		network.Resolver.Answer("photos.example.com", feedImageAddress)
		images := &imageServer{bodies: map[string][]byte{}, types: map[string]string{}, fetches: map[string]int{}}
		images.set("/a.png", pngBytes(t, 40), "image/png")
		network.HTTPS(feedImageAddress, images)
		engine := outbound.New(outbound.Options{Resolver: network.Resolver, Dialer: network.Dialer, RootCAs: network.Roots})
		clock := &steppedClock{now: time.Now().UTC().Truncate(time.Second)}
		sample := samplemoderation.New()
		sample.Promote = true
		service := NewService(env.pool, nil, WithPlugins(sample), WithClock(clock), WithOutbound(engine),
			WithAttachments(library), WithSecrets(pluginsecrets.NewStore(env.pool, ring, nil)))
		service.SetServiceCaller(promoteCaller{service: service})
		if _, _, err := service.Install(env.ctx, samplemoderation.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		connection, err := service.CreateConnection(env.ctx, samplemoderation.ID, env.userID, ConnectionWrite{Definition: "photos", Name: str("Photos")})
		if err != nil {
			t.Fatal(err)
		}
		submit := func(id string, media ...string) (plugin.ModerationItem, error) {
			return service.SubmitModeration(env.ctx, samplemoderation.ID, plugin.ModerationSubmission{Queue: "photos", ItemID: id,
				Fields: map[string]any{"caption": "Spring fair " + id, "email": "parent@example.org"}, Media: media, Connection: connection.ID})
		}

		// Submission: bounds, a repeated ID, and a full queue.
		if _, err := submit("a", "https://photos.example.com/a.png"); err != nil {
			t.Fatal(err)
		}
		if again, err := submit("a"); err != nil || again.State != plugin.ModerationPending {
			t.Fatalf("repeated item = %+v, %v", again, err)
		}
		for name, input := range map[string]plugin.ModerationSubmission{
			"plain http":    {Queue: "photos", ItemID: "x", Media: []string{"http://photos.example.com/a.png"}, Connection: connection.ID},
			"five images":   {Queue: "photos", ItemID: "x", Media: []string{"https://a/1", "https://a/2", "https://a/3", "https://a/4", "https://a/5"}, Connection: connection.ID},
			"no connection": {Queue: "photos", ItemID: "x", Media: []string{"https://photos.example.com/a.png"}},
			"unknown field": {Queue: "photos", ItemID: "x", Fields: map[string]any{"other": "value"}},
			"long caption":  {Queue: "photos", ItemID: "x", Fields: map[string]any{"caption": strings.Repeat("c", 201)}},
			"unknown queue": {Queue: "missing", ItemID: "x"},
			"long item ID":  {Queue: "photos", ItemID: strings.Repeat("i", 81)},
		} {
			if _, err := service.SubmitModeration(env.ctx, samplemoderation.ID, input); !errors.Is(err, ErrModerationInvalid) {
				t.Errorf("%s: %v", name, err)
			}
		}
		for _, id := range []string{"b", "c"} {
			if _, err := submit(id); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := submit("d"); !errors.Is(err, ErrModerationQueueFull) {
			t.Fatalf("a fourth pending item = %v", err)
		}
		if item, err := service.WithdrawModeration(env.ctx, samplemoderation.ID, plugin.ModerationItemRef{Queue: "photos", ItemID: "c"}); err != nil || item.State != plugin.ModerationWithdrawn {
			t.Fatalf("withdraw = %+v, %v", item, err)
		}
		if _, err := service.WithdrawModeration(env.ctx, samplemoderation.ID, plugin.ModerationItemRef{Queue: "photos", ItemID: "c"}); !errors.Is(err, ErrModerationNotPending) {
			t.Fatalf("second withdraw = %v", err)
		}

		// The image imports after the commit and stays while the item holds it.
		if ran, err := service.RunModerationImports(env.ctx); err != nil || ran != 1 {
			t.Fatalf("imports = %d, %v", ran, err)
		}
		views, err := service.ModerationItems(env.ctx, samplemoderation.ID, "photos", "", "")
		// Items submitted in the same second keep a stable order by their
		// host ID, so look the item up rather than assume a position.
		withImage := slices.IndexFunc(views, func(view ModerationItemView) bool { return view.ItemID == "a" })
		if err != nil || len(views) != 2 || withImage < 0 || len(views[withImage].Media) != 1 || views[withImage].Media[0].Status != "ready" {
			t.Fatalf("pending items = %+v, %v", views, err)
		}
		clock.Set(clock.Now().Add(25 * time.Hour))
		if _, err := service.CollectFeedAssets(env.ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := service.CollectFeedAssets(env.ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := service.ModerationMediaAsset(env.ctx, samplemoderation.ID, "photos", "a", 0); err != nil {
			t.Fatalf("a pending item's image was discarded: %v", err)
		}

		// A failed hook records nothing; the decision then succeeds.
		reviewer := ModerationReviewer{UserID: env.userID, Role: "owner"}
		sample.SetFail(true)
		results, err := service.DecideModeration(env.ctx, samplemoderation.ID, "photos", reviewer, []ModerationDecisionInput{{ItemID: "a", Decision: plugin.ModerationApproved}})
		if err != nil || len(results) != 1 || results[0].Code != ModerationCodeHookFailed {
			t.Fatalf("failed hook = %+v, %v", results, err)
		}
		if state, _ := moderationState(t, env, "a"); state != plugin.ModerationPending {
			t.Fatalf("a failed hook recorded %s", state)
		}
		_, provisional := sample.Snapshot()
		var playable bool
		if len(provisional) != 1 {
			t.Fatalf("failed hook did not promote provisionally: %+v", provisional)
		}
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS(SELECT 1 FROM plugin_playable_feed_blobs WHERE asset_id=$1)`, provisional[0].AssetID).Scan(&playable); err != nil || playable {
			t.Fatalf("failed approval exposed media: %v %v", playable, err)
		}
		sample.SetFail(false)
		results, err = service.DecideModeration(env.ctx, samplemoderation.ID, "photos", reviewer, []ModerationDecisionInput{
			{ItemID: "a", Decision: plugin.ModerationApproved, Note: "Looks good"},
			{ItemID: "b", Decision: plugin.ModerationRejected},
			{ItemID: "c", Decision: plugin.ModerationApproved},
			{ItemID: "missing", Decision: plugin.ModerationApproved},
		})
		if err != nil || len(results) != 4 || results[0].State != plugin.ModerationApproved || results[1].State != plugin.ModerationRejected ||
			results[2].Code != ModerationCodeNotPending || results[3].Code != ModerationCodeNotFound {
			t.Fatalf("decisions = %+v, %v", results, err)
		}
		decisions, promoted := sample.Snapshot()
		if len(decisions) != 2 || decisions[0].Fields["email"] != "parent@example.org" || decisions[0].ReviewerID != env.userID {
			t.Fatalf("hook decisions = %+v", decisions)
		}
		if len(promoted) != 2 || promoted[0].AssetID == uuid.Nil || len(promoted[0].SHA256) != 64 || promoted[0] != promoted[1] {
			t.Fatalf("promoted = %+v", promoted)
		}
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS(SELECT 1 FROM plugin_playable_feed_blobs WHERE asset_id=$1)`, promoted[0].AssetID).Scan(&playable); err != nil || !playable {
			t.Fatalf("successful approval did not release media: %v %v", playable, err)
		}
		// Promotion outside the hook works only for an approved item.
		if _, err := service.PromoteModeration(env.ctx, samplemoderation.ID, plugin.ModerationPromotion{Queue: "photos", ItemID: "b"}, ""); !errors.Is(err, ErrModerationNotApproved) {
			t.Fatalf("promoted a rejected item: %v", err)
		}
		if _, err := service.DecideModeration(env.ctx, samplemoderation.ID, "photos", reviewer, make([]ModerationDecisionInput, 51)); !errors.Is(err, ErrModerationInvalid) {
			t.Fatalf("51 decisions = %v", err)
		}

		// A promoted asset goes into an untrusted feed through a plugin_asset
		// field. The host limits validUntil to 72 hours and refuses an ID
		// that is not an asset of this plugin.
		far := clock.Now().Add(30 * 24 * time.Hour)
		wall := func(replaces int64, asset string) (FeedPublished, error) {
			return service.PublishFeed(env.ctx, samplemoderation.ID, FeedPublication{Feed: "wall", Replaces: replaces, ValidUntil: &far,
				Records: []FeedRecordInput{{ID: "photo-" + asset, Values: map[string]any{"photo": asset, "caption": "Spring fair"}}}})
		}
		for _, value := range []string{uuid.NewString(), "not-an-asset"} {
			if _, err := wall(0, value); !errors.Is(err, ErrFeedInvalid) {
				t.Fatalf("published plugin asset %q: %v", value, err)
			}
		}
		published, err := wall(0, promoted[0].AssetID.String())
		if err != nil {
			t.Fatal(err)
		}
		var wallUntil time.Time
		var wallAsset uuid.UUID
		if err := env.pool.QueryRow(env.ctx, `SELECT d.valid_until,f.asset_id FROM plugin_feed_datasets d
			JOIN plugin_feed_assets f ON f.dataset_id=d.id WHERE d.id=$1`, published.Dataset).Scan(&wallUntil, &wallAsset); err != nil {
			t.Fatal(err)
		}
		if !wallUntil.Equal(clock.Now().Add(plugin.UntrustedValidity)) || wallAsset != promoted[0].AssetID {
			t.Fatalf("wall = %v, %v", wallUntil, wallAsset)
		}

		// Takedown: the asset is revoked and its grant withdrawn at once, and
		// the hook runs from the delivery engine until it succeeds.
		asset := promoted[0].AssetID
		if _, err := env.pool.Exec(env.ctx, `INSERT INTO plugin_asset_screen_grants(screen_id,asset_id,plugin_id,sha256,granted_at)
			SELECT $1,asset_id,plugin_id,sha256,now() FROM plugin_feed_blobs WHERE asset_id=$2`, env.screenID, asset); err != nil {
			t.Fatal(err)
		}
		if _, err := service.TakeDownModeration(env.ctx, samplemoderation.ID, "photos", "b", reviewer, ""); !errors.Is(err, ErrModerationNotApproved) {
			t.Fatalf("took down a rejected item: %v", err)
		}
		sample.SetFail(true)
		if result, err := service.TakeDownModeration(env.ctx, samplemoderation.ID, "photos", "a", reviewer, "Posted without consent"); err != nil || result.State != plugin.ModerationTakenDown {
			t.Fatalf("takedown = %+v, %v", result, err)
		}
		var revoked, withdrawn bool
		if err := env.pool.QueryRow(env.ctx, `SELECT revoked_at IS NOT NULL FROM plugin_feed_blobs WHERE asset_id=$1`, asset).Scan(&revoked); err != nil || !revoked {
			t.Fatalf("revoked = %v, %v", revoked, err)
		}
		if err := env.pool.QueryRow(env.ctx, `SELECT withdrawn_at IS NOT NULL FROM plugin_asset_screen_grants WHERE asset_id=$1`, asset).Scan(&withdrawn); err != nil || !withdrawn {
			t.Fatalf("grant withdrawn = %v, %v", withdrawn, err)
		}
		// An unchanged record keeps its reference, which no Player receives
		// once revoked; a new record cannot name the revoked asset.
		if _, err := service.PublishFeed(env.ctx, samplemoderation.ID, FeedPublication{Feed: "wall", Replaces: published.Revision,
			Records: []FeedRecordInput{{ID: "again", Values: map[string]any{"photo": asset.String()}}}}); !errors.Is(err, ErrFeedInvalid) {
			t.Fatalf("published a revoked asset in a new record: %v", err)
		}
		if _, err := service.RunDeliveries(env.ctx); err != nil {
			t.Fatal(err)
		}
		if _, pending := moderationState(t, env, "a"); !pending {
			t.Fatal("a failed takedown hook cleared the pending takedown")
		}
		var personalInDelivery bool
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS(SELECT 1 FROM plugin_deliveries WHERE kind='moderation' AND payload::text LIKE '%parent@example.org%')`).Scan(&personalInDelivery); err != nil || personalInDelivery {
			t.Fatalf("queued delivery contains personal data: %v %v", personalInDelivery, err)
		}
		queues, err := service.ModerationQueues(env.ctx, samplemoderation.ID)
		if err != nil || len(queues) != 1 || queues[0].TakedownsPending != 1 {
			t.Fatalf("queues = %+v, %v", queues, err)
		}
		sample.SetFail(false)
		clock.Set(clock.Now().Add(time.Hour))
		if _, err := service.RunDeliveries(env.ctx); err != nil {
			t.Fatal(err)
		}
		if state, pending := moderationState(t, env, "a"); state != plugin.ModerationTakenDown || pending {
			t.Fatalf("after the retried hook: %s pending=%v", state, pending)
		}
		decisions, _ = sample.Snapshot()
		if last := decisions[len(decisions)-1]; last.Decision != plugin.ModerationTakenDown || last.ItemID != "a" {
			t.Fatalf("last hook decision = %+v", last)
		}

		// The audit never holds a personal value.
		var audited int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM audit_logs WHERE action LIKE 'plugin.moderation.%'`).Scan(&audited); err != nil || audited != 3 {
			t.Fatalf("audit events = %d, %v", audited, err)
		}
		var leaked bool
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS (SELECT 1 FROM audit_logs WHERE metadata::text LIKE '%parent@example.org%')`).Scan(&leaked); err != nil || leaked {
			t.Fatalf("audit holds a personal value: %v %v", leaked, err)
		}

		// Expiry and retention.
		if _, err := submit("d"); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(15 * 24 * time.Hour))
		if expired, err := service.MaintainModeration(env.ctx); err != nil || expired != 1 {
			t.Fatalf("expired = %d, %v", expired, err)
		}
		clock.Set(clock.Now().Add(8 * 24 * time.Hour))
		if purged, err := service.PurgeModerationContent(env.ctx); err != nil || purged != 4 {
			t.Fatalf("purged = %d, %v", purged, err)
		}
		var fields, mediaRows int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FILTER (WHERE fields IS NOT NULL),(SELECT count(*) FROM plugin_moderation_media) FROM plugin_moderation_items`).Scan(&fields, &mediaRows); err != nil || fields != 0 || mediaRows != 0 {
			t.Fatalf("after retention: fields=%d images=%d %v", fields, mediaRows, err)
		}
		clock.Set(clock.Now().Add(91 * 24 * time.Hour))
		if _, err := service.PurgeModerationContent(env.ctx); err != nil {
			t.Fatal(err)
		}
		var left int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM plugin_moderation_items`).Scan(&left); err != nil || left != 0 {
			t.Fatalf("decision records left after 90 days = %d, %v", left, err)
		}
		if _, err := env.pool.Exec(env.ctx, `DELETE FROM plugin_feed_assets WHERE asset_id=$1`, asset); err != nil {
			t.Fatal(err)
		}
		if _, err := service.CollectFeedAssets(env.ctx); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(25 * time.Hour))
		if _, err := service.CollectFeedAssets(env.ctx); err != nil {
			t.Fatal(err)
		}
		if reimport, code, _ := service.storeFeedImage(env.ctx, samplemoderation.ID, pngBytes(t, 40)); reimport != uuid.Nil || code == "" {
			t.Fatalf("revoked digest returned after collection: %s %s", reimport, code)
		}
	})
}
