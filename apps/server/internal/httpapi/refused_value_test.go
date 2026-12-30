package httpapi

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
)

// The status follows the type of the error, never the words in it. A database
// error that says "invalid", "layout" or "order" is a Server fault, and its
// text goes to the log only.
func TestRefusedValueStatusFollowsTheType(t *testing.T) {
	s := &server{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	fault := fmt.Errorf("save layout order: %w", &pgconn.PgError{Code: "22021", Message: "invalid duration must be secret-detail"})
	for name, test := range map[string]struct {
		write func(http.ResponseWriter, *http.Request, error)
		code  string
	}{
		"layout":   {s.writeLayoutError, "layout_validation_failed"},
		"playlist": {s.writePlaylistError, "playlist_validation_failed"},
		"device":   {s.writeDeviceError, "validation_failed"},
		"settings": {s.writeSettingsError, "invalid_setting_value"},
	} {
		t.Run(name, func(t *testing.T) {
			respond := func(err error) (int, string) {
				response := httptest.NewRecorder()
				test.write(response, httptest.NewRequest(http.MethodPost, "/", nil), err)
				return response.Code, response.Body.String()
			}
			if status, body := respond(fault); status != 500 || strings.Contains(body, "secret-detail") {
				t.Errorf("database error = %d %s, want a 500 without its text", status, body)
			}
			if status, body := respond(invalid.New("pick a blue one")); status != 422 ||
				!strings.Contains(body, `"`+test.code+`"`) || !strings.Contains(body, "pick a blue one") {
				t.Errorf("refused value = %d %s, want 422 %s with its text", status, body, test.code)
			}
		})
	}
}

// Each of these used to answer 500 internal_error, because its message missed
// the words the handler looked for.
func TestRefusedValuesExplainThemselves(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		playlist := env.id(env.must("playlist", env.owner.post("/api/v1/playlists", map[string]any{"name": "Lobby"}), http.StatusCreated))
		for _, tags := range [][]string{{}, {playlist, playlist}} {
			response := env.owner.put("/api/v1/playlists/"+playlist+"/tag-rule", map[string]any{"enabled": true, "tagIds": tags})
			if response.status != http.StatusUnprocessableEntity || !strings.Contains(string(response.raw), "tagIds must") {
				t.Errorf("tag rule with %d tags = %d %s", len(tags), response.status, response.raw)
			}
		}
	})
}
