package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/plugindelivery"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Player reports (docs/plugin-player-reports.md). Player Core sends a
// report of one plugin on the device credential. The host checks the bounds,
// the rate limit for the plugin and screen, and that the screen holds the
// plugin's Player state, then queues the report for HandlePlayerReport in
// the delivery engine. Nothing else of a report is stored.

// deliveryKindPlayerReport carries a report to the plugin's hook. The
// subject is the screen, so the reports of one screen arrive in order.
const deliveryKindPlayerReport = "player_report"

// heldStateTTL is how long a positive "the screen holds the plugin's
// state" answer is reused, so a burst of reports projects state once.
const heldStateTTL = 30 * time.Second

var (
	ErrPlayerReportInvalid = errors.New("the report is not a JSON object within the size limit")
	// ErrPlayerReportNotHeld answers a report from a screen that does not
	// hold the plugin's Player state, or for a plugin that takes no report.
	ErrPlayerReportNotHeld = errors.New("the screen does not hold this plugin's Player state")
	ErrPlayerReportLimited = errors.New("too many reports from this screen for this plugin")
	ErrPlayerReportFull    = errors.New("the plugin has too many undelivered reports")
)

func (s *Service) playerReportLimiter() *addressLimiter {
	s.reportLimiterOnce.Do(func() {
		s.reportLimiter = &addressLimiter{limit: plugin.PlayerReportLimit, window: plugin.PlayerReportWindow}
	})
	return s.reportLimiter
}

// AcceptPlayerReport queues one report of a plugin from a screen.
func (s *Service) AcceptPlayerReport(ctx context.Context, screenID uuid.UUID, pluginID string, body []byte) error {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 || !hosted.manifest.RequestsPlayerService(plugin.PlayerReportService) {
		return ErrPlayerReportNotHeld
	}
	if _, handles := hosted.plugin.(plugin.PlayerReportHandler); !handles {
		return ErrPlayerReportNotHeld
	}
	report, err := compactReport(body)
	if err != nil {
		return err
	}
	now := s.clock.Now()
	key := pluginID + "/" + screenID.String()
	if !s.playerReportLimiter().allow(key, now) {
		return ErrPlayerReportLimited
	}
	held, err := s.holdsPlayerState(ctx, hosted, screenID, now)
	if err != nil {
		return err
	}
	if !held {
		return ErrPlayerReportNotHeld
	}
	payload, err := json.Marshal(plugin.PlayerReport{ScreenID: screenID.String(), ReceivedAt: now.UTC(), Body: report})
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var pending int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM plugin_deliveries WHERE plugin_id=$1 AND kind=$2 AND state='pending'`,
			pluginID, deliveryKindPlayerReport).Scan(&pending); err != nil {
			return err
		}
		if pending >= plugin.MaxPendingPlayerReports {
			return ErrPlayerReportFull
		}
		queued, err := plugindelivery.Enqueue(ctx, tx, plugindelivery.Item{PluginID: pluginID, DefinitionVersion: hosted.manifest.DefinitionVersion,
			Kind: deliveryKindPlayerReport, Source: plugin.PlayerReportService, Subject: screenID.String(), Payload: payload, DueAt: now})
		if err == nil && !queued {
			return ErrPlayerReportNotHeld
		}
		return err
	})
}

// compactReport accepts exactly one JSON object of at most
// MaxPlayerReportBytes once compacted.
func compactReport(body []byte) (json.RawMessage, error) {
	if len(body) > 4*plugin.MaxPlayerReportBytes {
		return nil, ErrPlayerReportInvalid
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var object map[string]any
	if err := decoder.Decode(&object); err != nil || object == nil || decoder.More() {
		return nil, ErrPlayerReportInvalid
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, body); err != nil || compact.Len() > plugin.MaxPlayerReportBytes {
		return nil, ErrPlayerReportInvalid
	}
	return compact.Bytes(), nil
}

// holdsPlayerState reports whether the plugin projects at least one Player
// state entry for the screen: the same projection that the screen's
// manifest carries.
func (s *Service) holdsPlayerState(ctx context.Context, hosted hostedPlugin, screenID uuid.UUID, now time.Time) (bool, error) {
	key := hosted.manifest.ID + "/" + screenID.String()
	if checked, ok := s.reportHolders.Load(key); ok && now.Sub(checked.(time.Time)) < heldStateTTL {
		return true, nil
	}
	installed, _, err := s.installations(ctx)
	if err != nil || !installed[hosted.manifest.ID] || hosted.manifest.Player == nil {
		return false, err
	}
	count := 0
	if _, ok := hosted.plugin.(plugin.InstanceProjector); ok && hosted.manifest.HostOwnsInstances() {
		projected, err := s.instancePlayerState(ctx, hosted, screenID)
		if err != nil {
			return false, err
		}
		count += len(projected)
	}
	if projector, ok := hosted.plugin.(plugin.PlayerStateProjector); ok && count == 0 {
		own, err := s.projectOwnState(ctx, hosted, projector, screenID)
		if err != nil {
			return false, err
		}
		count += len(own)
	}
	if count == 0 {
		s.reportHolders.Delete(key)
		return false, nil
	}
	s.reportHolders.Store(key, now)
	return true, nil
}

// deliverPlayerReport hands one queued report to the plugin's hook.
func (t deliveryTarget) deliverPlayerReport(ctx context.Context, delivery plugindelivery.Delivery) error {
	handler, ok := t.hosted.plugin.(plugin.PlayerReportHandler)
	if !ok {
		return errNotAccepted
	}
	var report plugin.PlayerReport
	if err := json.Unmarshal(delivery.Payload, &report); err != nil {
		return err
	}
	report.ID, report.Attempt = delivery.ID.String(), delivery.Attempt
	return handler.HandlePlayerReport(ctx, report)
}
