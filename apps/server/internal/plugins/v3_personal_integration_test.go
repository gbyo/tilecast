package plugins

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplemoderation"
)

func TestPersonalDataRights(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_moderation_items, plugin_feed_datasets CASCADE`); err != nil {
			t.Fatal(err)
		}
		clock := &steppedClock{now: time.Now().UTC().Truncate(time.Second)}
		sample := samplemoderation.New()
		service := NewService(env.pool, nil, WithPlugins(sample), WithClock(clock))
		if _, _, err := service.Install(env.ctx, samplemoderation.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		const subject = "parent@example.org"
		for _, item := range []struct{ id, email string }{{"a", subject}, {"b", "other@example.org"}, {"c", subject}} {
			if _, err := service.SubmitModeration(env.ctx, samplemoderation.ID, plugin.ModerationSubmission{Queue: "photos", ItemID: item.id,
				Fields: map[string]any{"caption": "Spring fair", "email": item.email}}); err != nil {
				t.Fatal(err)
			}
		}
		reviewer := ModerationReviewer{UserID: env.userID, Role: "owner"}
		if _, err := service.DecideModeration(env.ctx, samplemoderation.ID, "photos", reviewer, []ModerationDecisionInput{{ItemID: "c", Decision: plugin.ModerationRejected}}); err != nil {
			t.Fatal(err)
		}
		far := clock.Now().Add(48 * time.Hour)
		published, err := service.PublishFeed(env.ctx, samplemoderation.ID, FeedPublication{Feed: "wall", ValidUntil: &far, Records: []FeedRecordInput{
			{ID: "one", Values: map[string]any{"caption": "Bake sale", "email": subject}},
			{ID: "two", Values: map[string]any{"caption": "Choir", "email": "other@example.org"}},
		}})
		if err != nil {
			t.Fatal(err)
		}
		sample.Personal[subject] = 2

		// Bounds and a plugin without a subject.
		for _, bad := range []string{"", " ", string(make([]byte, plugin.MaxPersonalSubjectLength+1))} {
			if _, err := service.ExportPersonalData(env.ctx, samplemoderation.ID, bad, env.userID); !errors.Is(err, ErrPersonalDataInvalid) {
				t.Fatalf("export of %q = %v", bad, err)
			}
		}
		if _, err := service.ExportPersonalData(env.ctx, "missing", subject, env.userID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("export of an unknown plugin = %v", err)
		}

		// A failed plugin hook changes nothing.
		sample.SetFail(true)
		if _, err := service.ErasePersonalData(env.ctx, samplemoderation.ID, subject, env.userID); !errors.Is(err, ErrPersonalDataHook) {
			t.Fatalf("erase with a failed hook = %v", err)
		}
		sample.SetFail(false)

		exported, err := service.ExportPersonalData(env.ctx, samplemoderation.ID, subject, env.userID)
		if err != nil {
			t.Fatal(err)
		}
		if len(exported.Moderation) != 2 || len(exported.Feeds) != 1 || exported.Feeds[0].RecordID != "one" || exported.Plugin["records"] != 2 {
			t.Fatalf("export = %+v", exported)
		}

		erased, err := service.ErasePersonalData(env.ctx, samplemoderation.ID, subject, env.userID)
		if err != nil {
			t.Fatal(err)
		}
		if erased != (PersonalDataErased{Moderation: 2, Feeds: 1, Plugin: 2}) {
			t.Fatalf("erased = %+v", erased)
		}
		if state, _ := moderationState(t, env, "a"); state != plugin.ModerationWithdrawn {
			t.Fatalf("pending item after erasure = %s", state)
		}
		if state, _ := moderationState(t, env, "c"); state != plugin.ModerationRejected {
			t.Fatalf("decided item after erasure = %s", state)
		}
		var withFields int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM plugin_moderation_items WHERE fields IS NOT NULL`).Scan(&withFields); err != nil || withFields != 1 {
			t.Fatalf("items that keep content = %d, %v", withFields, err)
		}
		var kept, other bool
		if err := env.pool.QueryRow(env.ctx, `SELECT
			EXISTS(SELECT 1 FROM plugin_feed_records WHERE dataset_id=$1 AND record_id='one' AND upstream ? 'email'),
			EXISTS(SELECT 1 FROM plugin_feed_records WHERE dataset_id=$1 AND record_id='two' AND upstream ? 'email')`, published.Dataset).Scan(&kept, &other); err != nil || kept || !other {
			t.Fatalf("feed email kept=%v other=%v %v", kept, other, err)
		}
		// An identical republication does not restore the erased value.
		if _, err := service.PublishFeed(env.ctx, samplemoderation.ID, FeedPublication{Feed: "wall", Replaces: published.Revision, ValidUntil: &far, Records: []FeedRecordInput{
			{ID: "one", Values: map[string]any{"caption": "Bake sale", "email": subject}},
			{ID: "two", Values: map[string]any{"caption": "Choir", "email": "other@example.org"}},
		}}); err != nil {
			t.Fatal(err)
		}
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS(SELECT 1 FROM plugin_feed_records WHERE dataset_id=$1 AND record_id='one' AND upstream ? 'email')`, published.Dataset).Scan(&kept); err != nil || kept {
			t.Fatalf("republication restored the erased value: %v %v", kept, err)
		}
		again, err := service.ExportPersonalData(env.ctx, samplemoderation.ID, subject, env.userID)
		if err != nil || len(again.Moderation) != 0 || len(again.Feeds) != 0 || again.Plugin["records"] != 0 {
			t.Fatalf("export after erasure = %+v, %v", again, err)
		}

		var leaked bool
		if err := env.pool.QueryRow(env.ctx, `SELECT EXISTS (SELECT 1 FROM audit_logs WHERE metadata::text LIKE '%parent@example.org%')`).Scan(&leaked); err != nil || leaked {
			t.Fatalf("audit holds the subject: %v %v", leaked, err)
		}

		// The plugin's own retention runs at most once a day.
		if ran, err := service.PurgeExpiredPluginData(env.ctx); err != nil || ran != 1 {
			t.Fatalf("first purge = %d, %v", ran, err)
		}
		if ran, err := service.PurgeExpiredPluginData(env.ctx); err != nil || ran != 0 {
			t.Fatalf("second purge on the same day = %d, %v", ran, err)
		}
		clock.Set(clock.Now().Add(25 * time.Hour))
		if ran, err := service.PurgeExpiredPluginData(env.ctx); err != nil || ran != 1 {
			t.Fatalf("purge on the next day = %d, %v", ran, err)
		}
		if len(sample.Expired) != 2 || !sample.Expired[1].Equal(clock.Now().Add(-30*24*time.Hour)) {
			t.Fatalf("cutoffs = %v", sample.Expired)
		}
	})
}

func TestPersonalFeedOverrideRightsAndModerationRetention(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_moderation_items, plugin_feed_datasets CASCADE`); err != nil {
			t.Fatal(err)
		}
		clock := &steppedClock{now: time.Now().UTC().Truncate(time.Second)}
		service := NewService(env.pool, nil, WithPlugins(samplemoderation.New()), WithClock(clock))
		if _, _, err := service.Install(env.ctx, samplemoderation.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		const subject = "parent@example.org"
		published, err := service.PublishFeed(env.ctx, samplemoderation.ID, FeedPublication{Feed: "wall", Records: []FeedRecordInput{
			{ID: "local-only", Values: map[string]any{"caption": "Local"}},
			{ID: "different", Values: map[string]any{"caption": "Other", "email": "other@example.org"}},
		}})
		if err != nil {
			t.Fatal(err)
		}
		value, _ := json.Marshal(subject)
		for _, id := range []string{"local-only", "different"} {
			if _, err := service.SetFeedOverride(env.ctx, samplemoderation.ID, published.Dataset, id, "email", value, env.userID); err != nil {
				t.Fatal(err)
			}
		}
		exported, err := service.ExportPersonalData(env.ctx, samplemoderation.ID, subject, env.userID)
		if err != nil || len(exported.Feeds) != 2 {
			t.Fatalf("export: %+v %v", exported, err)
		}
		for _, record := range exported.Feeds {
			if record.Overrides["email"] != subject || record.Values["email"] == "other@example.org" {
				t.Fatalf("wrong subject values: %+v", record)
			}
		}
		erased, err := service.ErasePersonalData(env.ctx, samplemoderation.ID, subject, env.userID)
		if err != nil || erased.Feeds != 2 {
			t.Fatalf("erase: %+v %v", erased, err)
		}
		var overrides int
		var other string
		if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT count(*) FROM plugin_feed_overrides WHERE dataset_id=$1),
			(SELECT upstream->>'email' FROM plugin_feed_records WHERE dataset_id=$1 AND record_id='different')`, published.Dataset).Scan(&overrides, &other); err != nil || overrides != 0 || other != "other@example.org" {
			t.Fatalf("remaining overrides=%d other=%q err=%v", overrides, other, err)
		}
		if _, err := service.SubmitModeration(env.ctx, samplemoderation.ID, plugin.ModerationSubmission{Queue: "photos", ItemID: "retention",
			Fields: map[string]any{"email": subject, "caption": "Keep"}}); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(31 * 24 * time.Hour))
		if _, err := service.PurgePersonalData(env.ctx); err != nil {
			t.Fatal(err)
		}
		var fields map[string]any
		if err := env.pool.QueryRow(env.ctx, `SELECT fields FROM plugin_moderation_items WHERE item_id='retention'`).Scan(&fields); err != nil || fields["email"] != nil || fields["caption"] != "Keep" {
			t.Fatalf("moderation retention: %+v %v", fields, err)
		}
	})
}
