package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Health is what the last poll found. Studio shows it, so a monitor that
// fails quietly does not look like "no alerts".
type Health struct {
	Monitoring       bool       `json:"monitoring"`
	EnabledRules     int        `json:"enabledRules"`
	LastPolledAt     *time.Time `json:"lastPolledAt,omitempty"`
	LastSuccessAt    *time.Time `json:"lastSuccessAt,omitempty"`
	LastErrorCode    string     `json:"lastErrorCode,omitempty"`
	LastMatchedCount int        `json:"lastMatchedCount"`
}

type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func readHealth(ctx context.Context, q rowQuerier) (Health, error) {
	var health Health
	err := q.QueryRow(ctx, `SELECT monitoring,enabled_rules,last_polled_at,last_success_at,COALESCE(last_error_code,''),last_matched_count
		FROM alert_monitor WHERE singleton`).Scan(&health.Monitoring, &health.EnabledRules, &health.LastPolledAt,
		&health.LastSuccessAt, &health.LastErrorCode, &health.LastMatchedCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return Health{}, nil
	}
	return health, err
}

// recordHealth writes one column set of the health row, creating the row
// when it is missing.
func (p *Plugin) recordHealth(ctx context.Context, assignments string, args ...any) error {
	_, err := p.facilities().DB.Exec(ctx, `INSERT INTO alert_monitor(singleton) VALUES(TRUE) ON CONFLICT (singleton) DO NOTHING`)
	if err != nil {
		return err
	}
	_, err = p.facilities().DB.Exec(ctx, `UPDATE alert_monitor SET `+assignments+` WHERE singleton`, args...)
	return err
}

// activeRule is one enabled rule as a poll sees it.
type activeRule struct {
	id   uuid.UUID
	name string
	rule Rule
}

// Poll runs one poll now with the current settings. The manual poll route
// uses it.
func (p *Plugin) Poll(ctx context.Context) error {
	settings, err := p.settings(ctx)
	if err != nil {
		return err
	}
	return p.pollWith(ctx, settings)
}

// pollWith retrieves the active NWS alerts of the monitored areas and
// zones, answers each match, and clears the activations whose alert or rule
// is gone. Polls never overlap. Every poll ends the activations past their
// expiry. With monitoring off it does nothing else: a live alert stays shown
// until its expiry, as it did before monitoring was turned off.
func (p *Plugin) pollWith(ctx context.Context, settings Settings) error {
	p.polling.Lock()
	defer p.polling.Unlock()
	services := p.client()
	if services == nil {
		return errors.New("emergency alerts: no service client")
	}
	rules, err := p.enabledRules(ctx, services)
	if err != nil {
		return err
	}
	if err := p.recordHealth(ctx, `monitoring=$1,enabled_rules=$2`, settings.Enabled, len(rules)); err != nil {
		return err
	}
	now := p.Now().UTC()
	p.reconciling.Lock()
	err = p.clearExpired(ctx, now)
	p.reconciling.Unlock()
	if err != nil {
		return err
	}
	if !settings.Enabled {
		return nil
	}
	if err := p.recordHealth(ctx, `last_polled_at=$1`, now); err != nil {
		return err
	}
	areas, _ := normalizeCodes(settings.Areas, 2, "area")
	zones, _ := normalizeCodes(settings.Zones, 6, "zone")
	// Area and zone are separate NWS query dimensions. Fetch them separately
	// and union by alert identifier: one request with both would be an
	// intersection and could omit a configured county.
	scopes := [][2]string{}
	if len(areas) > 0 {
		scopes = append(scopes, [2]string{"area", strings.Join(areas, ",")})
	}
	if len(zones) > 0 {
		scopes = append(scopes, [2]string{"zone", strings.Join(zones, ",")})
	}
	if len(scopes) == 0 {
		return nil
	}
	var collection nwsCollection
	seenFeatures := map[string]bool{}
	for _, scope := range scopes {
		part, code, fetchErr := p.fetchAlerts(ctx, services, settings.Connection, scope[0], scope[1])
		if fetchErr != nil {
			_ = p.recordHealth(ctx, `last_error_code=$1`, code)
			return fetchErr
		}
		for _, feature := range part.Features {
			id := feature.Properties.ID
			if id == "" {
				id = feature.ID
			}
			if !seenFeatures[id] {
				seenFeatures[id] = true
				collection.Features = append(collection.Features, feature)
			}
		}
	}
	// Events may run during the network request. Serialize only reconciliation
	// and read the current rules after the response, not the earlier snapshot.
	p.reconciling.Lock()
	defer p.reconciling.Unlock()
	rules, err = p.enabledRules(ctx, services)
	if err != nil {
		return err
	}
	listed := map[string]bool{}
	for _, feature := range collection.Features {
		listed[featureAlertID(feature.ID, feature.Properties)] = true
	}
	seen := map[string]bool{}
	matched := 0
	var applyErr error
	for _, feature := range collection.Features {
		if !nwsAlertActive(feature.Properties, now) {
			continue
		}
		alertID := featureAlertID(feature.ID, feature.Properties)
		if alertID == "" {
			continue
		}
		replaced := []string{}
		for _, id := range feature.Properties.replaces() {
			if !listed[id] {
				replaced = append(replaced, id)
			}
		}
		for _, rule := range rules {
			if !rule.rule.matches(feature.Properties.Event, feature.Properties.Severity, feature.Properties.Urgency) {
				continue
			}
			seen[alertID+"\x00"+rule.id.String()] = true
			matched++
			if err := p.applyAlert(ctx, alertID, replaced, rule, feature.Properties.bounded(), now); err != nil {
				// The warning is still in force, so what already answers it
				// stays until an update can be applied.
				for _, id := range replaced {
					seen[id+"\x00"+rule.id.String()] = true
				}
				if applyErr == nil {
					applyErr = err
				}
				if logger := p.facilities().Logger; logger != nil {
					logger.Error("apply NWS alert failed", "rule_id", rule.id, "error", err)
				}
			}
		}
	}
	if err := p.clearMissing(ctx, seen, now); err != nil {
		return err
	}
	if applyErr != nil {
		_ = p.recordHealth(ctx, `last_error_code='alert_apply_failed',last_matched_count=$1`, matched)
		return fmt.Errorf("apply one or more NWS alert rules: %w", applyErr)
	}
	return p.recordHealth(ctx, `last_success_at=$1,last_error_code=NULL,last_matched_count=$2`, now, matched)
}

// enabledRules reads every enabled rule through instances.read@1.
func (p *Plugin) enabledRules(ctx context.Context, services *plugin.Services) ([]activeRule, error) {
	summaries, err := services.ListInstances(ctx, Kind)
	if err != nil {
		return nil, err
	}
	out := []activeRule{}
	for _, summary := range summaries {
		if !summary.Enabled {
			continue
		}
		instance, err := services.ReadInstance(ctx, Kind, summary.ID)
		if errors.Is(err, plugin.ErrInstanceNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !instance.Enabled {
			continue
		}
		var rule Rule
		if err := instance.Decode(&rule); err != nil {
			continue
		}
		if rule.ResponseMode == "" {
			rule.ResponseMode = "takeover"
		}
		out = append(out, activeRule{id: instance.ID, name: instance.Name, rule: rule})
	}
	return out, nil
}

// featureAlertID is the identifier an activation stores for an alert.
func featureAlertID(featureID string, alert nwsProperties) string {
	id := strings.TrimSpace(alert.ID)
	if id == "" {
		id = strings.TrimSpace(featureID)
	}
	return bounded(id, 2048)
}

// fetchAlerts reads the active alerts of one area or zone filter. The code
// is the poll health code of a failure.
//
// The NWS reissues a warning that stays in force as an "Update" with a new
// identifier and drops the message it replaces, so a poll needs both types.
func (p *Plugin) fetchAlerts(ctx context.Context, services *plugin.Services, connection uuid.UUID, filter, value string) (nwsCollection, string, error) {
	query := url.Values{}
	query.Set(filter, value)
	query.Set("status", "actual")
	query.Set("message_type", "alert,update")
	var collection nwsCollection
	code, err := p.fetchJSON(ctx, services, connection, "/alerts/active?"+query.Encode(), &collection)
	return collection, code, err
}

// fetchJSON sends one GET to the NWS and decodes the GeoJSON answer.
func (p *Plugin) fetchJSON(ctx context.Context, services *plugin.Services, connection uuid.UUID, path string, out any) (string, error) {
	if connection == uuid.Nil {
		return "nws_connection_missing", errors.New("no National Weather Service connection is chosen")
	}
	p.mu.Lock()
	userAgent := p.userAgent
	p.mu.Unlock()
	response, err := services.Fetch(ctx, plugin.HTTPRequest{Connection: connection, Method: http.MethodGet, URL: path,
		Headers: []plugin.HTTPHeader{{Name: "Accept", Value: "application/geo+json"}, {Name: "User-Agent", Value: userAgent}}})
	if err != nil {
		return "nws_unreachable", err
	}
	if response.Status != http.StatusOK {
		return fmt.Sprintf("nws_http_%d", response.Status), fmt.Errorf("NWS returned HTTP %d", response.Status)
	}
	if err := json.Unmarshal(response.Body, out); err != nil {
		return "nws_invalid_response", err
	}
	return "", nil
}

// Zones lists the counties and forecast zones of one state or territory.
func (p *Plugin) Zones(ctx context.Context, area string) ([]Zone, error) {
	return p.zones(ctx, area, uuid.Nil)
}

// zones accepts an unsaved connection choice for first-time setup. Fetch
// still authorizes that connection against this plugin's service grant.
func (p *Plugin) zones(ctx context.Context, area string, fallback uuid.UUID) ([]Zone, error) {
	area = strings.ToUpper(strings.TrimSpace(area))
	if len(area) != 2 || area[0] < 'A' || area[0] > 'Z' || area[1] < 'A' || area[1] > 'Z' {
		return nil, plugin.Invalidf("select a valid state or territory")
	}
	services := p.client()
	if services == nil {
		return nil, errors.New("emergency alerts: no service client")
	}
	settings, err := p.settings(ctx)
	if err != nil {
		return nil, err
	}
	if settings.Connection == uuid.Nil {
		settings.Connection = fallback
	}
	seen := map[string]bool{}
	result := []Zone{}
	for _, zoneType := range []string{"county", "forecast"} {
		query := url.Values{}
		query.Set("area", area)
		query.Set("include_geometry", "false")
		query.Set("limit", "500")
		var collection struct {
			Features []struct {
				ID         string `json:"id"`
				Properties Zone   `json:"properties"`
			} `json:"features"`
		}
		if _, err := p.fetchJSON(ctx, services, settings.Connection, "/zones/"+zoneType+"?"+query.Encode(), &collection); err != nil {
			return nil, err
		}
		for _, feature := range collection.Features {
			item := feature.Properties
			if item.ID == "" {
				item.ID = feature.ID
			}
			if slash := strings.LastIndex(item.ID, "/"); slash >= 0 {
				item.ID = item.ID[slash+1:]
			}
			item.ID = strings.ToUpper(strings.TrimSpace(item.ID))
			item.Name = strings.TrimSpace(item.Name)
			item.State = strings.ToUpper(strings.TrimSpace(item.State))
			item.Type = zoneType
			if item.ID == "" || seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			result = append(result, item)
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Type != result[j].Type {
			return result[i].Type < result[j].Type
		}
		if result[i].Name != result[j].Name {
			return result[i].Name < result[j].Name
		}
		return result[i].ID < result[j].ID
	})
	return result, nil
}

// Activation is one alert a rule answers now.
type Activation struct {
	AlertID         string     `json:"alertId"`
	RuleID          uuid.UUID  `json:"ruleId"`
	Event           string     `json:"event"`
	Headline        string     `json:"headline"`
	Severity        string     `json:"severity"`
	Urgency         string     `json:"urgency"`
	AreaDescription string     `json:"areaDescription"`
	ResponseMode    string     `json:"responseMode"`
	ExpiresAt       *time.Time `json:"expiresAt,omitempty"`
	TakeoverID      *uuid.UUID `json:"takeoverId,omitempty"`
	FirstSeenAt     time.Time  `json:"firstSeenAt"`
	LastSeenAt      time.Time  `json:"lastSeenAt"`
}

// Activations lists the live activations, newest first.
func (p *Plugin) Activations(ctx context.Context) ([]Activation, error) {
	rows, err := p.facilities().DB.Query(ctx, `SELECT alert_id,rule_id,event,headline,severity,urgency,area_description,response_mode,expires_at,takeover_id,first_seen_at,last_seen_at
		FROM alert_activations WHERE cleared_at IS NULL ORDER BY first_seen_at DESC LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []Activation{}
	for rows.Next() {
		var item Activation
		if err := rows.Scan(&item.AlertID, &item.RuleID, &item.Event, &item.Headline, &item.Severity, &item.Urgency, &item.AreaDescription,
			&item.ResponseMode, &item.ExpiresAt, &item.TakeoverID, &item.FirstSeenAt, &item.LastSeenAt); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

// ruleTarget reads a rule's target. ok is false for a rule that no longer
// exists.
func (p *Plugin) ruleTarget(ctx context.Context, ruleID uuid.UUID) (plugin.Target, bool, error) {
	services := p.client()
	if services == nil {
		return plugin.Target{}, false, errors.New("emergency alerts: no service client")
	}
	instance, err := services.ReadInstance(ctx, Kind, ruleID)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		return plugin.Target{}, false, nil
	}
	if err != nil || instance.Target == nil {
		return plugin.Target{}, false, err
	}
	return *instance.Target, true, nil
}

// ruleScreensInTx resolves a rule's target to its screens now.
func (p *Plugin) ruleScreensInTx(ctx context.Context, tx pgx.Tx, target plugin.Target) (plugin.ScreenTargets, []uuid.UUID, error) {
	host := p.facilities()
	targets, err := host.Targets.ScreenTargetsInTx(ctx, tx, target)
	if err != nil {
		return targets, nil, err
	}
	screens, err := host.Targets.ResolveScreensInTx(ctx, tx, targets)
	return targets, screens, err
}

// applyAlert answers one matching alert for one rule: a new activation
// raises a Takeover or shows a bar, and a known one updates what is shown.
// replaced names the alerts this one supersedes: a live activation of one of
// them carries over, so an update does not start a second response.
func (p *Plugin) applyAlert(ctx context.Context, alertID string, replaced []string, rule activeRule, alert nwsProperties, now time.Time) error {
	host := p.facilities()
	ticker := rule.rule.ticker()
	expires := alertExpiry(alert, now, rule.rule.MaximumDurationMinutes)
	instance, err := p.client().ReadInstance(ctx, Kind, rule.id)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if !instance.Enabled || instance.Target == nil {
		return nil
	}
	target := *instance.Target
	var existing *uuid.UUID
	var shown displayedAlert
	err = host.DB.QueryRow(ctx, `SELECT takeover_id,event,headline,area_description,instruction,severity,expires_at FROM alert_activations
		WHERE alert_id=$1 AND rule_id=$2 AND cleared_at IS NULL`, alertID, rule.id).
		Scan(&existing, &shown.event, &shown.headline, &shown.areaDescription, &shown.instruction, &shown.severity, &shown.expiresAt)
	known := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	tx, err := host.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	presentation, err := p.presentationInTx(ctx, tx, rule)
	if err != nil {
		return err
	}
	callbacks := []plugin.AfterCommit{}
	if !known {
		var firstSeen time.Time
		if shown, existing, firstSeen, known, err = carryOverInTx(ctx, tx, alertID, replaced, rule, alert); err != nil {
			return err
		}
		if known && !ticker && existing != nil {
			ceiling := firstSeen.Add(time.Duration(rule.rule.MaximumDurationMinutes) * time.Minute)
			successor, done, err := p.moveTakeoverEndInTx(ctx, tx, *existing, rule, presentation, target, alert,
				earliest(shown.expiresAt, ceiling), earliest(alertEnd(alert), ceiling), now)
			if err != nil {
				return err
			}
			if successor != *existing {
				if _, err := tx.Exec(ctx, `UPDATE alert_activations SET takeover_id=$3 WHERE alert_id=$1 AND rule_id=$2`, alertID, rule.id, successor); err != nil {
					return err
				}
				existing = &successor
			}
			callbacks = append(callbacks, done...)
		}
	}
	if known {
		if _, err = tx.Exec(ctx, `UPDATE alert_activations SET event=$3,headline=$4,description=$5,instruction=$6,severity=$7,urgency=$8,certainty=$9,
			area_description=$10,sender=$11,effective_at=$12,expires_at=$13,last_seen_at=$14 WHERE alert_id=$1 AND rule_id=$2`,
			alertID, rule.id, alert.Event, alert.Headline, alert.Description, alert.Instruction, alert.Severity, alert.Urgency, alert.Certainty,
			alert.AreaDescription, alert.SenderName, alert.Effective, expires, now); err != nil {
			return err
		}
		changed, err := p.updateBuiltinData(ctx, tx, presentation, alert, expires, now)
		if err != nil {
			return err
		}
		// A bar carries the alert text and its expiry in Player state, so
		// either reaches the screen only through new state.
		if ticker && shown.differsFrom(alert, expires) {
			_, screens, err := p.ruleScreensInTx(ctx, tx, target)
			if err != nil {
				return err
			}
			callback, err := host.Manifests.InvalidateScreensInTx(ctx, tx, screens, "nws.alert.updated")
			if err != nil {
				return err
			}
			callbacks = append(callbacks, callback)
		}
		if changed && existing != nil {
			callback, err := host.Takeovers.RefreshInTx(ctx, tx, *existing, "nws.alert.updated")
			if err != nil {
				return err
			}
			callbacks = append(callbacks, callback)
		}
	} else {
		// A Takeover needs content. The built-in presentation is made on its
		// first use, and a custom playlist must still exist.
		if !ticker && takeoverPlaylist(rule, presentation) == nil {
			return nil
		}
		if _, err := p.updateBuiltinData(ctx, tx, presentation, alert, expires, now); err != nil {
			return err
		}
		targets, screens, err := p.ruleScreensInTx(ctx, tx, target)
		if err != nil {
			return err
		}
		var takeoverID *uuid.UUID
		if ticker {
			// Nothing is taken over, so there is nothing to restore later.
			if len(screens) == 0 {
				return fmt.Errorf("alert rule has no eligible screens")
			}
			callback, err := host.Manifests.InvalidateScreensInTx(ctx, tx, screens, "nws.ticker.activated")
			if err != nil {
				return err
			}
			callbacks = append(callbacks, callback)
			if err := host.Audit.RecordInTx(ctx, tx, plugin.AuditEvent{Action: "nws_alert_ticker.activated", ResourceType: "nws_alert_rule",
				ResourceID: rule.id.String(), Metadata: map[string]any{"alertId": alertID, "event": alert.Event}}); err != nil {
				return err
			}
		} else {
			result, callback, err := p.activateTakeoverInTx(ctx, tx, rule, presentation, targets, alert, expires, now)
			if err != nil {
				return err
			}
			takeoverID = &result.ID
			callbacks = append(callbacks, callback)
		}
		if _, err = tx.Exec(ctx, `INSERT INTO alert_activations(alert_id,rule_id,event,headline,description,instruction,severity,urgency,certainty,area_description,sender,effective_at,expires_at,response_mode,takeover_id,first_seen_at,last_seen_at)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
			ON CONFLICT(alert_id,rule_id) DO UPDATE SET event=EXCLUDED.event,headline=EXCLUDED.headline,description=EXCLUDED.description,instruction=EXCLUDED.instruction,
			severity=EXCLUDED.severity,urgency=EXCLUDED.urgency,certainty=EXCLUDED.certainty,area_description=EXCLUDED.area_description,sender=EXCLUDED.sender,
			effective_at=EXCLUDED.effective_at,expires_at=EXCLUDED.expires_at,response_mode=EXCLUDED.response_mode,takeover_id=EXCLUDED.takeover_id,
			first_seen_at=EXCLUDED.first_seen_at,last_seen_at=EXCLUDED.last_seen_at,cleared_at=NULL,clear_reason=NULL`,
			alertID, rule.id, alert.Event, alert.Headline, alert.Description, alert.Instruction, alert.Severity, alert.Urgency, alert.Certainty,
			alert.AreaDescription, alert.SenderName, alert.Effective, expires, rule.rule.ResponseMode, takeoverID, now); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	for _, callback := range callbacks {
		callback()
	}
	return nil
}

// carryOverInTx moves the rule's live activation of a replaced alert to the
// alert that replaces it. ok is false when there is none, or when the update
// is a different event or a more severe one: that answers as a new alert.
func carryOverInTx(ctx context.Context, tx pgx.Tx, alertID string, replaced []string, rule activeRule, alert nwsProperties) (shown displayedAlert, takeover *uuid.UUID, firstSeen time.Time, ok bool, err error) {
	if len(replaced) == 0 {
		return shown, nil, firstSeen, false, nil
	}
	var previous string
	err = tx.QueryRow(ctx, `SELECT alert_id,takeover_id,event,headline,area_description,instruction,severity,expires_at,first_seen_at FROM alert_activations
		WHERE alert_id=ANY($1) AND rule_id=$2 AND cleared_at IS NULL AND response_mode=$3 AND event=$4 ORDER BY first_seen_at,alert_id LIMIT 1 FOR UPDATE`,
		replaced, rule.id, rule.rule.ResponseMode, alert.Event).
		Scan(&previous, &takeover, &shown.event, &shown.headline, &shown.areaDescription, &shown.instruction, &shown.severity, &shown.expiresAt, &firstSeen)
	if errors.Is(err, pgx.ErrNoRows) {
		return displayedAlert{}, nil, firstSeen, false, nil
	}
	if err != nil {
		return displayedAlert{}, nil, firstSeen, false, err
	}
	if severityRank[alert.Severity] > severityRank[shown.severity] {
		return displayedAlert{}, nil, firstSeen, false, nil
	}
	if _, err = tx.Exec(ctx, `DELETE FROM alert_activations WHERE alert_id=$1 AND rule_id=$2 AND cleared_at IS NOT NULL`, alertID, rule.id); err != nil {
		return displayedAlert{}, nil, firstSeen, false, err
	}
	if _, err = tx.Exec(ctx, `UPDATE alert_activations SET alert_id=$1 WHERE alert_id=$2 AND rule_id=$3`, alertID, previous, rule.id); err != nil {
		return displayedAlert{}, nil, firstSeen, false, err
	}
	return shown, takeover, firstSeen, true, nil
}

// moveTakeoverEndInTx gives the Takeover of an updated alert its new end. A
// Takeover's end is fixed, so a changed end replaces the Takeover in the same
// transaction. It returns the Takeover that answers the alert now: the same
// one when the end did not move, when the rule's maximum duration has passed,
// or when an operator ended the Takeover, which an update does not undo.
func (p *Plugin) moveTakeoverEndInTx(ctx context.Context, tx pgx.Tx, takeover uuid.UUID, rule activeRule, presentation *plugin.ManagedPresentation,
	target plugin.Target, alert nwsProperties, from, to, now time.Time) (uuid.UUID, []plugin.AfterCommit, error) {
	if to.Equal(from) || !to.After(now) || takeoverPlaylist(rule, presentation) == nil {
		return takeover, nil, nil
	}
	callbacks := []plugin.AfterCommit{}
	cancelled, err := p.facilities().Takeovers.CancelInTx(ctx, tx, takeover, uuid.Nil, "NWS alert was updated")
	switch {
	case errors.Is(err, plugin.ErrTakeoverInactive):
		if from.After(now) {
			return takeover, nil, nil
		}
	case err != nil:
		return takeover, nil, err
	default:
		callbacks = append(callbacks, cancelled)
	}
	targets, _, err := p.ruleScreensInTx(ctx, tx, target)
	if err != nil {
		return takeover, nil, err
	}
	result, activated, err := p.activateTakeoverInTx(ctx, tx, rule, presentation, targets, alert, to, now)
	if err != nil {
		return takeover, nil, err
	}
	return result.ID, append(callbacks, activated), nil
}

// takeoverPlaylist is the content of a takeover rule, or nil when its custom
// playlist is gone.
func takeoverPlaylist(rule activeRule, presentation *plugin.ManagedPresentation) *uuid.UUID {
	if presentation != nil {
		return &presentation.PlaylistID
	}
	return rule.rule.PlaylistID
}

func (p *Plugin) activateTakeoverInTx(ctx context.Context, tx pgx.Tx, rule activeRule, presentation *plugin.ManagedPresentation,
	targets plugin.ScreenTargets, alert nwsProperties, expires, now time.Time) (plugin.TakeoverResult, plugin.AfterCommit, error) {
	name := alert.Event
	if name == "" {
		name = "NWS alert"
	}
	detail := alert.Headline
	if detail == "" {
		detail = alert.Description
	}
	return p.facilities().Takeovers.ActivateInTx(ctx, tx, plugin.TakeoverRequest{
		Class: plugin.TakeoverEmergency, Name: name, Description: bounded(detail, 2000), PlaylistID: *takeoverPlaylist(rule, presentation),
		Targets: targets, ActivatedAt: now, ExpiresAt: expires, AuditAction: "takeover.activated_by_nws",
		AuditMetadata: map[string]any{"ruleId": rule.id.String(), "event": alert.Event},
	})
}

// presentationInTx returns the built-in presentation of a built-in takeover
// rule, made on first use and kept with the rule. It returns nil for any
// other rule.
func (p *Plugin) presentationInTx(ctx context.Context, tx pgx.Tx, rule activeRule) (*plugin.ManagedPresentation, error) {
	if !rule.rule.builtin() {
		return nil, nil
	}
	var existing plugin.ManagedPresentation
	var dataSource, widget, playlist *uuid.UUID
	err := tx.QueryRow(ctx, `SELECT data_source_id,widget_id,playlist_id FROM alert_rule_presentations WHERE rule_id=$1 FOR UPDATE`, rule.id).
		Scan(&dataSource, &widget, &playlist)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	for _, pair := range []struct {
		from *uuid.UUID
		to   *uuid.UUID
	}{{dataSource, &existing.DataSourceID}, {widget, &existing.WidgetID}, {playlist, &existing.PlaylistID}} {
		if pair.from != nil {
			*pair.to = *pair.from
		}
	}
	configuration, payload := builtinAlertDocuments(nwsProperties{}, time.Time{}, p.Now().UTC())
	managed, err := p.facilities().ManagedPresentations.EnsureInTx(ctx, tx, existing, plugin.ManagedPresentationRequest{
		Name: "NWS emergency presentation", Description: "Built in for NWS rule " + rule.id.String(),
		DataSourceProvider: "emergency-message", DataSourceConfiguration: configuration,
		CachedPayload: payload, CacheCategory: "nws",
		WidgetProvider: "alert-banner",
		WidgetConfiguration: func(source uuid.UUID) string {
			value, _ := json.Marshal(map[string]any{"dataSourceId": source.String(), "messageField": "message", "severityField": "severity", "speed": "slow",
				"showSeverity": true, "foregroundColor": "#ffffff", "backgroundColor": "#7a1f1f", "emptyState": "Waiting for an active NWS alert"})
			return string(value)
		},
	})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO alert_rule_presentations(rule_id,data_source_id,widget_id,playlist_id) VALUES($1,$2,$3,$4)
		ON CONFLICT (rule_id) DO UPDATE SET data_source_id=EXCLUDED.data_source_id,widget_id=EXCLUDED.widget_id,playlist_id=EXCLUDED.playlist_id`,
		rule.id, managed.DataSourceID, managed.WidgetID, managed.PlaylistID); err != nil {
		return nil, err
	}
	return &managed, nil
}

// updateBuiltinData writes the alert into the built-in presentation's Data
// Source. It reports whether the shown data changed.
func (p *Plugin) updateBuiltinData(ctx context.Context, tx pgx.Tx, presentation *plugin.ManagedPresentation, alert nwsProperties, expires, now time.Time) (bool, error) {
	if presentation == nil {
		return false, nil
	}
	configuration, payload := builtinAlertDocuments(alert, expires, now)
	return p.facilities().ManagedPresentations.UpdateDataInTx(ctx, tx, presentation.DataSourceID, configuration, payload, "nws", expires)
}

// liveActivation is one activation a clear ends.
type liveActivation struct {
	alertID    string
	ruleID     uuid.UUID
	mode       string
	takeoverID *uuid.UUID
}

// clearMissing ends every live activation the poll did not see again.
func (p *Plugin) clearMissing(ctx context.Context, seen map[string]bool, now time.Time) error {
	items, err := p.liveActivations(ctx, `SELECT alert_id,rule_id,response_mode,takeover_id FROM alert_activations WHERE cleared_at IS NULL`)
	if err != nil {
		return err
	}
	missing := []liveActivation{}
	for _, item := range items {
		if !seen[item.alertID+"\x00"+item.ruleID.String()] {
			missing = append(missing, item)
		}
	}
	return p.clear(ctx, missing, "no_longer_active", now)
}

// clearExpired ends the activations past their expiry.
func (p *Plugin) clearExpired(ctx context.Context, now time.Time) error {
	items, err := p.liveActivations(ctx, `SELECT alert_id,rule_id,response_mode,takeover_id FROM alert_activations
		WHERE cleared_at IS NULL AND expires_at<=$1`, now)
	if err != nil {
		return err
	}
	return p.clear(ctx, items, "expired", now)
}

// clearRuleActivations ends a rule's live activations. When keep is set,
// the activations answered that way stay.
func (p *Plugin) clearRuleActivations(ctx context.Context, ruleID uuid.UUID, keep, reason string) error {
	items, err := p.liveActivations(ctx, `SELECT alert_id,rule_id,response_mode,takeover_id FROM alert_activations
		WHERE rule_id=$1 AND cleared_at IS NULL AND response_mode<>$2`, ruleID, keep)
	if err != nil {
		return err
	}
	return p.clear(ctx, items, reason, p.Now().UTC())
}

func (p *Plugin) liveActivations(ctx context.Context, query string, args ...any) ([]liveActivation, error) {
	rows, err := p.facilities().DB.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (liveActivation, error) {
		var item liveActivation
		err := row.Scan(&item.alertID, &item.ruleID, &item.mode, &item.takeoverID)
		return item, err
	})
}

// clear ends activations: a Takeover is cancelled, which restores playback,
// and a bar is withdrawn by new Player state for the rule's screens.
func (p *Plugin) clear(ctx context.Context, items []liveActivation, reason string, now time.Time) error {
	host := p.facilities()
	for _, item := range items {
		tx, err := host.DB.Begin(ctx)
		if err != nil {
			return err
		}
		callbacks := []plugin.AfterCommit{}
		if item.takeoverID != nil {
			callback, err := host.Takeovers.CancelInTx(ctx, tx, *item.takeoverID, uuid.Nil, "NWS alert is no longer active")
			switch {
			case errors.Is(err, plugin.ErrTakeoverInactive):
				// An operator already ended this Takeover. The activation is
				// still marked cleared below.
			case err != nil:
				_ = tx.Rollback(ctx)
				return err
			default:
				callbacks = append(callbacks, callback)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE alert_activations SET cleared_at=$3,clear_reason=$4 WHERE alert_id=$1 AND rule_id=$2 AND cleared_at IS NULL`,
			item.alertID, item.ruleID, now, reason); err != nil {
			_ = tx.Rollback(ctx)
			return err
		}
		if item.mode == "ticker" {
			// A deleted rule has no target left; its screens drop the bar
			// at the expiry its state carries.
			if target, exists, err := p.ruleTarget(ctx, item.ruleID); err != nil {
				_ = tx.Rollback(ctx)
				return err
			} else if exists {
				_, screens, err := p.ruleScreensInTx(ctx, tx, target)
				if err != nil {
					_ = tx.Rollback(ctx)
					return err
				}
				callback, err := host.Manifests.InvalidateScreensInTx(ctx, tx, screens, "nws.ticker.cleared")
				if err != nil {
					_ = tx.Rollback(ctx)
					return err
				}
				callbacks = append(callbacks, callback)
			}
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
		for _, callback := range callbacks {
			callback()
		}
	}
	return nil
}
