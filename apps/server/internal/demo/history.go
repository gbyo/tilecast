package demo

import (
	"context"
	"encoding/binary"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// historyDays is how much state history a seeded screen gets: enough to fill
// the longest uptime window, so every Fleet health range has data on the
// first page load instead of only the minutes since the demo started.
const historyDays = 30

// historyInterval is one recorded state span. A nil End is the open interval
// a silent screen leaves behind.
type historyInterval struct {
	State  string
	Reason string
	Start  time.Time
	End    *time.Time
}

// historyProfile shapes a generated timeline: how long a screen stays healthy
// between faults and how long each kind of fault lasts.
type historyProfile struct {
	healthyMin, healthyMax   time.Duration
	outageMin, outageMax     time.Duration
	impairedMin, impairedMax time.Duration
	safeModeMin, safeModeMax time.Duration
}

// fieldProfile is a fleet with the usual run of trouble: uptime in the high
// nineties with visible dips.
var fieldProfile = historyProfile{
	healthyMin: 18 * time.Hour, healthyMax: 60 * time.Hour,
	outageMin: 10 * time.Minute, outageMax: 90 * time.Minute,
	impairedMin: 5 * time.Minute, impairedMax: 40 * time.Minute,
	safeModeMin: 5 * time.Minute, safeModeMax: 30 * time.Minute,
}

// showcaseProfile is an established, well-run fleet: faults are days apart
// and short, as they are on wired Edge screens.
var showcaseProfile = historyProfile{
	healthyMin: 3 * 24 * time.Hour, healthyMax: 9 * 24 * time.Hour,
	outageMin: 8 * time.Minute, outageMax: 45 * time.Minute,
	impairedMin: 4 * time.Minute, impairedMax: 20 * time.Minute,
	safeModeMin: 4 * time.Minute, safeModeMax: 15 * time.Minute,
}

// stateHistory builds a screen's past state timeline from `from` to `until`.
// Most of it is healthy, broken by occasional outages and short impaired
// spells, so uptime reads in the high nineties with visible dips. The pattern
// is seeded by the screen ID, so a reset reproduces it exactly.
//
// A screen the simulator drives gets closed intervals ending at `until`; the
// live heartbeat opens the next one. A silent screen instead ends on an open
// healthy interval: the uptime query clips an open up-state interval at the
// last heartbeat plus its grace period and counts the rest as down, exactly
// as it treats a real player that stopped reporting.
func stateHistory(screen uuid.UUID, from, until time.Time, silent bool) []historyInterval {
	return generateHistory(fieldProfile, screen, from, until, silent)
}

func generateHistory(profile historyProfile, screen uuid.UUID, from, until time.Time, silent bool) []historyInterval {
	seed := binary.BigEndian.Uint64(screen[:8]) ^ binary.BigEndian.Uint64(screen[8:])
	random := rand.New(rand.NewPCG(seed, seed>>1|1))
	between := func(min, max time.Duration) time.Duration {
		return min + time.Duration(random.Int64N(int64(max-min)))
	}
	intervals := []historyInterval{}
	add := func(state, reason string, start, end time.Time) {
		closed := end
		intervals = append(intervals, historyInterval{State: state, Reason: reason, Start: start, End: &closed})
	}
	cursor := from
	for {
		healthy := between(profile.healthyMin, profile.healthyMax)
		if !cursor.Add(healthy).Before(until) {
			break
		}
		add("healthy", "", cursor, cursor.Add(healthy))
		cursor = cursor.Add(healthy)

		// A fault: usually an outage, sometimes a spell of impaired playback.
		var state, reason string
		var length time.Duration
		switch roll := random.IntN(10); {
		case roll < 6:
			state, length = "offline", between(profile.outageMin, profile.outageMax)
		case roll < 9:
			state, reason, length = "degraded", "playback_error", between(profile.impairedMin, profile.impairedMax)
		default:
			state, length = "safe_mode", between(profile.safeModeMin, profile.safeModeMax)
		}
		if !cursor.Add(length).Before(until) {
			break
		}
		add(state, reason, cursor, cursor.Add(length))
		cursor = cursor.Add(length)
	}
	if silent {
		intervals = append(intervals, historyInterval{State: "healthy", Start: cursor})
	} else {
		add("healthy", "", cursor, until)
	}
	return intervals
}

// recentFault is one fault placed at a fixed distance before the seed.
type recentFault struct {
	State, Reason string
	Ago, Length   time.Duration
}

// showcaseRecentFaults is the last day of the showcase fleet, written so the
// Overview charts show real trouble: a network outage that took most of the
// high school down for an hour overnight, an outage at the middle school,
// playback errors in both cafeterias at lunch, and two outages within the
// last few hours. Every screen has recovered, so the fleet is healthy now.
// Each screen's faults are listed oldest first.
var showcaseRecentFaults = func() map[uuid.UUID][]recentFault {
	hour, minute := time.Hour, time.Minute
	network := recentFault{State: "offline", Ago: 20*hour + 10*minute, Length: 58 * minute}
	return map[uuid.UUID][]recentFault{
		IDs.MainHallway:           {network},
		IDs.FrontOffice:           {network},
		IDs.GymLobby:              {network},
		IDs.CafeteriaEast:         {network, {State: "degraded", Reason: "playback_error", Ago: 3*hour + 50*minute, Length: 34 * minute}},
		IDs.CafeteriaWest:         {network, {State: "degraded", Reason: "playback_error", Ago: 3*hour + 45*minute, Length: 41 * minute}},
		IDs.MiddleSchoolHallway:   {{State: "offline", Ago: 12*hour + 40*minute, Length: 46 * minute}},
		IDs.MiddleSchoolCafeteria: {{State: "offline", Ago: 12*hour + 35*minute, Length: 41 * minute}},
		IDs.StadiumConcourse:      {{State: "offline", Ago: 2*hour + 30*minute, Length: 48 * minute}},
		IDs.Library:               {{State: "offline", Ago: 2*hour + 20*minute, Length: 32 * minute}},
	}
}()

// showcaseHistory is a showcase screen's timeline: generated with the
// showcase profile up to a day before `until`, then the screen's written
// faults for the last day.
func showcaseHistory(screen uuid.UUID, from, until time.Time) []historyInterval {
	dayAgo := until.Add(-24 * time.Hour)
	intervals := generateHistory(showcaseProfile, screen, from, dayAgo, false)
	cursor := dayAgo
	add := func(state, reason string, start, end time.Time) {
		if !end.After(start) {
			return
		}
		closed := end
		if last := &intervals[len(intervals)-1]; last.State == state && last.Reason == reason && last.End.Equal(start) {
			last.End = &closed
			return
		}
		intervals = append(intervals, historyInterval{State: state, Reason: reason, Start: start, End: &closed})
	}
	for _, fault := range showcaseRecentFaults[screen] {
		start := until.Add(-fault.Ago)
		add("healthy", "", cursor, start)
		add(fault.State, fault.Reason, start, start.Add(fault.Length))
		cursor = start.Add(fault.Length)
	}
	add("healthy", "", cursor, until)
	return intervals
}

// replayedFaults are the faults a rendering player's proof-of-play replay
// must honor: closed, unhealthy, and inside the replayed day.
func replayedFaults(intervals []historyInterval, until time.Time) []historyInterval {
	from := until.Add(-historyWindow)
	faults := []historyInterval{}
	for _, interval := range intervals {
		if interval.State != "healthy" && interval.End != nil && interval.End.After(from) && interval.Start.Before(until) {
			faults = append(faults, interval)
		}
	}
	return faults
}

// backfillHistory records a seeded screen's past state timeline. It writes
// only history: nothing after the seed, and never an open interval for a
// screen the simulator will drive.
func backfillHistory(ctx context.Context, db *pgxpool.Pool, spec ScreenSpec, now time.Time) ([]historyInterval, error) {
	if spec.State == StateDisabled {
		// Uptime excludes disabled screens, so their history would never show.
		return nil, nil
	}
	silent := !spec.State.simulated()
	until := now
	if silent {
		until = now.Add(-spec.State.lastContactAge())
	}
	from := now.Add(-historyDays * 24 * time.Hour)
	intervals := stateHistory(spec.ID, from, until, silent)
	if spec.Showcase && !silent {
		// The presentation scenario is an established fleet that is healthy
		// now and had the occasional short fault, as a real one does.
		intervals = showcaseHistory(spec.ID, from, until)
	}
	ids := make([]uuid.UUID, len(intervals))
	states := make([]string, len(intervals))
	reasons := make([]string, len(intervals))
	starts := make([]time.Time, len(intervals))
	ends := make([]*time.Time, len(intervals))
	for i, interval := range intervals {
		ids[i] = uuid.New()
		states[i], reasons[i], starts[i], ends[i] = interval.State, interval.Reason, interval.Start, interval.End
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO screen_state_intervals(id,screen_id,state,reason_code,started_at,ended_at,metadata)
		SELECT id,$2,state,NULLIF(reason,''),started_at,ended_at,'{"source":"demo"}'::jsonb
		FROM unnest($1::uuid[],$3::text[],$4::text[],$5::timestamptz[],$6::timestamptz[]) AS h(id,state,reason,started_at,ended_at)`,
		ids, spec.ID, states, reasons, starts, ends); err != nil {
		return nil, fmt.Errorf("record state history for demo screen %s: %w", spec.ID, err)
	}
	return intervals, nil
}

// expectedWindow is one span in which the plan expected the same selection.
type expectedWindow struct {
	Trigger    string
	ScheduleID *uuid.UUID
	Start, End time.Time
}

func (w expectedWindow) same(other expectedWindow) bool {
	return w.Trigger == other.Trigger && sameScheduleID(w.ScheduleID, other.ScheduleID)
}

func sameScheduleID(a, b *uuid.UUID) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

// expectedWindows walks the plan across [from, until) and returns each span of
// one unchanged selection, as the heartbeat path would have opened them.
func expectedWindows(ctx context.Context, planner Planner, screen uuid.UUID, from, until time.Time) ([]expectedWindow, error) {
	windows := []expectedWindow{}
	for at := from; at.Before(until); {
		plan, err := planner.At(ctx, screen, at)
		if err != nil {
			return nil, fmt.Errorf("plan demo screen %s at %s: %w", screen, at, err)
		}
		next := until
		if plan.NextEvaluationAt != nil && plan.NextEvaluationAt.After(at) && plan.NextEvaluationAt.Before(until) {
			next = *plan.NextEvaluationAt
		}
		if plan.Selected != nil {
			window := expectedWindow{Trigger: selectionSources[plan.Selected.Source], Start: at, End: next}
			if plan.Selected.Source == "schedule" {
				window.ScheduleID = plan.Selected.SelectionID
			}
			if window.Trigger == "" {
				window.Trigger = "direct"
			}
			if last := len(windows) - 1; last >= 0 && windows[last].End.Equal(at) && windows[last].same(window) {
				windows[last].End = next
			} else {
				windows = append(windows, window)
			}
		}
		at = next
	}
	return windows, nil
}

// supersedeReason names why one expectation gave way to the next, with the
// rule the heartbeat path applies.
func supersedeReason(previous, next *uuid.UUID) string {
	switch {
	case previous != nil && next == nil:
		return "schedule_ended"
	case next != nil && !sameScheduleID(previous, next):
		return "schedule_started"
	case previous == nil && next == nil:
		return "assignment_changed"
	default:
		return "manifest_changed"
	}
}

// backfillExpectedPlayback records the day of expected playback before the
// seed, for screens whose proof of play the simulator replays. The server
// opens expectations only from live heartbeats, so without this the Overview
// has proof of play to report but nothing to measure compliance against.
// Expectations come from the same plan the replay follows; the matcher then
// judges them against the replayed sessions and the recorded outages.
func backfillExpectedPlayback(ctx context.Context, db *pgxpool.Pool, planner Planner, screens []uuid.UUID, now time.Time) error {
	if planner == nil {
		return nil
	}
	for _, screen := range screens {
		until := now
		var firstLive *time.Time
		if err := db.QueryRow(ctx, `SELECT min(expected_start) FROM expected_playback_windows WHERE screen_id=$1`, screen).Scan(&firstLive); err != nil {
			return fmt.Errorf("find expected playback for demo screen %s: %w", screen, err)
		}
		if firstLive != nil && firstLive.Before(until) {
			until = *firstLive
		}
		windows, err := expectedWindows(ctx, planner, screen, now.Add(-historyWindow), until)
		if err != nil {
			return err
		}
		for i, window := range windows {
			var next *uuid.UUID
			if i+1 < len(windows) {
				next = windows[i+1].ScheduleID
			}
			reason := supersedeReason(window.ScheduleID, next)
			presentationType, scheduleID := "", ""
			if window.ScheduleID != nil {
				presentationType, scheduleID = "schedule", window.ScheduleID.String()
			}
			if _, err := db.Exec(ctx, `
				INSERT INTO expected_playback_windows(
					id,screen_id,presentation_type,presentation_id,schedule_id,trigger_source,timezone,
					expected_start,expected_end,superseded_at,superseded_reason)
				VALUES($1,$2,$3,$4,$4,$5,'UTC',$6,$7,$7,$8)`,
				uuid.New(), screen, presentationType, scheduleID, window.Trigger, window.Start, window.End, reason); err != nil {
				return fmt.Errorf("record expected playback for demo screen %s: %w", screen, err)
			}
		}
	}
	return nil
}
