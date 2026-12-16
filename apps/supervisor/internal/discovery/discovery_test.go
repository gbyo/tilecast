package discovery

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeAvahi is an in-memory Avahi daemon. Published records are visible
// as a list of names, like avahi-browse would show them.
type fakeAvahi struct {
	mu        sync.Mutex
	running   bool
	taken     map[string]bool // names other hosts already use
	published map[string]Advertisement
	restarts  chan struct{}
	dials     int
	dialErr   error
	collideOn map[string]bool // names that collide only after commit
}

func newFakeAvahi() *fakeAvahi {
	return &fakeAvahi{running: true, taken: map[string]bool{}, published: map[string]Advertisement{}, restarts: make(chan struct{}, 1), collideOn: map[string]bool{}}
}

func (f *fakeAvahi) dial(context.Context) (Bus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dials++
	if f.dialErr != nil {
		return nil, f.dialErr
	}
	return &fakeBus{avahi: f}, nil
}

func (f *fakeAvahi) records() map[string]Advertisement {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := map[string]Advertisement{}
	for name, ad := range f.published {
		out[name] = ad
	}
	return out
}

// restart drops every record, as a restarted daemon has none.
func (f *fakeAvahi) restart() {
	f.mu.Lock()
	f.published = map[string]Advertisement{}
	f.mu.Unlock()
	select {
	case f.restarts <- struct{}{}:
	default:
	}
}

type fakeBus struct{ avahi *fakeAvahi }

func (b *fakeBus) Running(context.Context) (bool, error) {
	b.avahi.mu.Lock()
	defer b.avahi.mu.Unlock()
	return b.avahi.running, nil
}

func (b *fakeBus) NewGroup(context.Context) (Group, error) {
	return &fakeGroup{avahi: b.avahi, states: make(chan int32, 4)}, nil
}

func (b *fakeBus) AlternativeName(_ context.Context, name string) (string, error) {
	if i := strings.LastIndex(name, " #"); i > 0 {
		var n int
		for _, r := range name[i+2:] {
			n = n*10 + int(r-'0')
		}
		return name[:i] + " #" + string(rune('0'+n+1)), nil
	}
	return name + " #2", nil
}

func (b *fakeBus) Restarts() <-chan struct{} { return b.avahi.restarts }
func (b *fakeBus) Close() error              { return nil }

type fakeGroup struct {
	avahi  *fakeAvahi
	states chan int32
	ad     *Advertisement
}

func (g *fakeGroup) AddService(_ context.Context, ad Advertisement) error {
	g.avahi.mu.Lock()
	defer g.avahi.mu.Unlock()
	if g.avahi.taken[ad.Name] {
		return ErrCollision
	}
	g.ad = &ad
	return nil
}

func (g *fakeGroup) Commit(context.Context) error {
	g.avahi.mu.Lock()
	defer g.avahi.mu.Unlock()
	if g.avahi.collideOn[g.ad.Name] {
		g.states <- GroupCollision
		return nil
	}
	g.avahi.published[g.ad.Name] = *g.ad
	g.states <- GroupEstablished
	return nil
}

func (g *fakeGroup) States() <-chan int32 { return g.states }

func (g *fakeGroup) Free(context.Context) error {
	g.avahi.mu.Lock()
	defer g.avahi.mu.Unlock()
	if g.ad != nil {
		if current, ok := g.avahi.published[g.ad.Name]; ok && current == *g.ad {
			delete(g.avahi.published, g.ad.Name)
		}
	}
	return nil
}

func testAd() Advertisement {
	return Advertisement{
		InterfaceIndex: 2, Interface: "eth0", Name: InstanceName("Springfield Library"), Port: 8080,
		BaseURL: "http://192.168.1.10:8080", InstallationID: "7d1c2f0e-5b1a-4f4e-9a55-0c8c1c9a3a10",
	}
}

func startAdvertiser(t *testing.T, avahi *fakeAvahi) (*Advertiser, context.CancelFunc) {
	t.Helper()
	advertiser := NewAdvertiser(avahi.dial, slog.New(slog.NewTextHandler(io.Discard, nil)))
	advertiser.retry = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { advertiser.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return advertiser, cancel
}

func eventually(t *testing.T, what string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if check() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestOptionalStudioOrigin(t *testing.T) {
	ad := testAd()
	for _, origin := range []string{ad.BaseURL, "http://example.org", "https://user@example.org", "https://example.org/?token=x", "https://" + strings.Repeat("a", 237)} {
		ad.StudioURL = origin
		if len(ad.TXT()) != 4 {
			t.Fatalf("unexpected Studio hint for %q", origin)
		}
	}
	ad.StudioURL = "https://studio.example.org:8443"
	txt := ad.TXT()
	if len(txt) != 5 || string(txt[4]) != "studio-url="+ad.StudioURL || string(txt[1]) != "base-url=http://192.168.1.10:8080" {
		t.Fatalf("unexpected TXT: %q", txt)
	}
}

func TestAdvertisementKeepsTheServerRecordContract(t *testing.T) {
	txt := testAd().TXT()
	want := []string{"path=/api/v1/system/identity", "base-url=http://192.168.1.10:8080", "installation-id=7d1c2f0e-5b1a-4f4e-9a55-0c8c1c9a3a10", "api-version=v1"}
	for i, entry := range txt {
		if string(entry) != want[i] {
			t.Fatalf("TXT[%d] = %q, want %q", i, entry, want[i])
		}
	}
	if ServiceType != "_tilecast._tcp" {
		t.Fatal("the service type changed")
	}
	if name := InstanceName(strings.Repeat("Ü", 60)); len(name) > 63 {
		t.Fatalf("instance name is %d bytes", len(name))
	}
}

func TestAdvertiserPublishesWithdrawsAndUpdates(t *testing.T) {
	avahi := newFakeAvahi()
	advertiser, _ := startAdvertiser(t, avahi)
	if advertiser.Health().State != StateDisabled {
		t.Fatal("advertising before Set")
	}
	ad := testAd()
	advertiser.Set(&ad)
	eventually(t, "advertising", func() bool { return advertiser.Health().State == StateAdvertising })
	// A change signal buffered before Run started makes the advertiser withdraw
	// and publish the record again right after it first reports advertising,
	// so wait for the record instead of reading it once.
	eventually(t, "published record", func() bool {
		got := avahi.records()[ad.Name]
		return got.BaseURL == "http://192.168.1.10:8080" && got.InterfaceIndex == 2
	})

	// A DHCP address change replaces the record.
	changed := ad
	changed.BaseURL = "http://192.168.1.44:8080"
	advertiser.Set(&changed)
	eventually(t, "updated record", func() bool { return avahi.records()[ad.Name].BaseURL == changed.BaseURL })

	advertiser.Set(nil)
	eventually(t, "withdrawn record", func() bool { return len(avahi.records()) == 0 })
	eventually(t, "disabled", func() bool { return advertiser.Health().State == StateDisabled })
}

func TestAdvertiserRenamesOnConflictAndKeepsTheName(t *testing.T) {
	avahi := newFakeAvahi()
	ad := testAd()
	avahi.taken[ad.Name] = true
	advertiser, _ := startAdvertiser(t, avahi)
	advertiser.Set(&ad)
	eventually(t, "renamed", func() bool {
		health := advertiser.Health()
		return health.State == StateAdvertising && health.Renamed
	})
	if _, ok := avahi.records()[ad.Name+" #2"]; !ok {
		t.Fatalf("records = %v", avahi.records())
	}
	dials := avahi.dials
	// A periodic refresh with the same request keeps the alternative.
	again := ad
	advertiser.Set(&again)
	time.Sleep(50 * time.Millisecond)
	if len(avahi.records()) != 1 || avahi.dials != dials {
		t.Fatalf("refresh re-registered: %v", avahi.records())
	}
}

func TestAdvertiserRenamesOnLateCollision(t *testing.T) {
	avahi := newFakeAvahi()
	ad := testAd()
	avahi.collideOn[ad.Name] = true
	advertiser, _ := startAdvertiser(t, avahi)
	advertiser.Set(&ad)
	eventually(t, "renamed after collision", func() bool {
		_, ok := avahi.records()[ad.Name+" #2"]
		return ok && advertiser.Health().State == StateAdvertising
	})
}

func TestAdvertiserRecoversWhenAvahiRestarts(t *testing.T) {
	avahi := newFakeAvahi()
	advertiser, _ := startAdvertiser(t, avahi)
	ad := testAd()
	advertiser.Set(&ad)
	eventually(t, "advertising", func() bool { return len(avahi.records()) == 1 })
	avahi.restart()
	eventually(t, "registered again", func() bool { return len(avahi.records()) == 1 && advertiser.Health().State == StateAdvertising })
}

func TestAdvertiserReportsUnavailableAvahi(t *testing.T) {
	avahi := newFakeAvahi()
	avahi.dialErr = errors.New("dial unix /run/dbus/system_bus_socket: no such file")
	advertiser, _ := startAdvertiser(t, avahi)
	ad := testAd()
	advertiser.Set(&ad)
	eventually(t, "unavailable", func() bool { return advertiser.Health().State == StateUnavailable })
	if !strings.Contains(advertiser.Health().Detail, "not reachable") {
		t.Fatalf("detail = %q", advertiser.Health().Detail)
	}
	avahi.mu.Lock()
	avahi.dialErr = nil
	avahi.running = false
	avahi.mu.Unlock()
	eventually(t, "not running", func() bool { return strings.Contains(advertiser.Health().Detail, "not running") })
	avahi.mu.Lock()
	avahi.running = true
	avahi.mu.Unlock()
	avahi.restart()
	eventually(t, "advertising", func() bool { return advertiser.Health().State == StateAdvertising })
}
