package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/backup"
)

func TestMaintenanceGateFencesMutationsButNotReadsOrPlayers(t *testing.T) {
	guard := backup.NewGuard()
	service, err := backup.NewService(nil, t.TempDir(), guard)
	if err != nil {
		t.Fatal(err)
	}
	s := &server{backups: service}
	handler := s.maintenanceGate(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))

	type request struct {
		method, path, auth string
		want               int
	}
	open := []request{
		{http.MethodPost, "/api/v1/playlists", "", http.StatusNoContent},
	}
	for _, r := range open {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(r.method, r.path, nil))
		if recorder.Code != r.want {
			t.Fatalf("unfenced %s %s = %d", r.method, r.path, recorder.Code)
		}
	}

	guard.SetMaintenance("update")
	cases := []request{
		{http.MethodGet, "/api/v1/playlists", "", http.StatusNoContent},
		{http.MethodPost, "/api/v1/playlists", "", http.StatusServiceUnavailable},
		{http.MethodDelete, "/api/v1/media/x", "", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/pairing-sessions", "", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/auth/login", "", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/heartbeat", "Bearer tc_device_abc.def", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/commands/id/acknowledge", "Bearer tc_device_abc.def", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/commands/id/result", "Bearer tc_device_abc.def", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/update-deployments/id/status", "Bearer tc_device_abc.def", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/pairing-sessions", "Bearer tc_device_abc.def", http.StatusServiceUnavailable},
		{http.MethodGet, "/api/v1/player/pairing-sessions/id", "Pairing secret", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/player/enroll", "Bearer tc_device_abc.def", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/playlists", "Bearer tc_device_abc.def", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/devices/enroll", "Pairing secret", http.StatusServiceUnavailable},
		// Browser Players authenticate with a cookie, not an Authorization
		// header; requireDevice on the route checks either.
		{http.MethodPost, "/api/v1/player/heartbeat", "", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/commands/id/result", "", http.StatusNoContent},
		{http.MethodPost, "/api/v1/player/pairing-sessions", "", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/player/enroll", "", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/player/commands/id/other", "", http.StatusServiceUnavailable},
	}
	for _, r := range cases {
		request := httptest.NewRequest(r.method, r.path, nil)
		if r.auth != "" {
			request.Header.Set("Authorization", r.auth)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != r.want {
			t.Errorf("%s %s = %d, want %d", r.method, r.path, recorder.Code, r.want)
		}
	}
}
