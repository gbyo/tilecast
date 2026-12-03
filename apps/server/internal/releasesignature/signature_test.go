package releasesignature

import (
	"crypto/ed25519"
	"crypto/mldsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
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
