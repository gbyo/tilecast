package managed

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

type testTransport func(*http.Request) (*http.Response, error)

func (f testTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func responseJSON(body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{"Content-Type": []string{"application/json"}}}
}

func TestForgetStatusDoesNotCacheInFlightResult(t *testing.T) {
	link := NewLink("/unused", "test", "test", nil)
	started := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	link.client.http.Transport = testTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v1/handshake" {
			return responseJSON(`{"data":{"protocol":1}}`), nil
		}
		if calls.Add(1) == 1 {
			close(started)
			<-release
		}
		return responseJSON(`{"data":{}}`), nil
	})
	done := make(chan error)
	go func() { _, err := link.Status(context.Background()); done <- err }()
	<-started
	link.ForgetStatus()
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := link.Status(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 2 {
		t.Fatalf("status requests = %d", calls.Load())
	}
}

func TestCanceledRequestDoesNotDisconnectLink(t *testing.T) {
	link := NewLink("/unused", "test", "test", nil)
	var calls atomic.Int32
	started := make(chan struct{})
	link.client.http.Transport = testTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v1/handshake" {
			return responseJSON(`{"data":{"protocol":1}}`), nil
		}
		if calls.Add(1) == 1 {
			close(started)
			<-r.Context().Done()
			return nil, r.Context().Err()
		}
		return responseJSON(`{"data":[]}`), nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { _, err := link.Jobs(ctx, 20); done <- err }()
	<-started
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled call: %v", err)
	}
	if link.Snapshot().State != LinkConnected {
		t.Fatal("canceled browser disconnected link")
	}
	if _, err := link.Jobs(context.Background(), 20); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 2 {
		t.Fatalf("job requests = %d", calls.Load())
	}
}
