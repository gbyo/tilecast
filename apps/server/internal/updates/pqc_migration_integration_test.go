package updates

import (
	"context"
	"crypto/mldsa"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/releasesignature"
)

func disposableReleasePolicy(t *testing.T, cutoff int64) (releasesignature.Policy, *mldsa.PrivateKey) {
	t.Helper()
	key, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	policy, err := releasesignature.ParsePolicy(fmt.Sprintf("ML-DSA-65:%d:%s", cutoff, base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())))
	if err != nil {
		t.Fatal(err)
	}
	return policy, key
}

// Exercise a restart with the same provider listing and a newly pinned key.
// The old rejection must not survive the change in trust configuration.
func TestSignaturePolicyChangeRefreshesGitHubListing(t *testing.T) {
	pool := updatesTestPool(t)
	f := newReleaseFixture(t)
	cutoff, _ := VersionCode("0.28.0")
	policy, key := disposableReleasePolicy(t, cutoff)
	f.windows("0.28.1", "stable", "x86_64")
	manifestName := windowsGitHubManifestHead + "x86_64.json"
	var raw []byte
	for _, asset := range f.assets {
		if asset.Name == manifestName {
			raw = f.downloads[asset.URL]
		}
	}
	signature, err := releasesignature.Sign(raw, key)
	if err != nil {
		t.Fatal(err)
	}
	for _, asset := range f.assets {
		if asset.Name == manifestName+".sig" {
			f.downloads[asset.URL] = []byte(signature)
		}
	}
	release := f.release(7001, "v0.28.1", false)
	provider := f.provider(release)
	original := newUpdatesService(t, pool, f, provider)
	original.policy = releasesignature.Policy{} // independent of the production trust anchor
	ctx := t.Context()
	if err := original.Check(ctx); err == nil {
		t.Fatal("accepted ML-DSA-65 before the key was pinned")
	}
	if stored := storedReleases(t, pool); len(stored) != 0 {
		t.Fatalf("stored untrusted release: %+v", stored)
	}
	var etag, identity, rejection string
	if err := pool.QueryRow(ctx, `SELECT etag,trust_policy,safe_error FROM update_provider_state WHERE provider='github'`).Scan(&etag, &identity, &rejection); err != nil {
		t.Fatal(err)
	}
	if etag != `"fixture"` || identity != original.policy.VerificationIdentity(f.public) || !strings.HasPrefix(rejection, rejectedPrefix) {
		t.Fatalf("unexpected rejection: %q %q %q", etag, identity, rejection)
	}
	downloaded := provider.downloads
	if err := original.Check(ctx); err != nil || provider.downloads != downloaded {
		t.Fatalf("unchanged policy retried rejected assets: %v", err)
	}

	// Cancel after fetching the unchanged listing, before its newly trusted
	// manifest can be imported. The prior policy's ETag must not become
	// reusable under the new policy, even if no error write can complete.
	interruptedCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	interrupted := newUpdatesService(t, pool, f, cancelDownloadProvider{Provider: provider, cancel: cancel})
	interrupted.policy = policy
	if err := interrupted.Check(interruptedCtx); !errors.Is(err, context.Canceled) {
		t.Fatalf("interrupted check: %v", err)
	}
	var priorRejection *string
	if err := pool.QueryRow(ctx, `SELECT etag,trust_policy,safe_error FROM update_provider_state WHERE provider='github'`).Scan(&etag, &identity, &priorRejection); err != nil {
		t.Fatal(err)
	}
	if etag != `"fixture"` || identity != original.policy.VerificationIdentity(f.public) || priorRejection == nil || *priorRejection != rejection {
		t.Fatal("interrupted refresh replaced the prior verification result")
	}
	if stored := storedReleases(t, pool); len(stored) != 0 {
		t.Fatalf("interrupted check imported releases: %+v", stored)
	}

	restarted := newUpdatesService(t, pool, f, provider)
	restarted.policy = policy
	if err := restarted.Check(ctx); err != nil {
		t.Fatal(err)
	}
	if stored := storedReleases(t, pool); len(stored) != 1 || stored[0].Name != "0.28.1" {
		t.Fatalf("release not recovered after policy activation: %+v", stored)
	}
	var safeError *string
	if err := pool.QueryRow(ctx, `SELECT etag,trust_policy,safe_error FROM update_provider_state WHERE provider='github'`).Scan(&etag, &identity, &safeError); err != nil {
		t.Fatal(err)
	}
	if etag != `"fixture"` || identity != policy.VerificationIdentity(f.public) || safeError != nil || provider.downloads <= downloaded {
		t.Fatalf("new policy not recorded: %q %q %v", etag, identity, safeError)
	}
	downloaded = provider.downloads
	if err := restarted.Check(ctx); err != nil || provider.downloads != downloaded {
		t.Fatalf("unchanged active policy re-fetched assets: %v", err)
	}
}

type cancelDownloadProvider struct {
	Provider
	cancel context.CancelFunc
}

func (p cancelDownloadProvider) Download(ctx context.Context, _ string, _ int64) ([]byte, error) {
	p.cancel()
	return nil, ctx.Err()
}

func TestDirectUploadAllowsOnlyExactNativeSigningBridge(t *testing.T) {
	for _, family := range []string{FamilyEdge, FamilyWindows} {
		t.Run(family, func(t *testing.T) {
			pool := updatesTestPool(t)
			f := newReleaseFixture(t)
			service := newUpdatesService(t, pool, f, f.provider())
			cutoff, _ := VersionCode("0.28.0")
			policy, signingKey := disposableReleasePolicy(t, cutoff)
			service.policy = policy

			upload := func(version string) (ImportedRelease, error) {
				t.Helper()
				f.reset()
				head := windowsGitHubManifestHead
				if family == FamilyEdge {
					head = edgeGitHubManifestHead
					f.edge(version, VersionChannel(version), "x86_64")
				} else {
					f.windows(version, VersionChannel(version), "x86_64")
				}
				var artifact, raw, signature []byte
				var name string
				for _, asset := range f.assets {
					switch asset.Name {
					case head + "x86_64.json":
						raw = f.downloads[asset.URL]
					case head + "x86_64.json.sig":
						signature = f.downloads[asset.URL]
					default:
						artifact, name = f.artifacts[asset.URL], asset.Name
					}
				}
				code, _ := VersionCode(version)
				if code > cutoff {
					signed, err := releasesignature.Sign(raw, signingKey)
					if err != nil {
						t.Fatal(err)
					}
					signature = []byte(signed)
				}
				path := filepath.Join(t.TempDir(), name)
				if err := os.WriteFile(path, artifact, 0o600); err != nil {
					t.Fatal(err)
				}
				return service.ImportUpload(t.Context(), path, name, raw, signature, nil)
			}
			if _, err := upload("0.28.1"); err != nil {
				t.Fatalf("newer PQ release: %v", err)
			}
			if _, err := upload("0.27.0"); err == nil {
				t.Fatal("accepted historical non-bridge release")
			}
			bridge, err := upload("0.28.0")
			if err != nil || bridge.Manifest.VersionCode != cutoff || bridge.CacheStatus != "cached" {
				t.Fatalf("bridge upload: %+v, %v", bridge, err)
			}
			dup, err := upload("0.28.0")
			if err != nil || !dup.Duplicate || dup.ID != bridge.ID {
				t.Fatalf("bridge duplicate: %+v, %v", dup, err)
			}
			if stored := storedReleases(t, pool); len(stored) != 2 || stored[0].Code != cutoff || stored[1].Code <= cutoff {
				t.Fatalf("unexpected releases after bridge import: %+v", stored)
			}
		})
	}
}
