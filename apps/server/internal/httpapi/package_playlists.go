package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// Managed playlists of extension packages. A package creates its playlist
// through managed-presentations.manage@1, and the ordinary playlist list
// hides it so nobody edits it as library content. This read lists those
// playlists for the screen and Display Group assignment pickers. The
// assignment itself uses the ordinary assignment routes, which apply the
// screen scope, the review gate, and the readiness checks.

func (s *server) listPackagePlaylists(w http.ResponseWriter, r *http.Request) {
	if s.installer == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": []any{}}})
		return
	}
	items, err := s.installer.ManagedPlaylists(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": items}})
}

// refuseManagedPlaylist keeps every playlist change route away from a
// system-managed playlist. Reads, assignments, and the current-revision
// decision under Content review stay available; the package that owns the
// playlist changes it, and package removal deletes it. A managed playlist
// has no draft, so the submission and publication history routes refuse it
// too: publishing a submission would write a new revision that the
// package did not make. On a route with a content type, only a playlist
// is checked.
func (s *server) refuseManagedPlaylist(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if contentType := chi.URLParam(r, "type"); contentType != "" && contentType != "playlist" {
			next.ServeHTTP(w, r)
			return
		}
		id, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			// The handler answers the malformed identifier.
			next.ServeHTTP(w, r)
			return
		}
		managed, err := s.playlists.SystemManaged(r.Context(), id)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		if managed {
			writeError(w, http.StatusConflict, "playlist_managed",
				"This playlist is managed by an extension package. Change it through the package. You can still assign it, and approve it under Content review.")
			return
		}
		next.ServeHTTP(w, r)
	})
}
