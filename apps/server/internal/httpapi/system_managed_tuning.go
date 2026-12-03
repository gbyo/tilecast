package httpapi

import (
	"net/http"

	"github.com/tilecast/tilecast/apps/server/internal/managed"
)

func (s *server) managedTuning(w http.ResponseWriter, r *http.Request) {
	view, err := s.managedLink.Tuning(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": view})
}

func (s *server) updateManagedTuning(w http.ResponseWriter, r *http.Request) {
	var body managed.TuningView
	if err := decodeJSONLimit(w, r, &body, 4096); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := body.Settings.Validate(); err != nil {
		// Old Managed generations may contain values outside the new Studio
		// bounds. Permit them only when unchanged at the reviewed revision.
		current, readErr := s.managedLink.Tuning(r.Context())
		if readErr != nil {
			s.writeManagedError(w, r, readErr)
			return
		}
		if current.Revision != body.Revision {
			writeError(w, http.StatusConflict, "configuration_changed", "The installation configuration changed. Reload it and try again.")
			return
		}
		if err := body.Settings.ValidateChange(current.Settings); err != nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
			return
		}
	}
	job, err := s.managedLink.UpdateTuning(r.Context(), managed.TuningChange{TuningView: body, Actor: actorFor(r)})
	s.recordManagedOperation(r, "system.managed.tuning_changed", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}
