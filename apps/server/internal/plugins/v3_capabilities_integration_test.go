package plugins

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplecapabilities"
)

const (
	counterAdvance = auth.Capability("plugin.sample_counter.advance")
	counterReset   = auth.Capability("plugin.sample_counter.reset")
	counterScreens = auth.Capability("plugin.sample_counter.screens")
)

func noRoleAudit(context.Context, pgx.Tx, string, string, []string) error { return nil }

// A plugin capability is active only while its plugin is installed. Owner and
// Administrator hold every active key; a custom role holds the keys an
// operator grants, and keeps an inactive key's row so the grant returns with
// the plugin.
func TestPluginCapabilitiesFollowInstallation(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		t.Cleanup(func() { auth.SetPluginCapabilities(nil) })
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_capability_definitions; DELETE FROM roles WHERE NOT builtin`); err != nil {
			t.Fatal(err)
		}
		service := NewService(env.pool, nil, WithPlugins(samplecapabilities.New()))
		accounts := auth.NewService(env.pool, time.Hour)
		owner := auth.Delegator{UserID: env.userID, Role: auth.RoleOwner}
		if err := service.SyncCapabilities(env.ctx); err != nil {
			t.Fatal(err)
		}
		definitions := auth.PluginCapabilities()
		if len(definitions) != 3 || definitions[0].Active {
			t.Fatalf("definitions before install = %+v", definitions)
		}
		holds := func(role string, capability auth.Capability) bool {
			t.Helper()
			set, err := accounts.ResolveCapabilities(env.ctx, role)
			if err != nil {
				t.Fatal(err)
			}
			return set.Has(capability)
		}
		if holds(auth.RoleOwner, counterAdvance) {
			t.Fatal("Owner holds an inactive plugin capability")
		}
		clerk := auth.RoleInput{Name: "Counter clerk", Capabilities: []string{"plugins.use", string(counterAdvance)}}
		var invalid *auth.RoleValidationError
		if _, err := accounts.CreateRole(env.ctx, owner, clerk, noRoleAudit); !errors.As(err, &invalid) {
			t.Fatalf("granted an inactive key: %v", err)
		}

		if _, _, err := service.Install(env.ctx, samplecapabilities.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		for _, role := range []string{auth.RoleOwner, auth.RoleAdministrator} {
			if !holds(role, counterAdvance) || !holds(role, counterReset) {
				t.Fatalf("%s does not hold the active plugin capabilities", role)
			}
		}
		for _, role := range []string{auth.RoleEditor, auth.RoleContributor, auth.RoleViewer} {
			if holds(role, counterAdvance) {
				t.Fatalf("built-in %s holds a plugin capability", role)
			}
		}
		for name, input := range map[string]auth.RoleInput{
			"missing plugins.use":    {Name: "No use", Capabilities: []string{string(counterAdvance)}},
			"missing plugin require": {Name: "No advance", Capabilities: []string{"plugins.use", string(counterReset)}},
			"missing core require":   {Name: "No screens", Capabilities: []string{"plugins.use", string(counterScreens)}},
			"undeclared plugin key":  {Name: "Unknown", Capabilities: []string{"plugins.use", "plugin.sample_counter.unknown"}},
		} {
			if _, err := accounts.CreateRole(env.ctx, owner, input, noRoleAudit); !errors.As(err, &invalid) {
				t.Errorf("%s: %v", name, err)
			}
		}
		role, err := accounts.CreateRole(env.ctx, owner, clerk, noRoleAudit)
		if err != nil {
			t.Fatal(err)
		}
		if !holds(role.Key, counterAdvance) || holds(role.Key, counterReset) {
			t.Fatalf("clerk capabilities = %v", role.Capabilities)
		}
		// A delegator grants only what it holds.
		limited := auth.Delegator{Role: role.Key, Capabilities: auth.NewCapabilitySet(auth.CapPluginsUse, counterAdvance, auth.CapRolesManage)}
		if limited.CanDelegate(auth.NewCapabilitySet(counterReset)) || !limited.CanDelegate(auth.NewCapabilitySet(counterAdvance)) {
			t.Fatal("delegation of plugin capabilities")
		}

		if err = service.Remove(env.ctx, samplecapabilities.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if holds(role.Key, counterAdvance) || holds(auth.RoleOwner, counterAdvance) {
			t.Fatal("an inactive key still grants")
		}
		stored, err := accounts.GetRole(env.ctx, role.Key)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(stored.InactiveCapabilities, []string{string(counterAdvance)}) {
			t.Fatalf("inactive capabilities = %v", stored.InactiveCapabilities)
		}
		grants, err := accounts.RoleGrantCapabilities(env.ctx, role.Key)
		if err != nil || limited.CanAssignRole(role.Key, grants) {
			t.Fatalf("dormant grant was delegable: %v, %v", grants, err)
		}
		// Saving the role keeps the inactive row.
		if _, err = accounts.UpdateRole(env.ctx, owner, role.Key, auth.RoleInput{Name: "Front counter", Capabilities: []string{"plugins.use"}}, noRoleAudit); err != nil {
			t.Fatal(err)
		}
		item, err := service.CatalogItem(env.ctx, samplecapabilities.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(item.AccessCapabilities) != 3 || len(item.CapabilityHolders) != 1 || item.CapabilityHolders[0].RoleKey != role.Key {
			t.Fatalf("install review = %+v / %+v", item.AccessCapabilities, item.CapabilityHolders)
		}

		if _, _, err = service.Install(env.ctx, samplecapabilities.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if !holds(role.Key, counterAdvance) {
			t.Fatal("reinstalling did not return the grant")
		}
		routes, err := service.Routes()
		if err != nil {
			t.Fatal(err)
		}
		required := map[string]auth.Capability{}
		for _, route := range routes {
			required[route.Method+" "+route.Pattern] = route.Capability
		}
		if required["POST /plugins/sample-counter/reset"] != counterReset || required["GET /plugins/sample-counter/screens"] != auth.CapScreenRead {
			t.Fatalf("route capabilities = %v", required)
		}

		// A grant whose prerequisite was removed while the plugin was not
		// installed is pending after reinstall. The editor receives it, so a
		// save that restores the prerequisite keeps it.
		if err = service.Remove(env.ctx, samplecapabilities.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if _, err = accounts.UpdateRole(env.ctx, owner, role.Key, auth.RoleInput{Name: "Front counter"}, noRoleAudit); err != nil {
			t.Fatal(err)
		}
		if _, _, err = service.Install(env.ctx, samplecapabilities.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if holds(role.Key, counterAdvance) {
			t.Fatal("a grant without its prerequisite is effective")
		}
		stored, err = accounts.GetRole(env.ctx, role.Key)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(stored.PendingCapabilities, []string{string(counterAdvance)}) {
			t.Fatalf("pending capabilities = %v", stored.PendingCapabilities)
		}
		// A save that keeps the pending grant without its prerequisite is
		// refused, so the grant is never dropped without a decision.
		if _, err = accounts.UpdateRole(env.ctx, owner, role.Key, auth.RoleInput{Name: "Front counter", Capabilities: stored.PendingCapabilities}, noRoleAudit); !errors.As(err, &invalid) {
			t.Fatalf("saved a pending grant without its prerequisite: %v", err)
		}
		if _, err = accounts.UpdateRole(env.ctx, owner, role.Key, auth.RoleInput{Name: "Front counter", Capabilities: append([]string{"plugins.use"}, stored.PendingCapabilities...)}, noRoleAudit); err != nil {
			t.Fatal(err)
		}
		if !holds(role.Key, counterAdvance) {
			t.Fatal("restoring the prerequisite did not return the grant")
		}
		if stored, err = accounts.GetRole(env.ctx, role.Key); err != nil || len(stored.PendingCapabilities) != 0 {
			t.Fatalf("pending capabilities after restore = %v, %v", stored.PendingCapabilities, err)
		}
	})
}
