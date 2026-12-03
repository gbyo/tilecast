package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func TestLinkTuningSettings(t *testing.T) {
	fixture := supervisortest.New(t)
	const token = "test credential"
	link := NewLinkServer(fixture.Supervisor, func() ([]byte, error) { return []byte(token), nil }, []int{ServerUID}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := link.Handler()
	call := func(method, path string, body any, credential string) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+credential)
		req.Header.Set(ProtocolHeader, "1")
		req = req.WithContext(context.WithValue(req.Context(), contextKey{}, peerResult{peer: Peer{UID: ServerUID}}))
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, req)
		return result
	}
	const path = "/v1/settings/tuning"
	if result := call(http.MethodGet, path, nil, "wrong"); result.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated tuning = %d", result.Code)
	}
	handshake := call(http.MethodPost, "/v1/handshake", HandshakeRequest{Protocols: []int{1}, ServerVersion: "1.6.0"}, token)
	if handshake.Code != http.StatusOK || !bytes.Contains(handshake.Body.Bytes(), []byte(`"tuning-settings"`)) {
		t.Fatalf("handshake = %d %s", handshake.Code, handshake.Body)
	}
	result := call(http.MethodGet, path, nil, token)
	var envelope struct {
		Data tuningRequest `json:"data"`
	}
	if result.Code != http.StatusOK || json.Unmarshal(result.Body.Bytes(), &envelope) != nil {
		t.Fatalf("tuning = %d %s", result.Code, result.Body)
	}
	change := envelope.Data
	if change.Settings.MediaWorkers != 2 {
		t.Fatalf("tuning = %+v", change)
	}
	change.Settings.MediaWorkers = 33
	if result := call(http.MethodPut, path, change, token); result.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid tuning = %d %s", result.Code, result.Body)
	}
	change.Settings.MediaWorkers = 4
	result = call(http.MethodPut, path, change, token)
	var job struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if result.Code != http.StatusAccepted || json.Unmarshal(result.Body.Bytes(), &job) != nil {
		t.Fatalf("apply = %d %s", result.Code, result.Body)
	}
	if done := fixture.WaitJob(t, job.Data.ID); done.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", done)
	}
	if result := call(http.MethodPut, path, change, token); result.Code != http.StatusConflict {
		t.Fatalf("stale tuning = %d %s", result.Code, result.Body)
	}
}
