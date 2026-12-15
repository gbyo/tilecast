package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// Organization settings of an installed package (manifest version 5). The
// host stores them with the settings of Plugin Manifest API 3 plugins;
// secret fields are write-only. A package's connection records use the
// plugin connection routes with the package ID.

func (s *server) getPackageSettings(w http.ResponseWriter, r *http.Request) {
	document, err := s.plugins.GetPackageSettings(r.Context(), chi.URLParam(r, "packageId"))
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": document})
}

func (s *server) updatePackageSettings(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	var write plugins.SettingsWrite
	if err := decodeJSONLimit(w, r, &write, plugins.MaxInstanceBodyBytes); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	document, err := s.plugins.UpdatePackageSettings(r.Context(), chi.URLParam(r, "packageId"), userID, write)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": document})
}
