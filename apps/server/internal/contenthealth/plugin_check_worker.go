package contenthealth

import (
	"context"
	"log/slog"
	"time"
)

// pluginCheckInterval is the time between two plugin check sweeps. A sweep
// reads at most MaxCheckedItemsPerSweep items of each kind for each check, so
// this interval also bounds how often a plugin runs.
const pluginCheckInterval = time.Minute

// PluginCheckWorker runs the plugin Content Health checks. It is separate from
// the notification worker on purpose: that worker waits for each of its
// sweepers before it sends the alerts that are already queued, and a plugin
// check must never delay an alert.
type PluginCheckWorker struct {
	svc    *Service
	logger *slog.Logger
	gate   func() bool

	cancel context.CancelFunc
	done   chan struct{}
}

// NewPluginCheckWorker creates the worker of the service's plugin checks.
func NewPluginCheckWorker(svc *Service, logger *slog.Logger) *PluginCheckWorker {
	if logger == nil {
		logger = slog.Default()
	}
	return &PluginCheckWorker{svc: svc, logger: logger}
}

// SetGate installs the backup guard, so a restore in progress is not
// interrupted by a worker that writes to tables that are being swapped.
func (w *PluginCheckWorker) SetGate(gate func() bool) { w.gate = gate }

// Start launches the worker goroutine.
func (w *PluginCheckWorker) Start(ctx context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	w.cancel = cancel
	w.done = make(chan struct{})
	go w.run(ctx)
}

// Stop cancels the worker and waits for it to exit.
func (w *PluginCheckWorker) Stop() {
	if w.cancel != nil {
		w.cancel()
	}
	if w.done != nil {
		<-w.done
	}
}

func (w *PluginCheckWorker) run(ctx context.Context) {
	defer close(w.done)
	ticker := time.NewTicker(pluginCheckInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.tick(ctx)
		}
	}
}

func (w *PluginCheckWorker) tick(ctx context.Context) {
	if w.gate != nil && !w.gate() {
		return
	}
	if err := w.svc.SweepPluginChecks(ctx); err != nil && ctx.Err() == nil {
		w.logger.Error("plugin content check sweep failed", "error", err)
	}
}
