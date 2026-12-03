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

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(data string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(data))}
}

func TestForgetStatusDetachesInFlightRequest(t *testing.T) {
	link := NewLink("unused", "token", "test", nil)
	oldStarted, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	link.client.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v1/handshake" {
			return response(`{"data":{"protocol":1}}`), nil
		}
		if calls.Add(1) == 1 {
			close(oldStarted)
			<-release
			return response(`{"data":{"runningJob":"old"}}`), nil
		}
		return response(`{"data":{"runningJob":"new"}}`), nil
	})
	oldDone := make(chan Status, 1)
	go func() {
		status, _ := link.Status(context.Background())
		oldDone <- status
	}()
	<-oldStarted
	link.ForgetStatus()
	fresh, err := link.Status(context.Background())
	if err != nil || fresh.RunningJob != "new" {
		t.Fatalf("fresh status = %+v, %v", fresh, err)
	}
	close(release)
	if old := <-oldDone; old.RunningJob != "old" {
		t.Fatalf("in-flight status = %+v", old)
	}
	cached, err := link.Status(context.Background())
	if err != nil || cached.RunningJob != "new" || calls.Load() != 2 {
		t.Fatalf("cached status = %+v, %v, calls %d", cached, err, calls.Load())
	}
}

func TestCanceledRequestDoesNotMarkLinkUnavailable(t *testing.T) {
	link := NewLink("unused", "token", "test", nil)
	started := make(chan struct{})
	var calls atomic.Int32
	link.client.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v1/handshake" {
			return response(`{"data":{"protocol":1}}`), nil
		}
		if calls.Add(1) == 1 {
			close(started)
			<-r.Context().Done()
			return nil, r.Context().Err()
		}
		return response(`{"data":[]}`), nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := link.Jobs(ctx, 10)
		done <- err
	}()
	<-started
	before := link.Snapshot()
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled = %v", err)
	}
	after := link.Snapshot()
	if after.State != LinkConnected || after.CheckedAt != before.CheckedAt {
		t.Fatalf("link changed after cancellation: %+v", after)
	}
	if _, err := link.Jobs(context.Background(), 10); err != nil || calls.Load() != 2 {
		t.Fatalf("next request = %v, calls %d", err, calls.Load())
	}
}
