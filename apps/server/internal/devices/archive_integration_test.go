package devices

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

func TestRevokedScreenArchiveDoesNotAffectLiveConfiguration(t *testing.T) {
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
	if _, err := lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `TRUNCATE device_pairing_sessions,device_credentials,screens,sessions,audit_logs,incidents,users,organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}

	authService := auth.NewService(pool, time.Hour)
	owner, err := authService.Setup(ctx, auth.SetupInput{
		OrganizationName: "Archive Test",
		OwnerName:        "Owner",
		Username:         "owner",
		Password:         "correct horse battery staple",
	})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, NewPresenceHub(), "https://signage.example.org")
	identity, err := service.Identity(ctx)
	if err != nil {
		t.Fatal(err)
	}
	location, err := service.CreateLocation(ctx, owner.User.ID, LocationInput{Name: "Old building"})
	if err != nil {
		t.Fatal(err)
	}
	metadata := DeviceMetadata{
		PlayerInstallationID: uuid.NewString(),
		Platform:             "linux",
		Manufacturer:         "Tilecast",
		Model:                "Test player",
		AndroidVersion:       "n/a",
		PlayerVersion:        "1.0.0",
		ScreenWidth:          1920,
		ScreenHeight:         1080,
		Density:              1,
		Locale:               "en-US",
		Timezone:             "America/New_York",
	}

	pairing, err := service.CreatePairing(ctx, identity.InstallationID, metadata)
	if err != nil {
		t.Fatal(err)
	}
	screen, err := service.ApprovePairing(ctx, pairing.ID, owner.User.ID, "Retired display", &location.ID, "Lobby", "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	claim, err := service.PollPairing(ctx, pairing.ID, pairing.PollSecret)
	if err != nil {
		t.Fatal(err)
	}
	enrollment, err := service.Enroll(ctx, pairing.ID, claim.EnrollmentToken)
	if err != nil {
		t.Fatal(err)
	}

	playlistID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,created_by) SELECT $1,id,'Archive assignment',$2 FROM organization_settings WHERE singleton=TRUE`, playlistID, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id,assigned_by) VALUES($1,$2,$3,$4)`, uuid.New(), screen.ID, playlistID, owner.User.ID); err != nil {
		t.Fatal(err)
	}

	override := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds) SELECT $1,id,'screen',$2,'playlist',$3,0 FROM organization_settings WHERE singleton=TRUE`, override, screen.ID, playlistID); err != nil {
		t.Fatal(err)
	}

	// Two active incidents of the screen, and one that is not about a screen.
	openIncident, acknowledgedIncident, otherIncident := uuid.New(), uuid.New(), uuid.New()
	for _, incident := range []struct {
		id       uuid.UUID
		kind     string
		status   string
		screenID *uuid.UUID
	}{
		{openIncident, "connectivity", "open", &screen.ID},
		{acknowledgedIncident, "storage", "acknowledged", &screen.ID},
		{otherIncident, "playback", "open", nil},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO incidents(id,incident_type,status,title,primary_screen_id,dedupe_key) VALUES($1,$2,$3,'Test',$4,$5)`, incident.id, incident.kind, incident.status, incident.screenID, incident.id.String()); err != nil {
			t.Fatal(err)
		}
	}

	if err := service.Revoke(ctx, screen.ID, owner.User.ID, "Player was replaced"); err != nil {
		t.Fatal(err)
	}
	// Nothing can recover an archived screen, so archiving closes its incidents.
	for id, want := range map[uuid.UUID]string{openIncident: "resolved", acknowledgedIncident: "resolved", otherIncident: "open"} {
		var status string
		var events int
		if err := pool.QueryRow(ctx, `SELECT status,(SELECT count(*) FROM incident_events e WHERE e.incident_id=i.id AND e.role='action') FROM incidents i WHERE id=$1`, id).Scan(&status, &events); err != nil {
			t.Fatal(err)
		}
		wantEvents := 0
		if want == "resolved" {
			wantEvents = 1
		}
		if status != want || events != wantEvents {
			t.Fatalf("incident %s: status %q with %d events, want %q with %d", id, status, events, want, wantEvents)
		}
	}
	// Stop cannot reach an archived screen, so archiving stops its sessions.
	var running bool
	if err := pool.QueryRow(ctx, `SELECT stopped_at IS NULL FROM presentation_overrides WHERE id=$1`, override).Scan(&running); err != nil || running {
		t.Fatalf("Quick Present until stopped kept running on the archived screen: running=%v err=%v", running, err)
	}
	if _, err := service.AuthenticateDevice(ctx, enrollment.DeviceCredential); !errors.Is(err, ErrRevokedCredential) {
		t.Fatalf("expected revoked credential rejection, got %v", err)
	}
	active, err := service.ListScreens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 0 {
		t.Fatalf("archived screen remained active: %#v", active)
	}
	archived, err := service.ListArchivedScreens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(archived) != 1 || archived[0].ID != screen.ID || archived[0].ArchivedAt == nil || archived[0].ArchivedReason != "Player was replaced" {
		t.Fatalf("archive result=%#v", archived)
	}
	if archived[0].LocationID != nil {
		t.Fatalf("archived screen retained location: %#v", archived[0].LocationID)
	}
	locations, err := service.ListLocations(ctx, authz.ScreenAccess{All: true, Configured: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(locations) != 1 || locations[0].ScreenCount != 0 {
		t.Fatalf("archived screen affected location count: %#v", locations)
	}
	var assignments int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM screen_playlist_assignments WHERE screen_id=$1`, screen.ID).Scan(&assignments); err != nil || assignments != 0 {
		t.Fatalf("archived assignment count=%d err=%v", assignments, err)
	}
	if err := service.DeleteLocation(ctx, location.ID, owner.User.ID); err != nil {
		t.Fatalf("delete location referenced only by archived screen: %v", err)
	}

	_, err = pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id,assigned_by) VALUES($1,$2,$3,$4)`, uuid.New(), screen.ID, playlistID, owner.User.ID)
	var postgresError *pgconn.PgError
	if !errors.As(err, &postgresError) || postgresError.Code != "23514" {
		t.Fatalf("expected archived assignment rejection, got %v", err)
	}

	repair, err := service.CreatePairing(ctx, identity.InstallationID, metadata)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := service.ApprovePairing(ctx, repair.ID, owner.User.ID, "Replacement display", nil, "", "", "", false)
	if err != nil || restored.ID != screen.ID {
		t.Fatalf("restore approval=%#v err=%v", restored, err)
	}
	repairClaim, err := service.PollPairing(ctx, repair.ID, repair.PollSecret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Enroll(ctx, repair.ID, repairClaim.EnrollmentToken); err != nil {
		t.Fatal(err)
	}
	archived, err = service.ListArchivedScreens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(archived) != 0 {
		t.Fatalf("re-enrolled screen remained archived: %#v", archived)
	}
	active, err = service.ListScreens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].ID != screen.ID || active[0].Name != "Replacement display" {
		t.Fatalf("restored active screen=%#v", active)
	}
}
