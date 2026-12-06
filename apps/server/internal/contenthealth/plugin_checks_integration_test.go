package contenthealth

import (
	"context"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// crowdModels lists many items that turn out to be gone, and a few live ones.
type crowdModels struct {
	gone, live []uuid.UUID
	modelled   atomic.Int64
}

func (m *crowdModels) IDs(context.Context, string) ([]uuid.UUID, error) {
	return append(append([]uuid.UUID{}, m.gone...), m.live...), nil
}

func (m *crowdModels) Model(_ context.Context, kind string, id uuid.UUID) (plugin.ContentItem, error) {
	m.modelled.Add(1)
	for _, gone := range m.gone {
		if gone == id {
			return plugin.ContentItem{}, ErrItemGone
		}
	}
	return plugin.ContentItem{Kind: kind, ID: id.String(), Name: "live"}, nil
}

type countingChecks struct{ ran atomic.Int64 }

func (c *countingChecks) ContentChecks(context.Context) ([]PluginCheck, error) {
	return []PluginCheck{{PluginID: "crowd_test", CheckID: "lint", Title: "Lint", Kinds: []string{plugin.ContentKindMediaItem}}}, nil
}

func (c *countingChecks) RunContentCheck(context.Context, string, string, plugin.ContentItem) ([]plugin.Condition, error) {
	c.ran.Add(1)
	return nil, nil
}

func pluginCheckService(t *testing.T, checks PluginChecks, models ContentModels) *Service {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, `TRUNCATE plugin_content_check_state, incidents CASCADE`); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, emptySettings{})
	service.SetPluginChecks(checks, models, nil)
	return service
}

// Items that are gone are not read as checks. A crowd of them must not use up
// the bound of a sweep and keep the live items from their turn.
func TestGoneItemsDoNotUseUpTheSweepBound(t *testing.T) {
	models := &crowdModels{}
	for i := 0; i < MaxCheckedItemsPerSweep+50; i++ {
		models.gone = append(models.gone, uuid.New())
	}
	for i := 0; i < 5; i++ {
		models.live = append(models.live, uuid.New())
	}
	checks := &countingChecks{}
	service := pluginCheckService(t, checks, models)
	if err := service.SweepPluginChecks(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := checks.ran.Load(); got != 5 {
		t.Fatalf("%d live items were checked, want 5", got)
	}
}

// A sweep that has used its time stops before the next item and reports no
// error; the next sweep goes on.
func TestSweepStopsBetweenItemsAtItsDeadline(t *testing.T) {
	models := &crowdModels{}
	for i := 0; i < 5; i++ {
		models.live = append(models.live, uuid.New())
	}
	checks := &countingChecks{}
	service := pluginCheckService(t, checks, models)
	if err := service.sweepPluginChecks(context.Background(), time.Now().Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	if got := checks.ran.Load(); got != 0 {
		t.Fatalf("a sweep past its deadline ran %d checks", got)
	}
	if err := service.SweepPluginChecks(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := checks.ran.Load(); got != 5 {
		t.Fatalf("the next sweep ran %d checks, want 5", got)
	}
}

func TestPluginCheckWorkerHonorsTheBackupGate(t *testing.T) {
	models := &crowdModels{live: []uuid.UUID{uuid.New()}}
	checks := &countingChecks{}
	service := pluginCheckService(t, checks, models)
	worker := NewPluginCheckWorker(service, nil)
	open := false
	worker.SetGate(func() bool { return open })
	worker.tick(context.Background())
	if checks.ran.Load() != 0 {
		t.Fatal("the worker ran a check while the backup guard was closed")
	}
	open = true
	worker.tick(context.Background())
	if checks.ran.Load() != 1 {
		t.Fatal("the worker did not run the check once the guard opened")
	}
}

// slowFirstChecks has two checks. The first one is slow enough to use the
// whole time of a sweep on its first item.
type slowFirstChecks struct {
	slow  time.Duration
	first atomic.Int64
	later atomic.Int64
}

func (c *slowFirstChecks) ContentChecks(context.Context) ([]PluginCheck, error) {
	return []PluginCheck{
		{PluginID: "fair_test", CheckID: "first", Title: "First", Kinds: []string{plugin.ContentKindMediaItem}},
		{PluginID: "fair_test", CheckID: "later", Title: "Later", Kinds: []string{plugin.ContentKindMediaItem}},
	}, nil
}

func (c *slowFirstChecks) RunContentCheck(_ context.Context, _, checkID string, _ plugin.ContentItem) ([]plugin.Condition, error) {
	if checkID == "first" {
		c.first.Add(1)
		time.Sleep(c.slow)
		return nil, nil
	}
	c.later.Add(1)
	return nil, nil
}

// A check that uses the whole time of every sweep must not keep the checks
// after it from running: the next sweep starts after the pair that ran last.
func TestASlowCheckDoesNotStarveTheChecksAfterIt(t *testing.T) {
	models := &crowdModels{}
	for i := 0; i < 4; i++ {
		models.live = append(models.live, uuid.New())
	}
	// The slow check sleeps well past the budget, and the budget leaves room
	// for the database reads of a slow CI runner.
	checks := &slowFirstChecks{slow: 600 * time.Millisecond}
	service := pluginCheckService(t, checks, models)
	for sweep := 0; sweep < 2; sweep++ {
		if err := service.sweepPluginChecks(context.Background(), time.Now().Add(300*time.Millisecond)); err != nil {
			t.Fatal(err)
		}
	}
	if checks.later.Load() != 4 {
		t.Fatalf("the check after it ran %d items, want 4", checks.later.Load())
	}
}
