// Package samplereport is a test-only Plugin Manifest API 3 plugin whose
// Shared Runtime part sends player.report@1 reports, as a gateway Player
// does. It is never bundled with a release. Host tests load it to prove
// that a report reaches HandlePlayerReport only from a screen that holds
// the plugin's state.
package samplereport

import (
	"context"
	"errors"
	"sync"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// ID is the sample plugin's identifier.
const ID = "sample_report"

const manifest = `{
  "apiVersion": 3,
  "id": "sample_report",
  "definitionVersion": 1,
  "name": "Sample Report",
  "description": "A test plugin on Plugin Manifest API 3 whose Player part reports to its Server part.",
  "category": "Workflow",
  "icon": "radio",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "gateway", "plural": "gateways" },
  "server": { "entrypoint": "./plugin.go" },
  "player": {
    "state": [{ "type": "sample_gateway", "version": 1 }],
    "runtime": {
      "entrypoint": "./runtime/index.ts",
      "services": { "required": ["player.report@1"] }
    }
  },
  "docs": { "reference": "packages/plugin-sdk/go/plugintest/samplereport" }
}`

// Plugin is the sample plugin. A screen in Screens holds its state.
type Plugin struct {
	plugin.Bundle

	host    plugin.Host
	mu      sync.Mutex
	screens map[uuid.UUID]bool
	value   int
	reports []plugin.PlayerReport
	fail    bool
}

var (
	_ plugin.Initializer          = (*Plugin)(nil)
	_ plugin.PlayerStateProjector = (*Plugin)(nil)
	_ plugin.PlayerReportHandler  = (*Plugin)(nil)
)

// New returns the sample plugin.
func New() *Plugin {
	return &Plugin{Bundle: plugin.NewBundle([]byte(manifest), nil), screens: map[uuid.UUID]bool{}}
}

// Init keeps the host.
func (p *Plugin) Init(_ context.Context, host plugin.Host) error {
	p.host = host
	return nil
}

// Publish changes the value that every assigned screen shows, as a gateway's
// Server part does after a report, and bumps every screen through the host.
func (p *Plugin) Publish(ctx context.Context, value int) error {
	tx, err := p.host.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	after, err := p.host.Manifests.InvalidateAllInTx(ctx, tx, "sample_report.value")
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

// Assign gives the screen the plugin's state, or takes it away.
func (p *Plugin) Assign(screenID uuid.UUID, assigned bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.screens[screenID] = assigned
}

// SetFail makes HandlePlayerReport fail.
func (p *Plugin) SetFail(fail bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.fail = fail
}

// ProjectPlayerState gives an assigned screen one gateway state entry.
func (p *Plugin) ProjectPlayerState(_ context.Context, screenID uuid.UUID) ([]plugin.PlayerState, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.screens[screenID] {
		return nil, nil
	}
	return []plugin.PlayerState{{ID: screenID, Type: "sample_gateway", Version: 1, State: map[string]any{"listen": true, "value": p.value}}}, nil
}

// HandlePlayerReport records the report.
func (p *Plugin) HandlePlayerReport(_ context.Context, report plugin.PlayerReport) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.fail {
		return errors.New("sample failure")
	}
	p.reports = append(p.reports, report)
	return nil
}

// Reports returns the delivered reports so far.
func (p *Plugin) Reports() []plugin.PlayerReport {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]plugin.PlayerReport(nil), p.reports...)
}
