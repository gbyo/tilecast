package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// Plugin moderation queues (docs/plugin-moderation.md). Studio generates the
// queue pages from these routes. Listing the queues needs plugins.use; every
// item route also needs the queue's reviewer capability, which is a plugin
// capability of the same plugin.

// moderationQueueView is a queue with whether the principal reviews it.
type moderationQueueView struct {
	plugins.ModerationQueueSummary
	CanReview bool `json:"canReview"`
}

func (s *server) listModerationQueues(w http.ResponseWriter, r *http.Request) {
	pluginID := chi.URLParam(r, "pluginId")
	queues, err := s.plugins.ModerationQueues(r.Context(), pluginID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	out := make([]moderationQueueView, 0, len(queues))
	for _, queue := range queues {
		key := auth.Capability("plugin." + pluginID + "." + queue.Reviewer)
		out = append(out, moderationQueueView{ModerationQueueSummary: queue, CanReview: s.can(r, key)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

// moderationReviewer resolves the queue and checks that the principal holds
// its reviewer capability. An inaccessible queue answers 403, as a missing
// capability does for every other route.
func (s *server) moderationReviewer(w http.ResponseWriter, r *http.Request) (plugins.ModerationReviewer, bool) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return plugins.ModerationReviewer{}, false
	}
	pluginID, queueID := chi.URLParam(r, "pluginId"), chi.URLParam(r, "queueId")
	queues, err := s.plugins.ModerationQueues(r.Context(), pluginID)
	if err != nil {
		s.writePluginError(w, r, err)
		return plugins.ModerationReviewer{}, false
	}
	for _, queue := range queues {
		if queue.ID != queueID {
			continue
		}
		if !principal.Can(auth.Capability("plugin." + pluginID + "." + queue.Reviewer)) {
			writeError(w, http.StatusForbidden, "insufficient_role", "Your role does not allow this action.")
			return plugins.ModerationReviewer{}, false
		}
		return plugins.ModerationReviewer{UserID: principal.User.ID, Role: principal.User.Role, Capabilities: principal.Capabilities.Strings()}, true
	}
	writeError(w, http.StatusNotFound, "moderation_queue_not_found", "The moderation queue was not found.")
	return plugins.ModerationReviewer{}, false
}

func (s *server) listModerationItems(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.moderationReviewer(w, r); !ok {
		return
	}
	items, err := s.plugins.ModerationItems(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "queueId"),
		r.URL.Query().Get("state"), r.URL.Query().Get("after"))
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": items})
}

func (s *server) moderationItemMedia(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.moderationReviewer(w, r); !ok {
		return
	}
	position, err := strconv.Atoi(chi.URLParam(r, "position"))
	if err != nil || position < 0 || position > 3 {
		writeError(w, http.StatusNotFound, "moderation_item_not_found", "The moderation item was not found.")
		return
	}
	pluginID := chi.URLParam(r, "pluginId")
	asset, err := s.plugins.ModerationMediaAsset(r.Context(), pluginID, chi.URLParam(r, "queueId"), chi.URLParam(r, "itemId"), position)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	delivery, err := s.plugins.ModerationMediaDelivery(r.Context(), pluginID, asset)
	if err != nil {
		if errors.Is(err, plugins.ErrModerationNotFound) {
			s.writePluginError(w, r, err)
			return
		}
		s.writeMediaError(w, r, err)
		return
	}
	// Untrusted input: the reviewer's browser must not keep it.
	w.Header().Set("Cache-Control", "private, no-store")
	serveDelivery(w, r, delivery)
}

type moderationDecisionsRequest struct {
	Decisions []plugins.ModerationDecisionInput `json:"decisions"`
}

func (s *server) decideModerationItems(w http.ResponseWriter, r *http.Request) {
	reviewer, ok := s.moderationReviewer(w, r)
	if !ok {
		return
	}
	var body moderationDecisionsRequest
	if err := decodeJSONLimit(w, r, &body, 64<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	results, err := s.plugins.DecideModeration(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "queueId"), reviewer, body.Decisions)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": results})
}

type moderationTakedownRequest struct {
	Note string `json:"note,omitempty"`
}

func (s *server) takeDownModerationItem(w http.ResponseWriter, r *http.Request) {
	reviewer, ok := s.moderationReviewer(w, r)
	if !ok {
		return
	}
	var body moderationTakedownRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	result, err := s.plugins.TakeDownModeration(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "queueId"),
		chi.URLParam(r, "itemId"), reviewer, body.Note)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}
