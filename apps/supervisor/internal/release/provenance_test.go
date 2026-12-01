package release

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/testing/ca"
)

const (
	testIssuer = "https://token.actions.githubusercontent.com"
	testSigner = "https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main"
)

var testDigest = "sha256:" + strings.Repeat("ab", 32)

func testPolicy() ImagePolicy {
	policy := ServerImagePolicy()
	// The virtual Sigstore cannot issue the GitHub certificate extensions.
	// TestRequiredExtensionIsEnforced covers them.
	policy.Extensions = certificate.Extensions{}
	return policy
}

func statement(t *testing.T, digest, predicate string) []byte {
	t.Helper()
	_, hexDigest, _ := strings.Cut(digest, ":")
	data, err := json.Marshal(map[string]any{
		"_type":         "https://in-toto.io/Statement/v1",
		"subject":       []any{map[string]any{"name": "ghcr.io/gbyo/tilecast-server", "digest": map[string]string{"sha256": hexDigest}}},
		"predicateType": predicate,
		"predicate":     map[string]any{"buildDefinition": map[string]any{}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func virtualSigstore(t *testing.T) *ca.VirtualSigstore {
	t.Helper()
	sigstore, err := ca.NewVirtualSigstore()
	if err != nil {
		t.Fatal(err)
	}
	return sigstore
}

func TestImageAttestationVerifies(t *testing.T) {
	sigstore := virtualSigstore(t)
	entity, err := sigstore.Attest(testSigner, testIssuer, statement(t, testDigest, slsaProvenanceV1))
	if err != nil {
		t.Fatal(err)
	}
	provenance, err := NewImageVerifier(testPolicy(), nil, nil).VerifyEntity(sigstore, entity, testDigest)
	if err != nil {
		t.Fatal(err)
	}
	if provenance.Signer != testSigner || provenance.PredicateType != slsaProvenanceV1 || provenance.IntegratedTime.IsZero() {
		t.Fatalf("provenance = %+v", provenance)
	}
}

func TestImageProvenanceMustNameOriginatingCommit(t *testing.T) {
	original := strings.Repeat("a", 40)
	coordinated := strings.Repeat("b", 40)
	provenance := Provenance{SourceCommit: original}
	if err := provenance.verifySourceCommit(original); err != nil {
		t.Fatal(err)
	}
	if err := provenance.verifySourceCommit(coordinated); !errors.Is(err, ErrProvenanceInvalid) {
		t.Fatalf("different coordinated commit: err = %v", err)
	}
	if err := (Provenance{}).verifySourceCommit(original); !errors.Is(err, ErrProvenanceInvalid) {
		t.Fatalf("missing source commit: err = %v", err)
	}
}

func TestImageAttestationRejects(t *testing.T) {
	sigstore := virtualSigstore(t)
	other := virtualSigstore(t)
	for name, test := range map[string]struct {
		signer, issuer, digest, predicate string
		trusted                           root.TrustedMaterial
	}{
		"development workflow": {signer: "https://github.com/gbyo/tilecast/.github/workflows/server-image.yml@refs/heads/main", issuer: testIssuer, digest: testDigest, predicate: slsaProvenanceV1, trusted: sigstore},
		"another branch":       {signer: strings.Replace(testSigner, "refs/heads/main", "refs/heads/feature", 1), issuer: testIssuer, digest: testDigest, predicate: slsaProvenanceV1, trusted: sigstore},
		"a fork":               {signer: strings.Replace(testSigner, "gbyo/tilecast", "attacker/tilecast", 1), issuer: testIssuer, digest: testDigest, predicate: slsaProvenanceV1, trusted: sigstore},
		"another issuer":       {signer: testSigner, issuer: "https://accounts.example.com", digest: testDigest, predicate: slsaProvenanceV1, trusted: sigstore},
		"another image":        {signer: testSigner, issuer: testIssuer, digest: "sha256:" + strings.Repeat("cd", 32), predicate: slsaProvenanceV1, trusted: sigstore},
		"another predicate":    {signer: testSigner, issuer: testIssuer, digest: testDigest, predicate: "https://spdx.dev/Document", trusted: sigstore},
		"untrusted authority":  {signer: testSigner, issuer: testIssuer, digest: testDigest, predicate: slsaProvenanceV1, trusted: other},
	} {
		t.Run(name, func(t *testing.T) {
			entity, err := sigstore.Attest(test.signer, test.issuer, statement(t, test.digest, test.predicate))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := NewImageVerifier(testPolicy(), nil, nil).VerifyEntity(test.trusted, entity, testDigest); !errors.Is(err, ErrProvenanceInvalid) {
				t.Fatalf("err = %v, want ErrProvenanceInvalid", err)
			}
		})
	}
}

// The production policy also pins the source repository and the top-level
// release workflow. A certificate without them does not verify.
func TestRequiredExtensionIsEnforced(t *testing.T) {
	sigstore := virtualSigstore(t)
	entity, err := sigstore.Attest(testSigner, testIssuer, statement(t, testDigest, slsaProvenanceV1))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewImageVerifier(ServerImagePolicy(), nil, nil).VerifyEntity(sigstore, entity, testDigest); !errors.Is(err, ErrProvenanceInvalid) {
		t.Fatalf("err = %v, want ErrProvenanceInvalid", err)
	}
}

type staticBundles struct {
	bundles [][]byte
	err     error
}

func (s staticBundles) Bundles(context.Context, string, string) ([][]byte, error) {
	return s.bundles, s.err
}

func TestImageVerifierFailsClosed(t *testing.T) {
	sigstore := virtualSigstore(t)
	trusted := func(context.Context) (root.TrustedMaterial, error) { return sigstore, nil }
	image := "ghcr.io/gbyo/tilecast-server@" + testDigest
	cases := map[string]struct {
		image   string
		bundles BundleSource
		trusted TrustedMaterialSource
		want    error
	}{
		"tag":                 {image: "ghcr.io/gbyo/tilecast-server:stable", bundles: staticBundles{}, trusted: trusted, want: ErrProvenanceInvalid},
		"unapproved registry": {image: "docker.io/gbyo/tilecast-server@" + testDigest, bundles: staticBundles{}, trusted: trusted, want: ErrProvenanceInvalid},
		"no attestation":      {image: image, bundles: staticBundles{}, trusted: trusted, want: ErrProvenanceMissing},
		"garbage attestation": {image: image, bundles: staticBundles{bundles: [][]byte{[]byte(`{"mediaType":"x"}`)}}, trusted: trusted, want: ErrProvenanceInvalid},
		"no trust root": {image: image, bundles: staticBundles{bundles: [][]byte{[]byte(`{}`)}}, trusted: func(context.Context) (root.TrustedMaterial, error) {
			return nil, errors.New("offline")
		}, want: ErrSigstoreUnavailable},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := NewImageVerifier(testPolicy(), test.bundles, test.trusted).Verify(context.Background(), test.image)
			if !errors.Is(err, test.want) {
				t.Fatalf("err = %v, want %v", err, test.want)
			}
		})
	}
	registryDown := errors.New("registry unavailable")
	if _, err := NewImageVerifier(testPolicy(), staticBundles{err: registryDown}, trusted).Verify(context.Background(), image); !errors.Is(err, registryDown) {
		t.Fatalf("registry failure: err = %v", err)
	}
}
