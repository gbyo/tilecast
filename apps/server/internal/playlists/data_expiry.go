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

// ScreensWithoutDataExpiryInTx names the screens that would show a Data
// Source and whose Player cannot remove its values at their expiry: every
// screen its Widgets reach through assignments, Display Groups, schedules,
// takeovers, and overrides. A package update checks it before a feed takes
// over a legacy Data Source.
func (s *Service) ScreensWithoutDataExpiryInTx(ctx context.Context, tx pgx.Tx, dataSourceID uuid.UUID) ([]string, error) {
	rows, err := tx.Query(ctx, resourceGraphCTE+`,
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
