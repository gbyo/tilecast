package httpapi

import (
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// playerPluginReport accepts one player.report@1 report of a plugin
// (docs/plugin-player-reports.md). The body is the report: a JSON object of
// at most 2 KiB. The plugin service checks it and queues it.
func (s *server) playerPluginReport(w http.ResponseWriter, r *http.Request) {
	principal := r.Context().Value(deviceContextKey).(devices.DevicePrincipal)
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4*plugin.MaxPlayerReportBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "invalid_player_report", "The report is larger than its limit.")
		return
	}
	if err := s.plugins.AcceptPlayerReport(r.Context(), principal.ScreenID, chi.URLParam(r, "pluginId"), body); err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": map[string]any{"queued": true}})
}
