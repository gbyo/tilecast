package plugins

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// WriteError answers a plugin lifecycle or plugin route error with the
// standard error envelope. Plugins return errors; only the host writes them,
// so every plugin answers the same failure the same way.
func WriteError(w http.ResponseWriter, r *http.Request, err error, logger *slog.Logger) {
	var inUse *InUseError
	var explicit *plugin.APIError
	switch {
	case errors.As(err, &explicit):
		body := map[string]any{"code": explicit.Code, "message": explicit.Message}
		if len(explicit.Details) > 0 {
			body["details"] = explicit.Details
		}
		writeJSON(w, explicit.Status, map[string]any{"error": body})
	case errors.As(err, &inUse):
		writeJSON(w, http.StatusConflict, map[string]any{"error": map[string]any{
			"code":    "plugin_in_use",
			"message": inUse.Error(),
			"details": map[string]any{"pluginId": inUse.PluginID, "resources": inUse.Resources},
		}})
	case errors.Is(err, ErrPluginNotFound):
		writeErrorCode(w, http.StatusNotFound, "plugin_not_found", "The plugin was not found.")
	case errors.Is(err, ErrPluginNotInstallable):
		writeErrorCode(w, http.StatusConflict, "plugin_not_installable", "This plugin cannot be installed.")
	case errors.Is(err, ErrPluginNotInstalled):
		writeErrorCode(w, http.StatusConflict, "plugin_not_installed", "Install this plugin before configuring it.")
	case errors.Is(err, ErrAutomationAbsent):
		writeErrorCode(w, http.StatusNotFound, "plugin_automation_not_found", "This plugin maps no operations into operator automation.")
	case errors.Is(err, ErrNotFound):
		writeErrorCode(w, http.StatusNotFound, "plugin_instance_not_found", "The plugin instance was not found.")
	case errors.Is(err, ErrInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_plugin_configuration", err.Error())
	case errors.Is(err, ErrWebhookNotFound):
		writeErrorCode(w, http.StatusNotFound, "plugin_webhook_not_found", "The plugin does not declare this webhook.")
	case errors.Is(err, ErrWebhookNotPublic):
		writeErrorCode(w, http.StatusConflict, "plugin_webhook_not_public", "This webhook does not take public input.")
	case errors.Is(err, ErrWebhookNotToken):
		writeErrorCode(w, http.StatusConflict, "plugin_webhook_not_token", "This webhook does not use tokens.")
	case errors.Is(err, ErrWebhookTokenNotFound):
		writeErrorCode(w, http.StatusNotFound, "plugin_webhook_token_not_found", "The active webhook token was not found.")
	case errors.Is(err, ErrWebhookTokenLimit):
		writeErrorCode(w, http.StatusConflict, "plugin_webhook_token_limit", fmt.Sprintf("A webhook has at most %d active tokens. Revoke one first.", MaxActiveWebhookTokens))
	case errors.Is(err, ErrWebhookTokenInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_plugin_webhook_token", err.Error())
	case errors.Is(err, ErrKioskNotFound):
		writeErrorCode(w, http.StatusNotFound, "kiosk_not_found", "The kiosk was not found or is already revoked.")
	case errors.Is(err, ErrKioskInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_kiosk", err.Error())
	case errors.Is(err, ErrModerationNotFound):
		writeErrorCode(w, http.StatusNotFound, "moderation_item_not_found", "The moderation item was not found.")
	case errors.Is(err, ErrModerationNotApproved):
		writeErrorCode(w, http.StatusConflict, "moderation_item_not_approved", "Only an approved item can be taken down.")
	case errors.Is(err, ErrModerationNoHook):
		writeErrorCode(w, http.StatusConflict, "moderation_unavailable", "This plugin cannot receive moderation decisions.")
	case errors.Is(err, ErrModerationInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_moderation_request", err.Error())
	case errors.Is(err, ErrPersonalDataInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_personal_data_request", err.Error())
	case errors.Is(err, ErrPersonalDataUnsupported):
		writeErrorCode(w, http.StatusConflict, "personal_data_unsupported", "This plugin declares no personal data subject.")
	case errors.Is(err, ErrPersonalDataHook):
		writeErrorCode(w, http.StatusBadGateway, "personal_data_hook_failed", "The plugin could not handle the request. Nothing was changed.")
	case errors.Is(err, ErrPlayerReportInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_player_report", ErrPlayerReportInvalid.Error()+".")
	case errors.Is(err, ErrPlayerReportNotHeld):
		writeErrorCode(w, http.StatusNotFound, "player_report_not_accepted", "This screen cannot report for this plugin.")
	case errors.Is(err, ErrPlayerReportLimited):
		w.Header().Set("Retry-After", "60")
		writeErrorCode(w, http.StatusTooManyRequests, "rate_limited", "Too many reports. Try again later.")
	case errors.Is(err, ErrPlayerReportFull):
		w.Header().Set("Retry-After", "60")
		writeErrorCode(w, http.StatusServiceUnavailable, "player_report_queue_full", "The plugin has too many undelivered reports. Try again later.")
	case errors.Is(err, ErrLinkNotFound):
		writeErrorCode(w, http.StatusNotFound, "plugin_link_not_found", "The link was not found.")
	case errors.Is(err, ErrLinkUnapproved):
		writeErrorCode(w, http.StatusConflict, "plugin_link_origin_not_approved", ErrLinkUnapproved.Error()+".")
	case errors.Is(err, ErrLinkOriginState):
		writeErrorCode(w, http.StatusConflict, "plugin_link_fixed_origins", "This link kind sends people only to the origins its plugin declares.")
	case errors.Is(err, ErrLinkInvalid):
		writeErrorCode(w, http.StatusBadRequest, "invalid_plugin_link", err.Error())
	case errors.Is(err, plugin.ErrOutOfScope):
		writeErrorCode(w, http.StatusForbidden, "out_of_scope", "Some of the selected screens are outside your screen access.")
	default:
		if logger == nil {
			logger = slog.Default()
		}
		logger.Error("request failed", "error", err, "request_id", middleware.GetReqID(r.Context()), "path", r.URL.Path)
		writeErrorCode(w, http.StatusInternalServerError, "internal_error", "Tilecast could not complete the request.")
	}
}

func writeErrorCode(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
