package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/mosaic"
)

type mosaicPreferencesRequest struct {
	Revision              int64             `json:"revision"`
	Decision              mosaic.Decision   `json:"decision"`
	Categories            mosaic.Categories `json:"categories"`
	ReviewedPolicyVersion *int              `json:"reviewedPolicyVersion,omitempty"`
}

func (s *server) getMosaic(w http.ResponseWriter, r *http.Request) {
	status, err := s.mosaic.Status(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": status})
}

// previewMosaic returns the exact report the next transmission would send,
// built by the same code path. ?categories= previews another selection, as
// the consent dialog does before anything is saved.
func (s *server) previewMosaic(w http.ResponseWriter, r *http.Request) {
	var categories *mosaic.Categories
	if raw, present := r.URL.Query()["categories"]; present {
		choice := mosaic.Categories{}
		for _, name := range strings.Split(strings.Join(raw, ","), ",") {
			switch strings.TrimSpace(name) {
			case "":
			case mosaic.CategoryInstallation:
				choice.Installation = true
			case mosaic.CategoryReliability:
				choice.Reliability = true
			case mosaic.CategoryFeatures:
				choice.Features = true
			default:
				writeError(w, http.StatusUnprocessableEntity, "mosaic_category_invalid", "Use installation, reliability or features.")
				return
			}
		}
		categories = &choice
	}
	report, err := s.mosaic.Preview(r.Context(), categories)
	if errors.Is(err, mosaic.ErrInvalidPreferences) {
		writeError(w, http.StatusUnprocessableEntity, "mosaic_dependent_category", "Reliability and feature usage need installation statistics.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"report":      json.RawMessage(report),
		"bytes":       len(report),
		"destination": s.mosaic.Destination(),
	}})
}

func (s *server) putMosaicPreferences(w http.ResponseWriter, r *http.Request) {
	var body mosaicPreferencesRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Decision != mosaic.DecisionShare && body.Decision != mosaic.DecisionDecline {
		writeError(w, http.StatusUnprocessableEntity, "mosaic_decision_invalid", "Decision must be share or decline.")
		return
	}
	status, err := s.mosaic.SetPreferences(r.Context(), mosaicActor(r), body.Revision, body.Decision, body.Categories, body.ReviewedPolicyVersion)
	if err != nil {
		s.mosaicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": status})
}

// claimMosaicPrompt answers whether this administrator should see the
// one-time consent dialog. Only the first caller is told yes.
func (s *server) claimMosaicPrompt(w http.ResponseWriter, r *http.Request) {
	show, err := s.mosaic.ClaimPrompt(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"show": show}})
}

func (s *server) sendMosaicReport(w http.ResponseWriter, r *http.Request) {
	status, err := s.mosaic.SendNow(r.Context(), mosaicActor(r))
	if err != nil {
		s.mosaicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": status})
}

func (s *server) deleteMosaicData(w http.ResponseWriter, r *http.Request) {
	status, err := s.mosaic.RequestDeletion(r.Context(), mosaicActor(r))
	if err != nil {
		s.mosaicError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": status})
}

func mosaicActor(r *http.Request) *uuid.UUID {
	principal, ok := principalOf(r)
	if !ok {
		return nil
	}
	id := principal.User.ID
	return &id
}

func (s *server) mosaicError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, mosaic.ErrConflict):
		writeError(w, http.StatusConflict, "mosaic_preferences_changed", "Another administrator changed Mosaic preferences. Review the current choice.")
	case errors.Is(err, mosaic.ErrPolicyReviewRequired):
		writeError(w, http.StatusConflict, "mosaic_policy_review_required", "Review and accept the current Mosaic policy before sharing.")
	case errors.Is(err, mosaic.ErrInvalidPreferences):
		writeError(w, http.StatusUnprocessableEntity, "mosaic_dependent_category", "Reliability and feature usage need installation statistics.")
	case errors.Is(err, mosaic.ErrDisabledByPolicy):
		writeError(w, http.StatusConflict, "mosaic_disabled_by_deployment", "Mosaic is disabled by TILECAST_MOSAIC_DISABLED.")
	case errors.Is(err, mosaic.ErrUnavailable):
		writeError(w, http.StatusConflict, "mosaic_unavailable", "This server cannot send Mosaic reports.")
	case errors.Is(err, mosaic.ErrNotEnabled):
		writeError(w, http.StatusConflict, "mosaic_not_enabled", "Mosaic reporting is not enabled.")
	case errors.Is(err, mosaic.ErrManualRateLimited):
		writeError(w, http.StatusTooManyRequests, "mosaic_report_rate_limited", "A report was sent in the last hour.")
	case errors.Is(err, mosaic.ErrNothingToDelete):
		writeError(w, http.StatusConflict, "mosaic_nothing_to_delete", "This installation has not submitted Mosaic data.")
	case errors.Is(err, mosaic.ErrDeletionPending):
		writeError(w, http.StatusConflict, "mosaic_deletion_pending", "An earlier deletion request is still pending.")
	default:
		s.internalError(w, r, err)
	}
}
