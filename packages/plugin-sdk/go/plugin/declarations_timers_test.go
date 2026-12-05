package plugin

import (
	"context"
	"strings"
	"testing"
)

const timerManifest = `{
  "apiVersion": 3,
  "id": "timer_check",
  "definitionVersion": 1,
  "name": "Timer Check",
  "description": "Declares durable timers.",
  "category": "Workflow",
  "icon": "timer",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "item", "plural": "items" },
  "server": { "entrypoint": "./plugin.go" },
  "services": [%s],
  "docs": { "reference": "packages/plugin-sdk/go/plugin" }
}`

type timerConsumer struct{ Bundle }

func (timerConsumer) UseServices(*Services) {}

type timerHandlerPlugin struct{ timerConsumer }

func (timerHandlerPlugin) HandleTimer(context.Context, Timer) error { return nil }

func timerBundle(services string) Bundle {
	return NewBundle([]byte(strings.Replace(timerManifest, "%s", services, 1)), nil)
}

// A timer the host can never deliver must not be schedulable, and a
// handler no timer reaches is a declaration mistake.
func TestTimerDeclarationsNeedTheHandler(t *testing.T) {
	if err := CheckDeclarations(timerConsumer{timerBundle(`"timers.schedule@1"`)}); err == nil || !strings.Contains(err.Error(), "TimerHandler") {
		t.Fatalf("declared timers without a handler: %v", err)
	}
	if err := CheckDeclarations(timerHandlerPlugin{timerConsumer{timerBundle(`"storage.kv@1"`)}}); err == nil || !strings.Contains(err.Error(), "timers.schedule@1") {
		t.Fatalf("handler without the declaration: %v", err)
	}
	if err := CheckDeclarations(timerHandlerPlugin{timerConsumer{timerBundle(`"timers.schedule@1","timers.cancel@1"`)}}); err != nil {
		t.Fatalf("declared and handled: %v", err)
	}
}
