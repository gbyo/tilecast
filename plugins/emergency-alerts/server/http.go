package server

import (
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

const alertBase = "/alerts/nws"

// Routes registers the routes the host does not generate: the overview,
// the NWS zone catalog, and a poll now. The host serves the rules beneath
// /alerts/nws/rules and the monitor settings beneath
// /alerts/nws/settings/organization.
func (p *Plugin) Routes(router plugin.Router) {
	router.Handle(http.MethodGet, alertBase, plugin.AccessViewer, p.handleOverview)
	router.Handle(http.MethodGet, alertBase+"/zones", plugin.AccessViewer, p.handleZones)
	router.HandleWithRateLimit(http.MethodPost, alertBase+"/poll", plugin.AccessManager, plugin.RateLimitOperations, p.handlePoll)
}

// Overview is the monitor's settings, its poll health, and the alerts the
// rules answer now.
type Overview struct {
	Monitor      Monitor      `json:"monitor"`
	ActiveAlerts []Activation `json:"activeAlerts"`
}

// Monitor is the monitor settings with the health of the last poll.
type Monitor struct {
	Settings
	Health
}

func (p *Plugin) overview(r *http.Request) (Overview, error) {
	settings, err := p.settings(r.Context())
	if err != nil {
		return Overview{}, err
	}
	if settings.Areas == nil {
		settings.Areas = []string{}
	}
	if settings.Zones == nil {
		settings.Zones = []string{}
	}
	health, err := readHealth(r.Context(), p.facilities().DB)
	if err != nil {
		return Overview{}, err
	}
	active, err := p.Activations(r.Context())
	if err != nil {
		return Overview{}, err
	}
	return Overview{Monitor: Monitor{Settings: settings, Health: health}, ActiveAlerts: active}, nil
}

func (p *Plugin) handleOverview(w http.ResponseWriter, r *http.Request) error {
	overview, err := p.overview(r)
	if err != nil {
		return err
	}
	plugin.WriteData(w, http.StatusOK, overview)
	return nil
}

func (p *Plugin) handleZones(w http.ResponseWriter, r *http.Request) error {
	var connection uuid.UUID
	if raw := r.URL.Query().Get("connection"); raw != "" {
		var err error
		connection, err = uuid.Parse(raw)
		if err != nil {
			return &plugin.APIError{Status: 422, Code: "alert_connection_invalid", Message: "Select a valid NWS connection."}
		}
	}
	zones, err := p.zones(r.Context(), strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("area"))), connection)
	if errors.Is(err, plugin.ErrInvalid) {
		return &plugin.APIError{Status: 422, Code: "alert_area_invalid", Message: "Select a valid state or territory."}
	}
	if err != nil {
		return &plugin.APIError{Status: 502, Code: "nws_zones_unavailable", Message: "Tilecast could not retrieve NWS counties and forecast zones."}
	}
	plugin.WriteData(w, http.StatusOK, map[string]any{"items": zones})
	return nil
}

// handlePoll polls now and makes sure the poll timer runs. A poll with
// monitoring off records that and does nothing else.
func (p *Plugin) handlePoll(w http.ResponseWriter, r *http.Request) error {
	if installation := p.facilities().Installation; installation != nil {
		if err := installation.Require(r.Context()); err != nil {
			return err
		}
	}
	settings, err := p.settings(r.Context())
	if err != nil {
		return err
	}
	if services := p.client(); services != nil {
		if _, err := services.ScheduleTimer(r.Context(), pollKey, p.Now().Add(settings.pollInterval()), nil); err != nil {
			return err
		}
	}
	if err := p.pollWith(r.Context(), settings); err != nil {
		return &plugin.APIError{Status: 502, Code: "nws_poll_failed", Message: "Tilecast could not retrieve active NWS alerts."}
	}
	return p.handleOverview(w, r)
}
