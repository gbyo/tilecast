// Package server is Planning Center's server contribution on Plugin Manifest
// API 3. The host stores the lists, the connection and its tokens, the
// timers, and the feeds. This package reads Planning Center through
// http.fetch@1 and publishes each list.
package server

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// The instance kinds, and the feed each one publishes.
const (
	KindCalendar = "calendar"
	KindServices = "services"
)

var feeds = map[string]string{KindCalendar: "events", KindServices: "services"}

const (
	tickKey      = "tick"
	tickInterval = 10 * time.Minute
	// validFor is how long Players treat a list as current; each sync
	// extends it.
	validFor = time.Hour
	// sampleTimezone is where the sample church is.
	sampleTimezone = "America/Chicago"
)

func syncKey(kind string, list uuid.UUID) string { return "sync:" + kind + ":" + list.String() }

// Config is the configuration of a list of either kind.
type Config struct {
	Connection   uuid.UUID `json:"connection"`
	Tags         []string  `json:"tags"`
	ServiceTypes []string  `json:"serviceTypes"`
	DaysAhead    int       `json:"daysAhead"`
	PublicOnly   bool      `json:"publicOnly"`
	Sample       bool      `json:"sample"`
}

// Plugin is Planning Center.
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
// manifest's instance kinds.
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

// ValidateInstance checks that a list reads Planning Center unless it shows
// the sample, and asks for an early tick so a saved list syncs within seconds.
func (p *Plugin) ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error {
	var config Config
	if err := instance.Decode(&config); err != nil {
		return plugin.Invalidf("the configuration is not valid")
	}
	if !config.Sample && config.Connection == uuid.Nil {
		return plugin.Invalidf("choose a Planning Center connection, or turn on the sample")
	}
	// Best effort: without the early tick the list syncs at the next regular
	// tick, and a save never fails because a timer could not be set.
	if services := p.client(); services != nil {
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	return nil
}

// HandleTimer runs a tick or one list's sync. Both are idempotent.
func (p *Plugin) HandleTimer(ctx context.Context, timer plugin.Timer) error {
	services := p.client()
	if services == nil {
		return errors.New("planning center: no service client")
	}
	if timer.Key == tickKey {
		return p.tick(ctx, services)
	}
	parts := strings.Split(timer.Key, ":")
	if len(parts) != 3 || parts[0] != "sync" || feeds[parts[1]] == "" {
		return nil
	}
	list, err := uuid.Parse(parts[2])
	if err != nil {
		return nil
	}
	return p.syncList(ctx, services, parts[1], list)
}

func (p *Plugin) tick(ctx context.Context, services *plugin.Services) error {
	// The next tick is scheduled first: a failure below must not end the
	// chain, which only a saved list would start again.
	now := p.Now()
	if _, err := services.ScheduleTimer(ctx, tickKey, now.Add(tickInterval), nil); err != nil {
		return err
	}
	index := 0
	for _, kind := range []string{KindCalendar, KindServices} {
		lists, err := services.ListInstances(ctx, kind)
		if err != nil {
			return err
		}
		for _, list := range lists {
			// Spread the lists: Planning Center allows 100 requests in 20
			// seconds for one account.
			if _, err := services.ScheduleTimer(ctx, syncKey(kind, list.ID), now.Add(time.Duration(index%60)*3*time.Second), nil); err != nil {
				return err
			}
			index++
		}
	}
	return nil
}

// syncList publishes one list, or nothing for a list that is turned off, so
// its screens clear. A Planning Center or connection failure waits
// for the next tick: the last list stays, and the feed's staleness is the
// signal in Content Health.
func (p *Plugin) syncList(ctx context.Context, services *plugin.Services, kind string, list uuid.UUID) error {
	instance, err := services.ReadInstance(ctx, kind, list)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	var config Config
	if err := instance.Decode(&config); err != nil {
		return nil
	}
	if config.DaysAhead < 1 {
		config.DaysAhead = 14
	}
	now := p.Now()
	var records []plugin.FeedRecord
	switch {
	case !instance.Enabled:
		records = []plugin.FeedRecord{}
	case config.Sample && kind == KindCalendar:
		records = sampleEvents(now.In(sampleZone(sampleTimezone)))
	case config.Sample:
		records = sampleServices(now.In(sampleZone(sampleTimezone)))
	case kind == KindCalendar:
		records, err = readEvents(ctx, services, config, now)
	default:
		records, err = readServices(ctx, services, config, now)
	}
	if err != nil {
		return nil
	}
	return publish(ctx, services, feeds[kind], list, records, now.Add(validFor))
}

func publish(ctx context.Context, services *plugin.Services, feed string, list uuid.UUID, records []plugin.FeedRecord, until time.Time) error {
	for range 2 {
		revision, err := services.FeedRevision(ctx, feed, list)
		if err != nil {
			return err
		}
		_, err = services.PublishFeed(ctx, plugin.FeedPublication{Feed: feed, Instance: list, Replaces: revision, Records: records, ValidUntil: &until})
		if !errors.Is(err, plugin.ErrFeedConflict) {
			return err
		}
	}
	return nil
}
