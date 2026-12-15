package services

import (
	"context"
	"errors"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// feeds.publish@1 of bundled plugins and installed packages. The identity the
// host bound selects the feeds; an input names a feed of this owner only. A
// package publication also carries the activation the guest runs under, which
// the feed owner checks inside the publication transaction.

// Feed failure codes.
const (
	ErrCodeFeedConflict = "revision_conflict"
	ErrCodeFeedTooLarge = "too_large"
)

type feedPublishInput struct {
	Feed        string                    `json:"feed"`
	Instance    uuid.UUID                 `json:"instance"`
	Replaces    int64                     `json:"replaces"`
	Records     []plugins.FeedRecordInput `json:"records"`
	ValidUntil  *time.Time                `json:"validUntil"`
	Connections map[string]uuid.UUID      `json:"connections"`
}

// feedOwner answers the owner a feed call publishes for.
func (d *Dispatcher) feedOwner(call Call) (string, *plugins.ActivationBinding, *CallError) {
	owner := hostOwner(call)
	if d.deps.Plugins == nil || owner == "" {
		return "", nil, &CallError{Code: ErrCodeUnavailable, Message: "Feeds are unavailable."}
	}
	if call.PackageID == "" {
		return owner, nil, nil
	}
	return owner, &plugins.ActivationBinding{Digest: call.PackageDigest, Epoch: call.ExecutionEpoch}, nil
}

func (d *Dispatcher) feedPublish(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input feedPublishInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	owner, activation, failure := d.feedOwner(call)
	if failure != nil {
		return nil, nil, failure
	}
	if input.Records == nil {
		return nil, nil, invalidInput("a publication carries the complete record set; send records: [] to empty it")
	}
	published, err := d.deps.Plugins.PublishFeed(ctx, owner, plugins.FeedPublication{Feed: input.Feed, Instance: input.Instance,
		Replaces: input.Replaces, Records: input.Records, ValidUntil: input.ValidUntil, Connections: input.Connections, Activation: activation})
	var conflict *plugins.FeedConflictError
	switch {
	case err == nil:
		return published, nil, nil
	case errors.Is(err, plugins.ErrActivationChanged):
		return nil, &Denial{Kind: DenialMissingGrant, Message: "package activation changed"}, nil
	case errors.As(err, &conflict):
		return nil, nil, &CallError{Code: ErrCodeFeedConflict, Message: "Another publication changed the dataset. Read the current revision and publish again."}
	case errors.Is(err, plugins.ErrFeedTooLarge):
		return nil, nil, &CallError{Code: ErrCodeFeedTooLarge, Message: "A publication is at most 512 KiB of canonical JSON."}
	case errors.Is(err, plugins.ErrFeedInvalid):
		return nil, nil, invalidInput("%v", err)
	case errors.Is(err, plugins.ErrPluginNotFound):
		return nil, nil, notFound("the plugin declares no feeds")
	}
	return nil, nil, unavailable(err)
}

type feedRevisionInput struct {
	Feed     string    `json:"feed"`
	Instance uuid.UUID `json:"instance"`
}

func (d *Dispatcher) feedRevision(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input feedRevisionInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	owner, activation, failure := d.feedOwner(call)
	if failure != nil {
		return nil, nil, failure
	}
	revision, err := d.deps.Plugins.FeedRevision(ctx, owner, input.Feed, input.Instance, activation)
	switch {
	case err == nil:
		return map[string]int64{"revision": revision}, nil, nil
	case errors.Is(err, plugins.ErrFeedInvalid):
		return nil, nil, invalidInput("%v", err)
	case errors.Is(err, plugins.ErrPluginNotFound):
		return nil, nil, notFound("the plugin declares no feeds")
	}
	return nil, nil, unavailable(err)
}

type instanceReadInput struct {
	Kind string    `json:"kind"`
	ID   uuid.UUID `json:"id"`
}

// instanceRead answers one instance of the calling plugin. Secrets stay in
// the secret store; the answer holds only their absence.
func (d *Dispatcher) instanceRead(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input instanceReadInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	if input.Kind == "" || input.ID == uuid.Nil {
		return nil, nil, invalidInput("a read names an instance kind and an ID")
	}
	document, err := d.deps.Plugins.GetInstance(ctx, call.PluginID, input.Kind, input.ID)
	switch {
	case err == nil:
		out := map[string]any{"id": document.ID, "kind": document.Kind, "name": document.Name, "enabled": document.Enabled,
			"revision": document.Revision, "configuration": document.Configuration}
		// A kind with screen targeting answers its target, so durable work
		// can act on the instance's screens.
		if document.TargetScope != nil {
			ids := document.TargetIDs
			if ids == nil {
				ids = []uuid.UUID{}
			}
			out["target"] = map[string]any{"scope": *document.TargetScope, "ids": ids}
		}
		return out, nil, nil
	case errors.Is(err, plugins.ErrNotFound), errors.Is(err, plugins.ErrPluginNotFound):
		return nil, nil, notFound("the plugin has no such instance")
	}
	return nil, nil, unavailable(err)
}

// maxInstanceList bounds one page of instances.read@1/list: the IDs,
// names, and state of at most this many instances fit the answer. Pages
// are in ID order; "after" continues from the previous page's "next", so a
// caller reads every instance however many there are.
const maxInstanceList = 500

func (d *Dispatcher) instanceList(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input struct {
		Kind  string     `json:"kind"`
		After *uuid.UUID `json:"after"`
	}
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	if failure := d.pluginReady(call); failure != nil {
		return nil, nil, failure
	}
	documents, err := d.deps.Plugins.ListInstances(ctx, call.PluginID, input.Kind)
	if errors.Is(err, plugins.ErrNotFound) || errors.Is(err, plugins.ErrPluginNotFound) {
		return nil, nil, notFound("the plugin has no such instance kind")
	}
	if err != nil {
		return nil, nil, unavailable(err)
	}
	sort.Slice(documents, func(i, j int) bool { return documents[i].ID.String() < documents[j].ID.String() })
	items := make([]map[string]any, 0, min(len(documents), maxInstanceList))
	var next any
	for _, document := range documents {
		if input.After != nil && document.ID.String() <= input.After.String() {
			continue
		}
		if len(items) == maxInstanceList {
			next = items[len(items)-1]["id"]
			break
		}
		items = append(items, map[string]any{"id": document.ID, "name": document.Name, "enabled": document.Enabled, "revision": document.Revision})
	}
	return map[string]any{"items": items, "next": next}, nil, nil
}
