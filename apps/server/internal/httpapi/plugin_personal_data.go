package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

// Personal data rights (docs/plugin-api-v3.md#personal-data). An Owner
// exports or erases what the host and one plugin hold for one subject. The
// subject travels in the body so it never reaches an access log.

type personalDataRequest struct {
	Subject string `json:"subject"`
}

func (s *server) personalDataSubject(w http.ResponseWriter, r *http.Request) (string, bool) {
	var body personalDataRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return "", false
	}
	return body.Subject, true
}

func (s *server) exportPluginPersonalData(w http.ResponseWriter, r *http.Request) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	subject, ok := s.personalDataSubject(w, r)
	if !ok {
		return
	}
	export, err := s.plugins.ExportPersonalData(r.Context(), chi.URLParam(r, "pluginId"), subject, principal.User.ID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"data": export})
}

func (s *server) erasePluginPersonalData(w http.ResponseWriter, r *http.Request) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	subject, ok := s.personalDataSubject(w, r)
	if !ok {
		return
	}
	erased, err := s.plugins.ErasePersonalData(r.Context(), chi.URLParam(r, "pluginId"), subject, principal.User.ID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": erased})
}
