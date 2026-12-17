package httpapi

import (
	"net/http"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/studionav"
)

// nativeFeatures are the contracts this Server offers native clients. A
// native client shows a native surface only when the Server reports the
// feature that the surface reads. Add a token when a release adds a
// contract; never remove one that a released app reads.
var nativeFeatures = []string{
	// The /api/v1/operations/* projections and their actions.
	"operations",
	// The asset library routes, including the media type filter of
	// GET /api/v1/assets.
	"media",
	// The playlist, Layout, and schedule list and detail routes, with
	// publish, duplicate, and schedule enable and disable.
	"content",
	// Screen management: commandActions on GET /operations/screens/{id},
	// GET /operations/commands, the Player settings projections of
	// GET /operations/screens/{id}/settings and /operations/groups/{id}/settings,
	// and the expectedScope guard of default-content assignment.
	"screenManagement",
}

// getNavigation serves Studio's navigation catalog to a client that has not
// loaded Studio, such as the iOS app at launch. It holds the destinations
// that Studio would show this account, with the same capability rule and
// the same localized labels. Studio stays the authority for its routes;
// see internal/studionav.
func (s *server) getNavigation(w http.ResponseWriter, r *http.Request) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	manifest, err := studionav.Load()
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	preference := ""
	if preferences, err := s.settings.Preferences(r.Context(), principal.User.ID); err == nil {
		preference, _ = preferences.Values["preference.language"].(string)
	}
	ctx := r.Context()
	installed := map[string]bool{}
	caller := studionav.Caller{
		Can: func(capability string) bool { return principal.Can(auth.Capability(capability)) },
		InstalledPlugins: func(id string) bool {
			if value, known := installed[id]; known {
				return value
			}
			value, err := s.plugins.IsInstalled(ctx, id)
			// A plugin whose state cannot be read is not offered.
			installed[id] = err == nil && value
			return installed[id]
		},
	}
	lang := manifest.Language(preference, r.Header.Get("Accept-Language"))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Accept-Language")
	writeJSON(w, http.StatusOK, map[string]any{"data": manifest.Resolve(caller, lang, nativeFeatures)})
}
