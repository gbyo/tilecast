package cloudflare

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testToken = APIToken("test-token-0123456789abcdefghijklmnopqrstuvwxyz")

func testClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client := newClient(server.URL, server.Client(), testToken)
	client.sleep = func(context.Context, time.Duration) error { return nil }
	return client
}

func writeResult(w http.ResponseWriter, status int, result any, info map[string]int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	body := map[string]any{"success": status < 400, "errors": []any{}, "messages": []any{}, "result": result}
	if info != nil {
		body["result_info"] = info
	}
	_ = json.NewEncoder(w).Encode(body)
}

func writeErrors(w http.ResponseWriter, status int, code int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "errors": []any{map[string]any{"code": code, "message": message}}, "result": nil})
}

func TestAPITokenNeverFormats(t *testing.T) {
	if got := fmt.Sprintf("%v %s %#v", testToken, testToken, testToken); strings.Contains(got, "test-token") {
		t.Fatalf("token formatted as %q", got)
	}
}

func TestRequestsCarryBearerAndFixedPaths(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+string(testToken) {
			t.Errorf("authorization header %q", r.Header.Get("Authorization"))
		}
		if r.URL.Path != "/user/tokens/verify" {
			t.Errorf("path %q", r.URL.Path)
		}
		writeResult(w, 200, map[string]any{"id": strings.Repeat("a", 32), "status": "active", "expires_on": "2027-01-01T00:00:00Z"}, nil)
	})
	status, err := client.VerifyUserToken(context.Background())
	if err != nil || status.Status != "active" || status.ExpiresOn == nil {
		t.Fatalf("verify = %+v, %v", status, err)
	}
}

func TestZonesFollowsPages(t *testing.T) {
	account := strings.Repeat("b", 32)
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("status") != "active" {
			t.Errorf("status filter %q", r.URL.Query().Get("status"))
		}
		page := r.URL.Query().Get("page")
		var zones []map[string]any
		count := 50
		if page == "2" {
			count = 3
		}
		for i := range count {
			zones = append(zones, map[string]any{"id": fmt.Sprintf("%032x", i+1+50*len(page)), "name": fmt.Sprintf("z%s-%d.org", page, i), "status": "active", "account": map[string]string{"id": account, "name": "Library"}})
		}
		writeResult(w, 200, zones, map[string]int{"page": 1, "per_page": 50, "total_pages": 2})
	})
	zones, more, err := client.Zones(context.Background())
	if err != nil || more || len(zones) != 53 {
		t.Fatalf("zones = %d, %v, %v", len(zones), more, err)
	}
}

func TestErrorClassification(t *testing.T) {
	cases := []struct {
		status, code int
		want         error
	}{
		{401, 0, ErrUnauthorized},
		{400, 6003, ErrUnauthorized},
		{403, 9109, ErrForbidden},
		{400, 10000, ErrForbidden},
		{400, 81053, ErrConflict},
		{404, 0, ErrNotFound},
		{400, 20080, ErrQuota},
	}
	for _, tc := range cases {
		client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
			writeErrors(w, tc.status, tc.code, "refused")
		})
		_, err := client.VerifyUserToken(context.Background())
		if !errors.Is(err, tc.want) {
			t.Errorf("status %d code %d: %v is not %v", tc.status, tc.code, err, tc.want)
		}
		if strings.Contains(err.Error(), string(testToken)) {
			t.Errorf("error repeats the token: %v", err)
		}
	}
}

func TestRateLimitRetriesIdempotentRequests(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) < 3 {
			w.Header().Set("Retry-After", "1")
			writeErrors(w, 429, 971, "slow down")
			return
		}
		writeResult(w, 200, map[string]any{"status": "active"}, nil)
	})
	if _, err := client.VerifyUserToken(context.Background()); err != nil || calls.Load() != 3 {
		t.Fatalf("calls = %d, err = %v", calls.Load(), err)
	}
}

func TestRateLimitNeverRetriesCreation(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		writeErrors(w, 429, 971, "slow down")
	})
	_, err := client.CreateTunnel(context.Background(), strings.Repeat("c", 32), "tilecast")
	if !errors.Is(err, ErrRateLimited) || calls.Load() != 1 {
		t.Fatalf("calls = %d, err = %v", calls.Load(), err)
	}
}

func TestLongRetryAfterFails(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "3600")
		writeErrors(w, 429, 971, "slow down")
	})
	if _, err := client.VerifyUserToken(context.Background()); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("err = %v", err)
	}
}

func TestRedirectIsRefused(t *testing.T) {
	var followed atomic.Bool
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			followed.Store(true)
		}
		http.Redirect(w, r, "/elsewhere", http.StatusFound)
	})
	if _, err := client.VerifyUserToken(context.Background()); err == nil || followed.Load() {
		t.Fatalf("redirect followed = %v, err = %v", followed.Load(), err)
	}
}

func TestResponseSizeIsBounded(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"result":"`))
		_, _ = w.Write([]byte(strings.Repeat("x", maxResponse+10)))
		_, _ = w.Write([]byte(`"}`))
	})
	if _, err := client.VerifyUserToken(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

func TestIdentifiersAreChecked(t *testing.T) {
	client := testClient(t, func(http.ResponseWriter, *http.Request) {
		t.Error("a request with an invalid identifier was sent")
	})
	if _, err := client.DNSRecords(context.Background(), "../accounts", "x.example.org"); !errors.Is(err, ErrInvalidID) {
		t.Fatalf("zone id: %v", err)
	}
	if _, err := client.Tunnel(context.Background(), strings.Repeat("a", 32), "not-a-uuid"); !errors.Is(err, ErrInvalidID) {
		t.Fatalf("tunnel id: %v", err)
	}
}

func TestDeletesAreIdempotent(t *testing.T) {
	var paths []string
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		writeErrors(w, 404, 1003, "not found")
	})
	account, zone := strings.Repeat("a", 32), strings.Repeat("b", 32)
	tunnel := "c1744f8b-faa1-48a4-9e5c-02ac921467fa"
	if err := client.DeleteTunnel(context.Background(), account, tunnel); err != nil {
		t.Fatal(err)
	}
	if err := client.DeleteDNSRecord(context.Background(), zone, strings.Repeat("d", 32)); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"DELETE /accounts/" + account + "/cfd_tunnel/" + tunnel + "/connections",
		"DELETE /accounts/" + account + "/cfd_tunnel/" + tunnel,
		"DELETE /zones/" + zone + "/dns_records/" + strings.Repeat("d", 32),
	}
	if strings.Join(paths, "\n") != strings.Join(want, "\n") {
		t.Fatalf("paths = %v", paths)
	}
}

func TestEntrypointRulesetAbsent(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, _ *http.Request) {
		writeErrors(w, 404, 10003, "could not find entrypoint ruleset")
	})
	ruleset, err := client.EntrypointRuleset(context.Background(), strings.Repeat("a", 32), PhaseConfigSettings)
	if err != nil || ruleset != nil {
		t.Fatalf("ruleset = %v, err = %v", ruleset, err)
	}
}

func TestRealOriginIsFixed(t *testing.T) {
	if client := New(testToken); client.base != APIOrigin || !strings.HasPrefix(APIOrigin, "https://api.cloudflare.com/") {
		t.Fatalf("base = %q", client.base)
	}
}
