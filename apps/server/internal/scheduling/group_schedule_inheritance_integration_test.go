package scheduling_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

type groupScheduleEnv struct {
	ctx      context.Context
	pool     *pgxpool.Pool
	service  *scheduling.Service
	owner    uuid.UUID
	org      uuid.UUID
	playlist uuid.UUID
}

func newGroupScheduleEnv(t *testing.T) *groupScheduleEnv {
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
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) }) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Group Schedules", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	env := &groupScheduleEnv{ctx: ctx, pool: pool, owner: owner.User.ID, playlist: uuid.New()}
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&env.org); err != nil {
		t.Fatal(err)
	}
	env.service = scheduling.NewService(pool, nil, scheduling.Limits{MaxSchedules: 10, MaxTargetsPerSchedule: 10, MaxGroupsPerScreen: 10, PrefetchDays: 1})
	env.exec(`INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Announcements','','static',$3)`, env.playlist, env.org, env.owner)
	return env
}

func (e *groupScheduleEnv) exec(query string, args ...any) {
	if _, err := e.pool.Exec(e.ctx, query, args...); err != nil {
		panic(err)
	}
}

func (e *groupScheduleEnv) screen(name string) uuid.UUID {
	id := uuid.New()
	e.exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,enabled) VALUES($1,$2,$3,$4,'android-tv','Test','TV','14','1.0',1920,1080,1,'en-US','UTC',TRUE)`, id, e.org, uuid.NewString(), name)
	return id
}

func (e *groupScheduleEnv) schedule(name string, targets ...[2]any) uuid.UUID {
	id := uuid.New()
	e.exec(`INSERT INTO schedules(id,organization_id,name,playlist_id,type,timezone,priority,enabled,daily_start,daily_end,days_of_week,created_by)VALUES($1,$2,$3,$4,'weekly','UTC',0,TRUE,'07:00','08:00','{1}',$5)`, id, e.org, name, e.playlist, e.owner)
	for _, target := range targets {
		if target[0] == "screen" {
			e.exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_id)VALUES($1,'screen',$2)`, id, target[1])
		} else {
			e.exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_group_id)VALUES($1,'group',$2)`, id, target[1])
		}
	}
	return id
}

// targets lists a schedule's targets as "screen:<id>" and "group:<id>".
func (e *groupScheduleEnv) targets(t *testing.T, schedule uuid.UUID) map[string]bool {
	t.Helper()
	rows, err := e.pool.Query(e.ctx, `SELECT target_type||':'||COALESCE(screen_id,screen_group_id)::text FROM schedule_targets WHERE schedule_id=$1`, schedule)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			t.Fatal(err)
		}
		out[key] = true
	}
	return out
}

func (e *groupScheduleEnv) enabled(t *testing.T, schedule uuid.UUID) bool {
	t.Helper()
	var enabled bool
	if err := e.pool.QueryRow(e.ctx, `SELECT enabled FROM schedules WHERE id=$1`, schedule).Scan(&enabled); err != nil {
		t.Fatal(err)
	}
	return enabled
}

func (e *groupScheduleEnv) manifestVersion(t *testing.T, screen uuid.UUID) int64 {
	t.Helper()
	var version int64
	if err := e.pool.QueryRow(e.ctx, `SELECT COALESCE((SELECT manifest_version FROM screen_manifest_state WHERE screen_id=$1),0)`, screen).Scan(&version); err != nil {
		t.Fatal(err)
	}
	return version
}

func wantTargets(t *testing.T, got map[string]bool, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("targets = %v, want %v", got, want)
	}
	for _, key := range want {
		if !got[key] {
			t.Fatalf("targets = %v, want %v", got, want)
		}
	}
}

func TestDeletingGroupKeepsMemberSchedulesEnabled(t *testing.T) {
	env := newGroupScheduleEnv(t)
	group, err := env.service.CreateGroup(env.ctx, env.owner, "Cafeteria", "")
	if err != nil {
		t.Fatal(err)
	}
	screen := env.screen("Lunch TV")
	own := env.schedule("Own", [2]any{"screen", screen})
	if err = env.service.AddScreen(env.ctx, group.ID, screen, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, own), "group:"+group.ID.String())
	if err = env.service.DeleteGroup(env.ctx, group.ID, env.owner); err != nil {
		t.Fatal(err)
	}
	if !env.enabled(t, own) {
		t.Fatal("the member's own schedule was disabled by deleting its group")
	}
	wantTargets(t, env.targets(t, own), "screen:"+screen.String())
}

func TestRemovingScreenTakesItsSchedulesOffTheRemainingMembers(t *testing.T) {
	env := newGroupScheduleEnv(t)
	group, err := env.service.CreateGroup(env.ctx, env.owner, "Cafeteria", "")
	if err != nil {
		t.Fatal(err)
	}
	leaver, stayer := env.screen("Leaver"), env.screen("Stayer")
	own := env.schedule("Leaver only", [2]any{"screen", leaver})
	for _, screen := range []uuid.UUID{leaver, stayer} {
		if err = env.service.AddScreen(env.ctx, group.ID, screen, env.owner); err != nil {
			t.Fatal(err)
		}
	}
	before := env.manifestVersion(t, stayer)
	if err = env.service.RemoveScreen(env.ctx, group.ID, leaver, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, own), "screen:"+leaver.String())
	if env.manifestVersion(t, stayer) <= before {
		t.Fatal("the remaining member's manifest was not bumped")
	}
}

func TestSharedScheduleStaysOnTheGroupUntilTheLastMemberLeaves(t *testing.T) {
	env := newGroupScheduleEnv(t)
	group, err := env.service.CreateGroup(env.ctx, env.owner, "Cafeteria", "")
	if err != nil {
		t.Fatal(err)
	}
	a, b := env.screen("A"), env.screen("B")
	shared := env.schedule("Shared", [2]any{"screen", a}, [2]any{"screen", b})
	for _, screen := range []uuid.UUID{a, b} {
		if err = env.service.AddScreen(env.ctx, group.ID, screen, env.owner); err != nil {
			t.Fatal(err)
		}
	}
	if err = env.service.RemoveScreen(env.ctx, group.ID, a, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, shared), "group:"+group.ID.String(), "screen:"+a.String())
	if err = env.service.RemoveScreen(env.ctx, group.ID, b, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, shared), "screen:"+a.String(), "screen:"+b.String())
}

func TestGroupTargetTheGroupAlreadyHadSurvivesALeavingMember(t *testing.T) {
	env := newGroupScheduleEnv(t)
	group, err := env.service.CreateGroup(env.ctx, env.owner, "Cafeteria", "")
	if err != nil {
		t.Fatal(err)
	}
	screen := env.screen("Member")
	both := env.schedule("Both", [2]any{"group", group.ID}, [2]any{"screen", screen})
	if err = env.service.AddScreen(env.ctx, group.ID, screen, env.owner); err != nil {
		t.Fatal(err)
	}
	if err = env.service.RemoveScreen(env.ctx, group.ID, screen, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, both), "group:"+group.ID.String(), "screen:"+screen.String())
}

func TestExplicitlyReaddedGroupTargetSurvivesMemberRemoval(t *testing.T) {
	env := newGroupScheduleEnv(t)
	group, err := env.service.CreateGroup(env.ctx, env.owner, "Lobby", "")
	if err != nil {
		t.Fatal(err)
	}
	other, err := env.service.CreateGroup(env.ctx, env.owner, "Hallway", "")
	if err != nil {
		t.Fatal(err)
	}
	leaver, stayer := env.screen("Leaver"), env.screen("Stayer")
	id := env.schedule("Own", [2]any{"screen", leaver})
	for _, screen := range []uuid.UUID{leaver, stayer} {
		if err := env.service.AddScreen(env.ctx, group.ID, screen, env.owner); err != nil {
			t.Fatal(err)
		}
	}
	start, end := "07:00", "08:00"
	in := scheduling.Input{
		Name: "Own", PlaylistID: env.playlist, Type: "weekly", Timezone: "UTC",
		Enabled: true, DailyStart: &start, DailyEnd: &end, DaysOfWeek: []int{1},
		Targets: []scheduling.Target{{Type: "group", ID: other.ID}},
	}
	if _, err := env.service.Update(env.ctx, id, env.owner, in); err != nil {
		t.Fatal(err)
	}
	in.Targets = append(in.Targets, scheduling.Target{Type: "group", ID: group.ID})
	if _, err := env.service.Update(env.ctx, id, env.owner, in); err != nil {
		t.Fatal(err)
	}
	if err := env.service.RemoveScreen(env.ctx, group.ID, leaver, env.owner); err != nil {
		t.Fatal(err)
	}
	wantTargets(t, env.targets(t, id), "group:"+group.ID.String(), "group:"+other.ID.String(), "screen:"+leaver.String())
}

func TestDeletingLastLiveGroupDisablesScheduleWithStaleTargets(t *testing.T) {
	env := newGroupScheduleEnv(t)
	east, err := env.service.CreateGroup(env.ctx, env.owner, "East", "")
	if err != nil {
		t.Fatal(err)
	}
	west, err := env.service.CreateGroup(env.ctx, env.owner, "West", "")
	if err != nil {
		t.Fatal(err)
	}
	id := env.schedule("Both", [2]any{"group", east.ID}, [2]any{"group", west.ID})
	// Earlier releases left the deleted group's target row in place.
	env.exec(`UPDATE screen_groups SET deleted_at=now() WHERE id=$1`, east.ID)
	if err := env.service.DeleteGroup(env.ctx, west.ID, env.owner); err != nil {
		t.Fatal(err)
	}
	if env.enabled(t, id) {
		t.Fatal("schedule with only deleted group targets remained enabled")
	}
}
