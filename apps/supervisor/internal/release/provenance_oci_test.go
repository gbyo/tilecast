package release

import (
	"context"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/opencontainers/image-spec/specs-go"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"
	protorekor "github.com/sigstore/protobuf-specs/gen/pb-go/rekor/v1"
	"github.com/sigstore/sigstore-go/pkg/bundle"
	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/sign"
	"github.com/sigstore/sigstore-go/pkg/testing/ca"
	"github.com/sigstore/sigstore-go/pkg/tlog"
	"oras.land/oras-go/v2/content"
)

func TestVerifyForCommitReadsPublishedBundle(t *testing.T) {
	const repositoryPath = "/v2/gbyo/tilecast-server"
	commit := strings.Repeat("a", 40)
	index := ocispec.Index{
		Versioned: specs.Versioned{SchemaVersion: 2},
		MediaType: ocispec.MediaTypeImageIndex,
		Manifests: []ocispec.Descriptor{},
	}
	imageBytes := marshalFixture(t, index)
	image := content.NewDescriptorFromBytes(index.MediaType, imageBytes)
	imageDigest := image.Digest.String()
	bundleBytes, mediaType, trusted := serverBundleFixture(t, imageDigest, commit)
	layer := content.NewDescriptorFromBytes(mediaType, bundleBytes)
	// actions/attest delegates to sigstore-js, which wraps the bundle in
	// an OCI 1.1 manifest with an empty config and a single bundle layer.
	manifest := ocispec.Manifest{
		Versioned:    index.Versioned,
		MediaType:    ocispec.MediaTypeImageManifest,
		ArtifactType: mediaType,
		Config:       ocispec.DescriptorEmptyJSON,
		Layers:       []ocispec.Descriptor{layer},
		Subject:      &image,
		Annotations: map[string]string{
			"dev.sigstore.bundle.content":       "dsse-envelope",
			"dev.sigstore.bundle.predicateType": slsaProvenanceV1,
		},
	}
	manifestBytes := marshalFixture(t, manifest)
	artifact := content.NewDescriptorFromBytes(manifest.MediaType, manifestBytes)
	artifact.ArtifactType = manifest.ArtifactType
	artifact.Annotations = manifest.Annotations
	index.Manifests = []ocispec.Descriptor{artifact}
	indexBytes := marshalFixture(t, index)

	for _, mode := range []string{"referrers API", "referrers tag"} {
		t.Run(mode, func(t *testing.T) {
			referrersPath := repositoryPath + "/referrers/" + imageDigest
			if mode == "referrers tag" {
				referrersPath = repositoryPath + "/manifests/" + strings.Replace(imageDigest, ":", "-", 1)
			}
			registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case repositoryPath + "/manifests/" + imageDigest:
					writeRegistryFixture(w, image, imageBytes)
				case repositoryPath + "/manifests/" + artifact.Digest.String():
					writeRegistryFixture(w, artifact, manifestBytes)
				case repositoryPath + "/blobs/" + layer.Digest.String():
					writeRegistryFixture(w, layer, bundleBytes)
				case referrersPath:
					writeRegistryFixture(w, content.NewDescriptorFromBytes(index.MediaType, indexBytes), indexBytes)
				default:
					http.NotFound(w, r)
				}
			}))
			defer registry.Close()
			policy := ServerImagePolicy()
			policy.Repository = strings.TrimPrefix(registry.URL, "http://") + "/gbyo/tilecast-server"
			verifier := NewImageVerifier(policy, OCIBundles{PlainHTTP: true, Client: registry.Client()}, func(context.Context) (root.TrustedMaterial, error) {
				return trusted, nil
			})
			ref := policy.Repository + "@" + imageDigest
			got, err := verifier.VerifyForCommit(t.Context(), ref, commit)
			if err != nil {
				t.Fatal(err)
			}
			if got.Image != ref || got.SourceCommit != commit || got.Signer != testSigner || got.PredicateType != slsaProvenanceV1 || got.IntegratedTime.IsZero() {
				t.Fatalf("provenance = %+v", got)
			}
			if _, err := verifier.VerifyForCommit(t.Context(), ref, strings.Repeat("b", 40)); !errors.Is(err, ErrProvenanceInvalid) {
				t.Fatalf("wrong build commit: %v", err)
			}
		})
	}
}

func marshalFixture(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func writeRegistryFixture(w http.ResponseWriter, descriptor ocispec.Descriptor, data []byte) {
	w.Header().Set("Content-Type", descriptor.MediaType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Docker-Content-Digest", descriptor.Digest.String())
	_, _ = w.Write(data)
}

// This bundle uses test Fulcio and Rekor keys and the same DSSE, GitHub
// identity claims, and v0.3 bundle format as the release workflow.
func serverBundleFixture(t *testing.T, digest, commit string) ([]byte, string, root.TrustedMaterial) {
	t.Helper()
	return artifactBundleFixture(t, testSigner, digest, commit, nil)
}

func artifactBundleFixture(t *testing.T, signerURI, digest, commit string, extra []pkix.Extension) ([]byte, string, root.TrustedMaterial) {
	t.Helper()
	sigstore := virtualSigstore(t)
	rootCert, rootKey, err := ca.GenerateRootCa()
	if err != nil {
		t.Fatal(err)
	}
	trusted := root.TrustedMaterialCollection{sigstore, &fixtureAuthority{rootCert: rootCert}}
	key, err := sign.NewEphemeralKeypair(nil)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := url.Parse(signerURI)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		NotBefore:    now.Add(-time.Minute),
		NotAfter:     now.Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageCodeSigning},
		URIs:         []*url.URL{signer},
	}
	for _, claim := range []struct {
		id    asn1.ObjectIdentifier
		value string
	}{
		{certificate.OIDIssuerV2, testIssuer},
		{certificate.OIDSourceRepositoryURI, "https://github.com/gbyo/tilecast"},
		{certificate.OIDSourceRepositoryDigest, commit},
		{certificate.OIDBuildConfigURI, "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main"},
	} {
		der, err := asn1.MarshalWithParams(claim.value, "utf8")
		if err != nil {
			t.Fatal(err)
		}
		leaf.ExtraExtensions = append(leaf.ExtraExtensions, pkix.Extension{Id: claim.id, Value: der})
	}
	leaf.ExtraExtensions = append(leaf.ExtraExtensions, extra...)
	certBytes, err := x509.CreateCertificate(rand.Reader, leaf, rootCert, key.GetPublicKey(), rootKey)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(certBytes)
	if err != nil {
		t.Fatal(err)
	}
	data := &sign.DSSEData{Data: statement(t, digest, slsaProvenanceV1), PayloadType: bundle.IntotoMediaType}
	raw, err := sign.Bundle(data, key, sign.BundleOptions{CertificateProvider: fixtureCertificate(certBytes)})
	if err != nil {
		t.Fatal(err)
	}
	entity, err := bundle.NewBundle(raw)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := entity.SignatureContent()
	if err != nil {
		t.Fatal(err)
	}
	entry, err := sigstore.GenerateTlogEntry(cert, signature.EnvelopeContent().RawEnvelope(), signature.Signature(), now.Unix(), true)
	if err != nil {
		t.Fatal(err)
	}
	logEntry := entry.TransparencyLogEntry()
	logEntry.KindVersion = &protorekor.KindVersion{Kind: "dsse", Version: "0.0.1"}
	// VirtualSigstore gives the signed timestamp to its in-memory Entry.
	// Serialized bundles carry it in the protobuf inclusion promise.
	promise, err := sigstore.RekorSignPayload(tlog.RekorPayload{
		Body: entry.Body(), IntegratedTime: now.Unix(), LogIndex: entry.LogIndex(),
		LogID: hex.EncodeToString(logEntry.LogId.KeyId),
	})
	if err != nil {
		t.Fatal(err)
	}
	logEntry.InclusionPromise = &protorekor.InclusionPromise{SignedEntryTimestamp: promise}
	raw.VerificationMaterial.TlogEntries = append(raw.VerificationMaterial.TlogEntries, logEntry)
	return marshalFixture(t, entity), raw.MediaType, trusted
}

type fixtureAuthority struct {
	root.BaseTrustedMaterial
	rootCert *x509.Certificate
}

func (a fixtureAuthority) FulcioCertificateAuthorities() []root.CertificateAuthority {
	return []root.CertificateAuthority{&root.FulcioCertificateAuthority{Root: a.rootCert}}
}

type fixtureCertificate []byte

func (c fixtureCertificate) GetCertificate(context.Context, sign.Keypair, *sign.CertificateProviderOptions) ([]byte, error) {
	return c, nil
}
