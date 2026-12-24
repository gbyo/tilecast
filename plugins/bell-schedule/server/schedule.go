package server

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// The schedule domain: which day type a date uses, and the periods of that
// date as instants. Everything here is a pure function of the stored
// configuration, the staff day changes, and a date.

const dateLayout = "2006-01-02"

// closedKind marks the all-day record of a day without classes.
const closedKind = "closed"

// Period is one named time range of a day type, in local wall-clock time.
type Period struct {
	DayType string `json:"dayType"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Start   string `json:"start"`
	End     string `json:"end"`
}

// DayType is a kind of school day and the weekdays that normally use it.
type DayType struct {
	Name     string `json:"name"`
	Weekdays []int  `json:"weekdays"`
}

// CalendarEntry is a planned exception: a holiday, or a day type for a range.
type CalendarEntry struct {
	Start   string `json:"start"`
	End     string `json:"end"`
	DayType string `json:"dayType"`
	Label   string `json:"label"`
}

// Config is one school's configuration.
type Config struct {
	Timezone      string          `json:"timezone"`
	ClosedLabel   string          `json:"closedLabel"`
	DayTypes      []DayType       `json:"dayTypes"`
	Periods       []Period        `json:"periods"`
	Rotation      []string        `json:"rotation"`
	RotationStart string          `json:"rotationStart"`
	RotationDays  []int           `json:"rotationDays"`
	Calendar      []CalendarEntry `json:"calendar"`

	BarEnabled     bool   `json:"barEnabled"`
	BarWhen        string `json:"barWhen"`
	BarMinutes     int    `json:"barMinutes"`
	BarWarnMinutes int    `json:"barWarnMinutes"`
	BarNext        bool   `json:"barNext"`
	BarMode        string `json:"barMode"`
	BarHeight      int    `json:"barHeight"`
	BarEndsText    string `json:"barEndsText"`
	BarStartsText  string `json:"barStartsText"`
	BarNextText    string `json:"barNextText"`
}

// DayChange is what staff chose for one date, above the calendar.
type DayChange struct {
	// DayType is empty when school is closed.
	DayType string `json:"dayType"`
	Label   string `json:"label,omitempty"`
}

// ResolvedPeriod is a period of a date as instants.
type ResolvedPeriod struct {
	Name  string    `json:"name"`
	Kind  string    `json:"kind"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

// Day is one resolved date.
type Day struct {
	Date    string `json:"date"`
	DayType string `json:"dayType"`
	// Label names the day: the calendar's or staff's words, else empty.
	Label  string `json:"label"`
	Closed bool   `json:"closed"`
	// Source is why the day is what it is: change, calendar, rotation,
	// weekday, or none.
	Source  string           `json:"source"`
	Periods []ResolvedPeriod `json:"periods"`
}

func sameName(a, b string) bool { return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b)) }

func (c Config) dayType(name string) (DayType, bool) {
	for _, dayType := range c.DayTypes {
		if sameName(dayType.Name, name) {
			return dayType, true
		}
	}
	return DayType{}, false
}

// location is the school's zone. ValidateInstance refuses an unknown one.
func (c Config) location() *time.Location {
	zone, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return time.UTC
	}
	return zone
}

// planned is the calendar entry of a date. Of overlapping entries the
// shortest wins, so one early-release day can sit inside a longer range.
func (c Config) planned(date string) (CalendarEntry, bool) {
	var found CalendarEntry
	best := -1
	for _, entry := range c.Calendar {
		end := entry.End
		if end == "" {
			end = entry.Start
		}
		if date < entry.Start || date > end {
			continue
		}
		if length := daysBetween(entry.Start, end); best < 0 || length < best {
			found, best = entry, length
		}
	}
	return found, best >= 0
}

func daysBetween(from, to string) int {
	a, errA := time.Parse(dateLayout, from)
	b, errB := time.Parse(dateLayout, to)
	if errA != nil || errB != nil {
		return 0
	}
	return int(b.Sub(a).Hours() / 24)
}

// rotating is the rotation's day type for a date. Only the school days since
// the start take a turn: a weekday outside the rotation and a planned day
// without school do not. A closing that staff add later does not shift the
// rotation, so a printed calendar stays right.
func (c Config) rotating(date time.Time) (string, bool) {
	if len(c.Rotation) == 0 || c.RotationStart == "" {
		return "", false
	}
	start, err := time.Parse(dateLayout, c.RotationStart)
	if err != nil || date.Before(start) || !slices.Contains(c.RotationDays, int(date.Weekday())) {
		return "", false
	}
	turn := 0
	for day := start; day.Before(date); day = day.AddDate(0, 0, 1) {
		if !slices.Contains(c.RotationDays, int(day.Weekday())) {
			continue
		}
		if entry, ok := c.planned(day.Format(dateLayout)); ok && entry.DayType == "" {
			continue
		}
		turn++
	}
	return c.Rotation[turn%len(c.Rotation)], true
}

// Resolve decides one date: the staff change first, then the calendar, the
// rotation, and the weekday.
func (c Config) Resolve(date string, changes map[string]DayChange) Day {
	day := Day{Date: date, Source: "none", Periods: []ResolvedPeriod{}}
	parsed, err := time.Parse(dateLayout, date)
	if err != nil {
		day.Closed = true
		return day
	}
	name, label := "", ""
	if change, ok := changes[date]; ok && (change.DayType == "" || c.has(change.DayType)) {
		name, label, day.Source = change.DayType, change.Label, "change"
	} else if entry, ok := c.planned(date); ok {
		name, label, day.Source = entry.DayType, entry.Label, "calendar"
	} else if rotating, ok := c.rotating(parsed); ok {
		name, day.Source = rotating, "rotation"
	} else {
		for _, dayType := range c.DayTypes {
			if slices.Contains(dayType.Weekdays, int(parsed.Weekday())) {
				name, day.Source = dayType.Name, "weekday"
				break
			}
		}
	}
	day.Label = label
	if dayType, ok := c.dayType(name); ok && name != "" {
		day.DayType = dayType.Name
		day.Periods = c.periodsOn(parsed, dayType.Name)
	}
	day.Closed = len(day.Periods) == 0
	return day
}

func (c Config) has(name string) bool { _, ok := c.dayType(name); return ok }

func (c Config) periodsOn(date time.Time, dayType string) []ResolvedPeriod {
	zone := c.location()
	out := []ResolvedPeriod{}
	for _, period := range c.Periods {
		if !sameName(period.DayType, dayType) {
			continue
		}
		start, okStart := clockOn(date, period.Start, zone)
		end, okEnd := clockOn(date, period.End, zone)
		if !okStart || !okEnd || !end.After(start) {
			continue
		}
		out = append(out, ResolvedPeriod{Name: period.Name, Kind: period.Kind, Start: start.UTC(), End: end.UTC()})
	}
	slices.SortStableFunc(out, func(a, b ResolvedPeriod) int {
		if order := a.Start.Compare(b.Start); order != 0 {
			return order
		}
		return a.End.Compare(b.End)
	})
	return out
}

func clockOn(date time.Time, clock string, zone *time.Location) (time.Time, bool) {
	at, err := time.Parse("15:04", clock)
	if err != nil {
		return time.Time{}, false
	}
	return time.Date(date.Year(), date.Month(), date.Day(), at.Hour(), at.Minute(), 0, 0, zone), true
}

// Days resolves count dates from the local date of now.
func (c Config) Days(now time.Time, count int, changes map[string]DayChange) []Day {
	local := now.In(c.location())
	first := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	out := make([]Day, 0, count)
	for offset := range count {
		out = append(out, c.Resolve(first.AddDate(0, 0, offset).Format(dateLayout), changes))
	}
	return out
}

// records are the feed records of the days, in time order. A day without
// classes is one all-day record, so a Widget can say why no bell rings.
func (c Config) records(days []Day) []plugin.FeedRecord {
	zone := c.location()
	out := []plugin.FeedRecord{}
	for _, day := range days {
		if day.Closed {
			date, err := time.Parse(dateLayout, day.Date)
			if err != nil {
				continue
			}
			name := day.Label
			if name == "" {
				name = c.closedLabel()
			}
			start := time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, zone)
			end := time.Date(date.Year(), date.Month(), date.Day()+1, 0, 0, 0, 0, zone)
			out = append(out, plugin.FeedRecord{ID: day.Date, Values: map[string]any{
				"name": name, "kind": closedKind, "start": start.UTC().Format(time.RFC3339),
				"end": end.UTC().Format(time.RFC3339), "dayType": "", "allDay": true, "timezone": c.Timezone,
			}})
			continue
		}
		title := day.Label
		if title == "" {
			title = day.DayType
		}
		for index, period := range day.Periods {
			out = append(out, plugin.FeedRecord{ID: fmt.Sprintf("%s-%02d", day.Date, index+1), Values: map[string]any{
				"name": period.Name, "kind": period.Kind, "start": period.Start.Format(time.RFC3339),
				"end": period.End.Format(time.RFC3339), "dayType": title, "allDay": false, "timezone": c.Timezone,
			}})
		}
	}
	return out
}

func (c Config) closedLabel() string {
	if c.ClosedLabel != "" {
		return c.ClosedLabel
	}
	return "No school"
}

// validate checks the rules that tie the fields together. The host has
// already checked each field on its own.
func (c Config) validate() error {
	if len(c.DayTypes) == 0 {
		return plugin.Invalidf("add at least one day type")
	}
	weekdays := map[int]string{}
	names := map[string]bool{}
	for _, dayType := range c.DayTypes {
		key := strings.ToLower(strings.TrimSpace(dayType.Name))
		if names[key] {
			return plugin.Invalidf("two day types are named %q", dayType.Name)
		}
		names[key] = true
		for _, weekday := range dayType.Weekdays {
			if other, taken := weekdays[weekday]; taken {
				return plugin.Invalidf("%s is used by both %q and %q", time.Weekday(weekday), other, dayType.Name)
			}
			weekdays[weekday] = dayType.Name
		}
	}
	for _, period := range c.Periods {
		if !c.has(period.DayType) {
			return plugin.Invalidf("%q belongs to the day type %q, which does not exist", period.Name, period.DayType)
		}
		if period.End <= period.Start {
			return plugin.Invalidf("%q on %q must end after it starts", period.Name, period.DayType)
		}
	}
	for _, name := range c.Rotation {
		if !c.has(name) {
			return plugin.Invalidf("the rotation names the day type %q, which does not exist", name)
		}
	}
	if len(c.Rotation) > 0 {
		if c.RotationStart == "" {
			return plugin.Invalidf("choose the day the rotation starts")
		}
		if len(c.RotationDays) == 0 {
			return plugin.Invalidf("choose the weekdays that rotate")
		}
	}
	for _, entry := range c.Calendar {
		if entry.DayType != "" && !c.has(entry.DayType) {
			return plugin.Invalidf("the calendar names the day type %q, which does not exist", entry.DayType)
		}
		if entry.End != "" && entry.End < entry.Start {
			return plugin.Invalidf("a calendar entry ends on %s, before it starts on %s", entry.End, entry.Start)
		}
	}
	return nil
}
