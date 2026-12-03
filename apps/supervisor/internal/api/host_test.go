package api

import (
	"net/http"
	"testing"
)

func TestHostTransactionsNeedConfirmation(t *testing.T) {
	fixture, _, socket := serve(t, allowSelf())
	response, decoded := raw(t, socket, http.MethodGet, "/v1/host/transactions", "", nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("transactions = %d %v", response.StatusCode, decoded)
	}
	for _, call := range []struct{ path, body string }{
		{"/v1/detach/apply", `{"acknowledgements":[]}`},
		{"/v1/recovery/restore", `{"source":"local","archive":"tilecast-backup-20261130T120000Z.tar"}`},
	} {
		response, decoded := raw(t, socket, http.MethodPost, call.path, "application/json", []byte(call.body))
		if response.StatusCode != http.StatusBadRequest || errorCode(decoded) != "confirmation_required" {
			t.Fatalf("%s = %d %v", call.path, response.StatusCode, decoded)
		}
	}
	// A request names an archive and sends its bytes, never a host path.
	response, decoded = raw(t, socket, http.MethodPut, "/v1/recovery/archives/tilecast-backup-20261130T120000Z.tar", "application/json", []byte(`{"path":"/etc/shadow"}`))
	if response.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("import with JSON = %d %v", response.StatusCode, decoded)
	}
	response, decoded = raw(t, socket, http.MethodPut, "/v1/recovery/archives/..%2Fshadow", "application/octet-stream", []byte("data"))
	if response.StatusCode < 400 {
		t.Fatalf("import of an invalid name = %d %v", response.StatusCode, decoded)
	}
	// Unknown fields are refused.
	response, decoded = raw(t, socket, http.MethodPost, "/v1/adoption/apply", "application/json", []byte(`{"project":"tilecast","fingerprint":"x","compose":"services: {}"}`))
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("apply with a Compose file = %d %v", response.StatusCode, decoded)
	}
	if calls := fixture.Engine.CallList(); len(calls) != 0 {
		t.Fatalf("the engine was called: %v", calls)
	}
}

func TestLinkRecoveryNeedsASession(t *testing.T) {
	h := serveLink(t, self())
	response, decoded, _ := h.call(t, linkCall{method: http.MethodPost, path: "/v1/recovery/session", body: map[string]any{}})
	if response.StatusCode != http.StatusBadRequest || errorCode(decoded) != "setup_code_required" {
		t.Fatalf("session without the setup code = %d %v", response.StatusCode, decoded)
	}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/recovery/session", body: map[string]any{"setupCodeVerified": true}})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("session = %d %v", response.StatusCode, decoded)
	}
	token, _ := decoded["data"].(map[string]any)["token"].(string)
	call := func(method, path, session string, body any) (*http.Response, map[string]any) {
		request := linkCall{method: method, path: path, body: body}
		response, decoded, _ := h.callWith(t, request, map[string]string{RecoveryHeader: session})
		return response, decoded
	}
	last := "0"
	if token[len(token)-1:] == last {
		last = "1"
	}
	for _, session := range []string{"", token[:len(token)-1] + last, "wrong"} {
		if response, decoded := call(http.MethodGet, "/v1/recovery/offsite", session, nil); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("offsite with session %q = %d %v", session, response.StatusCode, decoded)
		}
	}
	if response, decoded := call(http.MethodGet, "/v1/recovery/offsite", token, nil); response.StatusCode != http.StatusOK {
		t.Fatalf("offsite = %d %v", response.StatusCode, decoded)
	}
	// A recovery connects an existing repository; it never creates one.
	if response, decoded := call(http.MethodPut, "/v1/recovery/offsite", token, map[string]any{"create": true, "destination": map[string]any{"type": "local"}}); response.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("create = %d %v", response.StatusCode, decoded)
	}
	// Host transactions are not offered to the Server.
	for _, path := range []string{"/v1/adoption/plan", "/v1/adoption/apply", "/v1/detach/apply", "/v1/attach", "/v1/recovery/recover"} {
		if response, decoded := call(http.MethodPost, path, token, map[string]any{}); response.StatusCode != http.StatusNotFound && response.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("%s = %d %v", path, response.StatusCode, decoded)
		}
	}
	if response, decoded := call(http.MethodDelete, "/v1/recovery/session", token, nil); response.StatusCode != http.StatusOK {
		t.Fatalf("end = %d %v", response.StatusCode, decoded)
	}
	if response, _ := call(http.MethodGet, "/v1/recovery/offsite", token, nil); response.StatusCode != http.StatusUnauthorized {
		t.Fatal("an ended session still authorizes")
	}
}
