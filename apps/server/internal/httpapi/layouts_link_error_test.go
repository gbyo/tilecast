package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/layouts"
)

func TestLayoutLinkErrorsAreActionable(t *testing.T) {
	limit := fmt.Errorf("publish: %w", &layouts.LinkLimitError{StartPage: "Lobby"})
	for name, test := range map[string]struct {
		write   func(*server, http.ResponseWriter, *http.Request, error)
		err     error
		status  int
		code    string
		message string
	}{
		"limit":           {(*server).writeLayoutError, limit, http.StatusUnprocessableEntity, "layout_link_limit", `"Lobby"`},
		"editorial limit": {(*server).writeEditorialError, limit, http.StatusUnprocessableEntity, "layout_link_limit", `"Lobby"`},
		"missing target":  {(*server).writeLayoutError, layouts.ErrLinkTargetNotFound, http.StatusNotFound, "layout_link_target_not_found", "does not exist"},
	} {
		recorder := httptest.NewRecorder()
		test.write(&server{}, recorder, httptest.NewRequest(http.MethodPost, "/", nil), test.err)
		var body struct {
			Error struct{ Code, Message string }
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if recorder.Code != test.status || body.Error.Code != test.code || !strings.Contains(body.Error.Message, test.message) {
			t.Errorf("%s: %d %+v", name, recorder.Code, body.Error)
		}
	}
}
