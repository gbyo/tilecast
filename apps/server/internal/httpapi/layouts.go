package httpapi

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/ids"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
)

type layoutDetailsRequest struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	Orientation  string `json:"orientation"`
	CanvasWidth  int    `json:"canvasWidth"`
	CanvasHeight int    `json:"canvasHeight"`
}

func (s *server) listLayouts(w http.ResponseWriter, r *http.Request) {
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
	result, err := s.layouts.List(r.Context(), r.URL.Query().Get("search"), r.URL.Query().Get("templates") == "true", page, pageSize)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) createLayout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		// ID is optional. A client that sends one can repeat the request.
		ID *uuid.UUID `json:"id"`
		layoutDetailsRequest
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.ID != nil && *body.ID == uuid.Nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "id must not be the nil UUID.")
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	id := ids.New(r.Context())
	if body.ID != nil {
		id = *body.ID
	}
	result, err := s.layouts.CreateWithID(r.Context(), id, user.ID, body.Name, body.Description, body.Orientation, body.CanvasWidth, body.CanvasHeight)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.Header().Set("ETag", layoutETag(result.DraftRevision))
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}
func (s *server) getLayout(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	result, err := s.layouts.Get(r.Context(), id)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.Header().Set("ETag", layoutETag(result.DraftRevision))
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) getLayoutPages(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	result, err := s.layouts.PageMap(r.Context(), id)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) updateLayout(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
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
	result, err := s.layouts.UpdateDetails(r.Context(), id, user.ID, body.Name, body.Description)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.Header().Set("ETag", layoutETag(result.DraftRevision))
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

func (s *server) updateLayoutPreviewImage(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	expectedRevision, err := strconv.ParseInt(r.URL.Query().Get("draftRevision"), 10, 64)
	if err != nil || expectedRevision < 1 {
		writeError(w, http.StatusBadRequest, "invalid_request", "A valid Layout draft revision is required.")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, layouts.MaxPreviewImageBytes+1)
	data, err := io.ReadAll(r.Body)
	if err != nil || len(data) > layouts.MaxPreviewImageBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "preview_too_large", "The Layout preview image exceeded 500 KB.")
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	if err = s.layouts.StorePreviewImage(r.Context(), id, user.ID, expectedRevision, data); err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) getLayoutPreviewImage(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	image, err := s.layouts.PreviewImage(r.Context(), id)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	hash := sha256.Sum256(image.Data)
	w.Header().Set("Content-Type", image.ContentType)
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	w.Header().Set("ETag", fmt.Sprintf(`"sha256-%x"`, hash))
	http.ServeContent(w, r, "", image.UpdatedAt, bytes.NewReader(image.Data))
}
func (s *server) saveLayoutDraft(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		ExpectedDraftRevision int64            `json:"expectedDraftRevision"`
		Document              layouts.Document `json:"document"`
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
	existing, err := s.layouts.DraftDependencies(r.Context(), id)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	present := map[uuid.UUID]bool{}
	for _, dependency := range existing {
		present[dependency.ID] = true
	}
	added := []uuid.UUID{}
	for _, dependency := range layouts.Dependencies(body.Document) {
		if (dependency.Type == "asset" || dependency.Type == "widget") && !present[dependency.ID] {
			added = append(added, dependency.ID)
		}
	}
	if !s.authorizeAssetReferences(w, r, added) {
		return
	}
	user := principal.User
	result, err := s.layouts.SaveDraft(r.Context(), id, user.ID, body.ExpectedDraftRevision, body.Document)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.Header().Set("ETag", layoutETag(result.DraftRevision))
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) publishLayout(w http.ResponseWriter, r *http.Request) {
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
	if s.approvals != nil {
		published, publishErr := s.approvals.SubmitAndPublish(r.Context(), user.ID, principal, "layout", id, body.ExpectedDraftRevision)
		if errors.Is(publishErr, approvals.ErrReviewRequired) {
			submission, submitErr := s.approvals.SubmitExpected(r.Context(), user.ID, principal, "layout", id, nil, body.ExpectedDraftRevision)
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
		writeJSON(w, http.StatusCreated, map[string]any{"data": published})
		return
	}
	result, err := s.layouts.Publish(r.Context(), id, user.ID, body.ExpectedDraftRevision)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}
func (s *server) duplicateLayout(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	// The body is optional: a request without one makes a plain copy.
	var body struct {
		Name     string `json:"name"`
		Template *bool  `json:"template"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	result, err := s.layouts.Duplicate(r.Context(), id, user.ID, layouts.Copy{Name: body.Name, Template: body.Template})
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}
func (s *server) deleteLayout(w http.ResponseWriter, r *http.Request) {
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
	if err := s.layouts.Delete(r.Context(), id, user.ID); err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
func (s *server) listLayoutRevisions(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	pageSize, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
	result, err := s.layouts.Revisions(r.Context(), id, page, pageSize)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func (s *server) restoreLayoutRevision(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	revisionID, ok := urlUUID(w, r, "revisionId")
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
	result, err := s.layouts.Restore(r.Context(), id, revisionID, user.ID, body.ExpectedDraftRevision)
	if err != nil {
		s.writeLayoutError(w, r, err)
		return
	}
	w.Header().Set("ETag", layoutETag(result.DraftRevision))
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
func layoutETag(revision int64) string {
	return `"layout-draft-` + strconv.FormatInt(revision, 10) + `"`
}
func (s *server) writeLayoutError(w http.ResponseWriter, r *http.Request, err error) {
	var zone *layouts.PlaylistZoneUnsupportedError
	var linkLimit *layouts.LinkLimitError
	var detailsPage *layouts.DetailsPageInUseError
	switch {
	case errors.As(err, &detailsPage):
		writeError(w, http.StatusConflict, "layout_details_page_in_use", detailsPage.Error())
	case errors.As(err, &zone):
		// The message names the Playlist and the offending items. It used to
		// miss the substring match below and surface as a bare server error.
		writeError(w, http.StatusUnprocessableEntity, "layout_playlist_zone_unsupported", zone.Error())
	case errors.As(err, &linkLimit):
		writeError(w, http.StatusUnprocessableEntity, "layout_link_limit", linkLimit.Error())
	case errors.Is(err, layouts.ErrLinkTargetNotFound):
		writeError(w, http.StatusNotFound, "layout_link_target_not_found", "An action opens a Layout or Playlist that does not exist.")
	case errors.Is(err, approvals.ErrNotApproved):
		writeError(w, http.StatusConflict, "content_not_approved", err.Error())
	case errors.Is(err, layouts.ErrNotFound):
		writeError(w, http.StatusNotFound, "layout_not_found", "The requested Layout was not found.")
	case errors.Is(err, layouts.ErrIDInUse):
		writeError(w, http.StatusConflict, "layout_id_in_use", "Another Layout already uses this ID.")
	case errors.Is(err, layouts.ErrConflict):
		writeError(w, http.StatusConflict, "layout_revision_conflict", "The Layout draft changed. Reload it before saving again.")
	case errors.Is(err, layouts.ErrTemplate):
		writeError(w, http.StatusConflict, "layout_is_template", "A template cannot be published. Create a Layout from it first.")
	case errors.Is(err, layouts.ErrInUse):
		writeError(w, http.StatusConflict, "layout_in_use", "Remove the Layout from assignments and schedules before deleting it.")
	case strings.Contains(err.Error(), "layout") || strings.Contains(err.Error(), "placement") || strings.Contains(err.Error(), "primitive") || strings.Contains(err.Error(), "dependency"):
		writeError(w, http.StatusUnprocessableEntity, "layout_validation_failed", err.Error())
	default:
		s.internalError(w, r, err)
	}
}
