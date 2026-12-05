package playlists

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/externalplugins"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// projectPlayerState appends Plugin API v2 state entries and the verified
// media variants they declare. A media reference that no longer resolves to
// an available, Player-compatible library variant is removed from its entry,
// so a Player never has to verify a claim the manifest does not carry; the
// plugin's player.media@1 binding then answers null for it.
func (s *Service) projectPlayerState(ctx context.Context, manifest *Manifest, screenID uuid.UUID, reported map[string]int, now time.Time) error {
	entries, err := s.plugins.PlayerStateForScreen(ctx, screenID, reported)
	if err != nil {
		return err
	}
	if len(manifest.Plugins)+len(entries) > maxManifestPlugins {
		return fmt.Errorf("%w: more than %d Player manifest plugin entries", ErrConflict, maxManifestPlugins)
	}
	for _, entry := range entries {
		kept := []plugin.MediaRef{}
		for _, ref := range entry.Media {
			variant := ref.VariantID
			asset, resolveErr := s.resolveAssetVariant(ctx, ref.AssetID, &variant)
			if errors.Is(resolveErr, pgx.ErrNoRows) || (resolveErr == nil && !windowAvailable(asset.AvailableFrom, asset.ExpiresAt, now)) {
				continue
			}
			if resolveErr != nil {
				return resolveErr
			}
			kept = append(kept, ref)
			if !manifestHasVariant(manifest, asset.AssetID, asset.VariantID) {
				manifest.Assets = append(manifest.Assets, asset)
			}
		}
		for _, assetID := range entry.PluginAssets {
			asset, resolveErr := s.resolvePluginStateAsset(ctx, assetID, entry.Plugin)
			if errors.Is(resolveErr, pgx.ErrNoRows) {
				continue
			}
			if resolveErr != nil {
				return resolveErr
			}
			kept = append(kept, plugin.MediaRef{AssetID: asset.AssetID, VariantID: asset.VariantID})
			if !manifestHasVariant(manifest, asset.AssetID, asset.VariantID) {
				manifest.Assets = append(manifest.Assets, asset)
			}
		}
		entry.PluginAssets = nil
		entry.Media = kept
		fonts, err := s.projectStateFonts(ctx, manifest, entry.Fonts)
		if err != nil {
			return err
		}
		entry.Fonts = fonts
		copy := entry
		manifest.Plugins = append(manifest.Plugins, ManifestPluginEntry{State: &copy})
	}
	return nil
}

// resolvePluginStateAsset resolves a private plugin asset that Player
// state names. It must belong to the plugin and not be revoked. The screen
// grant then follows the manifest, as for a feed image.
func (s *Service) resolvePluginStateAsset(ctx context.Context, assetID uuid.UUID, pluginID string) (ManifestAsset, error) {
	var asset ManifestAsset
	err := s.db.QueryRow(ctx, `SELECT v.asset_id,v.id,v.mime_type,encode(v.sha256,'hex'),v.file_size,v.width,v.height,v.duration_seconds,a.available_from,a.expires_at
		FROM plugin_playable_feed_blobs b JOIN assets a ON a.id=b.asset_id AND a.deleted_at IS NULL AND a.processing_status='ready'
		JOIN asset_variants v ON v.asset_id=a.id AND v.deleted_at IS NULL AND v.player_compatible=TRUE
		WHERE b.asset_id=$1 AND b.plugin_id=$2 AND b.revoked_at IS NULL
		ORDER BY CASE v.kind WHEN 'playback' THEN 0 WHEN 'original' THEN 1 ELSE 2 END,v.id LIMIT 1`, assetID, pluginID).
		Scan(&asset.AssetID, &asset.VariantID, &asset.MIMEType, &asset.SHA256, &asset.FileSize, &asset.Width, &asset.Height, &asset.DurationSeconds, &asset.AvailableFrom, &asset.ExpiresAt)
	if err != nil {
		return ManifestAsset{}, err
	}
	asset.DownloadPath = "/api/v1/player/assets/" + asset.AssetID.String() + "/variants/" + asset.VariantID.String()
	return asset, nil
}

// projectStateFonts resolves the library families a state entry declares. A
// family that was removed, or has no ready face, is dropped from the entry,
// so the Player's player.fonts@1 binding answers null for it and the plugin
// keeps its own face. Face files join the manifest assets, so each is a
// verified download.
func (s *Service) projectStateFonts(ctx context.Context, manifest *Manifest, declared []plugin.FontRef) ([]plugin.FontRef, error) {
	var kept []plugin.FontRef
	for _, ref := range declared {
		font, err := s.projectFont(ctx, manifest, ref.ID)
		if err != nil {
			return nil, err
		}
		if font == nil {
			continue
		}
		resolved := plugin.FontRef{ID: font.ID, Family: font.Family}
		for _, face := range font.Faces {
			resolved.Faces = append(resolved.Faces, plugin.FontFace(face))
		}
		kept = append(kept, resolved)
	}
	return kept, nil
}

// reportsPlayerPluginHost is the only gate for Plugin API v2 state: the
// Player says it hosts v2 contributions. Platform names never decide it.
func reportsPlayerPluginHost(player playerPresentationCapabilities) bool {
	return player.Reported && player.Native[plugin.PlayerPluginHostCapability] >= plugin.PlayerPluginHostVersion
}

func manifestHasVariant(manifest *Manifest, assetID, variantID uuid.UUID) bool {
	for _, existing := range manifest.Assets {
		if existing.AssetID == assetID && existing.VariantID == variantID {
			return true
		}
	}
	return false
}

// maxManifestPlugins is the manifest schema's plugins array limit, which
// Player Core enforces.
const maxManifestPlugins = 64

const (
	ManifestSchemaExternalPlugins = 20
	// ManifestSchemaPlayerPlugins adds Plugin API v2 plugin_state entries.
	ManifestSchemaPlayerPlugins = 21
)

// ManifestPluginEntry composes separate bundled v1, bundled v2, and external
// contracts. It does not add third-party types or identities to the bundled
// Plugin SDK.
type ManifestPluginEntry struct {
	Builtin  *plugins.ManifestPlugin
	State    *plugins.PlayerStateEntry
	External *externalplugins.Entry
}

func (e ManifestPluginEntry) MarshalJSON() ([]byte, error) {
	set := 0
	for _, present := range []bool{e.Builtin != nil, e.State != nil, e.External != nil} {
		if present {
			set++
		}
	}
	switch {
	case set != 1:
	case e.Builtin != nil && !plugin.ReservedPlayerEntryTypes[e.Builtin.Type]:
		return json.Marshal(e.Builtin)
	case e.State != nil && e.State.Type == plugin.PlayerStateEntryType:
		return json.Marshal(e.State)
	case e.External != nil && e.External.Type == "external_plugin":
		return json.Marshal(e.External)
	}
	return nil, fmt.Errorf("manifest plugin entry requires exactly one matching contract")
}

func (e *ManifestPluginEntry) UnmarshalJSON(raw []byte) error {
	var header struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &header); err != nil {
		return err
	}
	*e = ManifestPluginEntry{}
	switch header.Type {
	case "external_plugin":
		var entry externalplugins.Entry
		if err := json.Unmarshal(raw, &entry); err != nil {
			return err
		}
		e.External = &entry
	case plugin.PlayerStateEntryType:
		var entry plugins.PlayerStateEntry
		if err := json.Unmarshal(raw, &entry); err != nil {
			return err
		}
		e.State = &entry
	default:
		var entry plugins.ManifestPlugin
		if err := json.Unmarshal(raw, &entry); err != nil {
			return err
		}
		e.Builtin = &entry
	}
	return nil
}
