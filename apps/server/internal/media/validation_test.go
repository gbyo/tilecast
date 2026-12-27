package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
)

func TestBulkAssetListsAreValidatedBeforeTheDatabase(t *testing.T) {
	oversized := make([]uuid.UUID, 101)
	for index := range oversized {
		oversized[index] = uuid.New()
	}
	service := &Service{}
	for name, ids := range map[string][]uuid.UUID{"empty": nil, "duplicate": {oversized[0], oversized[0]}, "oversized": oversized} {
		for action, run := range map[string]func(context.Context, []uuid.UUID, uuid.UUID) error{"archive": service.ArchiveAssets, "restore": service.RestoreAssets} {
			var validation *ValidationError
			if err := run(context.Background(), ids, uuid.New()); !errors.As(err, &validation) {
				t.Errorf("%s with %s IDs = %v, want a ValidationError", action, name, err)
			}
		}
	}
}

// A database that does not answer is not a mistake in the configuration.
func TestFailedReferenceLookupIsNotAValidationError(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://tilecast@127.0.0.1:1/none?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	pool.Close()
	normalizer := definitionConfigNormalizer{service: &Service{db: pool}, schema: contentdefs.ConfigurationSchema{Fields: []contentdefs.FieldDefinition{
		{Key: "image", Label: "Image", Control: "media_asset", MediaTypes: []string{"image"}},
	}}}
	var validation *ValidationError
	_, err = normalizer.Normalize(context.Background(), json.RawMessage(`{"image":"`+uuid.NewString()+`"}`))
	if err == nil || errors.As(err, &validation) {
		t.Fatalf("lookup on a closed pool = %v, want an untyped error", err)
	}
	_, err = normalizer.Normalize(context.Background(), json.RawMessage(`{"image":"not-an-id"}`))
	if !errors.As(err, &validation) {
		t.Fatalf("a malformed ID = %v, want a ValidationError", err)
	}
	_, err = normalizer.Normalize(context.Background(), json.RawMessage(`{"unknown":1}`))
	if !errors.As(err, &validation) {
		t.Fatalf("an unknown field = %v, want a ValidationError", err)
	}
}

// The URL policy can refuse a request while it is under way, for example on a
// redirect. That refusal keeps its own text.
func TestUnreachableKeepsAPolicyRefusal(t *testing.T) {
	refused := unreachable(fmt.Errorf("Get https://feed.example.org: %w", invalid("Source URL has no permitted address")))
	var validation *ValidationError
	if !errors.As(refused, &validation) || refused.Error() != "Source URL has no permitted address" {
		t.Fatalf("refusal = %v", refused)
	}
	if broken := unreachable(errors.New("connection reset")); !errors.Is(broken, ErrSourceUnreachable) || errors.As(broken, &validation) {
		t.Fatalf("broken connection = %v", broken)
	}
}
