package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

func TestRedactedPresentationRefusalKeepsTheOutcome(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"approval inside readiness", fmt.Errorf("%w: playlist %q item 1: %w: managed presentation %q", playlists.ErrPresentationNotReady, "Secret loop", approvals.ErrNotApproved, "Secret board"), http.StatusConflict, "content_not_approved"},
		{"readiness", fmt.Errorf("%w: layout %q is empty", playlists.ErrPresentationNotReady, "Secret board"), http.StatusUnprocessableEntity, "presentation_not_ready"},
		{"compatibility", fmt.Errorf("%w: This screen cannot use Widget %q.", playlists.ErrConflict, "Secret board"), http.StatusConflict, "playlist_conflict"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			writeRedactedPresentationRefusal(recorder, tc.err)
			var body struct {
				Error struct{ Code string } `json:"error"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if recorder.Code != tc.status || body.Error.Code != tc.code {
				t.Fatalf("= %d %s, want %d %s", recorder.Code, body.Error.Code, tc.status, tc.code)
			}
			if strings.Contains(recorder.Body.String(), "Secret") {
				t.Fatalf("the refusal names nested content: %s", recorder.Body.String())
			}
		})
	}
}
