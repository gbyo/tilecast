// Package setupcode issues the one-time code that gates first-run setup
// of a Tilecast Managed installation. The Supervisor generates the code on
// the host, shows it once to the local administrator, and stores only its
// hash. The Server reads the hash document as a secret file and checks the
// code in its setup transaction (apps/server/internal/auth/setupcode.go).
package setupcode

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
)

// TTL is how long a new code stays valid.
const TTL = 24 * time.Hour

// alphabet is Crockford base32: no I, L, O, or U, so a code read aloud or
// copied by hand is not ambiguous. 32 symbols divide 256, so masking a
// random byte is unbiased.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// groups of four symbols: 12 symbols carry 60 bits.
const groups = 3

// domain separates setup code hashes from every other hash. It must match
// the Server.
const domain = "tilecast-setup-code-v1:"

// Document is the file the Server reads. It holds no plaintext.
type Document struct {
	Version   int       `json:"version"`
	SHA256    string    `json:"sha256"`
	IssuedAt  time.Time `json:"issuedAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// Ensure creates a setup code document only if it is missing. It returns
// the plaintext only to the caller that created the document.
func Ensure(store *secrets.Store, now time.Time) (string, error) {
	if _, err := store.Read(secrets.SetupCode); !errors.Is(err, secrets.ErrNotFound) {
		return "", err
	}
	code, document, err := Issue(now)
	if err != nil {
		return "", err
	}
	if err := store.Put(secrets.SetupCode, document); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return "", nil
		}
		return "", err
	}
	return code, nil
}

// Issue returns a new random code and the document that verifies it.
func Issue(now time.Time) (string, []byte, error) {
	random := make([]byte, groups*4)
	if _, err := rand.Read(random); err != nil {
		return "", nil, err
	}
	var builder strings.Builder
	for i, value := range random {
		if i > 0 && i%4 == 0 {
			builder.WriteByte('-')
		}
		builder.WriteByte(alphabet[value&31])
	}
	code := builder.String()
	// Full precision: the Supervisor labels the Server with the issue time,
	// and two codes issued in the same second must still differ.
	now = now.UTC()
	document, err := json.Marshal(Document{
		Version:   1,
		SHA256:    Hash(code),
		IssuedAt:  now,
		ExpiresAt: now.Add(TTL),
	})
	if err != nil {
		return "", nil, err
	}
	return code, document, nil
}

// Hash is the hexadecimal hash the Server compares against.
func Hash(code string) string {
	var builder strings.Builder
	for _, r := range strings.ToUpper(code) {
		if r != '-' && r != ' ' && r != '\t' {
			builder.WriteRune(r)
		}
	}
	sum := sha256.Sum256([]byte(domain + builder.String()))
	return hex.EncodeToString(sum[:])
}

// Parse decodes and checks a stored document.
func Parse(data []byte) (Document, error) {
	var document Document
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&document); err != nil {
		return Document{}, fmt.Errorf("setup code document: %w", err)
	}
	raw, err := hex.DecodeString(document.SHA256)
	if document.Version != 1 || err != nil || len(raw) != sha256.Size {
		return Document{}, errors.New("setup code document is not version 1 with a sha256 hash")
	}
	if document.IssuedAt.IsZero() || !document.ExpiresAt.After(document.IssuedAt) {
		return Document{}, errors.New("setup code document has no valid lifetime")
	}
	return document, nil
}
