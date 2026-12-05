package releasesignature

import (
	"crypto/ed25519"
	"crypto/mldsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestReleaseSignatureFixture(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/player-contracts/fixtures/release-ml-dsa-65.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Bridge, BridgeSignature, Ed25519PublicKey, Message, PublicKey, Signature, WrongAlgorithmSignature string
		BridgeCode, VersionCode                                                                           int64
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	policy, err := ParsePolicy(fmt.Sprintf("%s:%d:%s", Algorithm, f.BridgeCode, f.PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := base64.StdEncoding.DecodeString(f.Ed25519PublicKey)
	if err != nil || len(legacy) != ed25519.PublicKeySize {
		t.Fatal("invalid fixture bridge key")
	}
	if err := policy.Verify([]byte(f.Bridge), []byte(f.BridgeSignature), f.BridgeCode, legacy); err != nil {
		t.Fatal(err)
	}
	if err := policy.Verify([]byte(f.Message), []byte(f.Signature), f.VersionCode, legacy); err != nil {
		t.Fatal(err)
	}
	cutoff, encodedKey, err := policy.BootstrapKey()
	if err != nil || cutoff != f.BridgeCode {
		t.Fatalf("bootstrap policy: %d, %v", cutoff, err)
	}
	der, err := base64.StdEncoding.DecodeString(encodedKey)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil || !policy.publicKey.Equal(parsed) {
		t.Fatalf("bootstrap public key: %v", err)
	}
	// The real Debian 13 bootstrap uses OpenSSL's verification of the same
	// exact message and DER public key. Older development hosts may lack ML-DSA.
	t.Run("openssl bootstrap", func(t *testing.T) {
		out, err := exec.Command("openssl", "list", "-signature-algorithms").Output()
		if err != nil || !strings.Contains(string(out), "ML-DSA-65") {
			t.Skip("OpenSSL ML-DSA-65 unavailable")
		}
		dir := t.TempDir()
		write := func(name string, data []byte) string {
			path := filepath.Join(dir, name)
			if err := os.WriteFile(path, data, 0o600); err != nil {
				t.Fatal(err)
			}
			return path
		}
		sig, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(f.Signature, prefix))
		if err != nil {
			t.Fatal(err)
		}
		keyFile, sigFile := write("key.der", der), write("signature.bin", sig)
		for _, test := range []struct {
			message string
			ok      bool
		}{{f.Message, true}, {f.Message + " ", false}} {
			message := write("manifest.json", []byte(test.message))
			out, err := exec.Command("openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER", "-inkey", keyFile, "-in", message, "-sigfile", sigFile).CombinedOutput()
			if (err == nil) != test.ok {
				t.Fatalf("bootstrap verification: %v: %s", err, out)
			}
		}
	})

	for _, sig := range []string{"", "ML-DSA-65:!", "ML-DSA-44:AAAA", f.WrongAlgorithmSignature} {
		if err := policy.Verify([]byte(f.Message), []byte(sig), f.VersionCode, legacy); err == nil {
			t.Fatal("invalid signature passed the post-quantum policy")
		}
	}
	if err := policy.Verify([]byte(f.Message+" "), []byte(f.Signature), f.VersionCode, legacy); err == nil {
		t.Fatal("changed bytes verified")
	}
	key, err := mldsa.NewPrivateKey(mldsa.MLDSA65(), make([]byte, mldsa.PrivateKeySize))
	if err != nil {
		t.Fatal(err)
	}
	signed, err := Sign([]byte(f.Message), key)
	if err != nil || signed != f.Signature {
		t.Fatalf("fixture differs from Go's deterministic signer: %v", err)
	}
}

func TestVerificationIdentityTracksBothKeysAndCutoff(t *testing.T) {
	key1, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	key2, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	policy := func(key *mldsa.PrivateKey, code int64) Policy {
		t.Helper()
		p, err := ParsePolicy(fmt.Sprintf("ML-DSA-65:%d:%s", code, base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	legacy1, legacy2 := make(ed25519.PublicKey, ed25519.PublicKeySize), make(ed25519.PublicKey, ed25519.PublicKeySize)
	legacy2[0] = 1
	p := policy(key1, 2800099)
	identity := p.VerificationIdentity(legacy1)
	if identity != policy(key1, 2800099).VerificationIdentity(legacy1) {
		t.Fatal("same trust policy received different identities")
	}
	for _, other := range []string{
		(Policy{}).VerificationIdentity(legacy1),
		policy(key1, 2800199).VerificationIdentity(legacy1),
		policy(key2, 2800099).VerificationIdentity(legacy1),
		p.VerificationIdentity(legacy2),
		p.VerificationIdentity(nil),
	} {
		if identity == other {
			t.Fatal("different trust settings reused the same identity")
		}
	}
}

func TestConfiguredPolicyUsesEmbeddedAnchor(t *testing.T) {
	policy, err := ConfiguredPolicy("")
	if err != nil {
		t.Fatal(err)
	}
	official := strings.TrimSpace(defaultPolicy)
	if official == "" {
		if policy.Configured() {
			t.Fatal("unexpected embedded policy")
		}
		return
	}
	cutoff := policy.LegacyCutoff()
	if !policy.Configured() || policy.RequiresPostQuantum(cutoff) || !policy.RequiresPostQuantum(cutoff+1) {
		t.Fatal("embedded policy must allow the bridge and require post-quantum signatures above it")
	}
	if _, err := ConfiguredPolicy(official); err != nil {
		t.Fatalf("the exact embedded policy should be accepted: %v", err)
	}
	changed := fmt.Sprintf("%s:%d:%s", Algorithm, cutoff-1, base64.StdEncoding.EncodeToString(policy.publicKey.Bytes()))
	if _, err := ConfiguredPolicy(changed); err == nil {
		t.Fatal("a custom policy must not replace the embedded cutoff")
	}
}
