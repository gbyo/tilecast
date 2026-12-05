package plugins

import (
	"context"
	"time"
)

// purgeListRetention is how long a withdrawn private plugin asset stays on
// the purge list of a screen that received it. playlists builds the list;
// this pass removes the grant rows after it.
const purgeListRetention = 7 * 24 * time.Hour

// PurgeWithdrawnGrants deletes the screen grants of private plugin assets
// that were withdrawn more than seven days ago. Their digests have left
// every purge list by then.
func (s *Service) PurgeWithdrawnGrants(ctx context.Context) (int, error) {
	now := s.clock.Now()
	// A screen that stopped asking for manifests keeps its current grants.
	// Once the asset is gone, its grant is withdrawn here, so the table stays
	// bounded by the screens and the assets that exist.
	if _, err := s.db.Exec(ctx, `UPDATE plugin_asset_screen_grants g SET withdrawn_at=$1 WHERE withdrawn_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM plugin_feed_blobs b WHERE b.asset_id=g.asset_id)`, now); err != nil {
		return 0, err
	}
	tag, err := s.db.Exec(ctx, `DELETE FROM plugin_asset_screen_grants WHERE withdrawn_at IS NOT NULL AND withdrawn_at<$1`,
		now.Add(-purgeListRetention))
	return int(tag.RowsAffected()), err
}
