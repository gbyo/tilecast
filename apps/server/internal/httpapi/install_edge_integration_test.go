package httpapi

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

func TestEdgeInstallScriptUsesCanonicalURLKeyAndDependencies(t *testing.T) {
	baseline, err := os.ReadFile("../../../edge/release/system-baseline.txt")
	if err != nil {
		t.Fatal(err)
	}
	if string(baseline) != edgeSystemBaseline {
		t.Fatal("embedded Edge package baseline is stale; run go generate ./apps/server/internal/httpapi")
	}
	s := &server{publicURL: "https://signage.example.org", installLimiter: newRateLimiter(60, time.Minute)}
	record := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://internal.example/install-edge.sh", nil)
	s.routes().ServeHTTP(record, req)
	if record.Code != http.StatusOK || record.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("script status %d; headers %v", record.Code, record.Header())
	}
	raw := record.Body.String()
	for _, wanted := range []string{`server="https://signage.example.org"`, config.DefaultUpdateManifestPublicKey,
		"libgstreamer1.0-0", "bubblewrap", "/api/v1/install/edge/latest/"} {
		if !strings.Contains(raw, wanted) {
			t.Errorf("script missing %q", wanted)
		}
	}
	if strings.Contains(raw, "__TILECAST_") {
		t.Fatal("script has an unexpanded placeholder")
	}
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("Bash is required for the script parser check")
	}
	parser := exec.Command("bash", "-n")
	parser.Stdin = strings.NewReader(raw)
	if output, err := parser.CombinedOutput(); err != nil {
		t.Fatalf("served script has invalid Bash syntax: %v\n%s", err, output)
	}
	for _, tc := range []struct {
		args []string
		want string
		ok   bool
	}{
		{[]string{"--help"}, "--desktop NAME", true},
		{[]string{"--seat", "seat1"}, "--seat requires --desktop", false},
		{[]string{"--desktop", "signage", "--take-display"}, "mutually exclusive", false},
		{[]string{"--desktop", "../root"}, "--desktop needs a local account name", false},
	} {
		cmd := exec.Command("bash", append([]string{"-s", "--"}, tc.args...)...)
		cmd.Stdin = strings.NewReader(raw)
		output, err := cmd.CombinedOutput()
		if (err == nil) != tc.ok || !strings.Contains(string(output), tc.want) {
			t.Errorf("script args %v: %v: %s", tc.args, err, output)
		}
	}
}

func TestEdgeInstallReleasePinsVerifiedStableAssets(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		key, private, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		root := t.TempDir()
		env.server.updates, err = updates.NewService(env.pool, nil, updates.Config{
			Root: root, TrustedPublicKey: base64.StdEncoding.EncodeToString(key), MaxAPKBytes: 10 << 20,
		})
		if err != nil {
			t.Fatal(err)
		}
		env.server.installLimiter = newRateLimiter(60, time.Minute)
		env.server.publicURL = "https://players.example.org/"
		routes := env.server.routes()
		ctx := context.Background()

		do := func(method, path, byteRange string, want int) *httptest.ResponseRecorder {
			t.Helper()
			req := httptest.NewRequest(method, path, nil)
			if byteRange != "" {
				req.Header.Set("Range", byteRange)
			}
			got := httptest.NewRecorder()
			routes.ServeHTTP(got, req)
			if got.Code != want {
				t.Fatalf("%s %s got %d, want %d. Body: %s", method, path, got.Code, want, got.Body)
			}
			return got
		}
		latest := func(arch string, want uuid.UUID) {
			t.Helper()
			response := do(http.MethodGet, "/api/v1/install/edge/latest/"+arch, "", http.StatusOK)
			var payload struct {
				Data struct {
					ReleaseID    uuid.UUID
					Architecture string
				}
			}
			if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if payload.Data.ReleaseID != want || payload.Data.Architecture != arch || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("unexpected selection response: %s", response.Body)
			}
			if response.Header().Get("Content-Type") != "application/json; charset=utf-8" || response.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(response.Header().Get("Content-Security-Policy"), "default-src 'none'") {
				t.Fatalf("unsafe public release metadata headers: %v", response.Header())
			}
		}
		asset := func(id uuid.UUID, kind string) string {
			return "/api/v1/install/edge/releases/" + id.String() + "/" + kind
		}
		cache := func(arch, version, channel, body string) (uuid.UUID, []byte, string) {
			t.Helper()
			code, ok := updates.EdgeVersionCode(version)
			if !ok {
				t.Fatal("invalid fixture version " + version)
			}
			digest := fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
			name := updates.EdgeArtifactName(version, arch)
			manifest := updates.Manifest{
				SchemaVersion: 1, Product: updates.EdgeProduct, Platform: updates.PlatformLinux,
				PlayerFamily: updates.FamilyEdge, Arch: arch, VersionName: version, VersionCode: code, Channel: channel,
				ArtifactAssetName: name, ArtifactSizeBytes: int64(len(body)), ArtifactSHA256: digest,
				ReleaseManifestSHA256: digest, SBOMSHA256: digest, StateSchemaVersion: 1,
			}
			raw, err := json.MarshalIndent(manifest, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			signature := base64.StdEncoding.EncodeToString(ed25519.Sign(private, raw))
			path := filepath.Join(t.TempDir(), name)
			if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
			imported, err := env.server.updates.ImportUpload(ctx, path, name, raw, []byte(signature), nil)
			if err != nil {
				t.Fatal(err)
			}
			return imported.ID, raw, signature
		}

		do(http.MethodGet, "/api/v1/install/edge/latest/riscv64", "", http.StatusBadRequest)
		availability := do(http.MethodGet, "/api/v1/install/edge", "", http.StatusOK)
		if !strings.Contains(availability.Body.String(), `"serverUrl":"https://players.example.org"`) ||
			!strings.Contains(availability.Body.String(), `"releases":[]`) {
			t.Fatalf("expected the canonical URL with no releases: %s", availability.Body)
		}
		missing := do(http.MethodGet, "/api/v1/install/edge/latest/x86_64", "", http.StatusNotFound)
		if !strings.Contains(missing.Body.String(), "Settings") {
			t.Fatalf("missing release response lacks cache instructions: %s", missing.Body)
		}
		id, envelope, signature := cache("x86_64", "0.26.0", "stable", "original x86 release")
		arm, _, _ := cache("aarch64", "0.27.0", "stable", "arm release")
		latest("x86_64", id)
		latest("aarch64", arm)

		// Native setup must never expose unsigned direct Edge archive downloads.
		native, err := env.server.updates.SetupReleases(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(native) != 0 {
			t.Fatalf("Edge releases leaked into native setup: %+v", native)
		}
		if _, err := env.server.updates.SetupRelease(ctx, id); err == nil {
			t.Fatal("Edge archive accessible through native setup")
		}

		newer, _, _ := cache("x86_64", "0.27.0", "stable", "new x86 release")
		beta, _, _ := cache("x86_64", "0.28.0-beta.1", "beta", "beta x86 release")
		latest("x86_64", newer)
		newest, _, _ := cache("x86_64", "0.28.0", "stable", "missing newest archive")
		latest("x86_64", newest)
		if err := os.Remove(filepath.Join(root, newest.String()+".tar.zst")); err != nil {
			t.Fatal(err)
		}
		latest("x86_64", newer)
		do(http.MethodGet, asset(newest, "archive"), "", http.StatusNotFound)
		availability = do(http.MethodGet, "/api/v1/install/edge", "", http.StatusOK)
		body := availability.Body.String()
		if !strings.Contains(body, newer.String()) || !strings.Contains(body, arm.String()) ||
			strings.Contains(body, id.String()) || strings.Contains(body, beta.String()) {
			t.Fatalf("unexpected architecture availability: %s", availability.Body)
		}
		if got := do(http.MethodGet, asset(id, "envelope"), "", http.StatusOK); !bytes.Equal(got.Body.Bytes(), envelope) {
			t.Fatal("the selected envelope bytes changed")
		}
		if got := do(http.MethodGet, asset(id, "signature"), "", http.StatusOK); got.Body.String() != signature {
			t.Fatal("the selected signature changed")
		}
		if got := do(http.MethodGet, asset(id, "envelope"), "bytes=0-7", http.StatusOK); !bytes.Equal(got.Body.Bytes(), envelope) {
			t.Fatal("a range request changed the signed envelope")
		}
		if got := do(http.MethodGet, asset(id, "signature"), "bytes=0-7", http.StatusOK); got.Body.String() != signature {
			t.Fatal("a range request changed the signature")
		}
		if got := do(http.MethodGet, asset(id, "archive"), "", http.StatusOK); got.Body.String() != "original x86 release" {
			t.Fatal("the selected archive changed")
		}
		if got := do(http.MethodGet, asset(id, "archive"), "bytes=0-7", http.StatusPartialContent); got.Body.String() != "original" {
			t.Fatalf("range body = %q", got.Body.String())
		}
		if got := do(http.MethodHead, asset(id, "archive"), "", http.StatusOK); got.Body.Len() != 0 || got.Header().Get("Content-Length") != "20" {
			t.Fatalf("invalid HEAD response: %s, %v", got.Body, got.Header())
		}
		for _, kind := range []string{"envelope", "signature", "archive"} {
			do(http.MethodGet, asset(beta, kind), "", http.StatusNotFound)
		}
		do(http.MethodGet, asset(id, "unknown"), "", http.StatusNotFound)
		do(http.MethodGet, "/api/v1/install/edge/releases/not-a-uuid/archive", "", http.StatusNotFound)
		cacheLinuxRelease(t, env, root, []byte("Legacy release"))
		var legacy uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT id FROM player_releases WHERE player_family='electron-linux'`).Scan(&legacy); err != nil {
			t.Fatal(err)
		}
		do(http.MethodGet, asset(legacy, "archive"), "", http.StatusNotFound)

		if _, err := env.pool.Exec(ctx, `UPDATE player_releases SET manifest_signature='invalid' WHERE id=$1`, newer); err != nil {
			t.Fatal(err)
		}
		do(http.MethodGet, asset(newer, "envelope"), "", http.StatusNotFound)
		latest("x86_64", id)
		if _, err := env.pool.Exec(ctx, `UPDATE player_releases SET cache_status='missing',verification_status='verified_manifest' WHERE id=$1`, arm); err != nil {
			t.Fatal(err)
		}
		do(http.MethodGet, asset(arm, "archive"), "", http.StatusNotFound)
		if _, err := env.pool.Exec(ctx, `UPDATE player_releases SET cache_status='cached',verification_status='verified' WHERE id=$1`, arm); err != nil {
			t.Fatal(err)
		}
		if _, err := env.server.updates.Purge(ctx, id); err != nil {
			t.Fatal(err)
		}
		for _, kind := range []string{"envelope", "signature", "archive"} {
			do(http.MethodGet, asset(id, kind), "", http.StatusNotFound)
		}
		if err := os.Remove(filepath.Join(root, arm.String()+".tar.zst")); err != nil {
			t.Fatal(err)
		}
		do(http.MethodGet, "/api/v1/install/edge/latest/aarch64", "", http.StatusNotFound)
	})
}

type edgeDeadlineRecorder struct {
	*httptest.ResponseRecorder
	deadlines []time.Time
}

func (w *edgeDeadlineRecorder) SetWriteDeadline(deadline time.Time) error {
	w.deadlines = append(w.deadlines, deadline)
	return nil
}

func TestEdgeArchiveRefreshesWriteDeadline(t *testing.T) {
	recorder := &edgeDeadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	writer := edgeArchiveWriter{recorder}
	for _, chunk := range []string{"first", "second"} {
		before := time.Now()
		if _, err := writer.Write([]byte(chunk)); err != nil {
			t.Fatal(err)
		}
		deadline := recorder.deadlines[len(recorder.deadlines)-1]
		if deadline.Before(before.Add(edgeArchiveWriteTimeout)) || deadline.After(time.Now().Add(edgeArchiveWriteTimeout)) {
			t.Fatalf("unexpected deadline: %v", deadline)
		}
	}
	if len(recorder.deadlines) != 2 || recorder.Body.String() != "firstsecond" {
		t.Fatalf("deadlines=%v body=%q", recorder.deadlines, recorder.Body.String())
	}
}
