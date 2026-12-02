package mosaic

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"time"
)

// Identity is the Mosaic installation identity: a random identifier and an
// Ed25519 signing key, both generated for Mosaic alone. Neither derives from
// the Tilecast installation ID, a Player, the host, an account or an address.
type Identity struct {
	InstallationID string
	Seed           []byte
}

// Request headers. The signature covers the method, path, timestamp and a
// SHA-256 of the body, so a captured request cannot be replayed against
// another endpoint or with another body.
const (
	HeaderInstallation = "Mosaic-Installation"
	HeaderKey          = "Mosaic-Key"
	HeaderTimestamp    = "Mosaic-Timestamp"
	HeaderSignature    = "Mosaic-Signature"
	signaturePrefix    = "mosaic-v1"
)

func newIdentity() (Identity, error) {
	id, err := randomID()
	if err != nil {
		return Identity{}, err
	}
	seed := make([]byte, ed25519.SeedSize)
	if _, err := rand.Read(seed); err != nil {
		return Identity{}, err
	}
	return Identity{InstallationID: id, Seed: seed}, nil
}

// randomID returns 128 random bits in unpadded base64url: 22 characters.
func randomID() (string, error) {
	buffer := make([]byte, 16)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

func (i Identity) valid() bool {
	return len(i.Seed) == ed25519.SeedSize && len(i.InstallationID) == 22
}

func (i Identity) publicKey() ed25519.PublicKey {
	return ed25519.NewKeyFromSeed(i.Seed).Public().(ed25519.PublicKey)
}

// signingMessage is the exact byte string the collector verifies.
func signingMessage(method, path string, timestamp int64, body []byte) []byte {
	digest := sha256.Sum256(body)
	return []byte(signaturePrefix + "\n" + method + "\n" + path + "\n" + strconv.FormatInt(timestamp, 10) + "\n" + hex.EncodeToString(digest[:]))
}

// sign adds the identity headers to a request whose body is body.
func (i Identity) sign(request *http.Request, body []byte, now time.Time) error {
	if !i.valid() {
		return errors.New("mosaic identity is incomplete")
	}
	timestamp := now.Unix()
	signature := ed25519.Sign(ed25519.NewKeyFromSeed(i.Seed), signingMessage(request.Method, request.URL.Path, timestamp, body))
	request.Header.Set(HeaderInstallation, i.InstallationID)
	request.Header.Set(HeaderKey, base64.RawURLEncoding.EncodeToString(i.publicKey()))
	request.Header.Set(HeaderTimestamp, strconv.FormatInt(timestamp, 10))
	request.Header.Set(HeaderSignature, base64.RawURLEncoding.EncodeToString(signature))
	return nil
}
