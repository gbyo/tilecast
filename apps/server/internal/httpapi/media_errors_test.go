package httpapi

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

// The status follows the type of a media error, never the words in it. An
// infrastructure error that happens to say "invalid", "source" or "JSON" stays
// a Server fault, and its text goes to the log only.
func TestMediaErrorStatusFollowsTheType(t *testing.T) {
	for _, test := range []struct {
		name    string
		err     error
		status  int
		code    string
		message string
	}{
		{"database error", &pgconn.PgError{Code: "22021", Message: `invalid byte sequence for encoding "UTF8": secret-detail`}, 500, "internal_error", ""},
		{"constraint error", fmt.Errorf("save: %w", &pgconn.PgError{Code: "23503", Message: `violates foreign key constraint "data_sources_secret-detail"`}), 500, "internal_error", ""},
		{"file error", fmt.Errorf("source JSON: %w", &fs.PathError{Op: "open", Path: "/data/media/secret-detail", Err: fs.ErrPermission}), 500, "internal_error", ""},
		{"validation error", &media.ValidationError{Err: errors.New("weather units are wrong")}, 422, "validation_failed", "weather units are wrong"},
		{"wrapped validation error", fmt.Errorf("secret-detail: %w", &media.ValidationError{Err: errors.New("weather units are wrong")}), 422, "validation_failed", "weather units are wrong"},
		{"asset in use", media.ErrAssetInUse, 409, "asset_in_use", ""},
		{"unreachable source", fmt.Errorf("%w: dial tcp 10.0.0.7:443: secret-detail", media.ErrSourceUnreachable), 422, "validation_failed", "The source could not be reached. Check its address and try again."},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &server{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
			response := httptest.NewRecorder()
			s.writeMediaError(response, httptest.NewRequest(http.MethodPost, "/api/v1/data-sources", nil), test.err)
			body := response.Body.String()
			if response.Code != test.status || !strings.Contains(body, `"`+test.code+`"`) || !strings.Contains(body, test.message) {
				t.Fatalf("got %d %s, want %d %s %q", response.Code, body, test.status, test.code, test.message)
			}
			if strings.Contains(body, "secret-detail") {
				t.Fatalf("the response exposes the internal error: %s", body)
			}
		})
	}
}

func TestBulkArchiveAndRestoreRefuseInvalidLists(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		asset := env.id(env.must("upload", env.owner.upload("Poster.png", nil, testPNG(t, 1)), http.StatusOK))
		for _, action := range []string{"archive", "restore"} {
			for name, ids := range map[string][]string{"duplicate": {asset, asset}, "empty": {}} {
				response := env.owner.post("/api/v1/assets/"+action, map[string]any{"assetIds": ids})
				if response.status != http.StatusUnprocessableEntity || response.code() != "validation_failed" {
					t.Errorf("%s with %s IDs = %d %s", action, name, response.status, response.raw)
				}
			}
		}
	})
}
