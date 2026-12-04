package takeovers

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/coreevents"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers/precedence"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

var ErrNoEligibleScreens = errors.New("no eligible screens matched the targets")

// ErrInactive is the host's spelling of plugin.ErrTakeoverInactive, kept so
// existing core callers do not change. Plugin code uses the SDK sentinel.
var ErrInactive = plugin.ErrTakeoverInactive

type Notifier interface {
	Notify(uuid.UUID, map[string]any) bool
}

// Service is the sole writer of Takeover lifecycle and screen state. Callers
// own their transaction and invoke the returned callback only after commit.
type Service struct {
	db              *pgxpool.Pool
	playlists       *playlists.Service
	notifier        Notifier
	maximumDuration time.Duration
	// now is the clock of expiry and cancellation. Tests replace it.
	now func() time.Time
	// events receives the Takeover lifecycle events in the caller's
	// transaction. Nil drops them.
	events coreevents.Sink
}

// SetEvents wires the core event sink.
func (s *Service) SetEvents(events coreevents.Sink) { s.events = events }

// NewService returns the Takeover service and makes it the expiry owner of
// the manifest builder, so a manifest build never expires a Takeover
// through a second lifecycle path.
func NewService(db *pgxpool.Pool, playlists *playlists.Service, notifier Notifier, maximumDuration time.Duration) *Service {
	s := &Service{db: db, playlists: playlists, notifier: notifier, maximumDuration: maximumDuration, now: time.Now}
	if playlists != nil {
		playlists.SetTakeoverExpirer(s)
	}
	return s
}

// SetClock replaces the clock of expiry and cancellation.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

func (s *Service) MaximumDuration() time.Duration { return s.maximumDuration }

// TargetScreens returns the screens a takeover currently addresses,
// through its screen states. Scoped callers authorize these before
// acting on the takeover.
func (s *Service) TargetScreens(ctx context.Context, id uuid.UUID) ([]uuid.UUID, error) {
	rows, err := s.db.Query(ctx, `SELECT screen_id FROM takeover_screen_states WHERE takeover_id=$1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	screens := []uuid.UUID{}
	for rows.Next() {
		var screen uuid.UUID
		if err := rows.Scan(&screen); err != nil {
			return nil, err
		}
		screens = append(screens, screen)
	}
	return screens, rows.Err()
}

func (s *Service) ValidatePlaylist(ctx context.Context, playlistID uuid.UUID, targets plugin.ScreenTargets, userSelectable bool) error {
	if playlistID == uuid.Nil {
		return fmt.Errorf("playlist is missing")
	}
	var exists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM playlists WHERE id=$1 AND organization_id=(SELECT id FROM organization_settings WHERE singleton) AND deleted_at IS NULL AND ($2=FALSE OR system_managed=FALSE))`, playlistID, userSelectable).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return fmt.Errorf("playlist is unavailable")
	}
	if err := s.playlists.ValidatePresentationNow(ctx, "playlist", playlistID, time.Now().UTC()); err != nil {
		return err
	}
	return s.playlists.ValidatePresentationTargets(ctx, &playlistID, nil, targets.ScreenIDs, targets.GroupIDs)
}

func (s *Service) ActivateInTx(ctx context.Context, tx pgx.Tx, request plugin.TakeoverRequest) (plugin.TakeoverResult, plugin.AfterCommit, error) {
	if request.PlaylistID == uuid.Nil || !request.ExpiresAt.After(request.ActivatedAt) || request.ExpiresAt.Sub(request.ActivatedAt) > s.maximumDuration {
		return plugin.TakeoverResult{}, nil, fmt.Errorf("invalid takeover presentation or duration")
	}
	// Callers name the class explicitly. The plugin host fills in the plugin
	// default before it reaches here, so an empty class is a defect.
	if !request.Class.Valid() {
		return plugin.TakeoverResult{}, nil, fmt.Errorf("%w: unknown takeover class %q", plugin.ErrInvalid, request.Class)
	}
	var org uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT organization_id FROM playlists WHERE id=$1 AND organization_id=(SELECT id FROM organization_settings WHERE singleton) AND deleted_at IS NULL`, request.PlaylistID).Scan(&org); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	if err := s.playlists.ValidatePresentationNowInTx(ctx, tx, "playlist", request.PlaylistID, request.ActivatedAt); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	rows, err := tx.Query(ctx, `SELECT DISTINCT sc.id FROM screens sc WHERE sc.organization_id=$1 AND sc.deleted_at IS NULL AND sc.archived_at IS NULL AND (sc.id=ANY($2) OR EXISTS(SELECT 1 FROM screen_group_memberships m JOIN screen_groups g ON g.id=m.screen_group_id WHERE m.screen_id=sc.id AND m.screen_group_id=ANY($3) AND g.deleted_at IS NULL)) ORDER BY sc.id`, org, request.Targets.ScreenIDs, request.Targets.GroupIDs)
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	screens := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return plugin.TakeoverResult{}, nil, err
		}
		screens = append(screens, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	if len(screens) == 0 {
		return plugin.TakeoverResult{}, nil, ErrNoEligibleScreens
	}
	// Serialize activations, so the screens this activation reports as
	// suspended are computed against every committed Takeover. The lock is
	// held to commit.
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('tilecast.takeover.activate',0))`); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	// The active Takeovers on these screens, and where each one shows now,
	// so the activation can report the ones it suspends. FOR SHARE holds
	// them active to commit: cancellation and expiry update the row first,
	// so neither can end one between the counts before and after, and an
	// ended Takeover is never reported as suspended. One that ended while
	// this waited fails the status check and is left out.
	rows, err = tx.Query(ctx, `SELECT t.id FROM takeovers t
		WHERE t.status='active' AND EXISTS(SELECT 1 FROM takeover_screen_states st
			WHERE st.takeover_id=t.id AND st.screen_id=ANY($1) AND st.state NOT IN ('restored','cancelled','expired'))
		ORDER BY t.id FOR SHARE OF t`, screens)
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	overlapping, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	before, err := coreevents.EffectiveCounts(ctx, tx, overlapping, request.ActivatedAt)
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	id := uuid.New()
	actor := nullableUser(request.ActivatedBy)
	_, err = tx.Exec(ctx, `INSERT INTO takeovers(id,organization_id,name,description,playlist_id,status,activated_by,activated_at,expires_at,class) VALUES($1,$2,$3,$4,$5,'active',$6,$7,$8,$9)`, id, org, request.Name, request.Description, request.PlaylistID, actor, request.ActivatedAt, request.ExpiresAt, string(request.Class))
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	for _, screen := range unique(request.Targets.ScreenIDs) {
		if _, err = tx.Exec(ctx, `INSERT INTO takeover_targets(takeover_id,target_type,screen_id) SELECT $1,'screen',$2 WHERE EXISTS(SELECT 1 FROM screens WHERE id=$2 AND organization_id=$3 AND deleted_at IS NULL)`, id, screen, org); err != nil {
			return plugin.TakeoverResult{}, nil, err
		}
	}
	for _, group := range unique(request.Targets.GroupIDs) {
		if _, err = tx.Exec(ctx, `INSERT INTO takeover_targets(takeover_id,target_type,screen_group_id) SELECT $1,'group',$2 WHERE EXISTS(SELECT 1 FROM screen_groups WHERE id=$2 AND organization_id=$3 AND deleted_at IS NULL)`, id, group, org); err != nil {
			return plugin.TakeoverResult{}, nil, err
		}
	}
	// An activation never cancels another Takeover. Each target screen shows
	// whichever active Takeover the precedence rule selects; a weaker one
	// waits there until the stronger one ends.
	versions := map[uuid.UUID]int64{}
	for _, screen := range screens {
		var version int64
		if err = tx.QueryRow(ctx, `INSERT INTO screen_manifest_state(screen_id,manifest_version,change_reason,changed_at) VALUES($1,1,'takeover.activated',$2) ON CONFLICT(screen_id) DO UPDATE SET previous_manifest_version=screen_manifest_state.manifest_version,manifest_version=screen_manifest_state.manifest_version+1,changed_at=$2,change_reason='takeover.activated' RETURNING manifest_version`, screen, request.ActivatedAt).Scan(&version); err != nil {
			return plugin.TakeoverResult{}, nil, err
		}
		versions[screen] = version
		if _, err = tx.Exec(ctx, `INSERT INTO takeover_screen_states(takeover_id,screen_id,manifest_version,state) VALUES($1,$2,$3,'pending')`, id, screen, version); err != nil {
			return plugin.TakeoverResult{}, nil, err
		}
	}
	suspended, err := suspendedScreens(ctx, tx, id, screens, request.ActivatedAt)
	if err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	if err := s.emitActivation(ctx, tx, id, overlapping, before, request.ActivatedAt); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	action := request.AuditAction
	if action == "" {
		action = "takeover.activated"
	}
	if !strings.HasPrefix(action, "takeover.") {
		return plugin.TakeoverResult{}, nil, fmt.Errorf("invalid takeover audit action")
	}
	metadata := make(map[string]any, len(request.AuditMetadata)+2)
	for key, value := range request.AuditMetadata {
		metadata[key] = value
	}
	metadata["class"] = string(request.Class)
	metadata["suspendedScreenCount"] = len(suspended)
	if _, err = tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,'takeover',$4,$5)`, uuid.New(), actor, action, id.String(), metadata); err != nil {
		return plugin.TakeoverResult{}, nil, err
	}
	return plugin.TakeoverResult{ID: id, AffectedCount: len(screens), ScreenIDs: screens, SuspendedScreenIDs: suspended}, s.afterCommit(id, versions), nil
}

// emitActivation emits takeover.started@1 for the new Takeover and
// takeover.suspended@1 for each other Takeover that showed on at least one
// screen before the activation and on none after it. A new Takeover that a
// stronger one hides is started, not suspended: its effective screen count
// says where it shows.
func (s *Service) emitActivation(ctx context.Context, tx pgx.Tx, id uuid.UUID, overlapping []uuid.UUID, before map[uuid.UUID]int, at time.Time) error {
	if s.events == nil {
		return nil
	}
	if err := coreevents.EmitTakeover(ctx, tx, s.events, plugin.CoreTakeoverStarted, id, "", nil, at); err != nil {
		return err
	}
	after, err := coreevents.EffectiveCounts(ctx, tx, overlapping, at)
	if err != nil {
		return err
	}
	for _, other := range overlapping {
		if before[other] > 0 && after[other] == 0 {
			if err := coreevents.EmitTakeover(ctx, tx, s.events, plugin.CoreTakeoverSuspended, other, "", &id, at); err != nil {
				return err
			}
		}
	}
	return nil
}

// suspendedScreens answers the screens where Takeover id is not the one the
// precedence rule shows at the given time: a stronger, or a newer equal,
// Takeover is active there.
func suspendedScreens(ctx context.Context, tx pgx.Tx, id uuid.UUID, screens []uuid.UUID, at time.Time) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT s.id FROM unnest($1::uuid[]) AS s(id)
		WHERE `+precedence.EffectiveIDSQL("s.id", "$3")+` IS DISTINCT FROM $2 ORDER BY s.id`, screens, id, at)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

func (s *Service) CancelInTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, actorID uuid.UUID, reason string) (plugin.AfterCommit, error) {
	tag, err := tx.Exec(ctx, `UPDATE takeovers SET status='cancelled',cancelled_by=$2,cancelled_at=now(),cancellation_reason=$3,updated_at=now() WHERE id=$1 AND status='active'`, id, nullableUser(actorID), reason)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrInactive
	}
	rows, err := tx.Query(ctx, `UPDATE takeover_screen_states SET state='cancelled',restored_at=now(),last_updated_at=now() WHERE takeover_id=$1 AND state NOT IN ('restored','cancelled','expired') RETURNING screen_id`, id)
	if err != nil {
		return nil, err
	}
	screens := []uuid.UUID{}
	for rows.Next() {
		var screen uuid.UUID
		if err = rows.Scan(&screen); err != nil {
			rows.Close()
			return nil, err
		}
		screens = append(screens, screen)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	versions, err := s.bumpTakeoverScreens(ctx, tx, screens, "takeover.cancelled", uuid.Nil)
	if err != nil {
		return nil, err
	}
	if err := coreevents.EmitTakeover(ctx, tx, s.events, plugin.CoreTakeoverEnded, id, coreevents.TakeoverCancelled, nil, s.now().UTC()); err != nil {
		return nil, err
	}
	if actorID != uuid.Nil {
		if _, err = tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id) VALUES($1,$2,'takeover.cancelled','takeover',$3)`, uuid.New(), actorID, id.String()); err != nil {
			return nil, err
		}
	}
	return s.afterCommit(id, versions), nil
}

func (s *Service) RefreshInTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, reason string) (plugin.AfterCommit, error) {
	rows, err := tx.Query(ctx, `SELECT screen_id FROM takeover_screen_states WHERE takeover_id=$1 AND state NOT IN ('restored','cancelled','expired') ORDER BY screen_id`, id)
	if err != nil {
		return nil, err
	}
	screens := []uuid.UUID{}
	for rows.Next() {
		var screen uuid.UUID
		if err = rows.Scan(&screen); err != nil {
			rows.Close()
			return nil, err
		}
		screens = append(screens, screen)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	versions, err := s.bumpTakeoverScreens(ctx, tx, screens, reason, id)
	if err != nil {
		return nil, err
	}
	return s.afterCommit(id, versions), nil
}

func (s *Service) bumpTakeoverScreens(ctx context.Context, tx pgx.Tx, screens []uuid.UUID, reason string, stateID uuid.UUID) (map[uuid.UUID]int64, error) {
	versions := map[uuid.UUID]int64{}
	for _, screen := range unique(screens) {
		var version int64
		if err := tx.QueryRow(ctx, `UPDATE screen_manifest_state SET previous_manifest_version=manifest_version,manifest_version=manifest_version+1,changed_at=now(),change_reason=$2 WHERE screen_id=$1 RETURNING manifest_version`, screen, reason).Scan(&version); err != nil {
			return nil, err
		}
		versions[screen] = version
		if stateID != uuid.Nil {
			if _, err := tx.Exec(ctx, `UPDATE takeover_screen_states SET manifest_version=$3,last_updated_at=now() WHERE takeover_id=$1 AND screen_id=$2`, stateID, screen, version); err != nil {
				return nil, err
			}
		}
	}
	return versions, nil
}

func (s *Service) afterCommit(id uuid.UUID, versions map[uuid.UUID]int64) plugin.AfterCommit {
	return func() {
		if s.notifier == nil {
			return
		}
		ids := make([]uuid.UUID, 0, len(versions))
		for screen := range versions {
			ids = append(ids, screen)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i].String() < ids[j].String() })
		for _, screen := range ids {
			version := versions[screen]
			s.notifier.Notify(screen, map[string]any{"type": "takeover.changed", "takeoverId": id, "manifestVersion": version})
			s.notifier.Notify(screen, map[string]any{"type": "manifest.changed", "manifestVersion": version})
		}
	}
}

func unique(ids []uuid.UUID) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	out := []uuid.UUID{}
	for _, id := range ids {
		if id != uuid.Nil && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func nullableUser(id uuid.UUID) *uuid.UUID {
	if id == uuid.Nil {
		return nil
	}
	return &id
}

// Sweep expires every active Takeover whose end has passed. The notify
// worker runs it every 30 seconds, so takeover.ended@1 does not wait for a
// Player to ask for its manifest.
func (s *Service) Sweep(ctx context.Context) error {
	_, err := s.ExpireDue(ctx, s.now().UTC())
	return err
}

// ExpireDue expires every active Takeover whose end is at or before now. It
// returns the IDs this call expired.
func (s *Service) ExpireDue(ctx context.Context, now time.Time) ([]uuid.UUID, error) {
	return s.expire(ctx, now, nil)
}

// ExpireDueOnScreen expires the due Takeovers that target screenID. A
// manifest build calls it before it reads the manifest version, so an
// unchanged ETag never hides the end of a Takeover. Each Takeover it finds
// ends as a whole, through the same transition as ExpireDue: the other
// screens of that Takeover end with it.
func (s *Service) ExpireDueOnScreen(ctx context.Context, screenID uuid.UUID, now time.Time) error {
	_, err := s.expire(ctx, now, &screenID)
	return err
}

func (s *Service) expire(ctx context.Context, now time.Time, screen *uuid.UUID) ([]uuid.UUID, error) {
	var expired []uuid.UUID
	var done plugin.AfterCommit
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var err error
		expired, done, err = s.expireDueInTx(ctx, tx, now, screen)
		return err
	})
	if err != nil {
		return nil, err
	}
	if done != nil {
		done()
	}
	return expired, nil
}

// expireDueInTx is the one expiry transition. It locks the due Takeovers in
// ID order, so a concurrent expiry waits and then re-reads the status: each
// Takeover changes from active to expired in exactly one transaction, and
// that transaction alone retires its screen states, bumps the manifests of
// those screens, and emits its takeover.ended@1. A nil screen selects every
// due Takeover.
func (s *Service) expireDueInTx(ctx context.Context, tx pgx.Tx, now time.Time, screen *uuid.UUID) ([]uuid.UUID, plugin.AfterCommit, error) {
	rows, err := tx.Query(ctx, `SELECT t.id, t.expires_at FROM takeovers t
		WHERE t.status='active' AND t.expires_at<=$1
			AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM takeover_screen_states st WHERE st.takeover_id=t.id AND st.screen_id=$2))
		ORDER BY t.id FOR UPDATE OF t`, now, screen)
	if err != nil {
		return nil, nil, err
	}
	type due struct {
		id        uuid.UUID
		expiresAt time.Time
	}
	dueRows, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (due, error) {
		var d due
		return d, row.Scan(&d.id, &d.expiresAt)
	})
	if err != nil || len(dueRows) == 0 {
		return nil, nil, err
	}
	ids := make([]uuid.UUID, len(dueRows))
	for i, d := range dueRows {
		ids[i] = d.id
	}
	if _, err = tx.Exec(ctx, `UPDATE takeovers SET status='expired',updated_at=now() WHERE id=ANY($1)`, ids); err != nil {
		return nil, nil, err
	}
	rows, err = tx.Query(ctx, `UPDATE takeover_screen_states SET state='expired',restored_at=now(),last_updated_at=now()
		WHERE takeover_id=ANY($1) AND state NOT IN ('restored','cancelled','expired') RETURNING takeover_id, screen_id`, ids)
	if err != nil {
		return nil, nil, err
	}
	screensOf := map[uuid.UUID][]uuid.UUID{}
	all := []uuid.UUID{}
	for rows.Next() {
		var takeover, target uuid.UUID
		if err = rows.Scan(&takeover, &target); err != nil {
			rows.Close()
			return nil, nil, err
		}
		screensOf[takeover] = append(screensOf[takeover], target)
		all = append(all, target)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, nil, err
	}
	// Bump each screen once, in ID order, however many of its Takeovers end
	// here.
	all = unique(all)
	sort.Slice(all, func(i, j int) bool { return all[i].String() < all[j].String() })
	versions, err := s.bumpTakeoverScreens(ctx, tx, all, "takeover.expired", uuid.Nil)
	if err != nil {
		return nil, nil, err
	}
	notify := make([]plugin.AfterCommit, 0, len(dueRows))
	for _, d := range dueRows {
		// The event says when the Takeover ended, not when a sweep or a
		// manifest build noticed it, so the payload is the same whichever
		// path wins.
		if err = coreevents.EmitTakeover(ctx, tx, s.events, plugin.CoreTakeoverEnded, d.id, coreevents.TakeoverExpired, nil, d.expiresAt); err != nil {
			return nil, nil, err
		}
		own := map[uuid.UUID]int64{}
		for _, target := range screensOf[d.id] {
			own[target] = versions[target]
		}
		notify = append(notify, s.afterCommit(d.id, own))
	}
	return ids, func() {
		for _, done := range notify {
			done()
		}
	}, nil
}
