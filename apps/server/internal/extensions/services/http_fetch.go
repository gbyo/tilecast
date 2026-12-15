package services

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// http.fetch@1: one request through a connection record of the calling
// plugin. The plugin identity is the one the host bound; a request can name
// only this plugin's connections and secrets.

type httpFetchInput struct {
	Connection uuid.UUID         `json:"connection"`
	Method     string            `json:"method"`
	URL        string            `json:"url"`
	Headers    []httpFetchHeader `json:"headers"`
	Body       []byte            `json:"body"`
}

type httpFetchHeader struct {
	Name   string           `json:"name"`
	Value  *string          `json:"value"`
	Secret *httpFetchSecret `json:"secret"`
}

type httpFetchSecret struct {
	Scope   string    `json:"scope"`
	OwnerID uuid.UUID `json:"ownerId"`
	Key     string    `json:"key"`
	Prefix  string    `json:"prefix"`
	Suffix  string    `json:"suffix"`
}

type httpFetchOutput struct {
	Status  int                 `json:"status"`
	Headers map[string][]string `json:"headers"`
	Body    []byte              `json:"body"`
}

func (d *Dispatcher) httpFetch(ctx context.Context, call Call) (any, *Denial, *CallError) {
	var input httpFetchInput
	if failure := decode(call.Input, &input); failure != nil {
		return nil, nil, failure
	}
	owner := hostOwner(call)
	if d.deps.Plugins == nil || owner == "" {
		return nil, nil, &CallError{Code: "connection_unavailable", Message: "The connection is not ready to use."}
	}
	if input.Connection == uuid.Nil || input.Method == "" || input.URL == "" {
		return nil, nil, invalidInput("a request names a connection, a method, and a URL")
	}
	if denial, failure := d.packageFetchFence(ctx, call); denial != nil || failure != nil {
		return nil, denial, failure
	}
	request := plugins.ConnectionRequest{Connection: input.Connection, Method: input.Method, URL: input.URL, Body: input.Body}
	for _, header := range input.Headers {
		item := plugins.ConnectionHeader{Name: header.Name, Value: header.Value}
		if header.Secret != nil {
			item.Secret = &plugins.SecretHeader{Scope: header.Secret.Scope, OwnerID: header.Secret.OwnerID, Key: header.Secret.Key,
				Prefix: header.Secret.Prefix, Suffix: header.Secret.Suffix}
		}
		request.Headers = append(request.Headers, item)
	}
	if call.PackageID != "" && call.ExecutionEpoch != uuid.Nil {
		request.Activation = &plugins.ActivationBinding{Digest: call.PackageDigest, Epoch: call.ExecutionEpoch}
	}
	response, err := d.deps.Plugins.FetchThroughConnection(ctx, owner, request)
	var refusal *plugins.FetchFailure
	switch {
	case errors.As(err, &refusal):
		return nil, nil, &CallError{Code: refusal.Code, Message: refusal.Message}
	case err != nil:
		return nil, nil, unavailable(err)
	}
	if response.Headers == nil {
		response.Headers = map[string][]string{}
	}
	return httpFetchOutput{Status: response.Status, Headers: response.Headers, Body: response.Body}, nil, nil
}

// packageFetchFence checks the package lifecycle fence before a package
// request leaves the Server, in a transaction of its own. The dispatcher does
// not hold its fence transaction through the request: a request can take
// ten seconds, and a held fence would keep a pool connection and block
// removal for that time. A request reads from a provider and changes no
// Tilecast state, so a removal that commits during the request loses
// nothing: the guest's next mutating call meets the fence.
func (d *Dispatcher) packageFetchFence(ctx context.Context, call Call) (*Denial, *CallError) {
	if call.PackageID == "" || call.ExecutionEpoch == uuid.Nil {
		return nil, nil
	}
	tx, err := d.deps.DB.Begin(ctx)
	if err != nil {
		return nil, unavailable(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	fenced, err := execution.Lock(ctx, tx, call.PackageID)
	if err != nil {
		return nil, unavailable(err)
	}
	if _, err := execution.Check(fenced, tx, call.PackageID, call.PackageDigest, call.ExecutionEpoch); err != nil {
		if errors.Is(err, execution.ErrChanged) {
			return &Denial{Kind: DenialMissingGrant, Message: "package activation changed"}, nil
		}
		return nil, unavailable(err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, unavailable(err)
	}
	return nil, nil
}
