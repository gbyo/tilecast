package managed

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

var (
	// ErrNotManaged answers a Supervisor request on Tilecast Container.
	ErrNotManaged = errors.New("this installation has no Tilecast Supervisor")
	// ErrUnavailable answers a request that did not reach the Supervisor.
	ErrUnavailable = errors.New("the Tilecast Supervisor is not reachable")
	// ErrIncompatible answers a Supervisor that speaks another protocol.
	ErrIncompatible = errors.New("the Tilecast Supervisor speaks an incompatible protocol")
)

// APIError is an error response from the Supervisor.
type APIError struct {
	Status     int
	Code       string
	Message    string
	RetryAfter time.Duration
}

func (e *APIError) Error() string { return fmt.Sprintf("Supervisor %s: %s", e.Code, e.Message) }

const (
	maxResponseBytes = 2 << 20
	maxLogBytes      = 640 << 10
)

// Client calls the Server socket.
type Client struct {
	socket string
	token  string
	http   *http.Client
	// slow serves requests that refresh signed metadata or measure the
	// host, which can take minutes.
	slow *http.Client
	// header is added to every request of a copy made for one call.
	header http.Header
}

// NewClient returns a client for the socket with the Server credential.
func NewClient(socket, token string) *Client {
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", socket)
		},
		DisableCompression:    true,
		MaxIdleConns:          2,
		IdleConnTimeout:       30 * time.Second,
		ResponseHeaderTimeout: 25 * time.Second,
	}
	slowTransport := transport.Clone()
	slowTransport.ResponseHeaderTimeout = longRequest
	return &Client{socket: socket, token: token, http: &http.Client{Transport: transport, Timeout: 30 * time.Second},
		slow: &http.Client{Transport: slowTransport, Timeout: longRequest}}
}

// long runs one versioned request with the long timeout.
func (c *Client) long(ctx context.Context, method, path string, body, target any) error {
	original := c.http
	copied := *c
	copied.http = c.slow
	if copied.http == nil {
		copied.http = original
	}
	return copied.do(ctx, method, path, body, target, true)
}

// Handshake negotiates the protocol.
func (c *Client) Handshake(ctx context.Context, serverVersion string) (Handshake, error) {
	var result Handshake
	err := c.do(ctx, http.MethodPost, "/v1/handshake", map[string]any{"protocols": []int{Protocol}, "serverVersion": serverVersion}, &result, false)
	if err == nil && result.Protocol != Protocol {
		return Handshake{}, fmt.Errorf("%w: the Supervisor chose protocol %d", ErrIncompatible, result.Protocol)
	}
	return result, err
}

// Status returns the overview.
func (c *Client) Status(ctx context.Context) (Status, error) {
	var status Status
	err := c.do(ctx, http.MethodGet, "/v1/status", nil, &status, true)
	return status, err
}

// Diagnostics runs every diagnostic check.
func (c *Client) Diagnostics(ctx context.Context) (Diagnostics, error) {
	var result Diagnostics
	err := c.do(ctx, http.MethodGet, "/v1/diagnostics", nil, &result, true)
	return result, err
}

// Jobs returns recent jobs, newest first.
func (c *Client) Jobs(ctx context.Context, limit int) ([]Job, error) {
	var list []Job
	err := c.do(ctx, http.MethodGet, "/v1/jobs?limit="+strconv.Itoa(limit), nil, &list, true)
	return list, err
}

// Job returns one job.
func (c *Client) Job(ctx context.Context, id string) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodGet, "/v1/jobs/"+url.PathEscape(id), nil, &job, true)
	return job, err
}

// Resources samples the managed containers.
func (c *Client) Resources(ctx context.Context) ([]ServiceUsage, error) {
	var usage []ServiceUsage
	err := c.do(ctx, http.MethodGet, "/v1/resources", nil, &usage, true)
	return usage, err
}

// Repair starts a reconcile.
func (c *Client) Repair(ctx context.Context, actor *ActorRequest) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodPost, "/v1/repair", map[string]any{"actor": actor}, &job, true)
	return job, err
}

// Restart restarts managed services. An empty list restarts both.
func (c *Client) Restart(ctx context.Context, services []string, actor *ActorRequest) (Job, error) {
	var job Job
	if services == nil {
		services = []string{}
	}
	err := c.do(ctx, http.MethodPost, "/v1/restart", map[string]any{"services": services, "actor": actor}, &job, true)
	return job, err
}

// Email returns the mail relay settings.
func (c *Client) Email(ctx context.Context) (EmailView, error) {
	var view EmailView
	err := c.do(ctx, http.MethodGet, "/v1/settings/email", nil, &view, true)
	return view, err
}

// UpdateEmail starts a job that changes the mail relay.
func (c *Client) UpdateEmail(ctx context.Context, change EmailChange) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodPut, "/v1/settings/email", change, &job, true)
	return job, err
}

// Logs returns the recent, redacted output of a service and whether the
// Supervisor shortened it.
func (c *Client) Logs(ctx context.Context, service string, tail int) ([]byte, bool, error) {
	query := url.Values{"service": {service}, "tail": {strconv.Itoa(tail)}}
	response, err := c.request(ctx, http.MethodGet, "/v1/logs?"+query.Encode(), nil, true)
	if err != nil {
		return nil, false, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, false, decodeError(response)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxLogBytes))
	if err != nil {
		return nil, false, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	return body, response.Header.Get("Tilecast-Log-Truncated") == "true", nil
}

func (c *Client) do(ctx context.Context, method, path string, body, target any, versioned bool) error {
	response, err := c.request(ctx, method, path, body, versioned)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		return decodeError(response)
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, maxResponseBytes)).Decode(&envelope); err != nil {
		return fmt.Errorf("%w: the response could not be read: %w", ErrUnavailable, err)
	}
	if target == nil {
		return nil
	}
	if err := json.Unmarshal(envelope.Data, target); err != nil {
		return fmt.Errorf("%w: the response does not match protocol %d: %v", ErrIncompatible, Protocol, err)
	}
	return nil
}

func (c *Client) request(ctx context.Context, method, path string, body any, versioned bool) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, "http://supervisor"+path, reader)
	if err != nil {
		return nil, err
	}
	for name, values := range c.header {
		request.Header[name] = values
	}
	request.Header.Set("Authorization", "Bearer "+c.token)
	if versioned {
		request.Header.Set(ProtocolHeader, strconv.Itoa(Protocol))
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		// The socket path is fixed by the deployment and is not a secret,
		// but the error text stays out of responses.
		return nil, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	return response, nil
}

func decodeError(response *http.Response) error {
	var envelope struct {
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&envelope); err != nil || envelope.Error == nil {
		return fmt.Errorf("%w: the Supervisor answered HTTP %d", ErrUnavailable, response.StatusCode)
	}
	apiErr := &APIError{Status: response.StatusCode, Code: envelope.Error.Code, Message: envelope.Error.Message}
	if seconds, err := strconv.Atoi(response.Header.Get("Retry-After")); err == nil {
		apiErr.RetryAfter = time.Duration(seconds) * time.Second
	}
	switch apiErr.Code {
	case "protocol_unsupported", "protocol_mismatch":
		return fmt.Errorf("%w: %w", ErrIncompatible, apiErr)
	}
	return apiErr
}
