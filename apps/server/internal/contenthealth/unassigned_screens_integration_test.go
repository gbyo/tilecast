package contenthealth

import (
	"context"
	"os"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A screen that only a schedule feeds has content, so it is not reported as
// unassigned. A schedule that cannot play anything again does not count.
func TestReportDoesNotListScheduledScreensAsUnassigned(t *testing.T) {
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
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings,users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, 0).Setup(ctx, auth.SetupInput{OrganizationName: "Health Schedule Test", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	var org uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	playlist := uuid.New()
	exec(`INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Daily','','static',$3)`, playlist, org, owner.User.ID)
	screen := func(name string) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)VALUES($1,$2,$3,$4,'linux','Test','Test','none','1.0',1920,1080,1,'en-US','UTC')`, id, org, uuid.NewString(), name)
		return id
	}
	// weekly adds a weekly schedule; endsIn is days from today, nil for none.
	weekly := func(enabled bool, endsIn *int) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO schedules(id,organization_id,name,playlist_id,type,timezone,enabled,end_date,daily_start,daily_end,days_of_week)
			VALUES($1,$2,'Weekly',$3,'weekly','UTC',$4,current_date+$5::int,'08:00','09:00','{1}')`, id, org, playlist, enabled, endsIn)
		return id
	}
	onScreen := func(schedule, screen uuid.UUID) {
		exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_id)VALUES($1,'screen',$2)`, schedule, screen)
	}
	lastWeek := -7

	onScreen(weekly(true, nil), screen("Scheduled"))
	onScreen(weekly(false, nil), screen("Disabled schedule"))
	onScreen(weekly(true, &lastWeek), screen("Ended schedule"))
	screen("Nothing")
	group, member := uuid.New(), screen("Scheduled by group")
	exec(`INSERT INTO screen_groups(id,organization_id,name)VALUES($1,$2,'Hall')`, group, org)
	exec(`INSERT INTO screen_group_memberships(screen_group_id,screen_id)VALUES($1,$2)`, group, member)
	exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_group_id)VALUES($1,'group',$2)`, weekly(true, nil), group)
	location, placed := uuid.New(), screen("Scheduled by location")
	exec(`INSERT INTO locations(id,organization_id,name)VALUES($1,$2,'Gym')`, location, org)
	exec(`UPDATE screens SET location_id=$2 WHERE id=$1`, placed, location)
	exec(`INSERT INTO schedule_targets(schedule_id,target_type,location_id)VALUES($1,'location',$2)`, weekly(true, nil), location)

	report, err := NewService(pool, emptySettings{}).Report(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, item := range report.UnassignedScreens {
		names = append(names, item.Name)
	}
	want := []string{"Disabled schedule", "Ended schedule", "Nothing"}
	if !slices.Equal(names, want) {
		t.Fatalf("unassigned screens = %v, want %v", names, want)
	}
}
