package opstatus

import (
	"sort"
	"strconv"
	"strings"
	"time"
)

// UpcomingSchedule is the part of a schedule the upcoming-change rule reads.
type UpcomingSchedule struct {
	ID               string
	Enabled          bool
	PresentationType string
	Type             string
	Timezone         string
	StartDate        *string
	EndDate          *string
	OneTimeStart     *time.Time
	OneTimeEnd       *time.Time
	DailyStart       *string
	DailyEnd         *string
	DaysOfWeek       []int
}

// UpcomingChange is a time at which a schedule begins or ends. Kind is
// "starts" or "ends".
type UpcomingChange struct {
	ScheduleID string
	At         time.Time
	Kind       string
}

// upcomingLookaheadDays reaches any weekly schedule's next occurrence.
const upcomingLookaheadDays = 8

type wallDate struct{ year, month, day int }

func addWallDays(day wallDate, days int) wallDate {
	shifted := time.Date(day.year, time.Month(day.month), day.day, 0, 0, 0, 0, time.UTC).AddDate(0, 0, days)
	return wallDate{shifted.Year(), int(shifted.Month()), shifted.Day()}
}

func (day wallDate) weekday() int {
	return int(time.Date(day.year, time.Month(day.month), day.day, 0, 0, 0, 0, time.UTC).Weekday())
}

func (day wallDate) iso() string {
	return time.Date(day.year, time.Month(day.month), day.day, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
}

// upcomingZone is the schedule's zone, then the installation's, then UTC. An
// unreadable zone never hides the schedule.
func upcomingZone(name, fallback string) *time.Location {
	for _, candidate := range []string{name, fallback} {
		if candidate == "" || candidate == "Local" {
			continue
		}
		if location, err := time.LoadLocation(candidate); err == nil {
			return location
		}
	}
	return time.UTC
}

// zoneOffset is the zone's offset at an instant, in milliseconds.
func zoneOffset(instant int64, location *time.Location) int64 {
	_, offset := time.UnixMilli(instant).In(location).Zone()
	return int64(offset) * 1000
}

// wallToUTC is the instant a clock in the zone reads the date and time. The
// offset is measured twice so a time just after a daylight-saving change uses
// the offset in force at that time. Studio uses the same two steps, so both
// agree on times inside a daylight-saving gap.
func wallToUTC(day wallDate, hour, minute int, location *time.Location) time.Time {
	guess := time.Date(day.year, time.Month(day.month), day.day, hour, minute, 0, 0, time.UTC).UnixMilli()
	first := guess - zoneOffset(guess, location)
	return time.UnixMilli(guess - zoneOffset(first, location)).UTC()
}

// parseClock reads "HH:MM" or "HH:MM:SS", ignoring seconds as Studio does.
func parseClock(value string) (int, int, bool) {
	parts := strings.Split(value, ":")
	hour, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return 0, 0, false
	}
	minute := 0
	if len(parts) > 1 {
		if minute, err = strconv.Atoi(strings.TrimSpace(parts[1])); err != nil {
			return 0, 0, false
		}
	}
	return hour, minute, true
}

func containsDay(days []int, day int) bool {
	for _, candidate := range days {
		if candidate == day {
			return true
		}
	}
	return false
}

// UpcomingChanges lists when enabled schedules begin or end, soonest first,
// in each schedule's own time zone and inside its date range. It reads
// schedule definitions, not the playback plan: it does not resolve priority
// between overlapping schedules, so a change it lists is not a promise of
// what will play. Display-control schedules send a command rather than
// change what plays, so they are left out.
//
// Studio (apps/dashboard/src/components/overview/upcoming.ts) and this
// function run the shared corpus in
// packages/api-schema/operations/upcoming-changes.json.
func UpcomingChanges(schedules []UpcomingSchedule, now time.Time, defaultTimezone string, limit int) []UpcomingChange {
	changes := []UpcomingChange{}
	for _, schedule := range schedules {
		if !schedule.Enabled || schedule.PresentationType == "display_control" {
			continue
		}
		if schedule.Type == "one_time" {
			if schedule.OneTimeStart != nil && schedule.OneTimeStart.After(now) {
				changes = append(changes, UpcomingChange{schedule.ID, schedule.OneTimeStart.UTC(), "starts"})
			}
			if schedule.OneTimeEnd != nil && schedule.OneTimeEnd.After(now) {
				changes = append(changes, UpcomingChange{schedule.ID, schedule.OneTimeEnd.UTC(), "ends"})
			}
			continue
		}
		if schedule.DailyStart == nil || len(schedule.DaysOfWeek) == 0 {
			continue
		}
		startHour, startMinute, ok := parseClock(*schedule.DailyStart)
		if !ok {
			continue
		}
		endHour, endMinute, hasEnd := 0, 0, false
		if schedule.DailyEnd != nil {
			endHour, endMinute, hasEnd = parseClock(*schedule.DailyEnd)
		}
		location := upcomingZone(schedule.Timezone, defaultTimezone)
		local := now.In(location)
		today := wallDate{local.Year(), int(local.Month()), local.Day()}
		var nextStart, nextEnd *time.Time
		// Start one day back: an overnight window that began yesterday still
		// ends today.
		for offset := -1; offset <= upcomingLookaheadDays; offset++ {
			day := addWallDays(today, offset)
			if !containsDay(schedule.DaysOfWeek, day.weekday()) {
				continue
			}
			date := day.iso()
			if schedule.StartDate != nil && *schedule.StartDate != "" && date < *schedule.StartDate {
				continue
			}
			if schedule.EndDate != nil && *schedule.EndDate != "" && date > *schedule.EndDate {
				continue
			}
			startsAt := wallToUTC(day, startHour, startMinute, location)
			if nextStart == nil && startsAt.After(now) {
				nextStart = &startsAt
			}
			if hasEnd {
				overnight := endHour < startHour || (endHour == startHour && endMinute <= startMinute)
				endDay := day
				if overnight {
					endDay = addWallDays(day, 1)
				}
				endsAt := wallToUTC(endDay, endHour, endMinute, location)
				if nextEnd == nil && endsAt.After(now) {
					nextEnd = &endsAt
				}
			}
			if nextStart != nil && (nextEnd != nil || !hasEnd) {
				break
			}
		}
		if nextStart != nil {
			changes = append(changes, UpcomingChange{schedule.ID, *nextStart, "starts"})
		}
		// An end after the same schedule's next start belongs to a window
		// that is not running yet, so it is not the next change.
		if nextEnd != nil && (nextStart == nil || nextEnd.Before(*nextStart)) {
			changes = append(changes, UpcomingChange{schedule.ID, *nextEnd, "ends"})
		}
	}
	sort.SliceStable(changes, func(i, j int) bool { return changes[i].At.Before(changes[j].At) })
	if limit >= 0 && len(changes) > limit {
		changes = changes[:limit]
	}
	return changes
}
