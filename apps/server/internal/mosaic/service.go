// Package mosaic implements Mosaic, Tilecast's usage and reliability
// reporting: installation-level consent, bounded aggregate reports built from
// the registry in metrics.json, and a background reporter that sends at most
// one signed report a day to the Mosaic collector. Mosaic is independent of
// every other Server feature: it reads existing records, adds no Player
// traffic, and its failures never propagate. See docs/mosaic.md.
package mosaic

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
)

// Errors the HTTP layer maps to responses.
var (
	ErrConflict             = errors.New("mosaic preferences changed")
	ErrPolicyReviewRequired = errors.New("mosaic policy review required")
	ErrInvalidPreferences   = errors.New("dependent categories need installation statistics")
	ErrDisabledByPolicy     = errors.New("mosaic is disabled by deployment policy")
	ErrUnavailable          = errors.New("mosaic reporting is unavailable on this server")
	ErrNotEnabled           = errors.New("mosaic reporting is not enabled")
	ErrManualRateLimited    = errors.New("a manual report was sent recently")
	ErrNothingToDelete      = errors.New("no submitted data to delete")
	ErrDeletionPending      = errors.New("an earlier deletion is still pending")
	ErrInvalidCategoryList  = errors.New("unknown category")
)

// Availability says whether this Server may contact the collector.
const (
	AvailabilityAvailable        = "available"
	AvailabilityDisabled         = "disabled_by_deployment"
	AvailabilityDevelopmentBuild = "development_build"
	AvailabilityDemo             = "demo"
)

// Reporting status values. They are categories, never error text.
const (
	StatusIdle           = "idle"
	StatusScheduled      = "scheduled"
	StatusSent           = "sent"
	StatusUnavailable    = "collector_unavailable"
	StatusRateLimited    = "rate_limited"
	StatusPaused         = "paused_by_collector"
	StatusRejected       = "rejected"
	StatusClockSkew      = "clock_skew"
	StatusIdentityReset  = "identity_reset"
	StatusReportInvalid  = "report_invalid"
	StatusCancelled      = "cancelled"
	manualCooldown       = time.Hour
	leaseDuration        = 2 * time.Minute
	tickInterval         = time.Minute
	deletionRequestLimit = 20 * time.Second
)

// Config is the deployment input to the service.
type Config struct {
	// Disabled is TILECAST_MOSAIC_DISABLED. It wins over stored preferences.
	Disabled bool
	// Endpoint is TILECAST_MOSAIC_ENDPOINT, honored on development builds.
	Endpoint string
	Release  bool
	Demo     bool
	Version  string
	Channel  string
	Started  time.Time
	// Settings reads the default-merged organization settings.
	Settings func(context.Context) (map[string]any, error)
	// Listed reports whether a package ID is in the official marketplace
	// catalog.
	Listed func(context.Context, string) bool
}

// Service owns Mosaic consent and reporting.
type Service struct {
	db           DB
	registry     *Registry
	collector    *collector
	client       *client
	logger       *slog.Logger
	availability string
	owner        string
	now          func() time.Time
	jitter       func(time.Duration) time.Duration
	random       func(time.Duration) time.Duration
	gate         func() bool

	mu       sync.Mutex
	inflight context.CancelFunc

	cancel context.CancelFunc
	done   chan struct{}
}

// NewService builds the service. An invalid development endpoint leaves
// Mosaic unavailable rather than failing startup: Mosaic must never stop the
// Server from serving signage.
func NewService(db DB, config Config, logger *slog.Logger) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	availability := AvailabilityAvailable
	endpoint, err := validateEndpoint(config.Endpoint, config.Release)
	switch {
	case config.Disabled:
		availability = AvailabilityDisabled
	case config.Demo:
		availability = AvailabilityDemo
	case err != nil:
		logger.Warn("Mosaic reporting is unavailable", "reason", err.Error())
		availability = AvailabilityDevelopmentBuild
	case !config.Release && config.Endpoint == "":
		// Development, CI and test builds never report unless a developer
		// points them at a test collector explicitly.
		availability = AvailabilityDevelopmentBuild
	}
	if config.Release && config.Endpoint != "" {
		logger.Warn("TILECAST_MOSAIC_ENDPOINT is ignored on release builds")
	}
	ownerBytes := make([]byte, 8)
	_, _ = rand.Read(ownerBytes)
	registry := DefaultRegistry()
	return &Service{
		db:       db,
		registry: registry,
		collector: &collector{
			db: db, registry: registry, host: defaultHostReader().facts,
			settings: config.Settings, listed: config.Listed,
			started: config.Started, version: config.Version, channel: config.Channel,
		},
		client:       newClient(endpoint),
		logger:       logger,
		availability: availability,
		owner:        hex.EncodeToString(ownerBytes),
		now:          time.Now,
		jitter:       symmetricJitter,
		random:       fullJitter,
	}
}

// Availability reports whether this Server may contact the collector.
func (s *Service) Availability() string { return s.availability }

// Destination is the collector origin reports go to.
func (s *Service) Destination() string { return s.client.endpoint }

// SetGate pauses reporting while a backup restore runs.
func (s *Service) SetGate(gate func() bool) { s.gate = gate }

// Categories is the per-category choice.
type Categories struct {
	Installation bool `json:"installation"`
	Reliability  bool `json:"reliability"`
	Features     bool `json:"features"`
}

func (c Categories) list() []string {
	var out []string
	if c.Installation {
		out = append(out, CategoryInstallation)
		if c.Reliability {
			out = append(out, CategoryReliability)
		}
		if c.Features {
			out = append(out, CategoryFeatures)
		}
	}
	return out
}

// Validate enforces the category dependency: installation statistics is the
// parent, and a dependent category cannot be on while it is off.
func (c Categories) Validate() error {
	if !c.Installation && (c.Reliability || c.Features) {
		return ErrInvalidPreferences
	}
	return nil
}

// Recommended is the initial selection a consent dialog shows. It is a
// suggestion only; it is never stored as a choice.
var Recommended = Categories{Installation: true, Reliability: true, Features: true}

type state struct {
	Consent               string
	Categories            Categories
	InstallationEnabledAt *time.Time
	ReliabilityEnabledAt  *time.Time
	FeaturesEnabledAt     *time.Time
	PolicyVersion         int
	Revision              int64
	DecidedAt             *time.Time
	PromptedAt            *time.Time
	Identity              Identity
	OffsetMinutes         int
	IntervalHours         int
	NextReportAt          *time.Time
	LastWindowEnd         *time.Time
	LastSuccessAt         *time.Time
	LastAttemptAt         *time.Time
	LastStatus            string
	FailureCount          int
	PendingReportID       *string
	PendingWindowStart    *time.Time
	PendingWindowEnd      *time.Time
	LastManualAt          *time.Time
	DeletionIdentity      Identity
	DeletionRequestedAt   *time.Time
	DeletionNextAttemptAt *time.Time
	DeletionAttempts      int
	DeletionCompletedAt   *time.Time
}

const stateColumns = `consent, installation_enabled, reliability_enabled, features_enabled,
	installation_enabled_at, reliability_enabled_at, features_enabled_at, policy_version, revision,
	decided_at, prompted_at, COALESCE(installation_id,''), signing_key, report_offset_minutes, interval_hours,
	next_report_at, last_window_end, last_success_at, last_attempt_at, last_status, failure_count,
	pending_report_id, pending_window_start, pending_window_end, last_manual_at,
	COALESCE(deletion_installation_id,''), deletion_signing_key, deletion_requested_at, deletion_next_attempt_at,
	deletion_attempts, deletion_completed_at`

type rowScanner interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func loadState(ctx context.Context, db rowScanner, lock bool) (state, error) {
	query := `SELECT ` + stateColumns + ` FROM mosaic_state WHERE singleton`
	if lock {
		query += ` FOR UPDATE`
	}
	var current state
	err := db.QueryRow(ctx, query).Scan(&current.Consent, &current.Categories.Installation, &current.Categories.Reliability, &current.Categories.Features,
		&current.InstallationEnabledAt, &current.ReliabilityEnabledAt, &current.FeaturesEnabledAt, &current.PolicyVersion, &current.Revision,
		&current.DecidedAt, &current.PromptedAt, &current.Identity.InstallationID, &current.Identity.Seed, &current.OffsetMinutes, &current.IntervalHours,
		&current.NextReportAt, &current.LastWindowEnd, &current.LastSuccessAt, &current.LastAttemptAt, &current.LastStatus, &current.FailureCount,
		&current.PendingReportID, &current.PendingWindowStart, &current.PendingWindowEnd, &current.LastManualAt,
		&current.DeletionIdentity.InstallationID, &current.DeletionIdentity.Seed, &current.DeletionRequestedAt, &current.DeletionNextAttemptAt,
		&current.DeletionAttempts, &current.DeletionCompletedAt)
	return current, err
}

// Status is the API view of Mosaic. It never contains the signing key.
type Status struct {
	Consent              string      `json:"consent"`
	Categories           Categories  `json:"categories"`
	Recommended          Categories  `json:"recommended"`
	PolicyVersion        int         `json:"policyVersion"`
	CurrentPolicyVersion int         `json:"currentPolicyVersion"`
	ReviewRequired       bool        `json:"reviewRequired"`
	Revision             int64       `json:"revision"`
	DecidedAt            *time.Time  `json:"decidedAt,omitempty"`
	PromptPending        bool        `json:"promptPending"`
	Reporting            Reporting   `json:"reporting"`
	Deletion             Deletion    `json:"deletion"`
	Documentation        string      `json:"documentation"`
	CategoryInfo         []Category  `json:"categoryInfo"`
	IdentityAssigned     bool        `json:"identityAssigned"`
	Metrics              MetricCount `json:"metrics"`
}

// Reporting describes the schedule and the last outcome.
type Reporting struct {
	Availability    string     `json:"availability"`
	Status          string     `json:"status"`
	Destination     string     `json:"destination"`
	IntervalHours   int        `json:"intervalHours"`
	LastSuccessAt   *time.Time `json:"lastSuccessAt,omitempty"`
	LastAttemptAt   *time.Time `json:"lastAttemptAt,omitempty"`
	NextReportAt    *time.Time `json:"nextReportAt,omitempty"`
	ManualAvailable *time.Time `json:"manualAvailableAt,omitempty"`
}

// Deletion describes a deletion request.
type Deletion struct {
	Status      string     `json:"status"`
	RequestedAt *time.Time `json:"requestedAt,omitempty"`
	CompletedAt *time.Time `json:"completedAt,omitempty"`
}

// Category is display metadata from the registry.
type Category struct {
	ID          string `json:"id"`
	Required    bool   `json:"required"`
	Requires    string `json:"requires,omitempty"`
	Description string `json:"description"`
	Metrics     int    `json:"metrics"`
}

// MetricCount summarizes the registry for the settings page.
type MetricCount struct {
	Total int `json:"total"`
}

// DocumentationURL is the public privacy documentation.
const DocumentationURL = "https://github.com/gbyo/tilecast/blob/main/docs/mosaic.md"

// Status returns the current state.
func (s *Service) Status(ctx context.Context) (Status, error) {
	current, err := loadState(ctx, s.db, false)
	if err != nil {
		return Status{}, err
	}
	return s.statusFrom(current), nil
}

func (s *Service) statusFrom(current state) Status {
	status := Status{
		Consent:              current.Consent,
		Categories:           current.Categories,
		Recommended:          Recommended,
		PolicyVersion:        current.PolicyVersion,
		CurrentPolicyVersion: s.registry.Policy,
		ReviewRequired:       current.Consent == "enabled" && current.PolicyVersion < s.registry.Policy,
		Revision:             current.Revision,
		DecidedAt:            current.DecidedAt,
		PromptPending:        current.Consent == "pending" && current.PromptedAt == nil && s.availability != AvailabilityDisabled,
		Documentation:        DocumentationURL,
		IdentityAssigned:     current.Identity.valid(),
		Metrics:              MetricCount{Total: len(s.registry.Metrics)},
		Reporting: Reporting{
			Availability:  s.availability,
			Status:        current.LastStatus,
			Destination:   s.client.endpoint,
			IntervalHours: current.IntervalHours,
			LastSuccessAt: current.LastSuccessAt,
			LastAttemptAt: current.LastAttemptAt,
		},
		Deletion: Deletion{Status: "none", RequestedAt: current.DeletionRequestedAt, CompletedAt: current.DeletionCompletedAt},
	}
	if current.Consent == "enabled" && s.availability == AvailabilityAvailable {
		status.Reporting.NextReportAt = current.NextReportAt
		if current.LastManualAt != nil {
			available := current.LastManualAt.Add(manualCooldown)
			if available.After(s.now()) {
				status.Reporting.ManualAvailable = &available
			}
		}
	}
	if current.DeletionIdentity.valid() {
		status.Deletion.Status = "pending"
	} else if current.DeletionCompletedAt != nil {
		status.Deletion.Status = "completed"
	}
	for _, category := range s.registry.Categories {
		count := 0
		for _, metric := range s.registry.Metrics {
			if metric.Category == category.ID {
				count++
			}
		}
		status.CategoryInfo = append(status.CategoryInfo, Category{ID: category.ID, Required: category.Required, Requires: category.Requires, Description: category.Description, Metrics: count})
	}
	return status
}

// Decision is what an administrator chose.
type Decision string

const (
	// DecisionShare saves the selected categories (the dialog's Continue).
	DecisionShare Decision = "share"
	// DecisionDecline saves every category as disabled (Don't share).
	DecisionDecline Decision = "decline"
)

// SetPreferences stores a decision. revision must match the stored revision.
// Only an explicit acknowledgement of the current policy may advance consent
// or start sharing. Ordinary category changes keep the previously accepted
// policy. The rules are enforced here, not only in Studio.
func (s *Service) SetPreferences(ctx context.Context, actor *uuid.UUID, revision int64, decision Decision, choice Categories, reviewedPolicyVersion *int) (Status, error) {
	if s.availability == AvailabilityDisabled {
		return Status{}, ErrDisabledByPolicy
	}
	switch decision {
	case DecisionDecline:
		choice = Categories{}
	case DecisionShare:
		if err := choice.Validate(); err != nil {
			return Status{}, err
		}
	default:
		return Status{}, ErrInvalidPreferences
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Status{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	current, err := loadState(ctx, tx, true)
	if err != nil {
		return Status{}, err
	}
	if current.Revision != revision {
		return s.statusFrom(current), ErrConflict
	}
	// Disabling reporting must never require a policy review. Conversely, do
	// not treat a normal preference save (or a stale consent dialog) as
	// acceptance of an expanded reporting policy.
	acceptedPolicy := current.PolicyVersion
	if !choice.Installation {
		acceptedPolicy = 0
	} else if reviewedPolicyVersion != nil {
		if *reviewedPolicyVersion != s.registry.Policy {
			return s.statusFrom(current), ErrPolicyReviewRequired
		}
		acceptedPolicy = *reviewedPolicyVersion
	} else if current.Consent != "enabled" || acceptedPolicy < 1 {
		return s.statusFrom(current), ErrPolicyReviewRequired
	}
	now := s.now().UTC()
	enabledAt := func(was bool, at *time.Time, is bool) *time.Time {
		switch {
		case !is:
			return nil
		case was && at != nil:
			return at
		default:
			return &now
		}
	}
	next := current
	next.PolicyVersion = acceptedPolicy
	next.Categories = choice
	next.InstallationEnabledAt = enabledAt(current.Categories.Installation, current.InstallationEnabledAt, choice.Installation)
	next.ReliabilityEnabledAt = enabledAt(current.Categories.Reliability, current.ReliabilityEnabledAt, choice.Reliability)
	next.FeaturesEnabledAt = enabledAt(current.Categories.Features, current.FeaturesEnabledAt, choice.Features)
	// New reliability metrics may not include observations from before the
	// administrator accepted the expanded policy.
	if choice.Reliability && current.PolicyVersion < next.PolicyVersion {
		next.ReliabilityEnabledAt = &now
	}
	next.Consent = "declined"
	next.NextReportAt = nil
	next.LastStatus = StatusIdle
	if choice.Installation {
		next.Consent = "enabled"
		if !next.Identity.valid() {
			identity, err := newIdentity()
			if err != nil {
				return Status{}, err
			}
			next.Identity = identity
			next.LastWindowEnd = nil
		}
		scheduled := nextReport(now, current.OffsetMinutes, current.IntervalHours, current.LastSuccessAt, s.jitter)
		next.NextReportAt = &scheduled
		next.LastStatus = StatusScheduled
	}
	var identityID any
	var identitySeed any
	if next.Identity.valid() {
		identityID, identitySeed = next.Identity.InstallationID, next.Identity.Seed
	}
	// Any change invalidates the pending report: it may hold a category that
	// is now off. The next report is rebuilt from the new choice.
	_, err = tx.Exec(ctx, `UPDATE mosaic_state SET consent=$1, installation_enabled=$2, reliability_enabled=$3, features_enabled=$4,
		installation_enabled_at=$5, reliability_enabled_at=$6, features_enabled_at=$7, policy_version=$8, revision=revision+1,
		decided_at=$9, prompted_at=COALESCE(prompted_at,$9), installation_id=$10, signing_key=$11, next_report_at=$12,
		last_window_end=$13, last_status=$14, failure_count=0, pending_report_id=NULL, pending_window_start=NULL, pending_window_end=NULL,
		updated_at=$9 WHERE singleton`,
		next.Consent, choice.Installation, choice.Reliability, choice.Features,
		next.InstallationEnabledAt, next.ReliabilityEnabledAt, next.FeaturesEnabledAt, next.PolicyVersion,
		now, identityID, identitySeed, next.NextReportAt, next.LastWindowEnd, next.LastStatus)
	if err != nil {
		return Status{}, err
	}
	if err := audit.RecordTx(ctx, tx, audit.Event{
		Action: "mosaic.preferences_updated", ResourceType: "mosaic", ResourceID: "installation",
		Summary: "Mosaic reporting preferences were updated.", Actor: actor,
		Metadata: map[string]any{"consent": next.Consent, "installation": choice.Installation, "reliability": choice.Reliability, "features": choice.Features, "policyVersion": next.PolicyVersion},
	}); err != nil {
		return Status{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Status{}, err
	}
	// A report already on the wire may carry a category that was just
	// turned off. Cancel it.
	s.cancelInflight()
	return s.Status(ctx)
}

// ClaimPrompt marks the one-time consent prompt as shown. Only the first
// caller gets true, so concurrent administrators do not all see the dialog.
func (s *Service) ClaimPrompt(ctx context.Context) (bool, error) {
	if s.availability == AvailabilityDisabled {
		return false, nil
	}
	tag, err := s.db.Exec(ctx, `UPDATE mosaic_state SET prompted_at=now(), updated_at=now() WHERE singleton AND prompted_at IS NULL AND consent='pending'`)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (s *Service) cancelInflight() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inflight != nil {
		s.inflight()
		s.inflight = nil
	}
}

// Preview builds the report the next transmission would send, through the
// same builder and validator. When categories is nil it uses the stored
// choice, or the recommended selection while consent is pending. A Server
// without an identity yet previews with a throwaway identifier.
func (s *Service) Preview(ctx context.Context, categories *Categories) (json.RawMessage, error) {
	current, err := loadState(ctx, s.db, false)
	if err != nil {
		return nil, err
	}
	choice := current.Categories
	if current.Consent == "pending" {
		choice = Recommended
	}
	if categories != nil {
		if err := categories.Validate(); err != nil {
			return nil, err
		}
		choice = *categories
	}
	if !choice.Installation {
		return json.RawMessage(`null`), nil
	}
	identity := current.Identity
	if !identity.valid() {
		if identity, err = newIdentity(); err != nil {
			return nil, err
		}
	}
	reportID, err := randomID()
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	window, _ := reportWindow(now, current.LastWindowEnd)
	if categories == nil && current.PendingReportID != nil && current.PendingWindowStart != nil && current.PendingWindowEnd != nil &&
		now.Sub(*current.PendingWindowEnd) <= MaxWindow {
		reportID = *current.PendingReportID
		window = Window{Start: current.PendingWindowStart.UTC(), End: current.PendingWindowEnd.UTC()}
	}
	policy := current.PolicyVersion
	if policy < 1 || categories != nil || current.Consent != "enabled" {
		policy = s.registry.Policy
	}
	// A preview shows a full window for categories that are not on yet, so
	// an administrator can see every field before choosing.
	start := func(enabled bool, at *time.Time) time.Time {
		if !enabled || at == nil {
			return window.Start
		}
		return categoryStart(window, at)
	}
	report, err := s.collector.build(ctx, buildInput{
		InstallationID: identity.InstallationID, ReportID: reportID, Policy: policy, Window: window,
		Categories:       choice.list(),
		ReliabilityStart: start(current.Categories.Reliability, current.ReliabilityEnabledAt),
		FeaturesStart:    start(current.Categories.Features, current.FeaturesEnabledAt),
	})
	if err != nil {
		return nil, err
	}
	body, err := report.Encode()
	if err != nil {
		return nil, err
	}
	return body, nil
}

// Start runs the reporter until Stop.
func (s *Service) Start(ctx context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.done = make(chan struct{})
	go func() {
		defer close(s.done)
		if s.availability != AvailabilityAvailable {
			return
		}
		ticker := time.NewTicker(tickInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.Tick(ctx)
			}
		}
	}()
}

// Stop ends the reporter and cancels a request in flight.
func (s *Service) Stop() {
	if s.cancel != nil {
		s.cancel()
	}
	s.cancelInflight()
	if s.done != nil {
		<-s.done
	}
}

// Tick runs one reporter pass. Every failure is contained here: it is
// logged as a category and recorded as status, never returned to a caller.
func (s *Service) Tick(ctx context.Context) {
	if s.availability != AvailabilityAvailable || (s.gate != nil && !s.gate()) {
		return
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			s.logger.Error("Mosaic reporter recovered from a panic")
		}
	}()
	if err := s.processDeletion(ctx, false); err != nil && !errors.Is(err, ErrNothingToDelete) {
		s.logger.Warn("Mosaic deletion request did not complete", "error", errorCategory(err))
	}
	if _, err := s.report(ctx, false); err != nil {
		s.logger.Warn("Mosaic report did not complete", "error", errorCategory(err))
	}
}

// SendNow sends a report immediately, at most once an hour.
func (s *Service) SendNow(ctx context.Context, actor *uuid.UUID) (Status, error) {
	if s.availability == AvailabilityDisabled {
		return Status{}, ErrDisabledByPolicy
	}
	if s.availability != AvailabilityAvailable {
		return Status{}, ErrUnavailable
	}
	tag, err := s.db.Exec(ctx, `UPDATE mosaic_state SET last_manual_at=now() WHERE singleton AND consent='enabled'
		AND (last_manual_at IS NULL OR last_manual_at < now() - make_interval(secs => $1))`, manualCooldown.Seconds())
	if err != nil {
		return Status{}, err
	}
	if tag.RowsAffected() == 0 {
		current, loadErr := loadState(ctx, s.db, false)
		if loadErr != nil {
			return Status{}, loadErr
		}
		if current.Consent != "enabled" {
			return s.statusFrom(current), ErrNotEnabled
		}
		return s.statusFrom(current), ErrManualRateLimited
	}
	_ = audit.Record(ctx, s.db, audit.Event{Action: "mosaic.report_requested", ResourceType: "mosaic", ResourceID: "installation", Summary: "A Mosaic report was requested manually.", Actor: actor})
	if _, err := s.report(ctx, true); err != nil {
		s.logger.Warn("manual Mosaic report did not complete", "error", errorCategory(err))
	}
	return s.Status(ctx)
}

// report claims the lease and sends one report when one is due. The lease
// makes a single replica send when several Servers share the database.
func (s *Service) report(ctx context.Context, manual bool) (bool, error) {
	var revision int64
	err := s.db.QueryRow(ctx, `UPDATE mosaic_state SET lease_owner=$1, lease_expires_at=now()+make_interval(secs => $2)
		WHERE singleton AND consent='enabled' AND installation_enabled
			AND ($3 OR next_report_at <= now())
			AND (lease_expires_at IS NULL OR lease_expires_at < now())
		RETURNING revision`, s.owner, leaseDuration.Seconds(), manual).Scan(&revision)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer func() {
		_, _ = s.db.Exec(context.WithoutCancel(ctx), `UPDATE mosaic_state SET lease_owner=NULL, lease_expires_at=NULL WHERE singleton AND lease_owner=$1`, s.owner)
	}()
	current, err := loadState(ctx, s.db, false)
	if err != nil {
		return false, err
	}
	now := s.now().UTC()
	if !current.Identity.valid() {
		// The identity was deleted on request while reporting stays on. A
		// fresh identity starts with no history at the collector.
		identity, err := newIdentity()
		if err != nil {
			return false, err
		}
		tag, err := s.db.Exec(ctx, `UPDATE mosaic_state SET installation_id=$1, signing_key=$2, last_window_end=NULL, revision=revision+1
			WHERE singleton AND revision=$3 AND installation_id IS NULL`, identity.InstallationID, identity.Seed, current.Revision)
		if err != nil || tag.RowsAffected() == 0 {
			return false, err
		}
		current.Identity = identity
		current.Revision++
		current.LastWindowEnd = nil
	}

	var window Window
	var reportID string
	if current.PendingReportID != nil && current.PendingWindowStart != nil && current.PendingWindowEnd != nil &&
		now.Sub(*current.PendingWindowEnd) <= MaxWindow {
		window = Window{Start: current.PendingWindowStart.UTC(), End: current.PendingWindowEnd.UTC()}
		reportID = *current.PendingReportID
	} else {
		var due bool
		window, due = reportWindow(now, current.LastWindowEnd)
		if !due && !manual {
			s.schedule(ctx, current, now, StatusSent)
			return false, nil
		}
		if reportID, err = randomID(); err != nil {
			return false, err
		}
		tag, err := s.db.Exec(ctx, `UPDATE mosaic_state SET pending_report_id=$1, pending_window_start=$2, pending_window_end=$3
			WHERE singleton AND revision=$4 AND lease_owner=$5`, reportID, window.Start, window.End, current.Revision, s.owner)
		if err != nil {
			return false, err
		}
		if tag.RowsAffected() == 0 {
			return false, nil
		}
	}

	report, err := s.collector.build(ctx, buildInput{
		InstallationID: current.Identity.InstallationID, ReportID: reportID, Policy: current.PolicyVersion, Window: window,
		Categories:       current.Categories.list(),
		ReliabilityStart: categoryStart(window, current.ReliabilityEnabledAt),
		FeaturesStart:    categoryStart(window, current.FeaturesEnabledAt),
	})
	var body []byte
	if err == nil {
		body, err = report.Encode()
	}
	if err != nil {
		// A report that fails the registry is a Tilecast bug. Do not send it
		// and do not retry it in a loop: wait for the next scheduled day.
		s.logger.Error("Mosaic report failed validation and was not sent", "error", errorCategory(err))
		s.finish(ctx, current, now, StatusReportInvalid, true, nil)
		return false, err
	}

	sendCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.mu.Lock()
	s.inflight = cancel
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.inflight = nil
		s.mu.Unlock()
	}()
	// Consent is checked again immediately before the request: a change
	// since the report was built cancels it.
	var latest int64
	if err := s.db.QueryRow(sendCtx, `SELECT revision FROM mosaic_state WHERE singleton AND consent='enabled'`).Scan(&latest); err != nil || latest != current.Revision {
		return false, nil
	}
	reply, err := s.client.post(sendCtx, reportsPath, current.Identity, body)
	if err != nil {
		if sendCtx.Err() != nil && ctx.Err() == nil {
			s.recordStatus(ctx, StatusCancelled)
			return false, nil
		}
		s.retryLater(ctx, current, now, StatusUnavailable, 0)
		return false, err
	}
	return s.applyReply(ctx, current, now, window, reply, manual)
}

func (s *Service) applyReply(ctx context.Context, current state, now time.Time, window Window, reply response, manual bool) (bool, error) {
	switch {
	case reply.Status >= 200 && reply.Status < 300:
		interval := current.IntervalHours
		if reply.IntervalHours != 0 {
			interval = clampInterval(reply.IntervalHours)
		}
		lastSuccess := now
		next := nextReport(now, current.OffsetMinutes, interval, &lastSuccess, s.jitter)
		if manual && current.NextReportAt != nil && current.NextReportAt.After(now) {
			// A manual report does not move the daily schedule.
			next = *current.NextReportAt
		}
		_, err := s.db.Exec(ctx, `UPDATE mosaic_state SET last_success_at=$1, last_attempt_at=$1,
			last_window_end=GREATEST(COALESCE(last_window_end,$2), $2), interval_hours=$3, next_report_at=$4,
			last_status=$5, failure_count=0, pending_report_id=NULL, pending_window_start=NULL, pending_window_end=NULL, updated_at=$1
			WHERE singleton AND lease_owner=$6`, now, window.End, interval, next, StatusSent, s.owner)
		return err == nil, err
	case reply.Status == http.StatusTooManyRequests:
		s.retryLater(ctx, current, now, StatusRateLimited, reply.RetryAfter)
	case reply.Status == http.StatusServiceUnavailable && reply.Code == "ingestion_paused":
		s.retryLater(ctx, current, now, StatusPaused, reply.RetryAfter)
	case reply.Status == http.StatusConflict && reply.Code == "identity_conflict":
		// Another key holds this identifier at the collector. Start over with
		// a new identity rather than retrying with one that cannot succeed.
		identity, err := newIdentity()
		if err != nil {
			return false, err
		}
		_, err = s.db.Exec(ctx, `UPDATE mosaic_state SET installation_id=$1, signing_key=$2, last_window_end=NULL, last_attempt_at=$3,
			last_status=$4, pending_report_id=NULL, pending_window_start=NULL, pending_window_end=NULL, next_report_at=$5,
			revision=revision+1, updated_at=$3 WHERE singleton AND lease_owner=$6`,
			identity.InstallationID, identity.Seed, now, StatusIdentityReset, now.Add(backoff(0, s.random)), s.owner)
		return false, err
	case reply.Status == http.StatusUnauthorized && reply.Code == "clock_skew":
		s.retryLater(ctx, current, now, StatusClockSkew, 0)
	case reply.Status >= 400 && reply.Status < 500:
		// The collector refused this report. Retrying the same payload
		// cannot succeed; try again with a new report on the next day.
		s.finish(ctx, current, now, StatusRejected, true, nil)
	default:
		s.retryLater(ctx, current, now, StatusUnavailable, reply.RetryAfter)
	}
	return false, nil
}

// retryLater keeps the pending report and backs off. A Retry-After from the
// collector is honored inside fixed bounds.
func (s *Service) retryLater(ctx context.Context, current state, now time.Time, status string, retryAfter time.Duration) {
	failures := current.FailureCount + 1
	if failures > 1000 {
		failures = 1000
	}
	delay := backoff(current.FailureCount, s.random)
	if retryAfter > 0 {
		// Spread the retries a collector asks for, so a quota reset does
		// not bring every Server back in the same second.
		delay = clampRetryAfter(retryAfter) + s.random(clampRetryAfter(retryAfter)/4+time.Minute)
	}
	next := now.Add(delay)
	_, _ = s.db.Exec(ctx, `UPDATE mosaic_state SET last_attempt_at=$1, last_status=$2, failure_count=$3, next_report_at=$4, updated_at=$1
		WHERE singleton AND lease_owner=$5`, now, status, failures, next, s.owner)
}

// finish records an outcome that ends this report without success and
// schedules the next normal report.
func (s *Service) finish(ctx context.Context, current state, now time.Time, status string, dropPending bool, _ *time.Time) {
	next := nextReport(now, current.OffsetMinutes, current.IntervalHours, current.LastSuccessAt, s.jitter)
	if next.Sub(now) < time.Hour {
		next = next.Add(24 * time.Hour)
	}
	query := `UPDATE mosaic_state SET last_attempt_at=$1, last_status=$2, next_report_at=$3, updated_at=$1`
	if dropPending {
		query += `, pending_report_id=NULL, pending_window_start=NULL, pending_window_end=NULL`
	}
	_, _ = s.db.Exec(ctx, query+` WHERE singleton AND lease_owner=$4`, now, status, next, s.owner)
}

func (s *Service) schedule(ctx context.Context, current state, now time.Time, status string) {
	next := nextReport(now, current.OffsetMinutes, current.IntervalHours, current.LastSuccessAt, s.jitter)
	_, _ = s.db.Exec(ctx, `UPDATE mosaic_state SET next_report_at=$1, last_status=$2 WHERE singleton AND lease_owner=$3`, next, status, s.owner)
}

func (s *Service) recordStatus(ctx context.Context, status string) {
	_, _ = s.db.Exec(context.WithoutCancel(ctx), `UPDATE mosaic_state SET last_status=$1, updated_at=now() WHERE singleton AND lease_owner=$2`, status, s.owner)
}

// RequestDeletion asks the collector to delete what it retains for this
// installation. The current identity is retired at once, so later reports,
// if reporting stays on, start under a new identity with no link to the old
// one. If the collector cannot be reached the request is kept and retried.
func (s *Service) RequestDeletion(ctx context.Context, actor *uuid.UUID) (Status, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Status{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	current, err := loadState(ctx, tx, true)
	if err != nil {
		return Status{}, err
	}
	if current.DeletionIdentity.valid() {
		return s.statusFrom(current), ErrDeletionPending
	}
	if !current.Identity.valid() || current.LastSuccessAt == nil && current.LastAttemptAt == nil {
		return s.statusFrom(current), ErrNothingToDelete
	}
	now := s.now().UTC()
	_, err = tx.Exec(ctx, `UPDATE mosaic_state SET deletion_installation_id=installation_id, deletion_signing_key=signing_key,
		deletion_requested_at=$1, deletion_next_attempt_at=$1, deletion_attempts=0, deletion_completed_at=NULL,
		installation_id=NULL, signing_key=NULL, last_window_end=NULL, pending_report_id=NULL, pending_window_start=NULL,
		pending_window_end=NULL, revision=revision+1, updated_at=$1 WHERE singleton`, now)
	if err != nil {
		return Status{}, err
	}
	if err := audit.RecordTx(ctx, tx, audit.Event{Action: "mosaic.deletion_requested", ResourceType: "mosaic", ResourceID: "installation",
		Summary: "Deletion of submitted Mosaic data was requested.", Actor: actor}); err != nil {
		return Status{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Status{}, err
	}
	s.cancelInflight()
	if s.availability == AvailabilityAvailable {
		attemptCtx, cancel := context.WithTimeout(ctx, deletionRequestLimit)
		defer cancel()
		if err := s.processDeletion(attemptCtx, true); err != nil && !errors.Is(err, ErrNothingToDelete) {
			s.logger.Warn("Mosaic deletion request will be retried", "error", errorCategory(err))
		}
	}
	return s.Status(ctx)
}

func (s *Service) processDeletion(ctx context.Context, immediate bool) error {
	current, err := loadState(ctx, s.db, false)
	if err != nil {
		return err
	}
	if !current.DeletionIdentity.valid() {
		return ErrNothingToDelete
	}
	now := s.now().UTC()
	if !immediate && current.DeletionNextAttemptAt != nil && current.DeletionNextAttemptAt.After(now) {
		return nil
	}
	body, err := json.Marshal(map[string]string{"installationId": current.DeletionIdentity.InstallationID})
	if err != nil {
		return err
	}
	reply, err := s.client.post(ctx, deletePath, current.DeletionIdentity, body)
	if err == nil && (reply.Status >= 200 && reply.Status < 300 || reply.Status == http.StatusNotFound) {
		_, err = s.db.Exec(ctx, `UPDATE mosaic_state SET deletion_installation_id=NULL, deletion_signing_key=NULL,
			deletion_next_attempt_at=NULL, deletion_completed_at=$1, updated_at=$1
			WHERE singleton AND deletion_installation_id=$2`, now, current.DeletionIdentity.InstallationID)
		return err
	}
	delay := backoff(current.DeletionAttempts, s.random)
	if err == nil && reply.RetryAfter > 0 {
		delay = clampRetryAfter(reply.RetryAfter)
	}
	_, _ = s.db.Exec(ctx, `UPDATE mosaic_state SET deletion_attempts=LEAST(deletion_attempts+1,1000), deletion_next_attempt_at=$1
		WHERE singleton AND deletion_installation_id=$2`, now.Add(delay), current.DeletionIdentity.InstallationID)
	if err != nil {
		return err
	}
	return errors.New(reply.String())
}

// errorCategory keeps logs free of collector response bodies, URLs and
// payload values.
func errorCategory(err error) string {
	var validation *ValidationError
	switch {
	case err == nil:
		return ""
	case errors.As(err, &validation):
		return "validation: " + validation.Error()
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	}
	return "request_failed"
}
