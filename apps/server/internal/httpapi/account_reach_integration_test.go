package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
)

// TestAccountManagementReach covers the gaps around managing an account that
// a restricted administrator must not take over.
func TestAccountManagementReach(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		ctx := context.Background()
		f := newFleetFixture(t, env)
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := env.pool.Exec(ctx, query, args...); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		create := func(username string, screenAccess map[string]any) string {
			t.Helper()
			return env.id(env.must("create "+username, env.owner.post("/api/v1/users", map[string]any{"name": "User " + username, "username": username, "password": env.password, "role": "editor", "screenAccess": screenAccess}), http.StatusCreated))
		}
		west := map[string]any{"mode": "restricted", "scopes": []map[string]any{{"type": "location", "id": f.west}}}

		t.Run("a deleted group grant reaches nothing", func(t *testing.T) {
			retired := uuid.New()
			exec(`INSERT INTO screen_groups(id,organization_id,name,description,created_by) VALUES($1,$2,'Retired','',$3)`, retired, f.org, env.ownerID)
			id := create("retired-editor", map[string]any{"mode": "restricted", "scopes": []map[string]any{{"type": "location", "id": f.west}, {"type": "group", "id": retired}}})
			if response := f.adminWest.post("/api/v1/users/"+id+"/security/reset", nil); response.status != http.StatusForbidden {
				t.Fatalf("reset with a live outside group = %d %s", response.status, response.raw)
			}
			exec(`UPDATE screen_groups SET deleted_at=now() WHERE id=$1`, retired)
			env.must("reset after the group is deleted", f.adminWest.post("/api/v1/users/"+id+"/security/reset", nil), http.StatusNoContent)
		})

		t.Run("a reset waits for an access change and sees it", func(t *testing.T) {
			id := create("racing-editor", west)
			tx, err := env.pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx) //nolint:errcheck
			if err := authz.ReplacePolicyTx(audit.WithSurface(ctx, audit.SurfaceStudio), tx, env.ownerID, uuid.MustParse(id), authz.PolicyInput{Mode: authz.ModeAll}); err != nil {
				t.Fatal(err)
			}
			done := make(chan rbacResponse, 1)
			go func() { done <- f.adminWest.post("/api/v1/users/"+id+"/security/reset", nil) }()
			select {
			case response := <-done:
				t.Fatalf("reset finished while the access change was open: %d %s", response.status, response.raw)
			case <-time.After(500 * time.Millisecond):
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if response := <-done; response.status != http.StatusForbidden || response.code() != "screen_scope_delegation" {
				t.Errorf("reset after the account was widened = %d %s", response.status, response.raw)
			}
		})

		t.Run("access changes for an account run one after the other", func(t *testing.T) {
			id := create("serial-editor", west)
			env.must("restricted admin sets the password", f.adminWest.patch("/api/v1/users/"+id, map[string]any{"name": "User serial-editor", "username": "serial-editor", "role": "editor", "password": "a-password-admin-west-knows"}), http.StatusOK)
			// The administrator who knows the password loses West afterwards.
			env.must("narrow the setter", env.owner.put("/api/v1/users/"+f.adminWestID.String()+"/screen-scopes", map[string]any{"mode": "restricted", "scopes": []map[string]any{{"type": "group", "id": f.gDirect}}}), http.StatusOK)
			defer func() {
				env.must("restore the setter", env.owner.put("/api/v1/users/"+f.adminWestID.String()+"/screen-scopes", map[string]any{"mode": "restricted", "scopes": []map[string]any{{"type": "location", "id": f.west}, {"type": "group", "id": f.gDirect}}}), http.StatusOK)
			}()
			// One save removes West and is still open. A second save that
			// keeps West read the account before the first, so it looked
			// like no widening; it must be checked against the removal.
			tx, err := env.pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx) //nolint:errcheck
			if err := authz.ReplacePolicyTx(audit.WithSurface(ctx, audit.SurfaceStudio), tx, env.ownerID, uuid.MustParse(id), authz.PolicyInput{Mode: authz.ModeRestricted}); err != nil {
				t.Fatal(err)
			}
			done := make(chan rbacResponse, 1)
			go func() { done <- env.owner.put("/api/v1/users/"+id+"/screen-scopes", west) }()
			select {
			case response := <-done:
				t.Fatalf("access change finished while another was open: %d %s", response.status, response.raw)
			case <-time.After(500 * time.Millisecond):
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if response := <-done; response.status != http.StatusConflict || response.code() != "credentials_reset_required" {
				t.Errorf("restoring West after the removal = %d %s", response.status, response.raw)
			}
		})

		t.Run("whoever set the password limits later widening", func(t *testing.T) {
			id := create("delegated-editor", west)
			env.must("restricted admin sets the password", f.adminWest.patch("/api/v1/users/"+id, map[string]any{"name": "User delegated-editor", "username": "delegated-editor", "role": "editor", "password": "a-password-admin-west-knows"}), http.StatusOK)
			if response := env.owner.put("/api/v1/users/"+id+"/screen-scopes", map[string]any{"mode": "all"}); response.status != http.StatusConflict || response.code() != "credentials_reset_required" {
				t.Errorf("widen past the setter = %d %s", response.status, response.raw)
			}
			// What the setter could grant, and narrowing, still go through.
			env.must("widen within the setter", env.owner.put("/api/v1/users/"+id+"/screen-scopes", map[string]any{"mode": "restricted", "scopes": []map[string]any{{"type": "location", "id": f.west}, {"type": "group", "id": f.gDirect}}}), http.StatusOK)
			env.must("narrow", env.owner.put("/api/v1/users/"+id+"/screen-scopes", west), http.StatusOK)
			// Content follows the same rule.
			restricted := map[string]any{"libraryMode": "restricted", "tagMode": "all", "folderIds": []string{}, "tagIds": []string{}}
			env.must("narrow the content", env.owner.put("/api/v1/users/"+id+"/content-access", restricted), http.StatusOK)
			env.must("restrict the setter's content", env.owner.put("/api/v1/users/"+f.adminWestID.String()+"/content-access", restricted), http.StatusOK)
			if response := env.owner.put("/api/v1/users/"+id+"/content-access", map[string]any{"libraryMode": "all", "tagMode": "all", "folderIds": []string{}, "tagIds": []string{}}); response.status != http.StatusConflict || response.code() != "credentials_reset_required" {
				t.Errorf("content widen past the setter = %d %s", response.status, response.raw)
			}
			// Once the Owner sets a new password, the Owner's reach applies.
			env.must("owner sets the password", env.owner.patch("/api/v1/users/"+id, map[string]any{"name": "User delegated-editor", "username": "delegated-editor", "role": "editor", "password": "a-password-only-the-owner-knows"}), http.StatusOK)
			env.must("widen after the reset", env.owner.put("/api/v1/users/"+id+"/screen-scopes", map[string]any{"mode": "all"}), http.StatusOK)
		})
	})
}

// TestAccountManagementOnOneConnection runs the account management paths that
// check reach inside a transaction on a pool of one connection: each check
// must read through the transaction, not wait for a second connection.
func TestAccountManagementOnOneConnection(t *testing.T) {
	withRBACEnvironmentPool(t, "pool_max_conns=1", func(env *rbacEnvironment) {
		within := func(label string, call func() rbacResponse, want int) {
			t.Helper()
			done := make(chan rbacResponse, 1)
			go func() { done <- call() }()
			select {
			case response := <-done:
				if response.status != want {
					t.Errorf("%s = %d %s, want %d", label, response.status, response.raw, want)
				}
			case <-time.After(15 * time.Second):
				t.Fatalf("%s did not finish on one connection", label)
			}
		}
		create := func(username string) string {
			t.Helper()
			return env.id(env.must("create "+username, env.owner.post("/api/v1/users", map[string]any{"name": "User " + username, "username": username, "password": env.password, "role": "editor", "screenAccess": map[string]any{"mode": "all"}}), http.StatusCreated))
		}
		admin := env.id(env.must("create admin", env.owner.post("/api/v1/users", map[string]any{"name": "Admin", "username": "one-admin", "password": env.password, "role": "administrator", "screenAccess": map[string]any{"mode": "all"}}), http.StatusCreated))
		adminClient := env.login("one-admin")
		id := create("one-editor")
		within("edit with a password", func() rbacResponse {
			return adminClient.patch("/api/v1/users/"+id, map[string]any{"name": "User one-editor", "username": "one-editor", "role": "editor", "password": "a-password-the-admin-knows"})
		}, http.StatusOK)
		within("reset sign-in", func() rbacResponse { return adminClient.post("/api/v1/users/"+id+"/security/reset", nil) }, http.StatusNoContent)
		within("screen access after a delegated password", func() rbacResponse {
			return env.owner.put("/api/v1/users/"+id+"/screen-scopes", map[string]any{"mode": "restricted", "scopes": []map[string]any{}})
		}, http.StatusOK)
		within("content access after a delegated password", func() rbacResponse {
			return env.owner.put("/api/v1/users/"+id+"/content-access", map[string]any{"libraryMode": "restricted", "tagMode": "restricted", "folderIds": []string{}, "tagIds": []string{}})
		}, http.StatusOK)
		_ = admin
	})
}
