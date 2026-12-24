package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/fonts"
)

// A person who edits Layouts adds the fonts of the built-in templates, and no
// others. The catalog is off here, so an allowed request ends with 503.
func TestImportGoogleFontAuthority(t *testing.T) {
	s := &server{fonts: fonts.NewService(nil, nil, nil)}
	handler := s.requireAnyCapability(auth.CapSettingsManage, auth.CapLayoutEdit)(http.HandlerFunc(s.importGoogleFont))
	for _, test := range []struct {
		role, family string
		want         int
	}{
		{"owner", "lobster", http.StatusServiceUnavailable},
		{"contributor", "alfa-slab-one", http.StatusServiceUnavailable},
		{"contributor", "lobster", http.StatusForbidden},
		{"viewer", "alfa-slab-one", http.StatusForbidden},
	} {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"sourceId":"`+test.family+`"}`))
		request.Header.Set("Content-Type", "application/json")
		request = requestWithTestPrincipal(request, auth.Session{User: auth.User{Role: test.role}})
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != test.want {
			t.Errorf("%s adds %s: got %d want %d: %s", test.role, test.family, response.Code, test.want, response.Body)
		}
	}
}
