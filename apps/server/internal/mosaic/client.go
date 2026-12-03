package mosaic

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// ProductionEndpoint is the only collector a release build reports to. It is
// compiled in: neither the collector nor Studio can change it.
const ProductionEndpoint = "https://mosaic.tilecast.org"

const (
	reportsPath      = "/v1/reports"
	deletePath       = "/v1/delete"
	rotatePath       = "/v1/rotate-key"
	requestTimeout   = 30 * time.Second
	maxResponseBytes = 64 << 10
)

// validateEndpoint accepts the production collector, or on development
// builds an HTTPS collector or a loopback HTTP collector for local testing.
func validateEndpoint(raw string, release bool) (string, error) {
	if release || raw == "" {
		return ProductionEndpoint, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || (parsed.Path != "" && parsed.Path != "/") {
		return "", errors.New("TILECAST_MOSAIC_ENDPOINT must be an origin such as https://mosaic.example")
	}
	switch parsed.Scheme {
	case "https":
	case "http":
		host := parsed.Hostname()
		if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return "", errors.New("TILECAST_MOSAIC_ENDPOINT may use http only for a loopback collector")
		}
	default:
		return "", errors.New("TILECAST_MOSAIC_ENDPOINT must use https")
	}
	return strings.TrimSuffix(parsed.String(), "/"), nil
}

type client struct {
	endpoint string
	http     *http.Client
	now      func() time.Time
}

func newClient(endpoint string) *client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyFromEnvironment
	transport.DialContext = (&net.Dialer{Timeout: 10 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 20 * time.Second
	return &client{
		endpoint: endpoint,
		http: &http.Client{
			Transport: transport,
			Timeout:   requestTimeout,
			// A collector cannot redirect a report anywhere else.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now,
	}
}

// response is the collector's answer, reduced to the fields a Server acts on.
type response struct {
	Status        int
	Code          string
	Outcome       string
	RetryAfter    time.Duration
	IntervalHours int
	Algorithm     string
}

func (c *client) post(ctx context.Context, path string, identity Identity, body []byte) (response, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	reply, err := c.signedPost(ctx, path, body, identity.signPostQuantum)
	if err != nil || !(path == reportsPath && reply.Status == http.StatusConflict && reply.Code == "identity_conflict" ||
		path == deletePath && reply.Status == http.StatusUnauthorized && reply.Code == "invalid_signature") {
		return reply, err
	}
	rotated, err := c.rotate(ctx, identity)
	if err != nil {
		return response{}, err
	}
	if rotated.Status == http.StatusOK && rotated.Algorithm == pqAlgorithm ||
		rotated.Status == http.StatusNotFound && rotated.Code == "identity_expired" {
		return c.signedPost(ctx, path, body, identity.signPostQuantum)
	}
	if rotated.Status >= 200 && rotated.Status < 300 || rotated.Status == http.StatusNotFound {
		return response{}, errors.New("collector did not confirm Mosaic key rotation")
	}
	if path == deletePath && rotated.Status == http.StatusConflict {
		// A rejected rotation does not confirm deletion.
		return reply, nil
	}
	return rotated, nil
}

func (c *client) rotate(ctx context.Context, identity Identity) (response, error) {
	key, err := identity.postQuantumKey()
	if err != nil {
		return response{}, err
	}
	body, err := json.Marshal(map[string]string{
		"installationId": identity.InstallationID,
		"publicKey":      base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()),
	})
	if err != nil {
		return response{}, err
	}
	return c.signedPost(ctx, rotatePath, body, func(request *http.Request, body []byte, now time.Time) error {
		if err := identity.sign(request, body, now); err != nil {
			return err
		}
		signature, err := identity.postQuantumSignature(request, body, now.Unix(), key)
		request.Header.Set(headerNewSignature, signature)
		return err
	})
}

func (c *client) signedPost(ctx context.Context, path string, body []byte, sign func(*http.Request, []byte, time.Time) error) (response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint+path, bytes.NewReader(body))
	if err != nil {
		return response{}, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "Tilecast-Mosaic/1")
	if err := sign(request, body, c.now()); err != nil {
		return response{}, err
	}
	reply, err := c.http.Do(request)
	if err != nil {
		return response{}, err
	}
	defer reply.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(reply.Body, maxResponseBytes))
	result := response{Status: reply.StatusCode, RetryAfter: parseRetryAfter(reply.Header.Get("Retry-After"), c.now())}
	var decoded struct {
		Data *struct {
			Status        string `json:"status"`
			IntervalHours int    `json:"intervalHours"`
			Algorithm     string `json:"algorithm"`
		} `json:"data"`
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &decoded) == nil {
		if decoded.Data != nil {
			result.Outcome = decoded.Data.Status
			result.IntervalHours = decoded.Data.IntervalHours
			result.Algorithm = decoded.Data.Algorithm
		}
		if decoded.Error != nil {
			result.Code = decoded.Error.Code
		}
	}
	return result, nil
}

func parseRetryAfter(value string, now time.Time) time.Duration {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(value); err == nil && seconds >= 0 {
		return time.Duration(seconds) * time.Second
	}
	if when, err := http.ParseTime(value); err == nil && when.After(now) {
		return when.Sub(now)
	}
	return 0
}

func (r response) String() string {
	return fmt.Sprintf("status %d code %q", r.Status, r.Code)
}
