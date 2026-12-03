package release

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/secure-systems-lab/go-securesystemslib/dsse"
	protobundle "github.com/sigstore/protobuf-specs/gen/pb-go/bundle/v1"
	protocommon "github.com/sigstore/protobuf-specs/gen/pb-go/common/v1"
	protodsse "github.com/sigstore/protobuf-specs/gen/pb-go/dsse"
	protorekor "github.com/sigstore/protobuf-specs/gen/pb-go/rekor/v1"
	"github.com/sigstore/sigstore-go/pkg/bundle"
	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/testing/ca"
	"github.com/sigstore/sigstore-go/pkg/tlog"
	"github.com/sigstore/sigstore/pkg/signature"
	sigdsse "github.com/sigstore/sigstore/pkg/signature/dsse"
)

// githubTrust is the virtual Sigstore with its own Fulcio authority, so the
// test can issue certificates that carry the GitHub extensions the virtual
// Sigstore cannot. The transparency log, the timestamp authority and the
// signing code stay the virtual Sigstore's.
type githubTrust struct {
	*ca.VirtualSigstore
	fulcio       *root.FulcioCertificateAuthority
	intermediate *ecdsa.PrivateKey
}

func newGithubTrust(t *testing.T) *githubTrust {
	t.Helper()
	rootCert, rootKey, err := ca.GenerateRootCa()
	if err != nil {
		t.Fatal(err)
	}
	intermediate, intermediateKey, err := ca.GenerateFulcioIntermediate(rootCert, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	return &githubTrust{
		VirtualSigstore: virtualSigstore(t),
		fulcio:          &root.FulcioCertificateAuthority{Root: rootCert, Intermediates: []*x509.Certificate{intermediate}},
		intermediate:    intermediateKey,
	}
}

func (g *githubTrust) FulcioCertificateAuthorities() []root.CertificateAuthority {
	return []root.CertificateAuthority{g.fulcio}
}

func derString(t *testing.T, value string) []byte {
	t.Helper()
	data, err := asn1.MarshalWithParams(value, "utf8")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// githubBundle signs statement the way actions/attest-build-provenance
// does: a Fulcio certificate with the GitHub extensions and a DSSE
// envelope, recorded in the transparency log. It returns the Sigstore
// bundle JSON.
func (g *githubTrust) githubBundle(t *testing.T, policy ImagePolicy, commit string, statement []byte) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	oid := func(last int) asn1.ObjectIdentifier { return asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 57264, 1, last} }
	template := &x509.Certificate{
		SerialNumber:   big.NewInt(1),
		Subject:        pkix.Name{},
		EmailAddresses: []string{policy.SubjectAlternativeName},
		NotBefore:      time.Now(),
		NotAfter:       time.Now().Add(10 * time.Minute),
		KeyUsage:       x509.KeyUsageDigitalSignature,
		ExtKeyUsage:    []x509.ExtKeyUsage{x509.ExtKeyUsageCodeSigning},
		ExtraExtensions: []pkix.Extension{
			{Id: oid(1), Value: []byte(policy.Issuer)},
			{Id: oid(12), Value: derString(t, policy.Extensions.SourceRepositoryURI)},
			{Id: oid(13), Value: derString(t, commit)},
			{Id: oid(18), Value: derString(t, policy.Extensions.BuildConfigURI)},
		},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, g.fulcio.Intermediates[0], &key.PublicKey, g.intermediate)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := signature.LoadECDSASignerVerifier(key, crypto.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	envelopeSigner, err := dsse.NewEnvelopeSigner(&sigdsse.SignerAdapter{SignatureSigner: signer, Pub: &key.PublicKey})
	if err != nil {
		t.Fatal(err)
	}
	envelope, err := envelopeSigner.SignPayload(context.Background(), "application/vnd.in-toto+json", statement)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := base64.StdEncoding.DecodeString(envelope.Signatures[0].Sig)
	if err != nil {
		t.Fatal(err)
	}
	payload, err := base64.StdEncoding.DecodeString(envelope.Payload)
	if err != nil {
		t.Fatal(err)
	}
	timestamp, err := g.TimestampResponse(sig)
	if err != nil {
		t.Fatal(err)
	}
	entry, err := g.GenerateTlogEntry(leaf, envelope, sig, time.Now().Add(5*time.Minute).Unix(), false)
	if err != nil {
		t.Fatal(err)
	}
	// The log entry carries its signed entry timestamp (the inclusion
	// promise) and its kind, which the virtual Sigstore keeps private.
	logEntry := entry.TransparencyLogEntry()
	logID, err := g.RekorLogID()
	if err != nil {
		t.Fatal(err)
	}
	promise, err := g.RekorSignPayload(tlog.RekorPayload{
		Body:           base64.StdEncoding.EncodeToString(logEntry.CanonicalizedBody),
		IntegratedTime: logEntry.IntegratedTime,
		LogIndex:       logEntry.LogIndex,
		LogID:          logID,
	})
	if err != nil {
		t.Fatal(err)
	}
	logEntry.KindVersion = &protorekor.KindVersion{Kind: "dsse", Version: "0.0.1"}
	logEntry.InclusionPromise = &protorekor.InclusionPromise{SignedEntryTimestamp: promise}
	raw, err := bundle.NewBundle(&protobundle.Bundle{
		MediaType: "application/vnd.dev.sigstore.bundle+json;version=0.1",
		VerificationMaterial: &protobundle.VerificationMaterial{
			Content: &protobundle.VerificationMaterial_X509CertificateChain{
				X509CertificateChain: &protocommon.X509CertificateChain{Certificates: []*protocommon.X509Certificate{{RawBytes: leaf.Raw}}},
			},
			TlogEntries:               []*protorekor.TransparencyLogEntry{logEntry},
			TimestampVerificationData: &protobundle.TimestampVerificationData{Rfc3161Timestamps: []*protocommon.RFC3161SignedTimestamp{{SignedTimestamp: timestamp}}},
		},
		Content: &protobundle.Bundle_DsseEnvelope{DsseEnvelope: &protodsse.Envelope{
			Payload:     payload,
			PayloadType: envelope.PayloadType,
			Signatures:  []*protodsse.Signature{{Sig: sig}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := raw.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// registry is an in-process OCI registry. It holds one image manifest and
// the Sigstore bundles attached to it as referrers.
type registry struct {
	server *httptest.Server
	// useAPI answers the referrers API. Otherwise it answers 404 and the
	// client falls back to the referrers tag schema.
	useAPI      bool
	blobs       map[string][]byte
	manifests   map[string][]byte
	subject     string
	index       []byte
	descriptors []any
}

func sha(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}

const registryRepository = "gbyo/tilecast-server"

func newRegistry(t *testing.T, useAPI bool) *registry {
	t.Helper()
	r := &registry{useAPI: useAPI, blobs: map[string][]byte{}, manifests: map[string][]byte{}}
	image, err := json.Marshal(map[string]any{
		"schemaVersion": 2,
		"mediaType":     "application/vnd.oci.image.manifest.v1+json",
		"config":        map[string]any{"mediaType": "application/vnd.oci.empty.v1+json", "digest": sha([]byte("{}")), "size": 2},
		"layers":        []any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	r.subject = sha(image)
	r.manifests[r.subject] = image
	r.server = httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(r.server.Close)
	return r
}

func (r *registry) host() string { return strings.TrimPrefix(r.server.URL, "http://") }

func (r *registry) repository() string { return r.host() + "/" + registryRepository }

func (r *registry) image() string { return r.repository() + "@" + r.subject }

// attach publishes bundle as a referrer of the image.
func (r *registry) attach(t *testing.T, data []byte) {
	t.Helper()
	const mediaType = "application/vnd.dev.sigstore.bundle.v0.3+json"
	r.blobs[sha(data)] = data
	r.blobs[sha([]byte("{}"))] = []byte("{}")
	manifest, err := json.Marshal(map[string]any{
		"schemaVersion": 2,
		"mediaType":     "application/vnd.oci.image.manifest.v1+json",
		"artifactType":  mediaType,
		"config":        map[string]any{"mediaType": "application/vnd.oci.empty.v1+json", "digest": sha([]byte("{}")), "size": 2},
		"layers":        []any{map[string]any{"mediaType": mediaType, "digest": sha(data), "size": len(data)}},
		"subject":       map[string]any{"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": r.subject, "size": len(r.manifests[r.subject])},
	})
	if err != nil {
		t.Fatal(err)
	}
	digest := sha(manifest)
	r.manifests[digest] = manifest
	r.descriptors = append(r.descriptors, map[string]any{"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": digest, "size": len(manifest), "artifactType": mediaType})
	index, err := json.Marshal(map[string]any{"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": r.descriptors})
	if err != nil {
		t.Fatal(err)
	}
	r.index = index
}

func (r *registry) serve(w http.ResponseWriter, req *http.Request) {
	prefix := "/v2/" + registryRepository + "/"
	path, ok := strings.CutPrefix(req.URL.Path, prefix)
	if !ok {
		http.NotFound(w, req)
		return
	}
	switch {
	case strings.HasPrefix(path, "referrers/"):
		if !r.useAPI {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.oci.image.index.v1+json")
		body := r.index
		if body == nil {
			body = []byte(`{"schemaVersion":2,"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[]}`)
		}
		_, _ = w.Write(body)
	case strings.HasPrefix(path, "manifests/"):
		reference := strings.TrimPrefix(path, "manifests/")
		body, contentType := r.manifests[reference], "application/vnd.oci.image.manifest.v1+json"
		if reference == "sha256-"+strings.TrimPrefix(r.subject, "sha256:") {
			// The referrers tag schema.
			body, contentType = r.index, "application/vnd.oci.image.index.v1+json"
		}
		if body == nil {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Docker-Content-Digest", sha(body))
		w.Header().Set("Content-Length", fmt.Sprint(len(body)))
		if req.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
	case strings.HasPrefix(path, "blobs/"):
		body, ok := r.blobs[strings.TrimPrefix(path, "blobs/")]
		if !ok {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Docker-Content-Digest", sha(body))
		w.Header().Set("Content-Length", fmt.Sprint(len(body)))
		if req.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
	default:
		http.NotFound(w, req)
	}
}

// The production policy, aimed at the in-process registry: the repository
// changes and nothing else.
func registryPolicy(r *registry) ImagePolicy {
	policy := ServerImagePolicy()
	policy.Repository = r.repository()
	return policy
}

func TestVerifyForCommitThroughRegistry(t *testing.T) {
	commit := strings.Repeat("c", 40)
	for name, useAPI := range map[string]bool{"referrers API": true, "referrers tag schema": false} {
		t.Run(name, func(t *testing.T) {
			trust := newGithubTrust(t)
			registry := newRegistry(t, useAPI)
			policy := registryPolicy(registry)
			registry.attach(t, trust.githubBundle(t, policy, commit, statement(t, registry.subject, slsaProvenanceV1)))
			trusted := func(context.Context) (root.TrustedMaterial, error) { return trust, nil }
			verifier := NewImageVerifier(policy, OCIBundles{PlainHTTP: true}, trusted)

			provenance, err := verifier.VerifyForCommit(context.Background(), registry.image(), commit)
			if err != nil {
				t.Fatal(err)
			}
			if provenance.Signer != policy.SubjectAlternativeName || provenance.SourceCommit != commit || provenance.Image != registry.image() || provenance.IntegratedTime.IsZero() {
				t.Fatalf("provenance = %+v", provenance)
			}
			if _, err := verifier.VerifyForCommit(context.Background(), registry.image(), strings.Repeat("d", 40)); !errors.Is(err, ErrProvenanceInvalid) {
				t.Fatalf("another commit: err = %v", err)
			}
		})
	}
}

func TestVerifyThroughRegistryFailsClosed(t *testing.T) {
	commit := strings.Repeat("c", 40)
	trust := newGithubTrust(t)
	trusted := func(context.Context) (root.TrustedMaterial, error) { return trust, nil }

	empty := newRegistry(t, true)
	if _, err := NewImageVerifier(registryPolicy(empty), OCIBundles{PlainHTTP: true}, trusted).VerifyForCommit(context.Background(), empty.image(), commit); !errors.Is(err, ErrProvenanceMissing) {
		t.Fatalf("no attestation: err = %v", err)
	}
	// An image that was never pushed has no attestation either.
	unpublished := empty.repository() + "@sha256:" + strings.Repeat("d", 64)
	if _, err := NewImageVerifier(registryPolicy(empty), OCIBundles{PlainHTTP: true}, trusted).VerifyForCommit(context.Background(), unpublished, commit); !errors.Is(err, ErrProvenanceMissing) {
		t.Fatalf("image not in the registry: err = %v", err)
	}

	// A certificate without the pinned build configuration does not verify,
	// even though everything else about it is valid.
	wrong := newRegistry(t, true)
	policy := registryPolicy(wrong)
	other := policy
	other.Extensions = certificate.Extensions{
		SourceRepositoryURI: policy.Extensions.SourceRepositoryURI,
		BuildConfigURI:      "https://github.com/gbyo/tilecast/.github/workflows/server-image.yml@refs/heads/main",
	}
	wrong.attach(t, trust.githubBundle(t, other, commit, statement(t, wrong.subject, slsaProvenanceV1)))
	if _, err := NewImageVerifier(policy, OCIBundles{PlainHTTP: true}, trusted).VerifyForCommit(context.Background(), wrong.image(), commit); !errors.Is(err, ErrProvenanceInvalid) {
		t.Fatalf("wrong build configuration: err = %v", err)
	}
}
