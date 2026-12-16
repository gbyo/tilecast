// Package discovery advertises a Managed installation on the local network
// through the Avahi daemon of the host (DNS-SD over mDNS).
//
// The record is the one Tilecast Server publishes with zeroconf in a
// Container installation: service type _tilecast._tcp in domain local.,
// with the TXT keys path, base-url, installation-id, and api-version.
// Players already understand it. In a Managed installation the Server
// does not advertise (TILECAST_MDNS_ENABLED is false), so there is exactly
// one advertiser, and base-url is the local Player address, not the public
// Studio origin.
//
// Discovery is optional. When Avahi or multicast is unavailable, Players
// still connect with an address an administrator types.
package discovery

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// ServiceType is the DNS-SD service type of Tilecast.
const ServiceType = "_tilecast._tcp"

// IdentityPath is the path of the installation identity.
const IdentityPath = "/api/v1/system/identity"

// Entry group states that Avahi reports.
const (
	GroupUncommitted int32 = 0
	GroupRegistering int32 = 1
	GroupEstablished int32 = 2
	GroupCollision   int32 = 3
	GroupFailure     int32 = 4
)

// States of the advertiser.
const (
	StateDisabled     = "disabled"
	StateStarting     = "starting"
	StateAdvertising  = "advertising"
	StateUnavailable  = "unavailable"
	StateFailed       = "failed"
	StateNotAvailable = "not-advertised"
)

// Advertisement is one service record.
type Advertisement struct {
	// InterfaceIndex restricts the record to one host interface.
	InterfaceIndex int32
	Interface      string
	Name           string
	Port           uint16
	BaseURL        string
	StudioURL      string
	InstallationID string
}

// TXT returns the record data, in the order Tilecast Server writes it.
func (a Advertisement) TXT() [][]byte {
	txt := [][]byte{
		[]byte("path=" + IdentityPath),
		[]byte("base-url=" + strings.TrimRight(a.BaseURL, "/")),
		[]byte("installation-id=" + a.InstallationID),
		[]byte("api-version=v1"),
	}
	// Each DNS-SD string has a one-byte length, including the key.
	if a.StudioURL != "" && a.StudioURL != a.BaseURL && len("studio-url="+a.StudioURL) <= 255 {
		u, err := url.Parse(a.StudioURL)
		if err == nil && u.Scheme == "https" && u.Hostname() != "" && a.StudioURL == "https://"+u.Host {
			txt = append(txt, []byte("studio-url="+a.StudioURL))
		}
	}
	return txt
}

// InstanceName is the DNS-SD instance name for an organization. A label
// holds at most 63 bytes.
func InstanceName(organization string) string {
	name := strings.TrimSpace("Tilecast - " + strings.Join(strings.Fields(organization), " "))
	for len(name) > 63 {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return strings.TrimSpace(name)
}

// Bus is the part of the Avahi D-Bus API the advertiser uses.
type Bus interface {
	// Running reports whether the Avahi server is running.
	Running(ctx context.Context) (bool, error)
	NewGroup(ctx context.Context) (Group, error)
	AlternativeName(ctx context.Context, name string) (string, error)
	// Restarts receives a value whenever the Avahi daemon appears or
	// disappears on the bus.
	Restarts() <-chan struct{}
	Close() error
}

// Group is one Avahi entry group.
type Group interface {
	AddService(ctx context.Context, ad Advertisement) error
	Commit(ctx context.Context) error
	States() <-chan int32
	Free(ctx context.Context) error
}

// Dialer opens the bus.
type Dialer func(ctx context.Context) (Bus, error)

// Health is the advertiser status for diagnostics.
type Health struct {
	State string `json:"state"`
	// Name is the instance name in use, which differs from the requested
	// one after a name conflict.
	Name      string    `json:"name,omitempty"`
	Interface string    `json:"interface,omitempty"`
	BaseURL   string    `json:"baseUrl,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	Renamed   bool      `json:"renamed,omitempty"`
	Since     time.Time `json:"since"`
}

// Advertiser keeps one advertisement registered with Avahi. It reconnects
// when Avahi restarts, renames on conflicts, and withdraws the record when
// the advertisement is cleared.
type Advertiser struct {
	dial   Dialer
	logger *slog.Logger
	now    func() time.Time
	retry  time.Duration

	mu      sync.Mutex
	desired *Advertisement
	// alternative is the name Avahi offered after a conflict with the
	// requested name. It stays in use while the request is unchanged, so a
	// refresh does not reintroduce the conflict.
	alternative string
	health      Health
	changed     chan struct{}
}

// NewAdvertiser returns an advertiser that is disabled until Set.
func NewAdvertiser(dial Dialer, logger *slog.Logger) *Advertiser {
	a := &Advertiser{dial: dial, logger: logger, now: time.Now, retry: 30 * time.Second, changed: make(chan struct{}, 1)}
	a.health = Health{State: StateDisabled, Since: a.now().UTC()}
	return a
}

// Set replaces the advertisement. Nil withdraws it.
func (a *Advertiser) Set(ad *Advertisement) {
	a.mu.Lock()
	same := (a.desired == nil && ad == nil) || (a.desired != nil && ad != nil && *a.desired == *ad)
	if !same {
		if ad != nil {
			copy := *ad
			if a.desired == nil || a.desired.Name != copy.Name {
				a.alternative = ""
			}
			a.desired = &copy
		} else {
			a.desired = nil
			a.alternative = ""
		}
	}
	a.mu.Unlock()
	if !same {
		select {
		case a.changed <- struct{}{}:
		default:
		}
	}
}

// Disable withdraws the advertisement and reports why.
func (a *Advertiser) Disable(state, detail string) {
	a.Set(nil)
	a.setHealth(Health{State: state, Detail: detail})
}

// Health returns the current status.
func (a *Advertiser) Health() Health {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.health
}

func (a *Advertiser) setHealth(health Health) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.health.State != health.State || a.health.Name != health.Name || a.health.Detail != health.Detail {
		health.Since = a.now().UTC()
	} else {
		health.Since = a.health.Since
	}
	a.health = health
}

func (a *Advertiser) current() *Advertisement {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.desired == nil {
		return nil
	}
	copy := *a.desired
	if a.alternative != "" {
		copy.Name = a.alternative
	}
	return &copy
}

// Run registers the desired advertisement until ctx ends.
func (a *Advertiser) Run(ctx context.Context) {
	for ctx.Err() == nil {
		if a.current() == nil {
			if health := a.Health(); health.State == StateAdvertising || health.State == StateStarting {
				a.setHealth(Health{State: StateDisabled})
			}
			select {
			case <-ctx.Done():
				return
			case <-a.changed:
			}
			continue
		}
		bus, err := a.dial(ctx)
		if err != nil {
			a.unavailable(fmt.Sprintf("The Avahi daemon is not reachable on the system bus: %v", err))
			if !a.wait(ctx, a.retry) {
				return
			}
			continue
		}
		a.session(ctx, bus)
		_ = bus.Close()
	}
}

// session registers while the bus connection lasts. It returns to
// reconnect.
func (a *Advertiser) session(ctx context.Context, bus Bus) {
	for ctx.Err() == nil {
		ad := a.current()
		if ad == nil {
			a.setHealth(Health{State: StateDisabled})
			return
		}
		running, err := bus.Running(ctx)
		if err != nil || !running {
			a.unavailable("The Avahi daemon is not running. Start avahi-daemon to let Players find Tilecast.")
			select {
			case <-ctx.Done():
			case <-bus.Restarts():
			case <-a.changed:
			case <-time.After(a.retry):
			}
			return
		}
		outcome := a.register(ctx, bus, *ad)
		if outcome == outcomeReconnect {
			return
		}
	}
}

type outcome int

const (
	outcomeChanged outcome = iota
	outcomeReconnect
)

func (a *Advertiser) register(ctx context.Context, bus Bus, ad Advertisement) outcome {
	a.setHealth(Health{State: StateStarting, Name: ad.Name, Interface: ad.Interface, BaseURL: ad.BaseURL})
	group, err := bus.NewGroup(ctx)
	if err != nil {
		a.unavailable("Avahi refused a new service group: " + err.Error())
		a.wait(ctx, a.retry)
		return outcomeReconnect
	}
	defer func() {
		freeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// Freeing the group withdraws the record.
		_ = group.Free(freeCtx)
	}()
	name := ad.Name
	renamed := false
	for attempt := 0; attempt < 8; attempt++ {
		ad.Name = name
		if err := group.AddService(ctx, ad); err != nil {
			if isCollision(err) {
				if next, altErr := bus.AlternativeName(ctx, name); altErr == nil {
					name, renamed = next, true
					a.mu.Lock()
					if a.desired != nil {
						a.alternative = next
					}
					a.mu.Unlock()
					continue
				}
			}
			a.failed(ad, "Avahi refused the service record: "+err.Error())
			return a.waitChange(ctx, bus)
		}
		if err := group.Commit(ctx); err != nil {
			a.failed(ad, "Avahi did not publish the service record: "+err.Error())
			return a.waitChange(ctx, bus)
		}
		break
	}
	for {
		select {
		case <-ctx.Done():
			return outcomeReconnect
		case <-a.changed:
			return outcomeChanged
		case <-bus.Restarts():
			a.unavailable("The Avahi daemon restarted. Tilecast registers again.")
			return outcomeReconnect
		case state, ok := <-group.States():
			if !ok {
				return outcomeReconnect
			}
			switch state {
			case GroupEstablished:
				a.mu.Lock()
				renamed = renamed || a.alternative != ""
				a.mu.Unlock()
				a.setHealth(Health{State: StateAdvertising, Name: name, Interface: ad.Interface, BaseURL: ad.BaseURL, Renamed: renamed})
				a.logger.Info("advertising Tilecast with Avahi", "name", name, "interface", ad.Interface, "base_url", ad.BaseURL)
			case GroupCollision:
				next, err := bus.AlternativeName(ctx, name)
				if err != nil {
					a.failed(ad, "Another device uses the name "+name+", and Avahi offered no alternative.")
					return a.waitChange(ctx, bus)
				}
				a.logger.Warn("DNS-SD name conflict; renaming", "name", name, "new_name", next)
				a.mu.Lock()
				if a.desired != nil {
					a.alternative = next
				}
				a.mu.Unlock()
				return outcomeChanged
			case GroupFailure:
				a.failed(ad, "Avahi could not publish the service record.")
				return a.waitChange(ctx, bus)
			}
		}
	}
}

func (a *Advertiser) waitChange(ctx context.Context, bus Bus) outcome {
	select {
	case <-ctx.Done():
		return outcomeReconnect
	case <-a.changed:
		return outcomeChanged
	case <-bus.Restarts():
		return outcomeReconnect
	case <-time.After(a.retry):
		return outcomeChanged
	}
}

func (a *Advertiser) unavailable(detail string) {
	ad := a.current()
	health := Health{State: StateUnavailable, Detail: detail}
	if ad != nil {
		health.Name, health.Interface, health.BaseURL = ad.Name, ad.Interface, ad.BaseURL
	}
	a.setHealth(health)
}

func (a *Advertiser) failed(ad Advertisement, detail string) {
	a.logger.Warn("Avahi advertisement failed", "detail", detail)
	a.setHealth(Health{State: StateFailed, Name: ad.Name, Interface: ad.Interface, BaseURL: ad.BaseURL, Detail: detail})
}

func (a *Advertiser) wait(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-a.changed:
		return true
	case <-time.After(d):
		return true
	}
}

// ErrCollision is the error a Bus returns for a local name conflict.
var ErrCollision = errors.New("the service name is already in use")

func isCollision(err error) bool {
	return errors.Is(err, ErrCollision) || strings.Contains(err.Error(), "org.freedesktop.Avahi.CollisionError")
}
