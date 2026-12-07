package approvals

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
)

// Reference is a content graph edge, either from a publication snapshot or
// from a published root.
type Reference struct {
	Kind string
	ID   uuid.UUID
}

// GateManagedReferencesTx checks the managed presentation behind each Widget,
// including those reached through published playlist and Layout dependencies.
// Only published static playlist items participate. UNION deduplicates shared
// dependencies and terminates cycles; callers validate the graph separately.
func GateManagedReferencesTx(ctx context.Context, tx pgx.Tx, gate func(context.Context, pgx.Tx, string, uuid.UUID) error, refs []Reference) error {
	if gate == nil || len(refs) == 0 {
		return nil
	}
	kinds, ids := make([]string, 0, len(refs)), make([]uuid.UUID, 0, len(refs))
	for _, ref := range refs {
		kinds, ids = append(kinds, ref.Kind), append(ids, ref.ID)
	}
	rows, err := tx.Query(ctx, `
		WITH RECURSIVE refs(kind,id) AS (
			SELECT * FROM unnest($1::text[],$2::uuid[])
			UNION
			SELECT next.kind,next.id
			FROM refs ref
			CROSS JOIN LATERAL (
				SELECT CASE WHEN i.layout_id IS NULL THEN 'asset' ELSE 'layout' END,COALESCE(i.layout_id,i.asset_id)
				FROM playlist_items i JOIN playlists p ON p.id=i.playlist_id
				WHERE ref.kind='playlist' AND p.id=ref.id AND p.deleted_at IS NULL AND p.source_type='static'
				UNION
				SELECT d.dependency_type,d.dependency_id
				FROM layouts l JOIN `+layoutgraph.VisibleDependencies+` d ON d.revision_id=l.published_revision_id
				WHERE ref.kind='layout' AND l.id=ref.id AND l.deleted_at IS NULL
				  AND d.dependency_type IN ('playlist','widget','asset')
			) AS next(kind,id)
		)
		SELECT DISTINCT m.playlist_id
		FROM refs r JOIN external_package_managed_presentations m
		  ON (r.kind='playlist' AND r.id=m.playlist_id)
		  OR (r.kind IN ('widget','asset') AND r.id=m.widget_id)
		ORDER BY m.playlist_id`, kinds, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	var managedIDs []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return err
		}
		managedIDs = append(managedIDs, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	// No nested queries until the result set has released the transaction's connection.
	rows.Close()
	for _, id := range managedIDs {
		if err := gate(ctx, tx, TypePlaylist, id); err != nil {
			return fmt.Errorf("approve the managed presentation under Content review: %w", err)
		}
	}
	return nil
}
