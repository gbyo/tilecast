package httpapi

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

// setupProvider stands in for GitHub. Its release list is unreachable, as on
// an offline installation, and a download waits until the test releases it.
type setupProvider struct {
	checks  atomic.Int32
	opened  chan string
	release chan struct{}
}

func (p *setupProvider) Releases(context.Context, string) (updates.ProviderResult, error) {
	p.checks.Add(1)
	return updates.ProviderResult{}, errors.New("network is unreachable")
}

func (p *setupProvider) Download(context.Context, string, int64) ([]byte, error) {
	return nil, errors.New("not used")
}

func (p *setupProvider) Open(ctx context.Context, url string) (*http.Response, error) {
	p.opened <- url
	select {
	case <-p.release:
	case <-ctx.Done():
	}
	return nil, errors.New("connection reset")
}

func TestSetupPreparationFetchesTheNewestStablePlayer(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		root := t.TempDir()
		public, _, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		provider := &setupProvider{opened: make(chan string, 4), release: make(chan struct{})}
		service, err := updates.NewService(env.pool, provider, updates.Config{Root: root, TrustedPublicKey: base64.StdEncoding.EncodeToString(public), MaxAPKBytes: 1 << 20})
		if err != nil {
			t.Fatal(err)
		}
		env.server.updates = service
		state := func(post bool, device setupDevice) (int, setupPreparation) {
			t.Helper()
			w := httptest.NewRecorder()
			if post {
				body, _ := json.Marshal(device)
				env.server.prepareSetupPlayer(w, httptest.NewRequest(http.MethodPost, "/api/v1/install/prepare", bytes.NewReader(body)))
			} else {
				target := "/api/v1/install/prepare?playerFamily=" + device.PlayerFamily + "&architecture=" + device.Architecture
				env.server.setupPlayerPreparation(w, httptest.NewRequest(http.MethodGet, target, nil))
			}
			var payload struct {
				Data setupPreparation `json:"data"`
			}
			if w.Code == http.StatusOK {
				if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
					t.Fatal(err)
				}
			}
			return w.Code, payload.Data
		}
		android := setupDevice{PlayerFamily: "android"}

		// An empty release list is read once; an unreachable provider leaves
		// nothing to prepare.
		if code, got := state(true, android); code != http.StatusOK || got.State != preparationUnavailable || provider.checks.Load() != 1 {
			t.Fatalf("offline preparation = %d %+v after %d checks", code, got, provider.checks.Load())
		}
		if code, got := state(false, android); code != http.StatusOK || got.State != preparationUnavailable || provider.checks.Load() != 1 {
			t.Fatalf("reading progress checked GitHub: %d %+v", code, got)
		}

		insert := func(code int, channel, cache, verification string, present bool) uuid.UUID {
			t.Helper()
			id := uuid.New()
			if _, err := env.pool.Exec(context.Background(), `INSERT INTO player_releases
				(id, github_release_id, github_tag, channel, version_code, version_name, application_id,
				 minimum_sdk, published_at, apk_name, apk_size, apk_sha256, signing_certificate_sha256,
				 manifest, manifest_signature, apk_download_url, cache_status, verification_status, platform, player_family)
				VALUES ($1,$2,$3,$4,$2,'0.60.0','org.tilecast.player',23,now(),'tilecast-player.apk',4,'hash','hash','{}'::jsonb,'','https://example.invalid/'||$3,$5,$6,'android','android')`,
				id, code, id.String(), channel, cache, verification); err != nil {
				t.Fatal(err)
			}
			if present {
				if err := os.WriteFile(filepath.Join(root, id.String()+".apk"), []byte("body"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			return id
		}
		stable := insert(600000, "stable", "missing", "verified_manifest", false)
		_ = insert(600001, "beta", "missing", "verified_manifest", false)

		if code, got := state(false, android); code != http.StatusOK || got.State != preparationIdle {
			t.Fatalf("listed release before preparation = %d %+v", code, got)
		}
		code, got := state(true, android)
		if code != http.StatusOK || got.State != preparationPreparing || got.ReleaseID == nil || *got.ReleaseID != stable || got.SizeBytes != 4 {
			t.Fatalf("preparation = %d %+v", code, got)
		}
		if url := <-provider.opened; url != "https://example.invalid/"+stable.String() {
			t.Fatalf("downloaded %q, want the newest Stable release", url)
		}
		// A second request reports the running download instead of starting another.
		if _, again := state(true, android); again.State != preparationPreparing {
			t.Fatalf("repeated preparation = %+v", again)
		}
		close(provider.release)
		deadline := time.Now().Add(5 * time.Second)
		for {
			if _, current := state(false, android); current.State == preparationFailed {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("failed download was not reported")
			}
			time.Sleep(20 * time.Millisecond)
		}
		select {
		case url := <-provider.opened:
			t.Fatalf("reading progress started a download of %s", url)
		default:
		}

		// A Server that stopped mid-download leaves a claim no worker holds.
		// Progress reports it as failed so setup offers Retry, and Retry
		// downloads again instead of waiting on the old claim.
		if _, err := env.pool.Exec(context.Background(), `UPDATE player_releases SET cache_status='downloading',verification_status='verified_manifest',cache_downloaded_bytes=2,updated_at=now() - make_interval(secs => $2) WHERE id=$1`, stable, updates.AbandonedCacheAge.Seconds()+60); err != nil {
			t.Fatal(err)
		}
		if code, got := state(false, android); code != http.StatusOK || got.State != preparationFailed {
			t.Fatalf("abandoned download progress = %d %+v", code, got)
		}
		if code, got := state(true, android); code != http.StatusOK || got.State != preparationPreparing {
			t.Fatalf("retrying an abandoned download = %d %+v", code, got)
		}
		select {
		case url := <-provider.opened:
			if url != "https://example.invalid/"+stable.String() {
				t.Fatalf("retry downloaded %q", url)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("retrying an abandoned download did not download")
		}

		// A cached Stable release is ready without another download.
		_ = insert(599999, "stable", "cached", "verified", true)
		if code, got := state(true, android); code != http.StatusOK || got.State != preparationReady {
			t.Fatalf("cached preparation = %d %+v", code, got)
		}
		select {
		case url := <-provider.opened:
			t.Fatalf("a ready device downloaded %s", url)
		default:
		}

		for _, device := range []setupDevice{{PlayerFamily: "windows"}, {PlayerFamily: "electron-linux"}, {PlayerFamily: "edge", Architecture: "armv7"}, {PlayerFamily: "android", Architecture: "x86_64"}} {
			if code, _ := state(true, device); code != http.StatusBadRequest {
				t.Fatalf("%+v accepted with %d", device, code)
			}
			if code, _ := state(false, device); code != http.StatusBadRequest {
				t.Fatalf("progress for %+v accepted with %d", device, code)
			}
		}
	})
}
