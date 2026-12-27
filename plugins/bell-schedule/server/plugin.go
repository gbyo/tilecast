// Package server is Bell Schedule's server contribution on Plugin Manifest
// API 3. The host stores the schedules, the timers, the staff day changes,
// and the feed. This package decides what each date is and publishes the
// periods of the coming week, so a Player that loses its connection keeps
// the right bells.
package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

const (
	// Kind is the one instance kind, a school's bell schedule.
	Kind = "school"
	// Feed is the published feed.
	Feed = "periods"
	// publishedDays is today and the next seven days.
	publishedDays = 8
	// changeHorizonDays is how far ahead staff may change a day. Farther
	// days belong in the calendar.
	changeHorizonDays = 60

	tickKey      = "tick"
	tickInterval = time.Hour
	// refreshAfter republishes unchanged records, so Content Health, which
	// waits two days, does not report a quiet schedule as broken.
	refreshAfter = 12 * time.Hour
	schoolsKey   = "schools"
	basePath     = "/plugins/bell-schedule"
)

func changesKey(school uuid.UUID) string   { return "changes:" + school.String() }
func publishedKey(school uuid.UUID) string { return "published:" + school.String() }

// Plugin is Bell Schedule.
type Plugin struct {
	plugin.Bundle

	mu       sync.Mutex
	services *plugin.Services
	host     plugin.Host
	// Now is the clock. Tests replace it.
	Now        func() time.Time
	automation []byte
}

var (
	_ plugin.Initializer        = (*Plugin)(nil)
	_ plugin.ServiceConsumer    = (*Plugin)(nil)
	_ plugin.InstanceValidator  = (*Plugin)(nil)
	_ plugin.InstanceProjector  = (*Plugin)(nil)
	_ plugin.InstanceDemoSeeder = (*Plugin)(nil)
	_ plugin.TimerHandler       = (*Plugin)(nil)
	_ plugin.RouteProvider      = (*Plugin)(nil)
	_ plugin.AutomationProvider = (*Plugin)(nil)
)

// New returns the plugin for a bundle.
func New(bundle plugin.Bundle, automation []byte) *Plugin {
	return &Plugin{Bundle: bundle, Now: time.Now, automation: automation}
}

// Automation returns the automation document pluginctl generates.
func (p *Plugin) Automation() []byte { return p.automation }

// Init keeps the host for the audit log.
func (p *Plugin) Init(_ context.Context, host plugin.Host) error {
	p.host = host
	return nil
}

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

// ValidateInstance checks the rules that tie the fields together, then asks
// for an early tick, so a saved schedule reaches screens within seconds.
func (p *Plugin) ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error {
	var config Config
	if err := instance.Decode(&config); err != nil {
		return plugin.Invalidf("the configuration is not valid")
	}
	if err := config.validate(); err != nil {
		return err
	}
	// Without the early tick the schedule publishes at the next hourly one,
	// so a timer that cannot be set never fails a save.
	if services := p.client(); services != nil {
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	return nil
}

// HandleTimer publishes every schedule whose week changed.
func (p *Plugin) HandleTimer(ctx context.Context, timer plugin.Timer) error {
	services := p.client()
	if services == nil {
		return errors.New("bell schedule: no service client")
	}
	if timer.Key != tickKey {
		return nil
	}
	// The next tick is set first, so a failure below never ends the chain.
	if _, err := services.ScheduleTimer(ctx, tickKey, p.Now().Add(tickInterval), nil); err != nil {
		return err
	}
	schools, err := services.ListInstances(ctx, Kind)
	if err != nil {
		return err
	}
	current := make([]uuid.UUID, 0, len(schools))
	var failed error
	for _, school := range schools {
		current = append(current, school.ID)
		if err := p.publish(ctx, services, school.ID, false); err != nil {
			failed = errors.Join(failed, err)
		}
	}
	return errors.Join(failed, forgetDeleted(ctx, services, current))
}

// forgetDeleted deletes the stored values of schedules the previous tick saw
// and this one does not.
func forgetDeleted(ctx context.Context, services *plugin.Services, current []uuid.UUID) error {
	var previous []uuid.UUID
	if err := readJSON(ctx, services, schoolsKey, &previous); err != nil {
		return err
	}
	present := make(map[uuid.UUID]bool, len(current))
	for _, id := range current {
		present[id] = true
	}
	changed := len(previous) != len(current)
	for _, id := range previous {
		if present[id] {
			continue
		}
		changed = true
		for _, key := range []string{changesKey(id), publishedKey(id)} {
			if _, err := services.KVDelete(ctx, key); err != nil {
				return err
			}
		}
	}
	if !changed {
		return nil
	}
	encoded, err := json.Marshal(current)
	if err != nil || len(encoded) > plugin.MaxKVValueBytes {
		return err
	}
	return services.KVSet(ctx, schoolsKey, encoded)
}

func readJSON(ctx context.Context, services *plugin.Services, key string, out any) error {
	raw, err := services.KVGet(ctx, key)
	if errors.Is(err, plugin.ErrKVNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	// An unreadable value counts as missing; the next write replaces it.
	_ = json.Unmarshal(raw, out)
	return nil
}

// publication is what the last publication of a feed wrote. The revision
// tells a digest that a slower, older publication stored after a newer one.
type publication struct {
	Digest   string    `json:"digest"`
	Revision int64     `json:"revision"`
	At       time.Time `json:"at"`
}

// publish brings one schedule's feed up to date. It reads the feed revision
// before the configuration and the changes, so a publication that raced a
// newer one loses and reads again. Without force it writes nothing when the
// records are the ones recently published.
func (p *Plugin) publish(ctx context.Context, services *plugin.Services, school uuid.UUID, force bool) error {
	var conflict error
	for range 4 {
		revision, err := services.FeedRevision(ctx, Feed, school)
		if err != nil {
			return err
		}
		instance, err := services.ReadInstance(ctx, Kind, school)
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
		changes := map[string]DayChange{}
		if err := readJSON(ctx, services, changesKey(school), &changes); err != nil {
			return err
		}
		now := p.Now()
		records := []plugin.FeedRecord{}
		if instance.Enabled {
			records = config.records(config.Days(now, publishedDays, changes))
		}
		digest, err := digestOf(records)
		if err != nil {
			return err
		}
		if !force && revision > 0 {
			var last publication
			if err := readJSON(ctx, services, publishedKey(school), &last); err != nil {
				return err
			}
			if last.Revision == revision && last.Digest == digest && now.Sub(last.At) < refreshAfter {
				return nil
			}
		}
		until := now.AddDate(0, 0, publishedDays-1)
		published, err := services.PublishFeed(ctx, plugin.FeedPublication{Feed: Feed, Instance: school, Replaces: revision, Records: records, ValidUntil: &until})
		if errors.Is(err, plugin.ErrFeedConflict) {
			conflict = err
			continue
		}
		if err != nil {
			return err
		}
		// The bar shows the same bells. Its screens follow before the digest
		// is stored, so a failure here is tried again at the next tick.
		if config.BarEnabled {
			if err := p.refreshBar(ctx, school); err != nil {
				return err
			}
		}
		encoded, err := json.Marshal(publication{Digest: digest, Revision: published.Revision, At: now})
		if err != nil {
			return err
		}
		return services.KVSet(ctx, publishedKey(school), encoded)
	}
	return conflict
}

func digestOf(records []plugin.FeedRecord) (string, error) {
	encoded, err := json.Marshal(records)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

// Routes registers the overview and the staff day change.
func (p *Plugin) Routes(r plugin.Router) {
	r.Handle(http.MethodGet, basePath+"/overview", plugin.AccessViewer, p.overview)
	r.Handle(http.MethodPut, basePath+"/schools/{id}/days/{date}", plugin.AccessCapability("change_day"), p.changeDay)
	r.Handle(http.MethodDelete, basePath+"/schools/{id}/days/{date}", plugin.AccessCapability("change_day"), p.clearDay)
}

// SchoolOverview is one schedule and its next seven days.
type SchoolOverview struct {
	ID       uuid.UUID `json:"id"`
	Name     string    `json:"name"`
	Enabled  bool      `json:"enabled"`
	Timezone string    `json:"timezone"`
	DayTypes []string  `json:"dayTypes"`
	Days     []Day     `json:"days"`
}

func (p *Plugin) readSchool(ctx context.Context, services *plugin.Services, id uuid.UUID) (plugin.OwnInstance, Config, error) {
	instance, err := services.ReadInstance(ctx, Kind, id)
	if errors.Is(err, plugin.ErrInstanceNotFound) {
		return instance, Config{}, plugin.ErrNotFound
	}
	if err != nil {
		return instance, Config{}, err
	}
	var config Config
	err = instance.Decode(&config)
	return instance, config, err
}

func (p *Plugin) describe(ctx context.Context, services *plugin.Services, id uuid.UUID) (SchoolOverview, error) {
	instance, config, err := p.readSchool(ctx, services, id)
	if err != nil {
		return SchoolOverview{}, err
	}
	changes := map[string]DayChange{}
	if err := readJSON(ctx, services, changesKey(id), &changes); err != nil {
		return SchoolOverview{}, err
	}
	names := make([]string, 0, len(config.DayTypes))
	for _, dayType := range config.DayTypes {
		names = append(names, dayType.Name)
	}
	return SchoolOverview{ID: id, Name: instance.Name, Enabled: instance.Enabled, Timezone: config.Timezone,
		DayTypes: names, Days: config.Days(p.Now(), 7, changes)}, nil
}

func (p *Plugin) overview(w http.ResponseWriter, r *http.Request) error {
	services := p.client()
	if services == nil {
		return plugin.ErrNotInstalled
	}
	schools, err := services.ListInstances(r.Context(), Kind)
	if err != nil {
		return err
	}
	items := make([]SchoolOverview, 0, len(schools))
	for _, school := range schools {
		item, err := p.describe(r.Context(), services, school.ID)
		if errors.Is(err, plugin.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		items = append(items, item)
	}
	plugin.WriteData(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
	return nil
}

type changeRequest struct {
	Closed  bool   `json:"closed"`
	DayType string `json:"dayType"`
	Label   string `json:"label"`
}

func (p *Plugin) changeDay(w http.ResponseWriter, r *http.Request) error {
	var body changeRequest
	if err := plugin.DecodeJSONLimit(w, r, &body, 4096); err != nil {
		return err
	}
	body.DayType, body.Label = strings.TrimSpace(body.DayType), strings.TrimSpace(body.Label)
	if body.Closed == (body.DayType != "") {
		return plugin.Invalidf("choose a day type, or close school for the day")
	}
	if utf8.RuneCountInString(body.Label) > 60 {
		return plugin.Invalidf("the name of the day is longer than 60 characters")
	}
	return p.writeChange(w, r, "bell_schedule.day_changed", func(config Config, changes map[string]DayChange, date string) error {
		if !body.Closed {
			dayType, ok := config.dayType(body.DayType)
			if !ok {
				return plugin.Invalidf("the day type %q does not exist", body.DayType)
			}
			body.DayType = dayType.Name
		}
		changes[date] = DayChange{DayType: body.DayType, Label: body.Label}
		return nil
	})
}

func (p *Plugin) clearDay(w http.ResponseWriter, r *http.Request) error {
	return p.writeChange(w, r, "bell_schedule.day_restored", func(_ Config, changes map[string]DayChange, date string) error {
		delete(changes, date)
		return nil
	})
}

// authorizeSchool refuses a person who cannot reach every screen of the
// schedule. The route's capability says they may change a day; this says of
// which school.
func (p *Plugin) authorizeSchool(ctx context.Context, target *plugin.Target) error {
	principal, ok := plugin.PrincipalFrom(ctx)
	if !ok || target == nil || p.host.DB == nil || p.host.ScreenAccess == nil {
		return plugin.ErrOutOfScope
	}
	return pgx.BeginFunc(ctx, p.host.DB, func(tx pgx.Tx) error {
		return p.host.ScreenAccess.AuthorizeReachInTx(ctx, tx, principal, *target)
	})
}

// writeChange applies one edit to the staff changes of a schedule with a
// compare-and-set, so two people at two desks never lose each other's day,
// then publishes at once.
func (p *Plugin) writeChange(w http.ResponseWriter, r *http.Request, action string, edit func(Config, map[string]DayChange, string) error) error {
	ctx := r.Context()
	services := p.client()
	if services == nil {
		return plugin.ErrNotInstalled
	}
	id, err := plugin.PathUUID(r, "id")
	if err != nil {
		return err
	}
	instance, config, err := p.readSchool(ctx, services, id)
	if err != nil {
		return err
	}
	if err := p.authorizeSchool(ctx, instance.Target); err != nil {
		return err
	}
	date := r.PathValue("date")
	today := p.Now().In(config.location()).Format(dateLayout)
	if _, err := time.Parse(dateLayout, date); err != nil || date < today || daysBetween(today, date) > changeHorizonDays {
		return plugin.Invalidf("choose a day from today to %d days ahead", changeHorizonDays)
	}
	for attempt := 0; ; attempt++ {
		raw, err := services.KVGet(ctx, changesKey(id))
		if errors.Is(err, plugin.ErrKVNotFound) {
			raw = nil
		} else if err != nil {
			return err
		}
		changes := map[string]DayChange{}
		_ = json.Unmarshal(raw, &changes)
		for past := range changes {
			if past < today {
				delete(changes, past)
			}
		}
		if err := edit(config, changes, date); err != nil {
			return err
		}
		encoded, err := json.Marshal(changes)
		if err != nil {
			return err
		}
		swapped, err := services.KVCompareAndSet(ctx, changesKey(id), raw, encoded)
		if err != nil {
			return err
		}
		if swapped {
			break
		}
		if attempt == 4 {
			return &plugin.APIError{Status: http.StatusConflict, Code: "bell_schedule_busy", Message: "Someone else changed this schedule. Try again."}
		}
	}
	p.audit(ctx, action, id, instance.Name, date)
	if err := p.publish(ctx, services, id, true); err != nil {
		// The change is stored. The tick publishes it if this cannot.
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	overview, err := p.describe(ctx, services, id)
	if err != nil {
		return err
	}
	plugin.WriteData(w, http.StatusOK, overview)
	return nil
}

func (p *Plugin) audit(ctx context.Context, action string, id uuid.UUID, name, date string) {
	if p.host.DB == nil || p.host.Audit == nil {
		return
	}
	principal, _ := plugin.PrincipalFrom(ctx)
	tx, err := p.host.DB.Begin(ctx)
	if err == nil {
		defer func() { _ = tx.Rollback(ctx) }()
		if err = p.host.Audit.RecordInTx(ctx, tx, plugin.AuditEvent{UserID: principal.UserID, Action: action,
			ResourceType: "bell_schedule", ResourceID: id.String(), ResourceName: name, Metadata: map[string]any{"date": date}}); err == nil {
			err = tx.Commit(ctx)
		}
	}
	if err != nil && p.host.Logger != nil {
		p.host.Logger.Error("bell schedule audit failed", "error", err)
	}
}
