package discovery

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/godbus/dbus/v5"
)

const (
	avahiName        = "org.freedesktop.Avahi"
	avahiServer      = "org.freedesktop.Avahi.Server"
	avahiEntryGroup  = "org.freedesktop.Avahi.EntryGroup"
	avahiServerState = int32(2) // AVAHI_SERVER_RUNNING
	protocolUnspec   = int32(-1)
)

// DialAvahi connects to the Avahi daemon on the system bus. It uses the
// maintained D-Bus API of Avahi; nothing is linked from Avahi itself.
func DialAvahi(ctx context.Context) (Bus, error) {
	conn, err := dbus.ConnectSystemBus(dbus.WithContext(ctx))
	if err != nil {
		return nil, err
	}
	bus := &avahiBus{conn: conn, signals: make(chan *dbus.Signal, 16), restarts: make(chan struct{}, 1), groups: map[dbus.ObjectPath]chan int32{}}
	if err := conn.AddMatchSignal(dbus.WithMatchInterface("org.freedesktop.DBus"), dbus.WithMatchMember("NameOwnerChanged"), dbus.WithMatchArg(0, avahiName)); err != nil {
		conn.Close()
		return nil, err
	}
	if err := conn.AddMatchSignal(dbus.WithMatchInterface(avahiEntryGroup), dbus.WithMatchMember("StateChanged")); err != nil {
		conn.Close()
		return nil, err
	}
	conn.Signal(bus.signals)
	go bus.dispatch()
	return bus, nil
}

type avahiBus struct {
	conn     *dbus.Conn
	signals  chan *dbus.Signal
	restarts chan struct{}
	mu       sync.Mutex
	groups   map[dbus.ObjectPath]chan int32
}

func (b *avahiBus) dispatch() {
	for signal := range b.signals {
		switch signal.Name {
		case "org.freedesktop.DBus.NameOwnerChanged":
			select {
			case b.restarts <- struct{}{}:
			default:
			}
		case avahiEntryGroup + ".StateChanged":
			if len(signal.Body) == 0 {
				continue
			}
			state, ok := signal.Body[0].(int32)
			if !ok {
				continue
			}
			if channel := b.group(signal.Path); channel != nil {
				select {
				case channel <- state:
				default:
				}
			}
		}
	}
}

func (b *avahiBus) group(path dbus.ObjectPath) chan int32 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.groups[path]
}

func (b *avahiBus) Running(ctx context.Context) (bool, error) {
	var state int32
	if err := b.conn.Object(avahiName, "/").CallWithContext(ctx, avahiServer+".GetState", 0).Store(&state); err != nil {
		return false, err
	}
	return state == avahiServerState, nil
}

func (b *avahiBus) NewGroup(ctx context.Context) (Group, error) {
	var path dbus.ObjectPath
	if err := b.conn.Object(avahiName, "/").CallWithContext(ctx, avahiServer+".EntryGroupNew", 0).Store(&path); err != nil {
		return nil, err
	}
	states := make(chan int32, 8)
	b.mu.Lock()
	b.groups[path] = states
	b.mu.Unlock()
	return &avahiGroup{bus: b, path: path, states: states}, nil
}

func (b *avahiBus) AlternativeName(ctx context.Context, name string) (string, error) {
	var next string
	err := b.conn.Object(avahiName, "/").CallWithContext(ctx, avahiServer+".GetAlternativeServiceName", 0, name).Store(&next)
	if err == nil && next == "" {
		err = errors.New("no alternative name")
	}
	return next, err
}

func (b *avahiBus) Restarts() <-chan struct{} { return b.restarts }

func (b *avahiBus) Close() error { return b.conn.Close() }

type avahiGroup struct {
	bus    *avahiBus
	path   dbus.ObjectPath
	states chan int32
}

func (g *avahiGroup) object() dbus.BusObject { return g.bus.conn.Object(avahiName, g.path) }

func (g *avahiGroup) AddService(ctx context.Context, ad Advertisement) error {
	if ad.InterfaceIndex < 1 {
		return fmt.Errorf("discovery needs a host interface")
	}
	call := g.object().CallWithContext(ctx, avahiEntryGroup+".AddService", 0,
		ad.InterfaceIndex, protocolUnspec, uint32(0), ad.Name, ServiceType, "local", "", ad.Port, ad.TXT())
	if call.Err != nil {
		var dbusErr dbus.Error
		if errors.As(call.Err, &dbusErr) && dbusErr.Name == "org.freedesktop.Avahi.CollisionError" {
			return fmt.Errorf("%w: %v", ErrCollision, call.Err)
		}
	}
	return call.Err
}

func (g *avahiGroup) Commit(ctx context.Context) error {
	return g.object().CallWithContext(ctx, avahiEntryGroup+".Commit", 0).Err
}

func (g *avahiGroup) States() <-chan int32 { return g.states }

func (g *avahiGroup) Free(ctx context.Context) error {
	err := g.object().CallWithContext(ctx, avahiEntryGroup+".Free", 0).Err
	g.bus.mu.Lock()
	delete(g.bus.groups, g.path)
	g.bus.mu.Unlock()
	return err
}
