package campaigns

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/apps/server/internal/testdb"
)

func TestMain(m *testing.M) { os.Exit(testdb.Run(m, database.Migrate)) }

func TestPublishRetainedTimingAndReadRelease(t *testing.T) {
	if os.Getenv("TEST_DATABASE_URL") == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	// Match the Server's typed JSON parameter encoding even when migrations
	// use simple protocol to reduce network round trips to the test database.
	config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeCacheStatement
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	org, owner, playlist, group := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	execSQL := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	execSQL(`TRUNCATE organization_settings,users CASCADE`)
	execSQL(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Campaign Test',$1)`, org)
	execSQL(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','owner','unused','owner',TRUE)`, owner)
	execSQL(`INSERT INTO playlists(id,organization_id,name,created_by) VALUES($1,$2,'Flag',$3)`, playlist, org, owner)
	execSQL(`INSERT INTO publication_history(id,content_type,content_id,content_revision,method) VALUES($1,'playlist',$2,1,'manual')`, uuid.New(), playlist)
	execSQL(`INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Displays',$3)`, group, org, owner)
	service := NewService(pool, nil)
	for _, kind := range []string{"weekly", "one_time"} {
		t.Run(kind, func(t *testing.T) {
			campaign, err := service.Create(ctx, owner, "Flag", "", "Asia/Vladivostok")
			if err != nil {
				t.Fatal(err)
			}
			start := time.Date(2026, 11, 9, 8, 0, 0, 0, mustLocation(t, "Asia/Vladivostok"))
			end := start.Add(4 * time.Minute)
			dailyStart, dailyEnd := "08:00", "08:04"
			draft := campaign.Draft
			draft.Destinations = []Destination{{Type: "group", ID: group}}
			draft.Blocks = []Block{{ID: uuid.New(), Name: "Flag", ContentType: "playlist", ContentID: playlist, ContentRevision: 1,
				Type: kind, Timezone: draft.Timezone, Enabled: true, OneTimeStart: &start, OneTimeEnd: &end,
				DailyStart: &dailyStart, DailyEnd: &dailyEnd, DaysOfWeek: []int{1}}}
			// Simulate an immutable submission created before timing normalization.
			raw, err := json.Marshal(draft)
			if err != nil {
				t.Fatal(err)
			}
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx)
			_, err = tx.Exec(ctx, `INSERT INTO content_submissions(id,content_type,content_id,working_revision,snapshot,snapshot_sha256,submitted_by,status,review_required,allow_self_approval) VALUES($1,'campaign',$2,1,$3::jsonb,$4,$5,'approved',FALSE,TRUE)`, uuid.New(), campaign.ID, string(raw), snapshotDigest(draft), owner)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = service.PublishSnapshotTx(ctx, tx, campaign.ID, raw, 1, owner); err != nil {
				t.Fatalf("publish %s with hidden timing fields: %v", kind, err)
			}
			var valid bool
			if err = tx.QueryRow(ctx, `SELECT CASE WHEN type='weekly' THEN one_time_start IS NULL AND one_time_end IS NULL AND daily_start='08:00'::time AND daily_end='08:04'::time AND days_of_week=ARRAY[1]::smallint[] ELSE daily_start IS NULL AND daily_end IS NULL AND cardinality(days_of_week)=0 AND one_time_end-one_time_start=interval '4 minutes' END FROM schedules WHERE campaign_id=$1 AND deleted_at IS NULL`, campaign.ID).Scan(&valid); err != nil || !valid {
				t.Fatalf("stored timing valid=%v err=%v", valid, err)
			}
			if err = tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			releases, err := service.Releases(ctx, campaign.ID)
			if err != nil || len(releases) != 1 {
				t.Fatalf("read successful release: count=%d err=%v", len(releases), err)
			}
			if releases[0].FailureReason != "" || releases[0].Status != "published" {
				t.Fatalf("release = %#v", releases[0])
			}
		})
	}
}

// A live campaign's draft replaces its own published schedules, so preflight
// must not report it as overlapping them, but still reports other schedules.
func TestPreflightIgnoresOwnPublishedSchedules(t *testing.T) {
	if os.Getenv("TEST_DATABASE_URL") == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeCacheStatement
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	org, owner, playlist, group, screen := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	execSQL := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	execSQL(`TRUNCATE organization_settings,users CASCADE`)
	execSQL(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Campaign Test',$1)`, org)
	execSQL(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','owner','unused','owner',TRUE)`, owner)
	execSQL(`INSERT INTO playlists(id,organization_id,name,created_by) VALUES($1,$2,'Flag',$3)`, playlist, org, owner)
	execSQL(`INSERT INTO publication_history(id,content_type,content_id,content_revision,method) VALUES($1,'playlist',$2,1,'manual')`, uuid.New(), playlist)
	execSQL(`INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Displays',$3)`, group, org, owner)
	execSQL(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,enabled) VALUES($1,$2,$3,'Lobby','linux','Test','TV','14','1.0',1920,1080,1,'en-US','UTC',TRUE)`, screen, org, uuid.NewString())
	execSQL(`INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, screen)
	scheduler := scheduling.NewService(pool, nil, scheduling.Limits{MaxSchedules: 10, MaxTargetsPerSchedule: 10, MaxGroupsPerScreen: 10, PrefetchDays: 1})
	service := NewService(pool, nil)
	service.SetScheduler(scheduler)

	campaign, err := service.Create(ctx, owner, "Flag", "", "UTC")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now().UTC().Add(-time.Hour).Truncate(time.Minute)
	end := start.Add(3 * time.Hour)
	draft := campaign.Draft
	draft.Destinations = []Destination{{Type: "group", ID: group}}
	draft.Blocks = []Block{{ID: uuid.New(), Name: "Flag", ContentType: "playlist", ContentID: playlist, ContentRevision: 1,
		Type: "one_time", Timezone: "UTC", Enabled: true, OneTimeStart: &start, OneTimeEnd: &end}}
	campaign, err = service.UpdateDraft(ctx, campaign.ID, owner, campaign.DraftRevision, draft)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(campaign.Draft)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `INSERT INTO content_submissions(id,content_type,content_id,working_revision,snapshot,snapshot_sha256,submitted_by,status,review_required,allow_self_approval) VALUES($1,'campaign',$2,1,$3::jsonb,$4,$5,'approved',FALSE,TRUE)`, uuid.New(), campaign.ID, string(raw), snapshotDigest(campaign.Draft), owner); err != nil {
		t.Fatal(err)
	}
	if _, err = service.PublishSnapshotTx(ctx, tx, campaign.ID, raw, 1, owner); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	overlaps := func() []PreflightIssue {
		t.Helper()
		result, err := service.Preflight(ctx, campaign.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.PreviewedScreenCount != 1 {
			t.Fatalf("previewed screens = %d, want 1; issues %+v", result.PreviewedScreenCount, result.Issues)
		}
		found := []PreflightIssue{}
		for _, issue := range result.Issues {
			if issue.Code == "schedule_overlap" || issue.Code == "schedule_preview" {
				found = append(found, issue)
			}
		}
		return found
	}
	if found := overlaps(); len(found) != 0 {
		t.Fatalf("republishing the live campaign reported overlaps with its own schedules: %+v", found)
	}

	// Another schedule on the same screens is still an overlap.
	if _, err = scheduler.Create(ctx, owner, scheduling.Input{Name: "Other", PlaylistID: playlist, Type: scheduling.OneTime, Timezone: "UTC", Enabled: true,
		OneTimeStart: &start, OneTimeEnd: &end, Targets: []scheduling.Target{{Type: "group", ID: group}}}); err != nil {
		t.Fatal(err)
	}
	if found := overlaps(); len(found) != 1 || found[0].Code != "schedule_overlap" {
		t.Fatalf("overlap with another schedule = %+v, want one schedule_overlap", found)
	}
}
