package playlists

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A client confirms the screens that a default-content change reaches. The
// Server refuses the change when that set changed after the confirmation.
func TestAssignmentRefusesAChangedScope(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Scope", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	var org uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	lobby, hall, group, playlist := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for _, screen := range []uuid.UUID{lobby, hall} {
		if _, err = pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Screen','linux','Test','TV','none','1.0',1920,1080,1,'en-US','UTC')`, screen, org, uuid.NewString()); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Lobby Wall',$3)`, group, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Announcements','','static',$3)`, playlist, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil)

	alone, err := service.Scope(ctx, lobby)
	if err != nil || alone.Kind != "screen" || alone.MemberCount != 1 || alone.Fingerprint == "" {
		t.Fatalf("standalone scope = %+v, %v", alone, err)
	}

	// The screen joins a group after the person confirmed "this screen".
	if _, err = pool.Exec(ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, group, lobby, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = service.AssignPresentationInScope(ctx, lobby, &playlist, nil, owner.User.ID, alone.Fingerprint); !errors.Is(err, ErrScopeChanged) {
		t.Fatalf("assign with the standalone scope = %v, want ErrScopeChanged", err)
	}
	if _, err = service.UnassignInScope(ctx, lobby, owner.User.ID, alone.Fingerprint); !errors.Is(err, ErrScopeChanged) {
		t.Fatalf("remove with the standalone scope = %v, want ErrScopeChanged", err)
	}

	grouped, err := service.Scope(ctx, lobby)
	if err != nil || grouped.Kind != "group" || grouped.GroupID == nil || *grouped.GroupID != group ||
		grouped.GroupName != "Lobby Wall" || grouped.MemberCount != 1 || grouped.Fingerprint == alone.Fingerprint {
		t.Fatalf("group scope = %+v, %v", grouped, err)
	}
	// The group gains a member: the confirmed one-screen group is stale.
	if _, err = pool.Exec(ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, group, hall, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = service.UnassignInScope(ctx, lobby, owner.User.ID, grouped.Fingerprint); !errors.Is(err, ErrScopeChanged) {
		t.Fatalf("remove with a stale group scope = %v, want ErrScopeChanged", err)
	}
	current, err := service.Scope(ctx, hall)
	if err != nil || current.MemberCount != 2 {
		t.Fatalf("current scope = %+v, %v", current, err)
	}
	// Both members name the same scope, and the current one is accepted.
	if fromLobby, _ := service.Scope(ctx, lobby); fromLobby.Fingerprint != current.Fingerprint {
		t.Fatalf("members disagree on the scope: %s and %s", fromLobby.Fingerprint, current.Fingerprint)
	}
	if _, err = service.UnassignInScope(ctx, lobby, owner.User.ID, current.Fingerprint); err != nil {
		t.Fatalf("remove with the current scope = %v", err)
	}
	// An older client sends no scope; its behavior does not change.
	if _, err = service.Unassign(ctx, lobby, owner.User.ID); err != nil {
		t.Fatalf("remove without a scope = %v", err)
	}
	assignment, err := service.Assignment(ctx, lobby)
	if err != nil || assignment.Scope.Fingerprint != current.Fingerprint || assignment.Scope.MemberCount != 2 {
		t.Fatalf("assignment scope = %+v, %v", assignment.Scope, err)
	}
}
