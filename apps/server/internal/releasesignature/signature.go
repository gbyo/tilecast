// Package releasesignature authenticates detached Player release signatures.
package releasesignature

import (
	"crypto/ed25519"
	"crypto/mldsa"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

//go:embed player-release-policy.txt
var defaultPolicy string

// ConfiguredPolicy accepts an explicit policy for custom builds while the
// repository policy is empty. An embedded official policy cannot be disabled.
func ConfiguredPolicy(override string) (Policy, error) {
	if official := strings.TrimSpace(defaultPolicy); official != "" {
		if override != "" && strings.TrimSpace(override) != official {
			return Policy{}, errors.New("cannot override the embedded Player release policy")
		}
		return ParsePolicy(official)
	}
	return ParsePolicy(override)
}

const (
	Algorithm         = "ML-DSA-65"
	prefix            = Algorithm + ":"
	MaxSignatureBytes = 4608
)

// Policy pins a separate update key and the last version allowed to use Ed25519.
// A zero Policy accepts only the historical Ed25519 format.
type Policy struct {
	lastLegacy int64
	publicKey  *mldsa.PublicKey
}

func (p Policy) Configured() bool { return p.publicKey != nil }

func (p Policy) LegacyCutoff() int64 { return p.lastLegacy }

func (p Policy) RequiresPostQuantum(code int64) bool { return p.Configured() && code > p.lastLegacy }

// VerificationIdentity identifies the exact trust settings used to verify a
// release listing, including the independently configured legacy key. The hash
// changes when either key or the bridge cutoff changes.
func (p Policy) VerificationIdentity(legacyKey ed25519.PublicKey) string {
	var publicKey string
	if p.Configured() {
		publicKey = base64.StdEncoding.EncodeToString(p.publicKey.Bytes())
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("tilecast-player-release-v1:%x:%d:%s", legacyKey, p.lastLegacy, publicKey))))
}

// BootstrapKey supplies the public policy in the standard PKIX format OpenSSL
// on Debian 13 accepts, without downloading or executing an unverified binary.
func (p Policy) BootstrapKey() (int64, string, error) {
	if !p.Configured() {
		return 0, "", nil
	}
	der, err := x509.MarshalPKIXPublicKey(p.publicKey)
	if err != nil {
		return 0, "", err
	}
	return p.lastLegacy, base64.StdEncoding.EncodeToString(der), nil
}

func (p Policy) Authorizes(key *mldsa.PrivateKey, code int64) bool {
	return p.RequiresPostQuantum(code) && p.publicKey.Equal(key.PublicKey())
}

func ParsePolicy(value string) (Policy, error) {
	if value == "" {
		return Policy{}, nil
	}
	fields := strings.Split(strings.TrimSpace(value), ":")
	if len(fields) != 3 || fields[0] != Algorithm {
		return Policy{}, errors.New("expected ML-DSA-65:<last legacy version code>:<base64 public key>")
	}
	last, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || last <= 0 || last >= 2100000000 || strconv.FormatInt(last, 10) != fields[1] {
		return Policy{}, errors.New("invalid last legacy Player version code")
	}
	key, err := base64.StdEncoding.Strict().DecodeString(fields[2])
	if err != nil || base64.StdEncoding.EncodeToString(key) != fields[2] {
		return Policy{}, errors.New("invalid ML-DSA-65 public key encoding")
	}
	public, err := mldsa.NewPublicKey(mldsa.MLDSA65(), key)
	if err != nil {
		return Policy{}, errors.New("invalid ML-DSA-65 public key")
	}
	return Policy{lastLegacy: last, publicKey: public}, nil
}

func (p Policy) Verify(message, signature []byte, code int64, legacyKey ed25519.PublicKey) error {
	if len(signature) == 0 || len(signature) > MaxSignatureBytes {
		return errors.New("missing or oversized Player release signature")
	}
	text := strings.TrimSpace(string(signature))
	if p.RequiresPostQuantum(code) {
		encoded, ok := strings.CutPrefix(text, prefix)
		if !ok {
			return errors.New("ML-DSA-65 Player release signature is required")
		}
		sig, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil || base64.StdEncoding.EncodeToString(sig) != encoded || mldsa.Verify(p.publicKey, message, sig, nil) != nil {
			return errors.New("invalid ML-DSA-65 Player release signature")
		}
		return nil
	}
	if len(legacyKey) != ed25519.PublicKeySize {
		return errors.New("trusted update manifest public key is not configured")
	}
	sig, err := base64.StdEncoding.DecodeString(text)
	if err != nil || !ed25519.Verify(legacyKey, message, sig) {
		return errors.New("invalid update manifest signature")
	}
	return nil
}

func Sign(message []byte, key *mldsa.PrivateKey) (string, error) {
	if key.PublicKey().Parameters() != mldsa.MLDSA65() {
		return "", errors.New("expected an ML-DSA-65 signing key")
	}
	// FIPS 204 deterministic signing keeps independently rebuilt release trees reproducible.
	signature, err := key.SignDeterministic(message, nil)
	if err != nil {
		return "", err
	}
	return prefix + base64.StdEncoding.EncodeToString(signature), nil
}
