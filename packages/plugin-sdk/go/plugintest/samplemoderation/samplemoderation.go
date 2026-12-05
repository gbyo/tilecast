// Package samplemoderation is a test-only Plugin Manifest API 3 plugin with
// a moderation queue. Host tests load it to prove submission, decisions,
// promotion, takedown, and retention.
package samplemoderation

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// ID is the sample plugin's identifier.
const ID = "sample_moderation"

const manifest = `{
  "apiVersion": 3,
  "id": "sample_moderation",
  "definitionVersion": 1,
  "name": "Sample Moderation",
  "description": "A test plugin on Plugin Manifest API 3 with a moderation queue.",
  "category": "Workflow",
  "icon": "shield-check",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "wall", "plural": "walls" },
  "server": { "entrypoint": "./plugin.go" },
  "api": { "basePaths": ["/plugins/sample-moderation"] },
  "studio": { "route": "/plugins/sample-moderation" },
  "services": ["moderation.submit@1", "moderation.promote@1", "feeds.publish@1"],
  "connections": [
    { "id": "photos", "title": "Photo host", "type": "http", "origins": ["https://photos.example.com"] }
  ],
  "access": {
    "capabilities": [
      { "name": "review", "title": "Review submissions", "description": "Approve, reject, and take down submitted photos." }
    ]
  },
  "moderation": [
    {
      "id": "photos",
      "title": "Photo submissions",
      "reviewer": "review",
      "pendingRetentionDays": 14,
      "maxPending": 3,
      "media": { "connection": "photos" },
      "fields": [
        { "key": "caption", "label": "Caption", "control": "text", "maxLength": 200 },
        { "key": "email", "label": "Email", "control": "text", "maxLength": 120, "personal": { "retentionDays": 30 } }
      ]
    }
  ],
  "feeds": [
    {
      "id": "wall",
      "version": 1,
      "title": "Photo wall",
      "dataset": "organization",
      "expectedRefreshSeconds": 3600,
      "untrusted": true,
      "fields": [
        { "key": "photo", "label": "Photo", "control": "text", "maxLength": 36, "pluginAsset": true },
        { "key": "caption", "label": "Caption", "control": "text", "maxLength": 200 },
        { "key": "email", "label": "Contact", "control": "text", "maxLength": 120, "override": "local", "personal": { "retentionDays": 30 } }
      ]
    }
  ],
  "webhooks": [
    { "id": "submit", "title": "Public submissions", "authentication": "public", "queue": "photos" }
  ],
  "personalData": { "subject": { "label": "Email address", "key": "email" }, "retentionDays": 30 }
}`

// Plugin is the sample moderation plugin. Promote makes an approval
// promote the item's first image; Fail makes the next hook fail.
type Plugin struct {
	plugin.Bundle
	services *plugin.Services

	mu        sync.Mutex
	Decisions []plugin.Decision
	Promoted  []plugin.PluginAsset
	Promote   bool
	Fail      bool
	// Personal is the plugin's own personal data: subject to records.
	Personal map[string]int
	// Expired holds each PurgeExpired cutoff.
	Expired []time.Time
}

// UseServices receives the typed service client.
func (p *Plugin) UseServices(services *plugin.Services) { p.services = services }

// Services returns the client the host gave the plugin.
func (p *Plugin) Services() *plugin.Services { return p.services }

// HandleModeration records the decision and promotes the first image of an
// approved item when Promote is set.
func (p *Plugin) HandleModeration(ctx context.Context, decision plugin.Decision) error {
	p.mu.Lock()
	fail, promote := p.Fail, p.Promote
	p.mu.Unlock()
	if promote && decision.Decision == plugin.ModerationApproved && decision.Media > 0 {
		asset, err := p.services.PromoteModeration(ctx, plugin.ModerationPromotion{Queue: decision.Queue, ItemID: decision.ItemID})
		if err != nil {
			return err
		}
		p.mu.Lock()
		p.Promoted = append(p.Promoted, asset)
		p.mu.Unlock()
	}
	if fail {
		return errors.New("sample hook failure")
	}
	p.mu.Lock()
	p.Decisions = append(p.Decisions, decision)
	p.mu.Unlock()
	return nil
}

// SetFail makes the hook fail or succeed.
func (p *Plugin) SetFail(fail bool) {
	p.mu.Lock()
	p.Fail = fail
	p.mu.Unlock()
}

// Snapshot returns the decisions and promotions so far.
func (p *Plugin) Snapshot() ([]plugin.Decision, []plugin.PluginAsset) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]plugin.Decision(nil), p.Decisions...), append([]plugin.PluginAsset(nil), p.Promoted...)
}

// PurgeExpired records the cutoff.
func (p *Plugin) PurgeExpired(_ context.Context, before time.Time) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return 0, errors.New("sample hook failure")
	}
	p.Expired = append(p.Expired, before)
	return 0, nil
}

// ExportSubject returns the plugin's own records of the subject.
func (p *Plugin) ExportSubject(_ context.Context, subject string) (map[string]any, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return nil, errors.New("sample hook failure")
	}
	return map[string]any{"records": p.Personal[subject]}, nil
}

// EraseSubject removes the plugin's own records of the subject.
func (p *Plugin) EraseSubject(_ context.Context, subject string) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail {
		return 0, errors.New("sample hook failure")
	}
	count := p.Personal[subject]
	delete(p.Personal, subject)
	return count, nil
}

// New returns the sample moderation plugin.
func New() *Plugin {
	return &Plugin{Bundle: plugin.NewBundle([]byte(manifest), nil), Personal: map[string]int{}}
}
