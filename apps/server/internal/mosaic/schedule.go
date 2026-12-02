package mosaic

import (
	"math/rand/v2"
	"time"
)

// Reporting cadence bounds. The collector may recommend an interval inside
// this range and nothing else.
const (
	DefaultIntervalHours = 24
	MinIntervalHours     = 24
	MaxIntervalHours     = 30 * 24
	// Offsets keep reports at least an hour after the UTC day boundary, so
	// the last five-minute rollups of the window are complete.
	minOffsetMinutes = 60
	maxOffsetMinutes = 23 * 60
	scheduleJitter   = 10 * time.Minute
	backoffBase      = 15 * time.Minute
	backoffCap       = 24 * time.Hour
	retryAfterCap    = 7 * 24 * time.Hour
	retryAfterFloor  = time.Minute
)

func clampInterval(hours int) int {
	if hours < MinIntervalHours {
		return MinIntervalHours
	}
	if hours > MaxIntervalHours {
		return MaxIntervalHours
	}
	return hours
}

// randomOffsetMinutes picks the persistent time of day for this installation.
// Spreading it over the day keeps installations that updated together from
// reporting together.
func randomOffsetMinutes() int {
	return minOffsetMinutes + rand.IntN(maxOffsetMinutes-minOffsetMinutes+1)
}

// nextReport returns the next scheduled report time: the installation's
// offset on the first UTC day that is after now and at least the interval
// after the last success, plus a small jitter.
func nextReport(now time.Time, offsetMinutes, intervalHours int, lastSuccess *time.Time, jitter func(time.Duration) time.Duration) time.Time {
	now = now.UTC()
	day := now.Truncate(24 * time.Hour)
	candidate := day.Add(time.Duration(offsetMinutes) * time.Minute)
	earliest := now
	if lastSuccess != nil {
		// Allow the jitter of the previous report so a daily cadence does
		// not slip a day when one report ran a few minutes late.
		bound := lastSuccess.UTC().Add(time.Duration(clampInterval(intervalHours))*time.Hour - 2*scheduleJitter)
		if bound.After(earliest) {
			earliest = bound
		}
	}
	for !candidate.After(earliest) {
		candidate = candidate.Add(24 * time.Hour)
	}
	if jitter != nil {
		candidate = candidate.Add(jitter(scheduleJitter))
	}
	return candidate
}

func symmetricJitter(limit time.Duration) time.Duration {
	if limit <= 0 {
		return 0
	}
	return time.Duration(rand.Int64N(int64(2*limit))) - limit
}

// backoff is exponential with full jitter: a random delay up to
// base*2^failures, never above the cap, never below a minute.
func backoff(failures int, random func(time.Duration) time.Duration) time.Duration {
	ceiling := backoffBase
	for i := 0; i < failures && ceiling < backoffCap; i++ {
		ceiling *= 2
	}
	if ceiling > backoffCap {
		ceiling = backoffCap
	}
	delay := random(ceiling)
	if delay < time.Minute {
		delay = time.Minute
	}
	return delay
}

func fullJitter(limit time.Duration) time.Duration {
	if limit <= 0 {
		return 0
	}
	return time.Duration(rand.Int64N(int64(limit)))
}

// clampRetryAfter bounds a collector Retry-After. A collector can slow a
// Server down but cannot make it retry in a tight loop or stop it forever.
func clampRetryAfter(value time.Duration) time.Duration {
	if value < retryAfterFloor {
		return retryAfterFloor
	}
	if value > retryAfterCap {
		return retryAfterCap
	}
	return value
}

// reportWindow chooses the next window: it ends at the most recent UTC day
// boundary and starts where the last accepted window ended, never earlier
// than MaxWindow before the end. With no earlier window it covers one day.
// ok is false when the last accepted window already ends at that boundary.
func reportWindow(now time.Time, lastWindowEnd *time.Time) (Window, bool) {
	end := now.UTC().Truncate(24 * time.Hour)
	start := end.Add(-24 * time.Hour)
	if lastWindowEnd != nil {
		start = lastWindowEnd.UTC()
	}
	if earliest := end.Add(-MaxWindow); start.Before(earliest) {
		start = earliest
	}
	if !start.Before(end) {
		return Window{Start: end.Add(-24 * time.Hour), End: end}, false
	}
	return Window{Start: start, End: end}, true
}

// categoryStart is where a category's window counters begin: never before
// the category was enabled. A start at or after the window end means the
// category has no observations in this window.
func categoryStart(window Window, enabledAt *time.Time) time.Time {
	if enabledAt == nil {
		return window.End
	}
	// Rollups are five-minute buckets. Round up so a bucket that began before
	// consent is never counted.
	start := enabledAt.UTC()
	if rounded := start.Truncate(5 * time.Minute); rounded.Before(start) {
		start = rounded.Add(5 * time.Minute)
	}
	if start.Before(window.Start) {
		return window.Start
	}
	return start
}
