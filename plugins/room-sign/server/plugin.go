// Package server is Room Sign's server contribution on Plugin Manifest API
// 3. The host stores the rooms, the calendar connections and their tokens,
// the timers, the stored sync state, and the feed. This package reads Google
// Calendar or Microsoft 365 through http.fetch@1 and publishes each room's
// meetings.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Kind is the one instance kind, a room.
const Kind = "room"

// Feed is the published feed.
const Feed = "events"

// Timer keys. "tick" lists the rooms and schedules each room's sync; a
// room's sync reads its calendar and publishes.
const (
	tickKey      = "tick"
	tickInterval = 5 * time.Minute
)

func syncKey(room uuid.UUID) string { return "sync:" + room.String() }

// roomsKey holds the IDs of the rooms the last tick saw, so the next tick
// deletes the stored meetings of a room that was deleted in between.
const roomsKey = "rooms"

// Config is a room's configuration.
type Config struct {
	// Provider is "google" or "microsoft". A room from before Microsoft 365
	// has none and reads Google.
	Provider            string    `json:"provider"`
	Connection          uuid.UUID `json:"connection"`
	MicrosoftConnection uuid.UUID `json:"microsoftConnection"`
	CalendarID          string    `json:"calendarId"`
	Timezone            string    `json:"timezone"`
	LookAheadDays       int       `json:"lookAheadDays"`
	ShowTitles          bool      `json:"showTitles"`
	Sample              bool      `json:"sample"`
}

func (config Config) microsoft() bool { return config.Provider == "microsoft" }

// account is the connection the room reads its calendar through.
func (config Config) account() uuid.UUID {
	if config.microsoft() {
		return config.MicrosoftConnection
	}
	return config.Connection
}

// Plugin is Room Sign.
type Plugin struct {
	plugin.Bundle

	mu       sync.Mutex
	services *plugin.Services
	// Now is the clock. Tests replace it.
	Now        func() time.Time
	automation []byte
}

var (
	_ plugin.ServiceConsumer    = (*Plugin)(nil)
	_ plugin.InstanceValidator  = (*Plugin)(nil)
	_ plugin.InstanceDemoSeeder = (*Plugin)(nil)
	_ plugin.TimerHandler       = (*Plugin)(nil)
	_ plugin.AutomationProvider = (*Plugin)(nil)
)

// New returns the plugin for a bundle.
func New(bundle plugin.Bundle, automation []byte) *Plugin {
	return &Plugin{Bundle: bundle, Now: time.Now, automation: automation}
}

// Automation returns the automation document pluginctl generates from the
// manifest's instance kind.
func (p *Plugin) Automation() []byte { return p.automation }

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

// ValidateInstance checks what the field schema cannot say: a room reads a
// calendar through a connection unless it shows sample meetings. A valid
// save also asks for an early tick, so a new or changed room syncs within
// seconds instead of at the next five-minute tick.
func (p *Plugin) ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error {
	var config Config
	if err := instance.Decode(&config); err != nil {
		return plugin.Invalidf("the configuration is not valid")
	}
	if !config.Sample && (config.account() == uuid.Nil || strings.TrimSpace(config.CalendarID) == "") {
		return plugin.Invalidf("choose a connection and the room's calendar, or turn on sample meetings")
	}
	// Best effort: without the early tick the item syncs at the next
	// regular tick, and a save never fails because a timer could not be set.
	if services := p.client(); services != nil {
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	return nil
}

// DemoInstances adds one room with sample meetings. Demo Mode never signs
// in to a calendar service.
func (p *Plugin) DemoInstances(context.Context, plugin.Demo) ([]plugin.DemoInstance, error) {
	return []plugin.DemoInstance{{Kind: Kind, Name: "Board Room", Enabled: true,
		Configuration: map[string]any{"lookAheadDays": 2, "showTitles": true, "sample": true, "calendarId": ""}}}, nil
}

// HandleTimer runs a tick or one room's sync. Both are idempotent: a tick
// schedules syncs by key, and a sync publishes the full record set again.
func (p *Plugin) HandleTimer(ctx context.Context, timer plugin.Timer) error {
	services := p.client()
	if services == nil {
		return errors.New("room sign: no service client")
	}
	if timer.Key == tickKey {
		return p.tick(ctx, services)
	}
	if room, ok := strings.CutPrefix(timer.Key, "sync:"); ok {
		id, err := uuid.Parse(room)
		if err != nil {
			return nil
		}
		return p.syncRoom(ctx, services, id)
	}
	return nil
}

func (p *Plugin) tick(ctx context.Context, services *plugin.Services) error {
	// The next tick is scheduled first: a failure below must not end the
	// chain, which only a saved room would start again.
	now := p.Now()
	if _, err := services.ScheduleTimer(ctx, tickKey, now.Add(tickInterval), nil); err != nil {
		return err
	}
	rooms, err := services.ListInstances(ctx, Kind)
	if err != nil {
		return err
	}
	current := make([]uuid.UUID, 0, len(rooms))
	for index, room := range rooms {
		current = append(current, room.ID)
		if !room.Enabled {
			// A room that is off keeps no meetings.
			if _, err := services.KVDelete(ctx, stateKey(room.ID)); err != nil {
				return err
			}
			continue
		}
		// Spread the rooms over the first minute of the interval.
		at := now.Add(time.Duration(index%30) * 2 * time.Second)
		if _, err := services.ScheduleTimer(ctx, syncKey(room.ID), at, nil); err != nil {
			return err
		}
	}
	return forgetDeletedRooms(ctx, services, current)
}

// forgetDeletedRooms deletes the stored meetings of rooms the previous tick
// saw and this one does not, then records this tick's rooms.
func forgetDeletedRooms(ctx context.Context, services *plugin.Services, current []uuid.UUID) error {
	raw, err := services.KVGet(ctx, roomsKey)
	if err != nil && !errors.Is(err, plugin.ErrKVNotFound) {
		return err
	}
	var previous []uuid.UUID
	_ = json.Unmarshal(raw, &previous)
	present := make(map[uuid.UUID]bool, len(current))
	for _, id := range current {
		present[id] = true
	}
	for _, id := range previous {
		if !present[id] {
			if _, err := services.KVDelete(ctx, stateKey(id)); err != nil {
				return err
			}
		}
	}
	encoded, err := json.Marshal(current)
	if err != nil || len(encoded) > plugin.MaxKVValueBytes {
		// More rooms than the timer bound lets a plugin sync; the list
		// stays as it was.
		return err
	}
	return services.KVSet(ctx, roomsKey, encoded)
}

// syncRoom publishes one room. A room that no longer exists or is off
// stops here. A calendar or connection failure is not retried by the timer:
// the next tick tries again, and the feed's staleness is the signal in
// Content Health and on the sign.
func (p *Plugin) syncRoom(ctx context.Context, services *plugin.Services, room uuid.UUID) error {
	key := stateKey(room)
	instance, err := services.ReadInstance(ctx, Kind, room)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		_, err = services.KVDelete(ctx, key)
		return err
	}
	if err != nil {
		return err
	}
	var config Config
	if err := instance.Decode(&config); err != nil {
		return nil
	}
	if !instance.Enabled || config.Sample {
		// Only a room that reads a calendar keeps meetings.
		if _, err := services.KVDelete(ctx, key); err != nil || !instance.Enabled {
			return err
		}
	}
	if config.LookAheadDays < 1 {
		config.LookAheadDays = 2
	}
	now := p.Now()
	if config.Sample {
		return p.publish(ctx, services, room, sampleRecords(now), now.Add(validFor))
	}
	raw, err := services.KVGet(ctx, key)
	if err != nil && !errors.Is(err, plugin.ErrKVNotFound) {
		return err
	}
	state, stored := decodeState(raw)
	if err := syncCalendar(ctx, services, config, &state, now); err != nil {
		if !stored {
			return nil
		}
		if state.Titles && !config.ShowTitles {
			// The owner turned titles off and the calendar cannot be read: the
			// stored titles go now, not at the next successful read.
			return p.hideStoredTitles(ctx, services, room, key, raw, config, now)
		}
		return expireState(ctx, services, key, raw, now)
	}
	until := now.Add(validFor)
	state.PublishedUntil = until.UnixMilli()
	// A cache that cannot be written, such as a full plugin namespace, never
	// keeps a successful read off the sign. The next sync reads in full.
	saveErr := saveState(ctx, services, key, raw, state)
	if err := p.publish(ctx, services, room, state.records(config, now), until); err != nil {
		return err
	}
	var failure *plugin.ServiceError
	if errors.As(saveErr, &failure) && failure.Code == plugin.KVQuotaExceeded {
		return nil
	}
	return saveErr
}

// hideStoredTitles removes the titles of a room's stored meetings and
// publishes them as Busy, for a room whose owner turned titles off while
// its calendar cannot be read. The publication keeps its earlier end of validity,
// so hiding titles never makes an old schedule look current; with none left
// it publishes no meetings and ends at once.
func (p *Plugin) hideStoredTitles(ctx context.Context, services *plugin.Services, room uuid.UUID, key string, raw []byte, config Config, now time.Time) error {
	state, _ := decodeState(raw)
	for id, event := range state.Events {
		event.Title = ""
		state.Events[id] = event
	}
	state.Titles = false
	state.SyncToken = ""
	if err := saveState(ctx, services, key, raw, state); err != nil {
		var failure *plugin.ServiceError
		if !errors.As(err, &failure) || failure.Code != plugin.KVQuotaExceeded {
			return err
		}
	}
	until, records := time.UnixMilli(state.PublishedUntil), state.records(config, now)
	if !until.After(now) {
		until, records = now.Add(time.Second), []plugin.FeedRecord{}
	}
	return p.publish(ctx, services, room, records, until)
}

// expireState keeps a room's stored meetings within their retention while
// calendar reads fail: ended meetings go, and the whole state goes once the
// last successful read is older than stateRetention.
func expireState(ctx context.Context, services *plugin.Services, key string, raw []byte, now time.Time) error {
	state, _ := decodeState(raw)
	if state.ReadAt == 0 {
		// A state from before ReadAt was recorded starts its retention now.
		state.ReadAt = now.UnixMilli()
	}
	if now.Sub(time.UnixMilli(state.ReadAt)) > stateRetention {
		_, err := services.KVDelete(ctx, key)
		return err
	}
	state.prune(now)
	return saveState(ctx, services, key, raw, state)
}

// saveState writes the state only when nobody else wrote it since it was
// read; a concurrent sync of the same room then wins, and this one's
// publication is still correct.
func saveState(ctx context.Context, services *plugin.Services, key string, previous []byte, state roomState) error {
	encoded, err := encodeState(state)
	if err != nil {
		return err
	}
	_, err = services.KVCompareAndSet(ctx, key, previous, encoded)
	return err
}

func (p *Plugin) publish(ctx context.Context, services *plugin.Services, room uuid.UUID, records []plugin.FeedRecord, until time.Time) error {
	for attempt := 0; attempt < 2; attempt++ {
		revision, err := services.FeedRevision(ctx, Feed, room)
		if err != nil {
			return err
		}
		_, err = services.PublishFeed(ctx, plugin.FeedPublication{Feed: Feed, Instance: room, Replaces: revision, Records: records, ValidUntil: &until})
		if !errors.Is(err, plugin.ErrFeedConflict) {
			return err
		}
	}
	return nil
}
