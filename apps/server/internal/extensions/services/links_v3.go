package services

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	plugin "github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// links.create@1 and links.stats@1 of bundled plugins. The bound plugin
// identity selects the link kinds; an input names a kind of this plugin.

// ErrCodeLinkOriginNotApproved is the failure of a target whose origin the
// kind does not allow.
const ErrCodeLinkOriginNotApproved = "origin_not_approved"

func (d *Dispatcher) linkCreate(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input plugin.LinkCreate
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	link, err := d.deps.Plugins.CreateLink(ctx, call.PluginID, input)
	if err != nil {
		return nil, nil, linkFailure(err)
	}
	return link, nil, nil
}

type linkDeleteInput struct {
	Code string `json:"code"`
}

func (d *Dispatcher) linkDelete(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input linkDeleteInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	actor := uuid.Nil
	if call.Actor != nil {
		actor = call.Actor.UserID
	}
	if err := d.deps.Plugins.DeleteLink(ctx, call.PluginID, input.Code, actor); err != nil {
		return nil, nil, linkFailure(err)
	}
	return map[string]any{}, nil, nil
}

func (d *Dispatcher) linkStats(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input plugin.LinkStatsQuery
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	items, err := d.deps.Plugins.LinkStats(ctx, call.PluginID, input)
	if err != nil {
		return nil, nil, linkFailure(err)
	}
	return map[string]any{"items": items}, nil, nil
}

func linkFailure(err error) *CallError {
	switch {
	case errors.Is(err, plugins.ErrLinkUnapproved):
		return &CallError{Code: ErrCodeLinkOriginNotApproved, Message: "The target origin is not approved for this link kind."}
	case errors.Is(err, plugins.ErrLinkInvalid):
		return invalidInput("%v", err)
	case errors.Is(err, plugins.ErrLinkNotFound):
		return notFound("the link was not found")
	case errors.Is(err, plugins.ErrPluginNotFound):
		return notFound("the plugin declares no public links")
	}
	return unavailable(err)
}
