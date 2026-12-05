// Package server is Emergency Alerts' server contribution on Plugin
// Manifest API 3. The host stores the monitor settings, the alert rules,
// their targets, and the NWS connection, and it serves the rule API and the
// Studio pages. This package polls the NWS on a durable timer through
// http.fetch@1, matches alerts to rules, raises and ends emergency
// Takeovers, and projects ticker rules with a live alert to Player state.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Kind is the one instance kind, an alert rule.
const Kind = "rule"

// ManifestType is the Player state type, version 1, and the Plugin API 1
// entry type of a ticker.
const ManifestType = "alert_ticker"

// pollKey is the durable timer that polls the NWS. Each run schedules the
// next one first, so a failed poll never ends the chain.
const pollKey = "poll"

// tickerPriority is the bar's claim priority. One priority for every
// ticker: severity, not configuration, decides between two live alerts.
const tickerPriority = 1000

// Plugin is Emergency Alerts.
type Plugin struct {
	plugin.Bundle

	mu          sync.Mutex
	host        plugin.Host
	services    *plugin.Services
	maxDuration time.Duration
	userAgent   string
	// polling serializes polls: the timer and the manual poll route.
	polling sync.Mutex
	// reconciling serializes activation writes and rule-change cleanup.
	reconciling sync.Mutex
	automation  []byte
	// Now is the clock. Tests replace it.
	Now func() time.Time
}

var (
	_ plugin.Initializer          = (*Plugin)(nil)
	_ plugin.ServiceConsumer      = (*Plugin)(nil)
	_ plugin.SettingsValidator    = (*Plugin)(nil)
	_ plugin.InstanceValidator    = (*Plugin)(nil)
	_ plugin.InstanceProjector    = (*Plugin)(nil)
	_ plugin.TimerHandler         = (*Plugin)(nil)
	_ plugin.EventHandler         = (*Plugin)(nil)
	_ plugin.RouteProvider        = (*Plugin)(nil)
	_ plugin.StatusReporter       = (*Plugin)(nil)
	_ plugin.RemovalGuard         = (*Plugin)(nil)
	_ plugin.TakeoverClassCeiling = (*Plugin)(nil)
	_ plugin.AutomationProvider   = (*Plugin)(nil)
)

// New returns the plugin for a bundle.
func New(bundle plugin.Bundle, automation []byte) *Plugin {
	return &Plugin{Bundle: bundle, automation: automation, Now: time.Now, maxDuration: 24 * time.Hour}
}

// LegacyPlayerWire keeps the ticker on its alert_ticker entry for every
// Player. Players released before the API 3 move draw only that entry, and
// the current runtime accepts it too.
func (p *Plugin) LegacyPlayerWire() bool { return true }

// HostedAuditAlias keeps the audit action names used before the API 3
// migration. The host records the event with the authenticated actor.
func (p *Plugin) HostedAuditAlias(action, kind string) (plugin.HostedAuditAlias, bool) {
	switch {
	case action == "plugin.settings.updated" && kind == "organization":
		return plugin.HostedAuditAlias{Action: "nws_monitor.updated", ResourceType: "nws_alert_monitor", ResourceID: "singleton"}, true
	case (action == "plugin.instance.created" || action == "plugin.instance.updated") && kind == Kind:
		return plugin.HostedAuditAlias{Action: "nws_alert_rule.saved", ResourceType: "nws_alert_rule"}, true
	case action == "plugin.instance.deleted" && kind == Kind:
		return plugin.HostedAuditAlias{Action: "nws_alert_rule.deleted", ResourceType: "nws_alert_rule"}, true
	default:
		return plugin.HostedAuditAlias{}, false
	}
}

// Automation returns the automation document pluginctl generates from the
// manifest's instance kind.
func (p *Plugin) Automation() []byte { return p.automation }

// MaximumTakeoverClass lets NWS alert Takeovers use the emergency class, so
// an operator or a routine plugin Takeover cannot hide a live warning.
func (p *Plugin) MaximumTakeoverClass() plugin.TakeoverClass { return plugin.TakeoverEmergency }

// Init keeps the host facilities the Takeovers and the built-in
// presentation need.
func (p *Plugin) Init(_ context.Context, host plugin.Host) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.host = host
	if host.Takeovers != nil {
		p.maxDuration = host.Takeovers.MaximumDuration()
	}
	contact := ""
	if host.Instance != nil {
		contact = strings.TrimSpace(host.Instance.PublicURL())
	}
	if contact == "" {
		contact = "self-hosted Tilecast installation"
	}
	// The NWS asks every client to identify itself and give a contact.
	p.userAgent = "Tilecast/1.0 (" + contact + ")"
	return nil
}

// UseServices receives the typed service client.
func (p *Plugin) UseServices(services *plugin.Services) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.services = services
}

func (p *Plugin) client() *plugin.Services {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.services
}

func (p *Plugin) facilities() plugin.Host {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.host
}

// pollSoon asks for an early poll, so a change reaches screens within
// seconds instead of at the next interval. It is best effort: a save never
// fails because a timer could not be set.
func (p *Plugin) pollSoon(ctx context.Context) {
	if services := p.client(); services != nil {
		_, _ = services.ScheduleTimer(ctx, pollKey, p.Now().Add(2*time.Second), nil)
	}
}

// ValidateSettings checks the monitor settings and asks for an early poll,
// so a new area reaches screens within seconds and turning monitoring off
// shows in the monitor health at once.
func (p *Plugin) ValidateSettings(ctx context.Context, scope string, _ uuid.UUID, values map[string]any) error {
	if scope != "organization" {
		return nil
	}
	settings, err := decodeSettings(values)
	if err != nil {
		return plugin.Invalidf("the settings are not valid")
	}
	if err := settings.validate(); err != nil {
		return err
	}
	p.pollSoon(ctx)
	return nil
}

func decodeSettings(values map[string]any) (Settings, error) {
	var settings Settings
	encoded, err := json.Marshal(values)
	if err == nil {
		err = json.Unmarshal(encoded, &settings)
	}
	return settings, err
}

// ValidateInstance checks what the field schema cannot say about a rule,
// and that its custom playlist can be shown on its screens.
func (p *Plugin) ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error {
	var rule Rule
	if err := instance.Decode(&rule); err != nil {
		return plugin.Invalidf("the configuration is not valid")
	}
	host := p.facilities()
	if err := rule.validate(p.maxDuration); err != nil {
		return err
	}
	if !rule.ticker() && rule.PresentationMode == "playlist" && host.Takeovers != nil && host.Targets != nil {
		targets, err := p.screenTargets(ctx, instance.Target)
		if err != nil {
			return err
		}
		if err := host.Takeovers.ValidatePlaylist(ctx, *rule.PlaylistID, targets, true); err != nil {
			return plugin.Invalidf("select a ready, non-empty playlist")
		}
	}
	p.pollSoon(ctx)
	return nil
}

// screenTargets converts a rule's target to the screens and groups a
// Takeover takes, in a read transaction of its own.
func (p *Plugin) screenTargets(ctx context.Context, target plugin.Target) (plugin.ScreenTargets, error) {
	host := p.facilities()
	tx, err := host.DB.Begin(ctx)
	if err != nil {
		return plugin.ScreenTargets{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	return host.Targets.ScreenTargetsInTx(ctx, tx, target)
}

// ProjectInstance shows a ticker rule's live alert as a bar. A takeover
// rule, or a ticker rule without a live alert, shows nothing: a Takeover
// reaches the screen through the Takeover service.
func (p *Plugin) ProjectInstance(ctx context.Context, instance plugin.HostedInstance, _ plugin.ProjectionTarget) (plugin.InstanceProjection, error) {
	var rule Rule
	if err := instance.Decode(&rule); err != nil {
		return plugin.InstanceProjection{}, fmt.Errorf("decode alert rule %s: %w", instance.ID, err)
	}
	if !rule.ticker() {
		return plugin.InstanceProjection{}, nil
	}
	state := TickerState{Name: instance.Name, DisplayMode: rule.TickerDisplayMode, HeightPX: rule.TickerHeightPX,
		Speed: rule.TickerSpeed, Priority: tickerPriority}
	var event, headline, area, instruction string
	// The most severe live alert of the rule, the oldest first among equals.
	err := p.facilities().DB.QueryRow(ctx, `SELECT event,headline,area_description,instruction,severity,expires_at
		FROM alert_activations WHERE rule_id=$1 AND cleared_at IS NULL AND response_mode='ticker' AND expires_at>$2
		ORDER BY CASE severity WHEN 'Extreme' THEN 4 WHEN 'Severe' THEN 3 WHEN 'Moderate' THEN 2 WHEN 'Minor' THEN 1 ELSE 0 END DESC, first_seen_at
		LIMIT 1`, instance.ID, p.Now().UTC()).Scan(&event, &headline, &area, &instruction, &state.Severity, &state.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return plugin.InstanceProjection{}, nil
	}
	if err != nil {
		return plugin.InstanceProjection{}, err
	}
	state.Event = event
	state.Message = tickerMessage(event, headline, area, instruction)
	expires := state.ExpiresAt
	return plugin.InstanceProjection{
		State:  &plugin.PlayerState{Type: ManifestType, Version: 1, State: state, ValidUntil: &expires},
		Legacy: &plugin.ManifestEntry{Type: ManifestType, Version: 1, Config: state},
	}, nil
}

// HandleTimer runs the poll. It schedules the next poll first, then polls
// when monitoring is on and background work is allowed. A failed poll is
// recorded as poll health and is not retried: the next poll tries again.
func (p *Plugin) HandleTimer(ctx context.Context, timer plugin.Timer) error {
	if timer.Key != pollKey {
		return nil
	}
	services := p.client()
	if services == nil {
		return errors.New("emergency alerts: no service client")
	}
	settings, err := p.settings(ctx)
	if err != nil {
		return err
	}
	if _, err := services.ScheduleTimer(ctx, pollKey, p.Now().Add(settings.pollInterval()), nil); err != nil {
		return err
	}
	host := p.facilities()
	if host.BackgroundJobs != nil && !host.BackgroundJobs.Allowed() {
		return nil
	}
	_ = p.pollWith(ctx, settings)
	return nil
}

// HandleEvent applies a rule change to the alerts the rule answers now. A
// deleted or disabled rule ends its Takeovers and withdraws its bar at once.
// A rule whose response changed releases its alerts, and the early poll
// answers them again the new way.
func (p *Plugin) HandleEvent(ctx context.Context, event plugin.Event) error {
	if event.Name != plugin.CoreInstanceChanged {
		return nil
	}
	var change struct {
		InstanceID uuid.UUID `json:"instanceId"`
		Kind       string    `json:"kind"`
		Change     string    `json:"change"`
	}
	if err := event.Decode(&change); err != nil || change.Kind != Kind {
		return err
	}
	p.reconciling.Lock()
	defer p.reconciling.Unlock()
	if change.Change == "deleted" {
		return p.clearRuleActivations(ctx, change.InstanceID, "", "rule_deleted")
	}
	services := p.client()
	if services == nil {
		return errors.New("emergency alerts: no service client")
	}
	instance, err := services.ReadInstance(ctx, Kind, change.InstanceID)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		return p.clearRuleActivations(ctx, change.InstanceID, "", "rule_deleted")
	}
	if err != nil {
		return err
	}
	if !instance.Enabled {
		return p.clearRuleActivations(ctx, change.InstanceID, "", "rule_changed")
	}
	var rule Rule
	if err := instance.Decode(&rule); err != nil {
		return nil
	}
	keep := rule.ResponseMode
	if keep == "" {
		keep = "takeover"
	}
	if err := p.clearRuleActivations(ctx, change.InstanceID, keep, "rule_changed"); err != nil {
		return err
	}
	p.pollSoon(ctx)
	return nil
}

// settings reads the organization settings through settings.read@1.
func (p *Plugin) settings(ctx context.Context) (Settings, error) {
	services := p.client()
	if services == nil {
		return Settings{}, errors.New("emergency alerts: no service client")
	}
	values, err := services.ReadSettings(ctx, "organization", uuid.Nil)
	if err != nil {
		return Settings{}, err
	}
	return decodeSettings(values)
}

// Status reports what the last poll found.
func (p *Plugin) Status(ctx context.Context) (plugin.Status, error) {
	var status plugin.Status
	health, err := readHealth(ctx, p.facilities().DB)
	if err != nil {
		return status, err
	}
	status.Active = health.Monitoring
	if health.Monitoring && health.EnabledRules == 0 {
		status.Attention = append(status.Attention, plugin.Attention{Code: "no_alert_rules", Message: "Monitoring is on but no alert rule will respond to a matching alert."})
	}
	if health.Monitoring && health.LastErrorCode != "" {
		status.Attention = append(status.Attention, plugin.Attention{Code: "poll_failing", Message: "The most recent National Weather Service poll did not succeed."})
	}
	return status, nil
}

// RemovalBlockers keeps the plugin installed while it monitors or answers
// an alert. The host adds the alert rules.
func (p *Plugin) RemovalBlockers(ctx context.Context, tx pgx.Tx) ([]plugin.Blocker, error) {
	health, err := readHealth(ctx, tx)
	if err != nil {
		return nil, err
	}
	monitoring := 0
	if health.Monitoring {
		monitoring = 1
	}
	var live int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM alert_activations WHERE cleared_at IS NULL`).Scan(&live); err != nil {
		return nil, err
	}
	return []plugin.Blocker{
		{Kind: "alert_monitor", Count: monitoring, Singular: "enabled monitor", Plural: "enabled monitors", Resolution: plugin.ResolveDisable},
		{Kind: "alert_activation", Count: live, Singular: "active alert", Plural: "active alerts", Resolution: plugin.ResolveWait},
	}, nil
}
