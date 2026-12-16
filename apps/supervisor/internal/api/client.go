package api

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

	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// DefaultSocket is the management socket of a Managed installation.
const DefaultSocket = "/run/tilecast/supervisor.sock"

// DefaultServerSocket is the restricted socket of Tilecast Server. Its
// directory is mounted read-only into the Server container.
const DefaultServerSocket = "/run/tilecast/server/server.sock"

// ServerGID is the group of the Server process in the Server image.
const ServerGID = 101

// ErrUnavailable answers a client that cannot reach the Supervisor.
var ErrUnavailable = errors.New("the Tilecast Supervisor is not reachable")

// APIError is an error response from the Supervisor.
type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string { return e.Message }

// Client calls the management API over a Unix socket.
type Client struct {
	socket string
	http   *http.Client
}

// NewClient returns a client for the socket path.
func NewClient(socket string) *Client {
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", socket)
		},
		DisableCompression: true,
	}
	return &Client{socket: socket, http: &http.Client{Transport: transport}}
}

// CloseIdleConnections releases unused connections when the client is done.
func (c *Client) CloseIdleConnections() { c.http.CloseIdleConnections() }

// Status returns the overview.
func (c *Client) Status(ctx context.Context) (supervisor.Status, error) {
	var status supervisor.Status
	err := c.do(ctx, http.MethodGet, "/v1/status", nil, &status)
	return status, err
}

// DoctorReport is the result of the doctor operation.
type DoctorReport struct {
	Checks []supervisor.Check `json:"checks"`
	Issues []supervisor.Issue `json:"issues"`
}

// Doctor runs the diagnostic checks.
func (c *Client) Doctor(ctx context.Context) (DoctorReport, error) {
	var report DoctorReport
	err := c.do(ctx, http.MethodGet, "/v1/doctor", nil, &report)
	return report, err
}

// Jobs returns recent jobs.
func (c *Client) Jobs(ctx context.Context, limit int) ([]state.Job, error) {
	var list []state.Job
	err := c.do(ctx, http.MethodGet, "/v1/jobs?limit="+strconv.Itoa(limit), nil, &list)
	return list, err
}

// Job returns one job.
func (c *Client) Job(ctx context.Context, id string) (state.Job, error) {
	var job state.Job
	err := c.do(ctx, http.MethodGet, "/v1/jobs/"+url.PathEscape(id), nil, &job)
	return job, err
}

// Reconcile starts a reconcile job.
func (c *Client) Reconcile(ctx context.Context) (state.Job, error) {
	var job state.Job
	err := c.do(ctx, http.MethodPost, "/v1/reconcile", struct{}{}, &job)
	return job, err
}

// IssueSetupCode replaces the setup code and returns the new code.
func (c *Client) IssueSetupCode(ctx context.Context) (supervisor.IssuedSetupCode, error) {
	var issued supervisor.IssuedSetupCode
	err := c.do(ctx, http.MethodPost, "/v1/setup-code", struct{}{}, &issued)
	return issued, err
}

// RotateServerCredential starts a job that replaces the Server credential.
func (c *Client) RotateServerCredential(ctx context.Context) (state.Job, error) {
	var job state.Job
	err := c.do(ctx, http.MethodPost, "/v1/server-credential", struct{}{}, &job)
	return job, err
}

// ServiceAction starts a start, stop, or restart job.
func (c *Client) ServiceAction(ctx context.Context, action string, services []string) (state.Job, error) {
	var job state.Job
	err := c.do(ctx, http.MethodPost, "/v1/services/"+url.PathEscape(action), ServiceRequest{Services: services}, &job)
	return job, err
}

// Network returns the network configuration and its health.
func (c *Client) Network(ctx context.Context) (supervisor.NetworkView, error) {
	var view supervisor.NetworkView
	err := c.do(ctx, http.MethodGet, "/v1/network", nil, &view)
	return view, err
}

// Interfaces returns the host interfaces.
func (c *Client) Interfaces(ctx context.Context) (netinfo.Report, error) {
	var report netinfo.Report
	err := c.do(ctx, http.MethodGet, "/v1/network/interfaces", nil, &report)
	return report, err
}

// CancelNetwork restores the settings of a change that waits.
func (c *Client) CancelNetwork(ctx context.Context) error {
	return c.do(ctx, http.MethodPost, "/v1/network/cancel", struct{}{}, nil)
}

// AuthorizeCloudflare verifies an API token and keeps it in the
// Supervisor's memory for Studio to use.
func (c *Client) AuthorizeCloudflare(ctx context.Context, token string) (supervisor.CloudflareAuthorization, error) {
	var authorization supervisor.CloudflareAuthorization
	err := c.do(ctx, http.MethodPost, "/v1/network/cloudflare/authorization", CloudflareTokenRequest{Token: token}, &authorization)
	return authorization, err
}

// ForgetCloudflare discards the Cloudflare authorization.
func (c *Client) ForgetCloudflare(ctx context.Context) error {
	return c.do(ctx, http.MethodDelete, "/v1/network/cloudflare/authorization", nil, nil)
}

// ResetNetwork turns off remote access and keeps or sets one local address.
func (c *Client) ResetNetwork(ctx context.Context, address string, port int, loopbackOnly bool) (state.Job, error) {
	var job state.Job
	err := c.do(ctx, http.MethodPost, "/v1/network/reset", ResetRequest{Address: address, Port: port, LoopbackOnly: loopbackOnly}, &job)
	return job, err
}

// Logs copies service output to w.
func (c *Client) Logs(ctx context.Context, service string, tail int, follow, timestamps bool, w io.Writer) error {
	query := url.Values{"service": {service}, "tail": {strconv.Itoa(tail)}}
	if follow {
		query.Set("follow", "true")
	}
	if timestamps {
		query.Set("timestamps", "true")
	}
	response, err := c.request(ctx, http.MethodGet, "/v1/logs?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return decodeError(response)
	}
	_, err = io.Copy(w, response.Body)
	if errors.Is(err, context.Canceled) {
		return nil
	}
	return err
}

func (c *Client) do(ctx context.Context, method, path string, body, target any) error {
	response, err := c.request(ctx, method, path, body)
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
	if err := json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(&envelope); err != nil {
		return fmt.Errorf("decode Supervisor response: %w", err)
	}
	if target == nil {
		return nil
	}
	return json.Unmarshal(envelope.Data, target)
}

func (c *Client) request(ctx context.Context, method, path string, body any) (*http.Response, error) {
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
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w at %s: %v", ErrUnavailable, c.socket, err)
	}
	return response, nil
}

func decodeError(response *http.Response) error {
	var envelope struct {
		Error *Error `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&envelope); err != nil || envelope.Error == nil {
		return &APIError{Status: response.StatusCode, Code: "unexpected_response", Message: fmt.Sprintf("the Supervisor answered HTTP %d", response.StatusCode)}
	}
	return &APIError{Status: response.StatusCode, Code: envelope.Error.Code, Message: envelope.Error.Message}
}

// Call sends one request of the management protocol and decodes its data
// into target. tilecast-admin uses it for the update and backup commands.
func (c *Client) Call(ctx context.Context, method, path string, body, target any) error {
	return c.do(ctx, method, path, body, target)
}

// Upload sends size bytes of content to path and decodes the data of the
// answer into target. tilecast-admin uses it to send an archive file that
// it read on the host; the Supervisor never receives the file's path.
func (c *Client) Upload(ctx context.Context, path string, size int64, content io.Reader, target any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, "http://supervisor"+path, content)
	if err != nil {
		return err
	}
	request.ContentLength = size
	request.Header.Set("Content-Type", "application/octet-stream")
	response, err := c.http.Do(request)
	if err != nil {
		return fmt.Errorf("%w at %s: %v", ErrUnavailable, c.socket, err)
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		return decodeError(response)
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(&envelope); err != nil {
		return fmt.Errorf("decode Supervisor response: %w", err)
	}
	if target == nil {
		return nil
	}
	return json.Unmarshal(envelope.Data, target)
}
