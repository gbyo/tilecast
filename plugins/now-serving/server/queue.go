package server

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

const (
	dateLayout = "2006-01-02"
	// keptCalls is how many recent calls a queue remembers, enough for a full
	// board. The number a counter serves now is kept as well.
	keptCalls = 30
	// maxTicket is the longest number staff may type, for a pickup order or
	// a ticket from another roll.
	maxTicket = 12
)

// Config is one queue as the host stores it.
type Config struct {
	Prefix      string   `json:"prefix"`
	Digits      int      `json:"digits"`
	FirstNumber int      `json:"firstNumber"`
	LastNumber  int      `json:"lastNumber"`
	Counters    []string `json:"counters"`
	ResetDaily  bool     `json:"resetDaily"`
	Timezone    string   `json:"timezone"`
}

func (c Config) validate() error {
	if c.LastNumber <= c.FirstNumber {
		return plugin.Invalidf("the last number must be higher than the first")
	}
	if _, err := time.LoadLocation(c.Timezone); err != nil || c.Timezone == "" {
		return plugin.Invalidf("choose a time zone")
	}
	seen := map[string]bool{}
	for _, counter := range c.Counters {
		key := strings.ToLower(strings.TrimSpace(counter))
		if key == "" {
			return plugin.Invalidf("a counter needs a name")
		}
		if seen[key] {
			return plugin.Invalidf("two counters are named %q", counter)
		}
		seen[key] = true
	}
	return nil
}

func (c Config) location() *time.Location {
	if zone, err := time.LoadLocation(c.Timezone); err == nil {
		return zone
	}
	return time.UTC
}

func (c Config) contains(number int) bool {
	return number >= c.FirstNumber && number <= c.LastNumber
}

func (c Config) following(number int) int {
	if number+1 > c.LastNumber {
		return c.FirstNumber
	}
	return number + 1
}

func (c Config) ticket(number int) string {
	return fmt.Sprintf("%s%0*d", c.Prefix, c.Digits, number)
}

// Call is one number that was called.
type Call struct {
	ID      uuid.UUID `json:"id"`
	Ticket  string    `json:"ticket"`
	Counter string    `json:"counter"`
	At      time.Time `json:"calledAt"`
	// Number is the place in the queue, or nil for a number staff typed.
	Number *int `json:"number,omitempty"`
}

// State is where a queue stands. The zero value is a queue nobody has used.
type State struct {
	Date  string `json:"date"`
	Next  int    `json:"next"`
	Calls []Call `json:"calls"`
}

// current returns the state as it counts now: a new day starts over, and a
// number outside an edited range goes back to the first.
func (s State) current(config Config, now time.Time) State {
	today := now.In(config.location()).Format(dateLayout)
	if s.Date == "" || (config.ResetDaily && s.Date != today) {
		return State{Date: today, Next: config.FirstNumber, Calls: []Call{}}
	}
	s.Date = today
	if !config.contains(s.Next) {
		s.Next = config.FirstNumber
	}
	return s
}

// add puts a call first and forgets the oldest ones. A counter that is
// quiet while the others call keeps the number it serves.
func (s *State) add(call Call, counters []string) {
	calls := append([]Call{call}, s.Calls...)
	kept, seen := calls[:0], map[string]bool{}
	for index, each := range calls {
		serving := !seen[each.Counter] && slices.Contains(counters, each.Counter)
		seen[each.Counter] = true
		if index < keptCalls || serving {
			kept = append(kept, each)
		}
	}
	s.Calls = kept
}

func (s State) find(id uuid.UUID) int {
	return slices.IndexFunc(s.Calls, func(call Call) bool { return call.ID == id })
}

func (s State) records() []plugin.FeedRecord {
	records := make([]plugin.FeedRecord, 0, len(s.Calls))
	for _, call := range s.Calls {
		values := map[string]any{"ticket": call.Ticket, "calledAt": call.At.UTC().Format(time.RFC3339)}
		if call.Counter != "" {
			values["counter"] = call.Counter
		}
		records = append(records, plugin.FeedRecord{ID: call.ID.String(), Values: values})
	}
	return records
}
