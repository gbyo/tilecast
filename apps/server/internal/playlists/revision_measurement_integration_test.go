package playlists

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// measuredScreens is the fleet size of the plugin-only revision measurement
// (docs/plugin-state-performance.md).
const measuredScreens = 100

const measuredPluginID = "sample_counter"

// counterPlugin is a test-only Plugin Manifest API 3 plugin. Every screen
// shows one counter value, and Publish changes the value through the host's
// manifest invalidation, as the Server part of a plugin does when its data
// changes.
type counterPlugin struct {
	plugin.Bundle
	host  plugin.Host
	mu    sync.Mutex
	value int
}

var (
	_ plugin.Initializer          = (*counterPlugin)(nil)
	_ plugin.PlayerStateProjector = (*counterPlugin)(nil)
)

func newCounterPlugin() *counterPlugin {
	return &counterPlugin{Bundle: plugin.NewBundle([]byte(`{
  "apiVersion": 3,
  "id": "sample_counter",
  "definitionVersion": 1,
  "name": "Sample Counter",
  "description": "A test plugin that shows one changing value on every screen.",
  "category": "Workflow",
  "icon": "hash",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "counter", "plural": "counters" },
  "server": { "entrypoint": "./plugin.go" },
  "player": {
    "state": [{ "type": "sample_counter", "version": 1 }],
    "runtime": {
      "entrypoint": "./runtime/index.ts",
      "services": { "required": ["player.clock@1"] }
    }
  },
  "docs": { "reference": "docs/plugin-state-performance.md" }
}`), nil)}
}

func (p *counterPlugin) Init(_ context.Context, host plugin.Host) error {
	p.host = host
	return nil
}

func (p *counterPlugin) ProjectPlayerState(_ context.Context, screenID uuid.UUID) ([]plugin.PlayerState, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return []plugin.PlayerState{{ID: screenID, Type: "sample_counter", Version: 1, State: map[string]any{"value": p.value}}}, nil
}

func (p *counterPlugin) Publish(ctx context.Context, value int) error {
	tx, err := p.host.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	after, err := p.host.Manifests.InvalidateAllInTx(ctx, tx, "sample_counter.value")
	if err != nil {
		return err
	}
	p.mu.Lock()
	p.value = value
	p.mu.Unlock()
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	after()
	return nil
}

// latestNotifier keeps a pending notification for each screen, as a Player
// does: a notification that arrives during a fetch causes one more fetch,
// not one fetch for each notification.
type latestNotifier struct{ wake map[uuid.UUID]chan struct{} }

func (n latestNotifier) ManifestChanged(screen uuid.UUID, _ int64) {
	select {
	case n.wake[screen] <- struct{}{}:
	default:
	}
}

// TestMeasurePluginOnlyRevisions measures the existing path of a plugin
// value to the screens: the plugin's Server part bumps every screen, each
// Player is notified, and each Player fetches its manifest. It also
// measures a reconnect, when every Player fetches its manifest at once.
//
// It runs only with TILECAST_MEASURE_REVISIONS=1. It reports figures and
// asserts no time, because the time depends on the host. It excludes the
// network, TLS, and device authentication, and the process CPU does not
// include PostgreSQL.
func TestMeasurePluginOnlyRevisions(t *testing.T) {
	if os.Getenv("TILECAST_MEASURE_REVISIONS") != "1" {
		t.Skip("set TILECAST_MEASURE_REVISIONS=1 to measure plugin-only revisions")
	}
	f := setupCapabilityFixture(t)
	duration := 30 * time.Second
	if value := os.Getenv("TILECAST_MEASURE_SECONDS"); value != "" {
		seconds, err := time.ParseDuration(value + "s")
		if err != nil {
			t.Fatal(err)
		}
		duration = seconds
	}

	screens := []uuid.UUID{f.screen}
	for len(screens) < measuredScreens {
		id := uuid.New()
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)VALUES($1,$2,$3,$4,'android-tv','Google','ADT-3','14','0.4.0',1920,1080,2,'en-US','UTC')`, id, f.org, uuid.NewString(), fmt.Sprintf("Screen %d", len(screens))); err != nil {
			t.Fatal(err)
		}
		screens = append(screens, id)
	}
	capabilities := map[string]int{"environment.time": 1, plugin.PlayerPluginHostCapability: 2, "player.clock": 1}
	for name, version := range NativePresentationCapabilities {
		capabilities[name] = version
	}
	encoded, _ := json.Marshal(capabilities)
	for _, screen := range screens {
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_player_status(screen_id,presentation_schema_versions,native_presentation_capabilities,web_runtime_version,player_version_code)VALUES($1,'{1,2,3}'::int[],$2,2,40)`, screen, encoded); err != nil {
			t.Fatal(err)
		}
	}

	// Every screen plays one playlist of 20 images, so the manifest has the
	// size of a typical screen's manifest.
	playlist, err := f.service.Create(f.ctx, f.user, "Lobby loop", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	for range 20 {
		f.addReadyImageToPlaylist(t, playlist.ID)
	}
	for _, screen := range screens {
		if _, err := f.service.Assign(f.ctx, screen, playlist.ID, f.user); err != nil {
			t.Fatal(err)
		}
	}

	notifier := latestNotifier{wake: map[uuid.UUID]chan struct{}{}}
	for _, screen := range screens {
		notifier.wake[screen] = make(chan struct{}, 1)
	}
	counter := newCounterPlugin()
	pluginService := plugins.NewService(f.pool, notifier, plugins.WithPlugins(counter))
	if _, _, err := pluginService.Install(f.ctx, measuredPluginID, f.user); err != nil {
		t.Fatal(err)
	}
	f.service.SetPluginProjector(pluginService)
	// Installation notified every screen once. Drain it so each case starts
	// from a quiet fleet.
	for _, wake := range notifier.wake {
		select {
		case <-wake:
		default:
		}
	}

	last := 0
	for _, rate := range []int{1, 10} {
		t.Run(fmt.Sprintf("%d changes each second", rate), func(t *testing.T) {
			result := measureRevisions(t, f, counter, screens, notifier, rate, duration, last)
			last += result.changes
			t.Log(result)
		})
	}
	t.Run("reconnect of every screen", func(t *testing.T) {
		t.Log(measureReconnect(t, f, screens, last))
	})
}

type revisionResult struct {
	rate, changes, fetches                  int
	p50, p95, max                           time.Duration
	cpuShare                                float64
	walBytesPerChange                       float64
	manifestBytes, bytesPerScreenEachSecond int
	missed                                  int
}

func (r revisionResult) String() string {
	return fmt.Sprintf("%d/s: changes=%d fetches=%d p50=%s p95=%s max=%s serverCPU=%.2f cores WAL=%.0f B/change manifest=%d B bytes/screen/s=%d missed=%d",
		r.rate, r.changes, r.fetches, r.p50, r.p95, r.max, r.cpuShare, r.walBytesPerChange, r.manifestBytes, r.bytesPerScreenEachSecond, r.missed)
}

func measureRevisions(t *testing.T, f *capabilityFixture, counter *counterPlugin, screens []uuid.UUID, notifier latestNotifier, rate int, duration time.Duration, base int) revisionResult {
	t.Helper()
	ctx, cancel := context.WithCancel(f.ctx)
	defer cancel()

	var mu sync.Mutex
	published := map[int]time.Time{}
	latencies := []time.Duration{}
	fetches, manifestBytes := 0, 0
	seen := make([]int, len(screens))
	for index := range seen {
		seen[index] = base
	}
	var players sync.WaitGroup
	for index, screen := range screens {
		players.Add(1)
		go func() {
			defer players.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case <-notifier.wake[screen]:
				}
				manifest, _, err := f.service.BuildManifest(ctx, screen)
				if err != nil {
					if ctx.Err() == nil {
						t.Error(err)
					}
					return
				}
				body, _ := json.Marshal(manifest)
				arrived := time.Now()
				value := counterValue(manifest)
				mu.Lock()
				fetches++
				manifestBytes = len(body)
				// A newer value also delivers every value it replaced.
				for v := seen[index] + 1; v <= value; v++ {
					if at, ok := published[v]; ok {
						latencies = append(latencies, arrived.Sub(at))
					}
				}
				if value > seen[index] {
					seen[index] = value
				}
				mu.Unlock()
			}
		}()
	}

	startWAL := currentWAL(t, f)
	startCPU := processCPU(t)
	started := time.Now()
	ticker := time.NewTicker(time.Second / time.Duration(rate))
	changes := 0
	for time.Since(started) < duration {
		<-ticker.C
		changes++
		value := base + changes
		mu.Lock()
		published[value] = time.Now()
		mu.Unlock()
		if err := counter.Publish(f.ctx, value); err != nil {
			t.Fatal(err)
		}
	}
	ticker.Stop()
	// Let the last change reach every screen.
	last := base + changes
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		mu.Lock()
		done := true
		for _, value := range seen {
			done = done && value >= last
		}
		mu.Unlock()
		if done {
			break
		}
	}
	elapsed := time.Since(started)
	cpu := processCPU(t) - startCPU
	cancel()
	players.Wait()
	wal := walSince(t, f, startWAL)

	mu.Lock()
	defer mu.Unlock()
	missed := 0
	for _, value := range seen {
		if value < last {
			missed++
		}
	}
	p50, p95, maximum := percentiles(latencies)
	return revisionResult{
		rate: rate, changes: changes, fetches: fetches,
		p50: p50, p95: p95, max: maximum,
		cpuShare:                 cpu.Seconds() / elapsed.Seconds(),
		walBytesPerChange:        wal / float64(changes),
		manifestBytes:            manifestBytes,
		bytesPerScreenEachSecond: int(float64(manifestBytes) * float64(fetches) / float64(len(screens)) / elapsed.Seconds()),
		missed:                   missed,
	}
}

// measureReconnect fetches every screen's manifest at once, as the fleet
// does after the Server restarts: each Player reconnects and asks for its
// current manifest. It checks that each Player receives the current value.
func measureReconnect(t *testing.T, f *capabilityFixture, screens []uuid.UUID, current int) string {
	t.Helper()
	startWAL := currentWAL(t, f)
	startCPU := processCPU(t)
	started := time.Now()
	var mu sync.Mutex
	latencies := []time.Duration{}
	stale := 0
	var players sync.WaitGroup
	for _, screen := range screens {
		players.Add(1)
		go func() {
			defer players.Done()
			manifest, _, err := f.service.BuildManifest(f.ctx, screen)
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			latencies = append(latencies, time.Since(started))
			if counterValue(manifest) != current {
				stale++
			}
		}()
	}
	players.Wait()
	elapsed := time.Since(started)
	cpu := processCPU(t) - startCPU
	p50, p95, maximum := percentiles(latencies)
	return fmt.Sprintf("reconnect: screens=%d all=%s p50=%s p95=%s max=%s serverCPU=%.2f cores WAL=%.0f B stale=%d",
		len(screens), elapsed, p50, p95, maximum, cpu.Seconds()/elapsed.Seconds(), walSince(t, f, startWAL), stale)
}

func percentiles(values []time.Duration) (p50, p95, maximum time.Duration) {
	if len(values) == 0 {
		return 0, 0, 0
	}
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	at := func(p float64) time.Duration { return values[int(p*float64(len(values)-1))] }
	return at(0.50), at(0.95), at(1)
}

func currentWAL(t *testing.T, f *capabilityFixture) string {
	t.Helper()
	var lsn string
	if err := f.pool.QueryRow(f.ctx, `SELECT pg_current_wal_lsn()::text`).Scan(&lsn); err != nil {
		t.Fatal(err)
	}
	return lsn
}

func walSince(t *testing.T, f *capabilityFixture, start string) float64 {
	t.Helper()
	var bytes float64
	if err := f.pool.QueryRow(f.ctx, `SELECT pg_wal_lsn_diff(pg_current_wal_lsn(),$1::pg_lsn)`, start).Scan(&bytes); err != nil {
		t.Fatal(err)
	}
	return bytes
}

func counterValue(manifest Manifest) int {
	for _, entry := range manifest.Plugins {
		if entry.State == nil || entry.State.Plugin != measuredPluginID {
			continue
		}
		var state struct {
			Value int `json:"value"`
		}
		if json.Unmarshal(entry.State.State, &state) == nil {
			return state.Value
		}
	}
	return -1
}

func processCPU(t *testing.T) time.Duration {
	t.Helper()
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		t.Fatal(err)
	}
	return time.Duration(usage.Utime.Nano() + usage.Stime.Nano())
}
