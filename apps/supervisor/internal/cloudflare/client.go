// Package cloudflare is the small Cloudflare REST API client that
// automatic remote-access setup uses. It reaches only the fixed API
// origin, never follows a redirect, bounds every request and response,
// and exposes typed operations, never a generic request. The credential
// is supplied per request, so an API token and a future OAuth access
// token use the same client.
package cloudflare

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// APIOrigin is the only origin the client sends requests to.
const APIOrigin = "https://api.cloudflare.com/client/v4"

const (
	// requestTimeout bounds one request, including reading the response.
	requestTimeout = 20 * time.Second
	// maxResponse bounds a response body. The largest response the client
	// reads is one page of zones.
	maxResponse = 2 << 20
	// maxRetries bounds the retries of an idempotent request after a rate
	// limit or a server error.
	maxRetries = 2
	// maxRetryWait bounds the wait before a retry. A longer Retry-After
	// fails the request so that the caller can report it.
	maxRetryWait = 10 * time.Second
)

// Errors that callers branch on. An *APIError matches the one that fits
// its status and Cloudflare error codes.
var (
	// ErrUnauthorized: the credential is missing, malformed, expired, or
	// revoked.
	ErrUnauthorized = errors.New("cloudflare refused the credential")
	// ErrForbidden: the credential is valid but lacks a permission or
	// does not include the resource.
	ErrForbidden = errors.New("the credential does not allow this operation")
	// ErrNotFound: the resource does not exist or the credential cannot
	// see it.
	ErrNotFound = errors.New("the cloudflare resource does not exist")
	// ErrConflict: a resource with the same identity exists.
	ErrConflict = errors.New("the cloudflare resource already exists")
	// ErrRateLimited: Cloudflare asked the client to slow down.
	ErrRateLimited = errors.New("cloudflare rate limit reached")
	// ErrQuota: the plan or a quota does not allow the resource.
	ErrQuota = errors.New("the cloudflare plan does not allow this")
	// ErrUnavailable: the API could not be reached or answered with a
	// server error.
	ErrUnavailable = errors.New("the cloudflare API is not available")
)

// Credential supplies the Authorization header of one request.
type Credential interface {
	Authorization(ctx context.Context) (string, error)
}

// APIToken is a Cloudflare API token. Its String and GoString never show
// the value, so a token cannot reach a log by formatting.
type APIToken string

// Authorization returns the bearer header value.
func (t APIToken) Authorization(context.Context) (string, error) {
	if t == "" {
		return "", ErrUnauthorized
	}
	return "Bearer " + string(t), nil
}

func (APIToken) String() string   { return "[redacted]" }
func (APIToken) GoString() string { return "[redacted]" }

// ValidAPIToken reports whether a value has the shape of an API token,
// without contacting Cloudflare.
func ValidAPIToken(value string) bool {
	if len(value) < 32 || len(value) > 512 {
		return false
	}
	for _, r := range value {
		if r <= ' ' || r > '~' {
			return false
		}
	}
	return true
}

// APIError is an unsuccessful API response. Message is Cloudflare's first
// error message, trimmed; it never contains the credential.
type APIError struct {
	Status     int
	Codes      []int
	Message    string
	RetryAfter time.Duration
}

func (e *APIError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("cloudflare API status %d", e.Status)
	}
	return fmt.Sprintf("cloudflare API status %d: %s", e.Status, e.Message)
}

// Cloudflare error codes the client classifies. The HTTP status is the
// primary signal; these codes cover answers that use 400 for a refusal.
var (
	unauthorizedCodes = []int{1000, 6003, 6111, 9106, 9109, 10001}
	forbiddenCodes    = []int{9103, 10000}
	conflictCodes     = []int{81053, 81054, 81057, 81058, 1013}
	quotaCodes        = []int{20080, 20090, 1036, 1037}
)

func (e *APIError) has(codes []int) bool {
	for _, code := range e.Codes {
		for _, candidate := range codes {
			if code == candidate {
				return true
			}
		}
	}
	return false
}

// Is classifies the error.
func (e *APIError) Is(target error) bool {
	switch target {
	case ErrUnauthorized:
		return e.Status == http.StatusUnauthorized || (e.Status != http.StatusForbidden && e.has(unauthorizedCodes))
	case ErrForbidden:
		return e.Status == http.StatusForbidden || e.has(forbiddenCodes)
	case ErrNotFound:
		return e.Status == http.StatusNotFound
	case ErrConflict:
		return e.Status == http.StatusConflict || e.has(conflictCodes)
	case ErrRateLimited:
		return e.Status == http.StatusTooManyRequests
	case ErrQuota:
		return e.has(quotaCodes)
	case ErrUnavailable:
		return e.Status >= 500
	}
	return false
}

// Client calls the Cloudflare API with one credential.
type Client struct {
	http       *http.Client
	base       string
	credential Credential
	sleep      func(context.Context, time.Duration) error
}

// New returns a client for the fixed API origin.
func New(credential Credential) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = requestTimeout
	transport.MaxResponseHeaderBytes = 64 << 10
	return newClient(APIOrigin, &http.Client{Transport: transport}, credential)
}

// NewLoopback returns a client for a test server on the loopback
// interface. It refuses every other origin.
func NewLoopback(base string, credential Credential) (*Client, error) {
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme != "http" || (parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "::1") {
		return nil, fmt.Errorf("a test client needs a loopback origin, not %q", base)
	}
	return newClient(base, &http.Client{}, credential), nil
}

// newClient lets tests point the client at a local server.
func newClient(base string, httpClient *http.Client, credential Credential) *Client {
	client := *httpClient
	client.Timeout = requestTimeout
	// A redirect never leaves the API, and the credential never follows
	// one.
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{http: &client, base: strings.TrimRight(base, "/"), credential: credential, sleep: sleepContext}
}

func sleepContext(ctx context.Context, wait time.Duration) error {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

type envelope struct {
	Success    bool            `json:"success"`
	Errors     []apiMessage    `json:"errors"`
	Result     json.RawMessage `json:"result"`
	ResultInfo *resultInfo     `json:"result_info"`
}

type apiMessage struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type resultInfo struct {
	Page       int `json:"page"`
	PerPage    int `json:"per_page"`
	TotalPages int `json:"total_pages"`
	Count      int `json:"count"`
	TotalCount int `json:"total_count"`
}

var (
	hexID  = regexp.MustCompile(`^[0-9a-f]{32}$`)
	uuidID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// ErrInvalidID answers an identifier that is not one Cloudflare issues.
// The client checks every identifier it puts in a path.
var ErrInvalidID = errors.New("not a cloudflare identifier")

func checkHex(values ...string) error {
	for _, value := range values {
		if !hexID.MatchString(value) {
			return fmt.Errorf("%w: %q", ErrInvalidID, truncate(value, 40))
		}
	}
	return nil
}

func checkUUID(value string) error {
	if !uuidID.MatchString(value) {
		return fmt.Errorf("%w: %q", ErrInvalidID, truncate(value, 40))
	}
	return nil
}

// do sends one request and decodes its result into out. GET, PUT and
// DELETE are retried after a rate limit or a server error; POST is not,
// because it creates a resource.
func (c *Client) do(ctx context.Context, method, path string, query url.Values, body, out any) (*resultInfo, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, err
		}
	}
	target := c.base + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	for attempt := 0; ; attempt++ {
		info, err := c.once(ctx, method, target, payload, out)
		var apiErr *APIError
		retryable := method != http.MethodPost && attempt < maxRetries &&
			(errors.Is(err, ErrRateLimited) || errors.Is(err, ErrUnavailable))
		if !retryable {
			return info, err
		}
		wait := time.Duration(attempt+1) * time.Second
		if errors.As(err, &apiErr) && apiErr.RetryAfter > 0 {
			wait = apiErr.RetryAfter
		}
		if wait > maxRetryWait {
			return info, err
		}
		if sleepErr := c.sleep(ctx, wait); sleepErr != nil {
			return info, err
		}
	}
}

func (c *Client) once(ctx context.Context, method, target string, payload []byte, out any) (*resultInfo, error) {
	authorization, err := c.credential.Authorization(ctx)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	var reader io.Reader
	if payload != nil {
		reader = bytes.NewReader(payload)
	}
	request, err := http.NewRequestWithContext(ctx, method, target, reader)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", authorization)
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "Tilecast-Supervisor")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		// The transport error can name the URL; it never holds the header.
		if ctx.Err() != nil && errors.Is(err, context.DeadlineExceeded) {
			return nil, fmt.Errorf("%w: the request timed out", ErrUnavailable)
		}
		if errors.Is(err, context.Canceled) {
			return nil, err
		}
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read the response: %v", ErrUnavailable, err)
	}
	if len(raw) > maxResponse {
		return nil, fmt.Errorf("%w: the response is larger than %d bytes", ErrUnavailable, maxResponse)
	}
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		return nil, &APIError{Status: response.StatusCode, Message: "unexpected redirect"}
	}
	var decoded envelope
	decodeErr := json.Unmarshal(raw, &decoded)
	if response.StatusCode >= 400 || decodeErr != nil || !decoded.Success {
		apiErr := &APIError{Status: response.StatusCode, RetryAfter: retryAfter(response.Header.Get("Retry-After"))}
		for _, item := range decoded.Errors {
			apiErr.Codes = append(apiErr.Codes, item.Code)
			if apiErr.Message == "" {
				apiErr.Message = truncate(item.Message, 300)
			}
		}
		if response.StatusCode < 400 && decodeErr != nil {
			return nil, fmt.Errorf("%w: the response is not JSON", ErrUnavailable)
		}
		return nil, apiErr
	}
	if out != nil && len(decoded.Result) > 0 && string(decoded.Result) != "null" {
		if err := json.Unmarshal(decoded.Result, out); err != nil {
			return nil, fmt.Errorf("%w: unexpected result: %v", ErrUnavailable, err)
		}
	}
	return decoded.ResultInfo, nil
}

func retryAfter(value string) time.Duration {
	seconds, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || seconds < 0 {
		return 0
	}
	return time.Duration(seconds) * time.Second
}

func truncate(value string, limit int) string {
	value = strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f {
			return ' '
		}
		return r
	}, value)
	if len(value) <= limit {
		return value
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(value[cut]) {
		cut--
	}
	return value[:cut] + "…"
}
