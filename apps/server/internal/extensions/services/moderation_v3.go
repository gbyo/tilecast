package services

import (
	"context"
	"errors"

	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	plugin "github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// moderation.submit@1 and moderation.promote@1 of bundled plugins. The
// bound plugin identity selects the queues; an input names a queue of this
// plugin.

// Stable failure codes of moderation operations.
const (
	ErrCodeQueueFull       = "queue_full"
	ErrCodeItemNotPending  = "item_not_pending"
	ErrCodeItemNotApproved = "item_not_approved"
)

func (d *Dispatcher) moderationSubmit(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input plugin.ModerationSubmission
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	item, err := d.deps.Plugins.SubmitModeration(ctx, call.PluginID, input)
	if err != nil {
		return nil, nil, moderationFailure(err)
	}
	return item, nil, nil
}

func (d *Dispatcher) moderationWithdraw(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input plugin.ModerationItemRef
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	item, err := d.deps.Plugins.WithdrawModeration(ctx, call.PluginID, input)
	if err != nil {
		return nil, nil, moderationFailure(err)
	}
	return item, nil, nil
}

func (d *Dispatcher) moderationPromote(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input plugin.ModerationPromotion
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	asset, err := d.deps.Plugins.PromoteModeration(ctx, call.PluginID, input, call.Moderation)
	if err != nil {
		return nil, nil, moderationFailure(err)
	}
	return asset, nil, nil
}

func moderationFailure(err error) *CallError {
	switch {
	case errors.Is(err, plugins.ErrModerationQueueFull):
		return &CallError{Code: ErrCodeQueueFull, Message: "The moderation queue is full."}
	case errors.Is(err, plugins.ErrModerationNotPending):
		return &CallError{Code: ErrCodeItemNotPending, Message: "The item is no longer pending."}
	case errors.Is(err, plugins.ErrModerationNotApproved):
		return &CallError{Code: ErrCodeItemNotApproved, Message: "Only an approved item can be promoted."}
	case errors.Is(err, plugins.ErrModerationInvalid):
		return invalidInput("%v", err)
	case errors.Is(err, plugins.ErrModerationNotFound):
		return notFound("the moderation item was not found")
	}
	return unavailable(err)
}
