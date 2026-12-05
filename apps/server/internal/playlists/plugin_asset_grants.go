package playlists

import (
	"context"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	// PlayerPurgeCapability is what a Player reports when it deletes the
	// cached objects of a manifest's purge list and never uses them as an
	// offline fallback. Such Players also enforce hard Data Document expiry.
	// The purge list is an additive key of schema 21.
	PlayerPurgeCapability = "manifest.purge"
	// purgeRetention is how long a withdrawn digest stays on a screen's
	// purge list.
	purgeRetention = 7 * 24 * time.Hour
	// maxPurgeDigests bounds the purge list of one manifest.
	maxPurgeDigests = 256
)

// reportsPlayerPurge says whether the Player reads the purge list. Only a
// Player that hosts Plugin API v2 receives schema 21, which carries it.
func reportsPlayerPurge(player playerPresentationCapabilities) bool {
	return reportsPlayerPluginHost(player) && player.Native[PlayerPurgeCapability] >= 1
}

// syncPluginAssetGrants records which private plugin assets this screen's
// manifest names. A private asset the manifest names gets a current grant,
// which the Player asset endpoint requires. A grant the manifest no longer
// names is withdrawn, and its digest stays on the screen's purge list for
// seven days unless the manifest names the same bytes for another reason.
//
// Most builds change nothing, so it reads first and writes only when the
// set of current grants differs. It runs for every screen, whether or not
// its Player reads the purge list, so the grants are complete when a Player
// is updated. The purge list is read only when withPurge is set.
func (s *Service) syncPluginAssetGrants(ctx context.Context, manifest *Manifest, screenID uuid.UUID, now time.Time, withPurge bool) ([]string, error) {
	ids := make([]uuid.UUID, 0, len(manifest.Assets))
	named := make([][]byte, 0, len(manifest.Assets))
	for _, asset := range manifest.Assets {
		ids = append(ids, asset.AssetID)
		if digest, err := hex.DecodeString(strings.ToLower(asset.SHA256)); err == nil && len(digest) == 32 {
			named = append(named, digest)
		}
	}
	var changed bool
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('plugin_asset_grants:' || $1::text, 0))`, screenID); err != nil {
			return err
		}
		var current int64
		if err := tx.QueryRow(ctx, `SELECT manifest_version FROM screen_manifest_state WHERE screen_id=$1`, screenID).Scan(&current); err != nil {
			return err
		}
		if current != manifest.ManifestVersion {
			return fmt.Errorf("%w: screen changed during manifest build", ErrConflict)
		}
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM plugin_playable_feed_blobs b WHERE b.asset_id=ANY($2)
			AND NOT EXISTS (SELECT 1 FROM plugin_asset_screen_grants g WHERE g.screen_id=$1 AND g.asset_id=b.asset_id AND g.withdrawn_at IS NULL))
		OR EXISTS (SELECT 1 FROM plugin_asset_screen_grants g WHERE g.screen_id=$1 AND g.withdrawn_at IS NULL
			AND NOT (g.asset_id=ANY($2) AND EXISTS (SELECT 1 FROM plugin_playable_feed_blobs b WHERE b.asset_id=g.asset_id)))`,
			screenID, ids).Scan(&changed); err != nil {
			return err
		}
		if changed {
			return s.writePluginAssetGrants(ctx, tx, screenID, ids, now)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if !withPurge {
		return nil, nil
	}
	rows, err := s.db.Query(ctx, `SELECT encode(sha256,'hex') FROM plugin_asset_screen_grants
		WHERE screen_id=$1 AND withdrawn_at IS NOT NULL AND withdrawn_at>$2 AND NOT (sha256=ANY($3))
		GROUP BY sha256 ORDER BY max(withdrawn_at) DESC, sha256 LIMIT $4`, screenID, now.Add(-purgeRetention), named, maxPurgeDigests)
	if err != nil {
		return nil, err
	}
	purge, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	return purge, nil
}

// writePluginAssetGrants grants the private assets in ids and withdraws
// every other current grant of the screen, including one whose asset was
// revoked.
func (s *Service) writePluginAssetGrants(ctx context.Context, tx pgx.Tx, screenID uuid.UUID, ids []uuid.UUID, now time.Time) error {
	if _, err := tx.Exec(ctx, `INSERT INTO plugin_asset_screen_grants(screen_id,asset_id,plugin_id,sha256,granted_at)
			SELECT $1,b.asset_id,b.plugin_id,b.sha256,$3 FROM plugin_playable_feed_blobs b WHERE b.asset_id=ANY($2)
			ON CONFLICT (screen_id,asset_id) DO UPDATE SET withdrawn_at=NULL,granted_at=EXCLUDED.granted_at
			WHERE plugin_asset_screen_grants.withdrawn_at IS NOT NULL`, screenID, ids, now); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE plugin_asset_screen_grants g SET withdrawn_at=$3
			WHERE g.screen_id=$1 AND g.withdrawn_at IS NULL AND NOT (g.asset_id=ANY($2)
				AND EXISTS (SELECT 1 FROM plugin_playable_feed_blobs b WHERE b.asset_id=g.asset_id))`, screenID, ids, now)
	return err
}
