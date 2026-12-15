package playlists

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
)

// dataExpiryCapability is the Player's promise to stop showing the values of
// a dataset at its upstreamExpiry, also while it is offline.
const dataExpiryCapability = "data.expiry"

// sourceRequiresExpiry reports whether a Data Source provider publishes values
// that only a Player with dataExpiryCapability may receive. Every feed of an
// installed package does.
func (s *Service) sourceRequiresExpiry(provider string) bool {
	definition, ok := s.definitions.DataSource(provider)
	return ok && definition.AdapterID == contentdefs.FeedAdapterID
}

func (s *Service) reachableSourceRequiringExpiry(ctx context.Context, q presentationQuery, sourceIDs []uuid.UUID) (string, error) {
	for _, id := range sourceIDs {
		var provider, name string
		err := q.QueryRow(ctx, `SELECT provider,name FROM data_sources WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&provider, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return "", err
		}
		if s.sourceRequiresExpiry(provider) {
			return "Data Source “" + name + "”", nil
		}
	}
	return "", nil
}

func dataExpiryError(screen, source string) string {
	return fmt.Sprintf("%s cannot use %s.\n\nRequired:\n%s@1\n\nUpdate the Player. This version cannot remove the data when it expires.",
		screenClause(screen), source, dataExpiryCapability)
}

// withholdDocument removes every value from a document and marks its datasets
// unavailable. It keeps the fields, so a Widget still renders.
func withholdDocument(document *DataDocument) {
	if document == nil {
		return
	}
	for index := range document.Datasets {
		dataset := &document.Datasets[index]
		dataset.Scalar, dataset.Value = nil, nil
		dataset.Records, dataset.Points = nil, nil
		dataset.Cache.Unavailable = true
	}
}

// consumerGraphCTE walks the presentation graph from a Data Source ($2) up
// to the content that shows it, as refs(kind,id): the Widgets that bind it,
// and the Playlists and published Layouts that contain them, at any depth.
// A Widget is also an asset, which is how Quick Present and some Layouts
// record it. Unlike resourceGraphCTE it never walks down into a container's other
// content, so a Playlist that only shares an unrelated asset is not a
// consumer. $1 is the start kind.
const consumerGraphCTE = `
WITH RECURSIVE refs(kind,id) AS (
	SELECT $1::text,$2::uuid
	UNION
	SELECT next.kind,next.id
	FROM refs r
	CROSS JOIN LATERAL (
		SELECT 'widget'::text,w.asset_id AS id
		FROM widgets w
		WHERE r.kind='data_source'
		  AND jsonb_path_exists(w.configuration,'$.** ? (@ == $id)',jsonb_build_object('id',r.id::text))
		UNION
		-- A Widget presented directly (Quick Present) is an asset override.
		SELECT 'asset'::text,r.id
		WHERE r.kind='widget'
		UNION
		SELECT 'playlist'::text,i.playlist_id
		FROM playlist_items i
		WHERE r.kind='widget' AND i.asset_id=r.id
		UNION
		SELECT 'playlist'::text,pt.playlist_id
		FROM playlist_tags pt JOIN content_asset_tags at ON at.tag_id=pt.tag_id
		WHERE r.kind='widget' AND at.asset_id=r.id
		UNION
		SELECT 'playlist'::text,i.playlist_id
		FROM playlist_items i
		WHERE r.kind='layout' AND i.layout_id=r.id
		UNION
		SELECT 'layout'::text,l.id
		FROM layout_revision_dependencies d
		JOIN layout_revisions rev ON rev.id=d.revision_id
		JOIN layouts l ON l.published_revision_id=rev.id AND l.deleted_at IS NULL
		WHERE d.dependency_id=r.id AND d.dependency_type=r.kind
		  AND d.dependency_type IN ('asset','widget','data_source','playlist')
	) AS next(kind,id)
)`

// ScreensWithoutDataExpiryInTx names the screens that would show a Data
// Source and whose Player cannot remove its values at their expiry: every
// screen its Widgets reach through assignments, Display Groups, schedules,
// takeovers, and overrides. A package update checks it before a feed takes
// over a legacy Data Source.
func (s *Service) ScreensWithoutDataExpiryInTx(ctx context.Context, tx pgx.Tx, dataSourceID uuid.UUID) ([]string, error) {
	rows, err := tx.Query(ctx, consumerGraphCTE+`,
`+affectedScreensCTE+`
SELECT DISTINCT a.screen_id FROM affected a JOIN screens s ON s.id=a.screen_id
WHERE s.deleted_at IS NULL AND s.archived_at IS NULL ORDER BY a.screen_id`, "data_source", dataSourceID)
	if err != nil {
		return nil, err
	}
	screens, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, err
	}
	var names []string
	for _, screen := range screens {
		player, err := readPlayerPresentationCapabilities(ctx, tx, screen)
		if err != nil {
			return nil, err
		}
		if player.Native[dataExpiryCapability] < 1 {
			names = append(names, screenDisplayName(ctx, tx, screen))
		}
	}
	return names, nil
}
