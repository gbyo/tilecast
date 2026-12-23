package services

import (
	"context"
	"errors"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/kvstore"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// storage.kv@1 for bundled plugins and packages, and timers.schedule@1 and
// timers.cancel@1 of bundled plugins. The namespace is the identity the host
// bound: the bundled plugin's plugin_kv namespace, or the package's
// external_plugin_kv namespace, which its kv_get and kv_set imports also
// use. No input names a plugin, a package, or a namespace.

// ErrCodeQuotaExceeded answers a write over the 1 MiB namespace quota, and
// ErrCodeTimerLimit a schedule over the pending timer limit.
const (
	ErrCodeQuotaExceeded = "quota_exceeded"
	ErrCodeTimerLimit    = "timer_limit"
)

type kvKeyInput struct {
	Key string `json:"key"`
}

type kvSetInput struct {
	Key   string `json:"key"`
	Value []byte `json:"value"`
}

type kvCompareInput struct {
	Key      string  `json:"key"`
	Expected *[]byte `json:"expected"`
	Value    []byte  `json:"value"`
}

func kvFailure(err error) *CallError {
	switch {
	case errors.Is(err, kvstore.ErrNotFound):
		return notFound("the key is not set")
	case errors.Is(err, kvstore.ErrInvalidKey), errors.Is(err, kvstore.ErrValueTooLarge):
		return invalidInput("%v", err)
	case errors.Is(err, kvstore.ErrQuotaExceeded):
		return &CallError{Code: ErrCodeQuotaExceeded, Message: "The 1 MiB of storage is full."}
	}
	return unavailable(err)
}

// kvRefusal answers a failed storage call. A package whose activation
// changed during the call gets the same denial as the dispatcher fence.
func kvRefusal(err error) (any, *Denial, *CallError) {
	if errors.Is(err, execution.ErrChanged) {
		return nil, &Denial{Kind: DenialMissingGrant, Message: "package activation changed"}, nil
	}
	return nil, nil, kvFailure(err)
}

// PackageKV is the package key/value store (wasm.PostgresKV). It applies the
// package's storage lifetime and activation fence itself.
type PackageKV interface {
	Get(ctx context.Context, packageID, key string) ([]byte, error)
	Set(ctx context.Context, packageID, key string, value []byte) error
	CompareAndSet(ctx context.Context, packageID, key string, expected *[]byte, value []byte) (bool, error)
	Delete(ctx context.Context, packageID, key string) (bool, error)
}

// fencesItself reports whether the operation applies the package lifecycle
// fence inside its own transaction. Package storage does (PackageKV), and so
// do a package http.fetch@1 request (packageFetchFence) and a package feed
// publication (plugins.PublishFeed), so
// the dispatcher does not hold a second connection for the same fence:
// with both, every storage call needs two pool connections at once, and
// concurrent calls can exhaust the pool and wait on each other.
func fencesItself(operation Operation, call Call) bool {
	if call.PackageID == "" {
		return false
	}
	switch operation.CapabilityID {
	case "storage.kv", "http.fetch", "feeds.publish":
		return true
	}
	return false
}

// kvNamespace is one bound key/value namespace.
type kvNamespace struct {
	get     func(ctx context.Context, key string) ([]byte, error)
	set     func(ctx context.Context, key string, value []byte) error
	compare func(ctx context.Context, key string, expected *[]byte, value []byte) (bool, error)
	remove  func(ctx context.Context, key string) (bool, error)
}

// kvFor binds the namespace of the caller.
func (d *Dispatcher) kvFor(call Call) (kvNamespace, *CallError) {
	if call.PackageID != "" {
		store := d.deps.PackageKV
		if store == nil {
			return kvNamespace{}, &CallError{Code: ErrCodeUnavailable, Message: "Package storage is unavailable."}
		}
		id := call.PackageID
		return kvNamespace{
			get: func(ctx context.Context, key string) ([]byte, error) { return store.Get(ctx, id, key) },
			set: func(ctx context.Context, key string, value []byte) error { return store.Set(ctx, id, key, value) },
			compare: func(ctx context.Context, key string, expected *[]byte, value []byte) (bool, error) {
				return store.CompareAndSet(ctx, id, key, expected, value)
			},
			remove: func(ctx context.Context, key string) (bool, error) { return store.Delete(ctx, id, key) },
		}, nil
	}
	if failure := d.pluginReady(call); failure != nil {
		return kvNamespace{}, failure
	}
	plugins, id := d.deps.Plugins, call.PluginID
	return kvNamespace{
		get: func(ctx context.Context, key string) ([]byte, error) { return plugins.KVGet(ctx, id, key) },
		set: func(ctx context.Context, key string, value []byte) error { return plugins.KVSet(ctx, id, key, value) },
		compare: func(ctx context.Context, key string, expected *[]byte, value []byte) (bool, error) {
			return plugins.KVCompareAndSet(ctx, id, key, expected, value)
		},
		remove: func(ctx context.Context, key string) (bool, error) { return plugins.KVDelete(ctx, id, key) },
	}, nil
}

func (d *Dispatcher) pluginReady(call Call) *CallError {
	if d.deps.Plugins == nil || call.PluginID == "" {
		return &CallError{Code: ErrCodeUnavailable, Message: "Plugin storage is unavailable."}
	}
	return nil
}

func (d *Dispatcher) kvGet(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input kvKeyInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	kv, failure := d.kvFor(call)
	if failure != nil {
		return nil, nil, failure
	}
	value, err := kv.get(ctx, input.Key)
	if err != nil {
		return kvRefusal(err)
	}
	return map[string][]byte{"value": value}, nil, nil
}

func (d *Dispatcher) kvSet(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input kvSetInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	kv, failure := d.kvFor(call)
	if failure != nil {
		return nil, nil, failure
	}
	if err := kv.set(ctx, input.Key, input.Value); err != nil {
		return kvRefusal(err)
	}
	return map[string]bool{"stored": true}, nil, nil
}

func (d *Dispatcher) kvCompareAndSet(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input kvCompareInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	kv, failure := d.kvFor(call)
	if failure != nil {
		return nil, nil, failure
	}
	swapped, err := kv.compare(ctx, input.Key, input.Expected, input.Value)
	if err != nil {
		return kvRefusal(err)
	}
	return map[string]bool{"swapped": swapped}, nil, nil
}

func (d *Dispatcher) kvDelete(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input kvKeyInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	kv, failure := d.kvFor(call)
	if failure != nil {
		return nil, nil, failure
	}
	deleted, err := kv.remove(ctx, input.Key)
	if err != nil {
		return kvRefusal(err)
	}
	return map[string]bool{"deleted": deleted}, nil, nil
}

type timerScheduleInput struct {
	Key     string    `json:"key"`
	At      time.Time `json:"at"`
	Payload []byte    `json:"payload"`
}

func timerFailure(err error) *CallError {
	switch {
	case errors.Is(err, plugins.ErrTimerInvalid):
		return invalidInput("a timer has a key of 1 to 128 bytes without control characters, a payload of at most 4 KiB, and a time at most 400 days ahead")
	case errors.Is(err, plugins.ErrTimerLimit):
		return &CallError{Code: ErrCodeTimerLimit, Message: "The plugin has 1000 pending timers. Cancel one first."}
	case errors.Is(err, plugins.ErrPluginNotFound):
		return notFound("the plugin does not handle timers")
	}
	return unavailable(err)
}

func (d *Dispatcher) timerSchedule(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input timerScheduleInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	id, due, err := d.deps.Plugins.ScheduleTimer(ctx, call.PluginID, input.Key, input.At, input.Payload)
	if err != nil {
		return nil, nil, timerFailure(err)
	}
	return map[string]any{"id": id.String(), "dueAt": due}, nil, nil
}

func (d *Dispatcher) timerCancel(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input kvKeyInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	cancelled, err := d.deps.Plugins.CancelTimer(ctx, call.PluginID, input.Key)
	if err != nil {
		return nil, nil, timerFailure(err)
	}
	return map[string]bool{"cancelled": cancelled}, nil, nil
}
