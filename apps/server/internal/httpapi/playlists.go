package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

type playlistDetailsRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type playlistCreateRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	SourceType  string `json:"sourceType"`
}

func (s *server) listPlaylists(w http.ResponseWriter, r *http.Request) {
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
	result, err := s.playlists.List(r.Context(), r.URL.Query().Get("search"), page, pageSize)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	playlistIDs := make([]uuid.UUID, 0, len(result.Items))
	for _, playlist := range result.Items {
		playlistIDs = append(playlistIDs, playlist.ID)
	}
	previews, err := s.playlists.ListPreviewItems(r.Context(), playlistIDs)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": playlistListWithPreviews(result, previews)})
}
func (s *server) createPlaylist(w http.ResponseWriter, r *http.Request) {
	var body playlistCreateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.Create(r.Context(), user.ID, body.Name, body.Description, body.SourceType)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusCreated, result)
}
func (s *server) getPlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var result playlists.Playlist
	var err error
	if r.URL.Query().Get("view") == "published" {
		result, err = s.playlists.Get(r.Context(), id)
	} else {
		result, err = s.playlists.GetDraft(r.Context(), id)
	}
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	if principal, ok := principalOf(r); !ok || !principal.Can(auth.CapDataSourceRead) {
		result.DataSourceIDs = []uuid.UUID{}
	}
	writePlaylist(w, r, http.StatusOK, result)
}

// writePlaylist removes the details of the start Layout when the caller's role
// cannot read Layouts. The reference stays, so the author still sees that the
// playlist has a start page.
func writePlaylist(w http.ResponseWriter, r *http.Request, status int, playlist playlists.Playlist) {
	hideStartLayout(r, &playlist)
	writeJSON(w, status, map[string]any{"data": playlist})
}

func hideStartLayout(r *http.Request, playlist *playlists.Playlist) {
	if playlist.Interaction == nil {
		return
	}
	if principal, ok := principalOf(r); !ok || !principal.Can(auth.CapLayoutRead) {
		playlist.Interaction = &playlists.Interaction{StartLayoutID: playlist.Interaction.StartLayoutID}
	}
}

func (s *server) updatePlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body playlistDetailsRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.Update(r.Context(), id, user.ID, body.Name, body.Description)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}
func (s *server) deletePlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	if err := s.playlists.Delete(r.Context(), id, user.ID); err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
func (s *server) duplicatePlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.Duplicate(r.Context(), id, user.ID)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusCreated, result)
}

func (s *server) publishPlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		ExpectedDraftRevision int64 `json:"expectedDraftRevision"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	if s.approvals == nil {
		writeError(w, http.StatusServiceUnavailable, "editorial_unavailable", "Editorial publication is unavailable.")
		return
	}
	result, publishErr := s.approvals.SubmitAndPublish(r.Context(), user.ID, principal, approvals.TypePlaylist, id, body.ExpectedDraftRevision)
	if errors.Is(publishErr, approvals.ErrReviewRequired) {
		submission, submitErr := s.approvals.SubmitExpected(r.Context(), user.ID, principal, approvals.TypePlaylist, id, nil, body.ExpectedDraftRevision)
		if submitErr != nil {
			s.writeEditorialError(w, r, submitErr)
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"data": submission})
		return
	}
	if publishErr != nil {
		s.writeEditorialError(w, r, publishErr)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}

func (s *server) addPlaylistItem(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body playlists.ItemInput
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	if body.AssetID != uuid.Nil && !s.authorizeAssetReferences(w, r, []uuid.UUID{body.AssetID}) {
		return
	}
	user := principal.User
	result, err := s.playlists.AddItem(r.Context(), id, user.ID, body)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusCreated, result)
}

func (s *server) bulkUpdatePlaylistItems(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body playlists.BulkItemInput
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.BulkUpdateItems(r.Context(), id, user.ID, body)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}

func (s *server) updatePlaylistItem(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	itemID, err := uuid.Parse(chi.URLParam(r, "itemId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "playlist_item_not_found", "Playlist item was not found.")
		return
	}
	var body playlists.ItemInput
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.UpdateItem(r.Context(), id, itemID, user.ID, body)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}
func (s *server) deletePlaylistItem(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	itemID, err := uuid.Parse(chi.URLParam(r, "itemId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "playlist_item_not_found", "Playlist item was not found.")
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.DeleteItem(r.Context(), id, itemID, user.ID)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}
func (s *server) reorderPlaylistItems(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		ItemIDs []uuid.UUID `json:"itemIds"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.Reorder(r.Context(), id, user.ID, body.ItemIDs)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}

func (s *server) setPlaylistTagRule(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body playlists.TagRuleInput
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.SetTagRule(r.Context(), id, user.ID, body)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}

func (s *server) setPlaylistInteraction(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body playlists.InteractionInput
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	if body.StartLayoutID != nil && !principal.Can(auth.CapLayoutRead) {
		writeError(w, http.StatusForbidden, "forbidden", "Reading Layouts is required to set the Layout that a touch opens.")
		return
	}
	result, err := s.playlists.SetInteraction(r.Context(), id, principal.User.ID, body)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writePlaylist(w, r, http.StatusOK, result)
}

func (s *server) getPlaylistAssignment(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	result, err := s.playlists.Assignment(r.Context(), id)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) assignPlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		PlaylistID *uuid.UUID `json:"playlistId"`
		LayoutID   *uuid.UUID `json:"layoutId"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.AssignPresentation(r.Context(), id, body.PlaylistID, body.LayoutID, user.ID)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) unassignPlaylist(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.Unassign(r.Context(), id, user.ID)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

func (s *server) writePlaylistError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, approvals.ErrNotApproved):
		// A refusal an operator can act on, not a server fault: the content
		// exists and the request was well formed, it just has not been reviewed.
		// The reason is one sentence: "This playlist has not been approved at
		// its current revision. Approve it under Content review first."
		reason := strings.TrimPrefix(err.Error(), approvals.ErrNotApproved.Error()+": ")
		if reason != "" {
			reason = strings.ToUpper(reason[:1]) + reason[1:] + "."
		}
		writeError(w, http.StatusConflict, "content_not_approved",
			strings.TrimSpace(reason+" Approve it under Content review first."))
	case errors.Is(err, playlists.ErrNotFound):
		writeError(w, http.StatusNotFound, "playlist_not_found", "The requested playlist was not found.")
	case errors.Is(err, playlists.ErrStartLayoutNotFound):
		writeError(w, http.StatusNotFound, "start_layout_not_found", "The Layout that a touch opens does not exist.")
	case errors.Is(err, playlists.ErrDetailsPageAlone):
		writeError(w, http.StatusUnprocessableEntity, "layout_is_details_page", "This Layout is a details page. It opens only from a selected record, so it cannot play by itself.")
	case errors.Is(err, playlists.ErrInvalidAsset):
		writeError(w, http.StatusUnprocessableEntity, "asset_not_ready", "Only ready assets with a playable variant may be added.")
	case errors.Is(err, playlists.ErrInvalidItem):
		writeError(w, http.StatusUnprocessableEntity, "playlist_validation_failed", "The playlist rule or item references unavailable content.")
	case errors.Is(err, playlists.ErrPresentationNotReady):
		writeError(w, http.StatusUnprocessableEntity, "presentation_not_ready", strings.TrimPrefix(err.Error(), playlists.ErrPresentationNotReady.Error()+": "))
	case errors.Is(err, playlists.ErrConflict):
		writeError(w, http.StatusConflict, "playlist_conflict", strings.TrimPrefix(err.Error(), playlists.ErrConflict.Error()+": "))
	case strings.Contains(err.Error(), "must be") || strings.Contains(err.Error(), "duration") || strings.Contains(err.Error(), "offset") || strings.Contains(err.Error(), "order") || strings.Contains(err.Error(), "itemIds") || strings.Contains(err.Error(), "in use") || strings.Contains(err.Error(), "cannot be added"):
		writeError(w, http.StatusUnprocessableEntity, "playlist_validation_failed", err.Error())
	default:
		s.internalError(w, r, err)
	}
}

func (s *server) listPlaylistRevisions(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	revisions, err := s.playlists.ListRevisions(r.Context(), id)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"items": revisions,
		"kept":  playlists.RevisionsToKeep,
	}})
}

func (s *server) restorePlaylistRevision(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	revision, err := strconv.ParseInt(chi.URLParam(r, "revision"), 10, 64)
	if err != nil || revision <= 0 {
		writeError(w, http.StatusBadRequest, "invalid_revision", "The revision is not valid.")
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.playlists.RestoreRevision(r.Context(), id, revision, user.ID)
	if err != nil {
		s.writePlaylistError(w, r, err)
		return
	}
	hideStartLayout(r, &result.Playlist)
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
