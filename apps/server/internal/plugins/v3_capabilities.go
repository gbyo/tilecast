package plugins

// Plugin capabilities (docs/adr/plugin-access-and-sessions.md). The Server
// stores every definition it has seen. A key is active while a plugin that
// declares it is installed; an inactive key grants nothing, and the role rows
// that hold it stay so the grant returns with the plugin.

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// capabilityRoute resolves the capability of an AccessCapability route to its
// role key: a declared plugin capability or a core capability.
func capabilityRoute(manifest plugin.Manifest, access plugin.Access) (auth.Capability, error) {
	key, err := manifest.ResolveCapabilityReference(access.Capability())
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(key, plugin.PluginCapabilityPrefix) {
		if _, ok := auth.LookupCapability(key); !ok || auth.IsPluginCapabilityKey(key) {
			return "", fmt.Errorf("%q is not a core capability", key)
		}
	}
	return auth.Capability(key), nil
}

// declaredCapabilities returns a manifest's plugin capabilities with their
// requirements resolved to role keys. A core requirement must name the core
// vocabulary.
func declaredCapabilities(manifest plugin.Manifest) ([]auth.PluginCapability, error) {
	if manifest.Access == nil {
		return nil, nil
	}
	out := make([]auth.PluginCapability, 0, len(manifest.Access.Capabilities))
	for _, declared := range manifest.Access.Capabilities {
		requires := []auth.Capability{}
		for _, reference := range declared.Requires {
			key, err := manifest.ResolveCapabilityReference(reference)
			if err != nil {
				return nil, fmt.Errorf("plugin %s: %w", manifest.ID, err)
			}
			if !strings.HasPrefix(key, plugin.PluginCapabilityPrefix) {
				definition, ok := auth.LookupCapability(key)
				if !ok || definition.OwnerReserved || !definition.Delegable {
					return nil, fmt.Errorf("plugin %s: capability %s requires %s, which is not a core capability a role can hold", manifest.ID, declared.Name, key)
				}
			}
			requires = append(requires, auth.Capability(key))
		}
		out = append(out, auth.PluginCapability{
			Key:         auth.Capability(plugin.PluginCapabilityKey(manifest.ID, declared.Name)),
			Plugin:      manifest.ID,
			Title:       declared.Title,
			Description: declared.Description,
			Requires:    requires,
		})
	}
	return out, nil
}

// SyncCapabilities stores the capability definitions of the hosted plugins,
// marks each active or inactive from the installation records, and loads the
// process view that role resolution reads. It runs at startup and after every
// install and removal.
func (s *Service) SyncCapabilities(ctx context.Context) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err = syncCapabilities(ctx, tx, s.hosted); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return auth.LoadPluginCapabilities(ctx, s.db)
}

func syncCapabilities(ctx context.Context, tx pgx.Tx, hosted []hostedPlugin) error {
	// One writer at a time, so concurrent installs cannot interleave.
	if _, err := tx.Exec(ctx, `LOCK TABLE plugin_capability_definitions IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return fmt.Errorf("sync plugin capabilities: %w", err)
	}
	installed := map[string]bool{}
	rows, err := tx.Query(ctx, `SELECT plugin_id FROM plugin_installations`)
	if err != nil {
		return fmt.Errorf("sync plugin capabilities: %w", err)
	}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		installed[id] = true
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	declared := []string{}
	for _, item := range hosted {
		definitions, err := declaredCapabilities(item.manifest)
		if err != nil {
			return err
		}
		active := installed[item.manifest.ID]
		for _, definition := range definitions {
			requires := make([]string, 0, len(definition.Requires))
			for _, requirement := range definition.Requires {
				requires = append(requires, string(requirement))
			}
			declared = append(declared, string(definition.Key))
			if _, err = tx.Exec(ctx, `INSERT INTO plugin_capability_definitions(key,plugin,title,description,requires,active,removed_at)
				VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6 THEN NULL ELSE now() END)
				ON CONFLICT (key) DO UPDATE SET
					plugin=EXCLUDED.plugin, title=EXCLUDED.title, description=EXCLUDED.description,
					requires=EXCLUDED.requires, active=EXCLUDED.active,
					removed_at=CASE WHEN EXCLUDED.active THEN NULL
						ELSE COALESCE(plugin_capability_definitions.removed_at, now()) END`,
				string(definition.Key), definition.Plugin, definition.Title, definition.Description, requires, active); err != nil {
				return fmt.Errorf("sync plugin capabilities: %w", err)
			}
		}
	}
	// A key no hosted plugin declares now grants nothing: its plugin was
	// removed from the release, or a new version dropped the key.
	if _, err = tx.Exec(ctx, `UPDATE plugin_capability_definitions
		SET active=FALSE, removed_at=COALESCE(removed_at, now())
		WHERE NOT (key = ANY($1)) AND active`, declared); err != nil {
		return fmt.Errorf("sync plugin capabilities: %w", err)
	}
	return nil
}

// CapabilityHolder is a custom role that holds a capability of a plugin.
// The install review shows it: installing the plugin again returns the grant.
type CapabilityHolder struct {
	RoleKey      string   `json:"roleKey"`
	RoleName     string   `json:"roleName"`
	Capabilities []string `json:"capabilities"`
}

func (s *Service) capabilityHolders(ctx context.Context, pluginID string) ([]CapabilityHolder, error) {
	rows, err := s.db.Query(ctx, `SELECT r.key, r.name, array_agg(rc.capability ORDER BY rc.capability)
		FROM role_capabilities rc
		JOIN plugin_capability_definitions d ON d.key = rc.capability
		JOIN roles r ON r.key = rc.role_key
		WHERE d.plugin = $1
		GROUP BY r.key, r.name
		ORDER BY lower(r.name), r.key`, pluginID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CapabilityHolder{}
	for rows.Next() {
		var holder CapabilityHolder
		if err := rows.Scan(&holder.RoleKey, &holder.RoleName, &holder.Capabilities); err != nil {
			return nil, err
		}
		out = append(out, holder)
	}
	return out, rows.Err()
}

// CapabilityReview is one declared plugin capability as the install review
// and the role editor show it.
type CapabilityReview struct {
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Requires    []string `json:"requires"`
}

func capabilityReviews(m plugin.Manifest) []CapabilityReview {
	out := []CapabilityReview{}
	if m.Access == nil {
		return out
	}
	for _, declared := range m.Access.Capabilities {
		requires := []string{}
		for _, reference := range declared.Requires {
			if key, err := m.ResolveCapabilityReference(reference); err == nil {
				requires = append(requires, key)
			}
		}
		out = append(out, CapabilityReview{
			Key: plugin.PluginCapabilityKey(m.ID, declared.Name), Name: declared.Name,
			Title: declared.Title, Description: declared.Description, Requires: requires,
		})
	}
	return out
}

func (s *Service) fillCapabilityHolders(ctx context.Context, entry *CatalogPlugin) error {
	if entry.Installed || len(entry.AccessCapabilities) == 0 {
		return nil
	}
	holders, err := s.capabilityHolders(ctx, entry.ID)
	if err != nil {
		return err
	}
	entry.CapabilityHolders = holders
	return nil
}

// DeclaredCapabilityKeys lists the plugin capability keys of the hosted
// plugins, installed or not.
func (s *Service) DeclaredCapabilityKeys() []string {
	out := []string{}
	for _, hosted := range s.hosted {
		for _, review := range capabilityReviews(hosted.manifest) {
			out = append(out, review.Key)
		}
	}
	return out
}

// PluginName is the display name of a hosted plugin, or its identifier when
// this release does not host it.
func (s *Service) PluginName(id string) string {
	for _, hosted := range s.hosted {
		if hosted.manifest.ID == id {
			return hosted.manifest.Name
		}
	}
	return id
}
