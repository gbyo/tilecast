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
