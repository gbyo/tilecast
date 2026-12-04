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
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplereport"
)

// fastPathScreens is the fleet size of the Plugin Model V3 fast-path
// measurement (docs/adr/plugin-model-v3.md, section 15).
const fastPathScreens = 100

// latestNotifier keeps the newest manifest version of each screen, as a
// Player does: a notification that arrives during a fetch causes one more
// fetch, not one fetch for each notification.
type latestNotifier struct{ wake map[uuid.UUID]chan struct{} }

func (n latestNotifier) ManifestChanged(screen uuid.UUID, _ int64) {
	select {
	case n.wake[screen] <- struct{}{}:
	default:
	}
}

// TestMeasurePluginOnlyRevisions measures the path a plugin value takes to
// the screens without a fast path: the plugin's Server part bumps every
// screen, each Player is notified, and each Player fetches its manifest.
// It runs only with TILECAST_MEASURE_FASTPATH=1, and it reports figures; it
// does not assert a time, because the time depends on the host. The
// results are in docs/plugin-player-reports.md.
//
// It excludes the network, TLS, and device authentication, and PostgreSQL
// runs on the same host, so the process CPU is the Server's share only.
func TestMeasurePluginOnlyRevisions(t *testing.T) {
	if os.Getenv("TILECAST_MEASURE_FASTPATH") != "1" {
		t.Skip("set TILECAST_MEASURE_FASTPATH=1 to measure plugin-only revisions")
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
	for len(screens) < fastPathScreens {
		id := uuid.New()
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)VALUES($1,$2,$3,$4,'android-tv','Google','ADT-3','14','0.4.0',1920,1080,2,'en-US','UTC')`, id, f.org, uuid.NewString(), fmt.Sprintf("Screen %d", len(screens))); err != nil {
			t.Fatal(err)
		}
		screens = append(screens, id)
	}
	capabilities := map[string]int{"environment.time": 1, plugin.PlayerPluginHostCapability: 2, plugin.PlayerReportService: 1}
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
	sample := samplereport.New()
	pluginService := plugins.NewService(f.pool, notifier, plugins.WithPlugins(sample))
	if _, _, err := pluginService.Install(f.ctx, samplereport.ID, f.user); err != nil {
		t.Fatal(err)
	}
	f.service.SetPluginProjector(pluginService)
	for _, screen := range screens {
		sample.Assign(screen, true)
	}

	last := 0
	for _, rate := range []int{1, 10} {
		t.Run(fmt.Sprintf("%d changes each second", rate), func(t *testing.T) {
			result := measureRevisions(t, f, sample, screens, notifier, rate, duration, last)
			last += result.changes
			t.Log(result)
		})
	}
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
	return fmt.Sprintf("%d/s: changes=%d fetches=%d p50=%s p95=%s max=%s serverCPU=%.0f%% of one core WAL=%.0f B/change manifest=%d B bytes/screen/s=%d missed=%d",
		r.rate, r.changes, r.fetches, r.p50, r.p95, r.max, r.cpuShare*100, r.walBytesPerChange, r.manifestBytes, r.bytesPerScreenEachSecond, r.missed)
}

func measureRevisions(t *testing.T, f *capabilityFixture, sample *samplereport.Plugin, screens []uuid.UUID, notifier latestNotifier, rate int, duration time.Duration, base int) revisionResult {
	t.Helper()
	ctx, cancel := context.WithCancel(f.ctx)
	defer cancel()

	var mu sync.Mutex
	published := map[int]time.Time{}
	latencies := []time.Duration{}
	fetches, manifestBytes := 0, 0
	seen := make([]int, len(screens))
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
				value := manifestValue(manifest)
				mu.Lock()
				fetches++
				manifestBytes = len(body)
				// A value newer than the last one this screen showed
				// also delivers every value it replaced.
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

	var startWAL, endWAL string
	if err := f.pool.QueryRow(f.ctx, `SELECT pg_current_wal_lsn()::text`).Scan(&startWAL); err != nil {
		t.Fatal(err)
	}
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
		if err := sample.Publish(f.ctx, value); err != nil {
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
	if err := f.pool.QueryRow(f.ctx, `SELECT pg_current_wal_lsn()::text`).Scan(&endWAL); err != nil {
		t.Fatal(err)
	}
	var wal float64
	if err := f.pool.QueryRow(f.ctx, `SELECT pg_wal_lsn_diff($1::pg_lsn,$2::pg_lsn)`, endWAL, startWAL).Scan(&wal); err != nil {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()
	missed := 0
	for _, value := range seen {
		if value < last {
			missed++
		}
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	percentile := func(p float64) time.Duration {
		if len(latencies) == 0 {
			return 0
		}
		return latencies[int(p*float64(len(latencies)-1))]
	}
	return revisionResult{
		rate: rate, changes: changes, fetches: fetches,
		p50: percentile(0.50), p95: percentile(0.95), max: percentile(1),
		cpuShare:                 cpu.Seconds() / elapsed.Seconds(),
		walBytesPerChange:        wal / float64(changes),
		manifestBytes:            manifestBytes,
		bytesPerScreenEachSecond: int(float64(manifestBytes) * float64(fetches) / float64(len(screens)) / elapsed.Seconds()),
		missed:                   missed,
	}
}

func manifestValue(manifest Manifest) int {
	for _, entry := range manifest.Plugins {
		if entry.State == nil || entry.State.Plugin != samplereport.ID {
			continue
		}
		var state struct {
			Value int `json:"value"`
		}
		if json.Unmarshal(entry.State.State, &state) == nil {
			return state.Value
		}
	}
	return 0
}

func processCPU(t *testing.T) time.Duration {
	t.Helper()
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		t.Fatal(err)
	}
	return time.Duration(usage.Utime.Nano() + usage.Stime.Nano())
}
