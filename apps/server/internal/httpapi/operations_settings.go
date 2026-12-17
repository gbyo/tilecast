package httpapi

import (
	"errors"
	"net/http"

	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

// The Player settings of a screen or Display Group, for native clients: the
// same policy that GET /screens/{id}/policy returns, with each setting's
// control, bounds, localized labels, effective value and its source, so a
// client renders a new registry setting without its own list of keys. A
// change still goes through PUT /screens/{id}/policy with its revision.

func (s *server) operationsScreenSettings(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.opsAccess(w, r); !ok {
		return
	}
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	ctx := r.Context()
	screen, err := s.devices.GetScreen(ctx, id)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	family := settings.PlatformFamily(screen.Platform, screen.PlayerFamily)
	policy, err := s.settings.NativeScreenPolicy(ctx, id, family, s.nativeLanguage(r))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	w.Header().Add("Vary", "Accept-Language")
	writeJSON(w, http.StatusOK, map[string]any{"data": policy})
}

func (s *server) operationsGroupSettings(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.opsAccess(w, r); !ok {
		return
	}
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	if s.scheduling == nil {
		writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
		return
	}
	ctx := r.Context()
	if _, err := s.scheduling.GetGroup(ctx, id); errors.Is(err, scheduling.ErrNotFound) {
		writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
		return
	} else if err != nil {
		s.internalError(w, r, err)
		return
	}
	policy, err := s.settings.NativeGroupPolicy(ctx, id, s.nativeLanguage(r))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	w.Header().Add("Vary", "Accept-Language")
	writeJSON(w, http.StatusOK, map[string]any{"data": policy})
}
