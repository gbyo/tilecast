// Package server is Now Serving's server contribution on Plugin Manifest
// API 3. The host stores the queues, where each one stands, and the feed.
// This package decides which number comes next and publishes the calls.
package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

const (
	// Kind is the one instance kind, a queue of numbers.
	Kind = "queue"
	// Feed is the published feed.
	Feed = "calls"

	tickKey      = "tick"
	tickInterval = time.Hour
	// refreshAfter republishes unchanged records, so Content Health, which
	// waits two days, does not report a quiet queue as broken.
	refreshAfter = 12 * time.Hour
	queuesKey    = "queues"
	basePath     = "/plugins/now-serving"
)

func stateKey(queue uuid.UUID) string     { return "state:" + queue.String() }
func publishedKey(queue uuid.UUID) string { return "published:" + queue.String() }

// Plugin is Now Serving.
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
// for an early tick, so a new queue has a Data Source within seconds.
func (p *Plugin) ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error {
	var config Config
	if err := instance.Decode(&config); err != nil {
		return plugin.Invalidf("the configuration is not valid")
	}
	if err := config.validate(); err != nil {
		return err
	}
	// Without the early tick the queue publishes at the next hourly one, so
	// a timer that cannot be set never fails a save.
	if services := p.client(); services != nil {
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	return nil
}

// HandleTimer publishes every queue whose calls changed. It runs each hour
// and at the midnight of a queue that starts over, so screens clear.
func (p *Plugin) HandleTimer(ctx context.Context, timer plugin.Timer) error {
	services := p.client()
	if services == nil {
		return errors.New("now serving: no service client")
	}
	if timer.Key != tickKey {
		return nil
	}
	// The next tick is set first, so a failure below never ends the chain.
	now := p.Now()
	next := now.Add(tickInterval)
	if _, err := services.ScheduleTimer(ctx, tickKey, next, nil); err != nil {
		return err
	}
	queues, err := services.ListInstances(ctx, Kind)
	if err != nil {
		return err
	}
	current := make([]uuid.UUID, 0, len(queues))
	earliest := next
	var failed error
	for _, queue := range queues {
		current = append(current, queue.ID)
		if _, config, err := p.readQueue(ctx, services, queue.ID); err == nil && config.ResetDaily {
			local := now.In(config.location())
			midnight := time.Date(local.Year(), local.Month(), local.Day()+1, 0, 0, 1, 0, local.Location())
			if midnight.Before(earliest) {
				earliest = midnight
			}
		}
		if err := p.publish(ctx, services, queue.ID); err != nil {
			failed = errors.Join(failed, err)
		}
	}
	if earliest.Before(next) {
		if _, err := services.ScheduleTimer(ctx, tickKey, earliest, nil); err != nil {
			failed = errors.Join(failed, err)
		}
	}
	return errors.Join(failed, forgetDeleted(ctx, services, current))
}

// forgetDeleted deletes the stored values of queues the previous tick saw
// and this one does not.
func forgetDeleted(ctx context.Context, services *plugin.Services, current []uuid.UUID) error {
	var previous []uuid.UUID
	if _, err := readJSON(ctx, services, queuesKey, &previous); err != nil {
		return err
	}
	changed := len(previous) != len(current)
	for _, id := range previous {
		if slices.Contains(current, id) {
			continue
		}
		changed = true
		for _, key := range []string{stateKey(id), publishedKey(id)} {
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
	return services.KVSet(ctx, queuesKey, encoded)
}

// readJSON decodes a stored value and returns its bytes for a
// compare-and-set, or nil when the key does not exist.
func readJSON(ctx context.Context, services *plugin.Services, key string, out any) ([]byte, error) {
	raw, err := services.KVGet(ctx, key)
	if errors.Is(err, plugin.ErrKVNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// An unreadable value counts as missing; the next write replaces it.
	_ = json.Unmarshal(raw, out)
	return raw, nil
}

// publication is what the last publication of a feed wrote. The revision
// tells a digest that a slower, older publication stored after a newer one.
type publication struct {
	Digest   string    `json:"digest"`
	Revision int64     `json:"revision"`
	At       time.Time `json:"at"`
}

// publish brings one queue's feed up to date. It reads the feed revision
// before the state, so of two counters that call at once the publication
// with the older state loses and reads again. It writes nothing when the
// records are the ones recently published.
func (p *Plugin) publish(ctx context.Context, services *plugin.Services, queue uuid.UUID) error {
	var conflict error
	for range 6 {
		revision, err := services.FeedRevision(ctx, Feed, queue)
		if err != nil {
			return err
		}
		instance, config, err := p.readQueue(ctx, services, queue)
		if errors.Is(err, plugin.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		var state State
		if _, err := readJSON(ctx, services, stateKey(queue), &state); err != nil {
			return err
		}
		records := []plugin.FeedRecord{}
		if instance.Enabled {
			records = state.current(config, p.Now()).records()
		}
		encoded, err := json.Marshal(records)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(encoded)
		digest := hex.EncodeToString(sum[:])
		if revision > 0 {
			var last publication
			if _, err := readJSON(ctx, services, publishedKey(queue), &last); err != nil {
				return err
			}
			if last.Revision == revision && last.Digest == digest && p.Now().Sub(last.At) < refreshAfter {
				return nil
			}
		}
		published, err := services.PublishFeed(ctx, plugin.FeedPublication{Feed: Feed, Instance: queue, Replaces: revision, Records: records})
		if errors.Is(err, plugin.ErrFeedConflict) {
			conflict = err
			continue
		}
		if err != nil {
			return err
		}
		stored, err := json.Marshal(publication{Digest: digest, Revision: published.Revision, At: p.Now()})
		if err != nil {
			return err
		}
		return services.KVSet(ctx, publishedKey(queue), stored)
	}
	return conflict
}

// Routes registers the overview and the counter actions.
func (p *Plugin) Routes(r plugin.Router) {
	call, reset := plugin.AccessCapability("call"), plugin.AccessCapability("reset")
	r.Handle(http.MethodGet, basePath+"/overview", plugin.AccessViewer, p.overview)
	r.Handle(http.MethodPost, basePath+"/queues/{id}/calls", call, p.call)
	r.Handle(http.MethodPost, basePath+"/queues/{id}/calls/{call}/repeat", call, p.repeat)
	r.Handle(http.MethodDelete, basePath+"/queues/{id}/calls/{call}", call, p.undo)
	r.Handle(http.MethodPut, basePath+"/queues/{id}/next", reset, p.setNext)
}

// QueueOverview is one queue and where it stands.
type QueueOverview struct {
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	Enabled     bool      `json:"enabled"`
	Counters    []string  `json:"counters"`
	Next        string    `json:"next"`
	NextNumber  int       `json:"nextNumber"`
	FirstNumber int       `json:"firstNumber"`
	LastNumber  int       `json:"lastNumber"`
	Calls       []Call    `json:"calls"`
}

func (p *Plugin) readQueue(ctx context.Context, services *plugin.Services, id uuid.UUID) (plugin.OwnInstance, Config, error) {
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

func overviewOf(instance plugin.OwnInstance, config Config, state State) QueueOverview {
	counters := config.Counters
	if counters == nil {
		counters = []string{}
	}
	return QueueOverview{ID: instance.ID, Name: instance.Name, Enabled: instance.Enabled, Counters: counters,
		Next: config.ticket(state.Next), NextNumber: state.Next, FirstNumber: config.FirstNumber, LastNumber: config.LastNumber, Calls: state.Calls}
}

func (p *Plugin) overview(w http.ResponseWriter, r *http.Request) error {
	services := p.client()
	if services == nil {
		return plugin.ErrNotInstalled
	}
	queues, err := services.ListInstances(r.Context(), Kind)
	if err != nil {
		return err
	}
	items := make([]QueueOverview, 0, len(queues))
	for _, queue := range queues {
		instance, config, err := p.readQueue(r.Context(), services, queue.ID)
		if errors.Is(err, plugin.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		var state State
		if _, err := readJSON(r.Context(), services, stateKey(queue.ID), &state); err != nil {
			return err
		}
		items = append(items, overviewOf(instance, config, state.current(config, p.Now())))
	}
	plugin.WriteData(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
	return nil
}

type callRequest struct {
	Counter string `json:"counter"`
	Ticket  string `json:"ticket"`
}

// call calls the next number, or the one staff typed. A typed number leaves
// the queue where it is.
func (p *Plugin) call(w http.ResponseWriter, r *http.Request) error {
	var body callRequest
	if err := plugin.DecodeJSONLimit(w, r, &body, 1024); err != nil {
		return err
	}
	ticket := strings.Join(strings.Fields(body.Ticket), " ")
	if utf8.RuneCountInString(ticket) > maxTicket {
		return plugin.Invalidf("a number has at most %d characters", maxTicket)
	}
	return p.change(w, r, func(config Config, state *State, now time.Time) error {
		counter := strings.TrimSpace(body.Counter)
		if len(config.Counters) == 0 && counter != "" || len(config.Counters) > 0 && !slices.Contains(config.Counters, counter) {
			return plugin.Invalidf("choose a counter of this queue")
		}
		next := Call{ID: uuid.New(), Ticket: ticket, Counter: counter, At: now}
		if ticket == "" {
			number := state.Next
			next.Number, next.Ticket = &number, config.ticket(number)
			state.Next = config.following(number)
		}
		state.add(next, config.Counters)
		return nil
	}, nil)
}

// repeat calls a number again, at the counter that called it.
func (p *Plugin) repeat(w http.ResponseWriter, r *http.Request) error {
	id, err := plugin.PathUUID(r, "call")
	if err != nil {
		return err
	}
	return p.change(w, r, func(config Config, state *State, now time.Time) error {
		at := state.find(id)
		if at < 0 {
			return plugin.ErrNotFound
		}
		again := state.Calls[at]
		again.At = now
		state.Calls = slices.Delete(state.Calls, at, at+1)
		state.add(again, config.Counters)
		return nil
	}, nil)
}

// undo takes a call back. The number is called again next when no other
// counter has moved the queue on since.
func (p *Plugin) undo(w http.ResponseWriter, r *http.Request) error {
	id, err := plugin.PathUUID(r, "call")
	if err != nil {
		return err
	}
	return p.change(w, r, func(config Config, state *State, _ time.Time) error {
		at := state.find(id)
		if at < 0 {
			return plugin.ErrNotFound
		}
		if number := state.Calls[at].Number; number != nil && config.contains(*number) && config.following(*number) == state.Next {
			state.Next = *number
		}
		state.Calls = slices.Delete(state.Calls, at, at+1)
		return nil
	}, nil)
}

type nextRequest struct {
	Number int  `json:"number"`
	Clear  bool `json:"clear"`
}

// setNext moves the queue to a number, and clears the screens when asked.
func (p *Plugin) setNext(w http.ResponseWriter, r *http.Request) error {
	var body nextRequest
	if err := plugin.DecodeJSONLimit(w, r, &body, 1024); err != nil {
		return err
	}
	return p.change(w, r, func(config Config, state *State, _ time.Time) error {
		if !config.contains(body.Number) {
			return plugin.Invalidf("choose a number from %d to %d", config.FirstNumber, config.LastNumber)
		}
		state.Next = body.Number
		if body.Clear {
			state.Calls = []Call{}
		}
		return nil
	}, func(ctx context.Context, instance plugin.OwnInstance) {
		p.audit(ctx, instance, map[string]any{"number": body.Number, "cleared": body.Clear})
	})
}

// change applies one edit to a queue with a compare-and-set, so two counters
// never call the same number, then publishes at once.
func (p *Plugin) change(w http.ResponseWriter, r *http.Request, edit func(Config, *State, time.Time) error, done func(context.Context, plugin.OwnInstance)) error {
	ctx := r.Context()
	services := p.client()
	if services == nil {
		return plugin.ErrNotInstalled
	}
	id, err := plugin.PathUUID(r, "id")
	if err != nil {
		return err
	}
	instance, config, err := p.readQueue(ctx, services, id)
	if err != nil {
		return err
	}
	if !instance.Enabled {
		return &plugin.APIError{Status: http.StatusConflict, Code: "now_serving_queue_off", Message: "This queue is turned off."}
	}
	var state State
	for attempt := 0; ; attempt++ {
		var stored State
		raw, err := readJSON(ctx, services, stateKey(id), &stored)
		if err != nil {
			return err
		}
		now := p.Now()
		state = stored.current(config, now)
		if err := edit(config, &state, now.UTC().Truncate(time.Second)); err != nil {
			return err
		}
		encoded, err := json.Marshal(state)
		if err != nil {
			return err
		}
		swapped, err := services.KVCompareAndSet(ctx, stateKey(id), raw, encoded)
		if err != nil {
			return err
		}
		if swapped {
			break
		}
		// Every retry means that another counter's call went through, so a
		// long run of them needs more counters than a queue can have.
		if attempt == 30 {
			return &plugin.APIError{Status: http.StatusConflict, Code: "now_serving_busy", Message: "Other counters are calling numbers. Try again."}
		}
	}
	if done != nil {
		done(ctx, instance)
	}
	if err := p.publish(ctx, services, id); err != nil {
		// The call is stored. The tick publishes it if this cannot.
		_, _ = services.ScheduleTimer(ctx, tickKey, p.Now().Add(2*time.Second), nil)
	}
	plugin.WriteData(w, http.StatusOK, overviewOf(instance, config, state))
	return nil
}

func (p *Plugin) audit(ctx context.Context, instance plugin.OwnInstance, metadata map[string]any) {
	if p.host.DB == nil || p.host.Audit == nil {
		return
	}
	principal, _ := plugin.PrincipalFrom(ctx)
	tx, err := p.host.DB.Begin(ctx)
	if err == nil {
		defer func() { _ = tx.Rollback(ctx) }()
		if err = p.host.Audit.RecordInTx(ctx, tx, plugin.AuditEvent{UserID: principal.UserID, Action: "now_serving.next_changed",
			ResourceType: "now_serving_queue", ResourceID: instance.ID.String(), ResourceName: instance.Name, Metadata: metadata}); err == nil {
			err = tx.Commit(ctx)
		}
	}
	if err != nil && p.host.Logger != nil {
		p.host.Logger.Error("now serving audit failed", "error", err)
	}
}
