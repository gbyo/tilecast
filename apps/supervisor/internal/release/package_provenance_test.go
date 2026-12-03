package release

import (
	"bytes"
	"context"
	"crypto/x509/pkix"
	"encoding/asn1"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
)

type packageTransport func(*http.Request) (*http.Response, error)

func (f packageTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPackageAttestationEnforcesReleaseIdentity(t *testing.T) {
	inv := testInventory("0.28.0", "stable")
	pkg := inv.Package("linux/amd64")
	policy := SupervisorPackagePolicy()
	for _, tc := range []struct {
		name, signer, repoID, sourceRef, runner, digest, commit string
		missing                                                 bool
		pass                                                    bool
	}{
		{"correct", policy.SubjectAlternativeName, "1298598207", "refs/heads/main", "github-hosted", "sha256:" + pkg.SHA256, inv.Commit, false, true},
		{"wrong digest", policy.SubjectAlternativeName, "1298598207", "refs/heads/main", "github-hosted", testDigest, inv.Commit, false, false},
		{"wrong commit", policy.SubjectAlternativeName, "1298598207", "refs/heads/main", "github-hosted", "sha256:" + pkg.SHA256, strings.Repeat("c", 40), false, false},
		{"wrong workflow", testSigner, "1298598207", "refs/heads/main", "github-hosted", "sha256:" + pkg.SHA256, inv.Commit, false, false},
		{"wrong repo ID", policy.SubjectAlternativeName, "1", "refs/heads/main", "github-hosted", "sha256:" + pkg.SHA256, inv.Commit, false, false},
		{"wrong source branch", policy.SubjectAlternativeName, "1298598207", "refs/heads/feature", "github-hosted", "sha256:" + pkg.SHA256, inv.Commit, false, false},
		{"self-hosted runner", policy.SubjectAlternativeName, "1298598207", "refs/heads/main", "self-hosted", "sha256:" + pkg.SHA256, inv.Commit, false, false},
		{"missing bundle", policy.SubjectAlternativeName, "1298598207", "refs/heads/main", "github-hosted", "sha256:" + pkg.SHA256, inv.Commit, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var extensions []pkix.Extension
			for _, claim := range []struct {
				id    asn1.ObjectIdentifier
				value string
			}{
				{certificate.OIDSourceRepositoryIdentifier, tc.repoID},
				{certificate.OIDSourceRepositoryRef, tc.sourceRef},
				{certificate.OIDRunnerEnvironment, tc.runner},
			} {
				raw, err := asn1.MarshalWithParams(claim.value, "utf8")
				if err != nil {
					t.Fatal(err)
				}
				extensions = append(extensions, pkix.Extension{Id: claim.id, Value: raw})
			}
			raw, _, trusted := artifactBundleFixture(t, tc.signer, tc.digest, tc.commit, extensions)
			client := &http.Client{Transport: packageTransport(func(r *http.Request) (*http.Response, error) {
				if r.URL.String() != pkg.URL+".sigstore.json" {
					t.Fatalf("unexpected bundle URL %s", r.URL)
				}
				code := http.StatusOK
				if tc.missing {
					code = http.StatusNotFound
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(bytes.NewReader(raw))}, nil
			})}
			err := VerifySupervisorPackage(t.Context(), client, func(context.Context) (root.TrustedMaterial, error) { return trusted, nil }, inv, "linux/amd64")
			if (err == nil) != tc.pass {
				t.Fatalf("pass=%v, err=%v", tc.pass, err)
			}
		})
	}
}

func TestPackageAttestationRefusesNonReleaseURL(t *testing.T) {
	inv := testInventory("0.28.0", "stable")
	inv.Supervisor.Packages[0].URL = "https://example.invalid/package.deb"
	client := &http.Client{Transport: packageTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected network request")
		return nil, nil
	})}
	if err := VerifySupervisorPackage(t.Context(), client, nil, inv, "linux/amd64"); !errors.Is(err, ErrProvenanceInvalid) {
		t.Fatalf("err = %v", err)
	}
}
