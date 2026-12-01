package auth

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
)

// Setup code errors. A Tilecast Managed installation requires a one-time
// setup code before the first Owner can be created. Tilecast Container
// installations do not configure one and keep the open first-run setup.
var (
	ErrSetupCodeRequired = errors.New("enter the setup code that the installer printed")
	ErrSetupCodeInvalid  = errors.New("the setup code is not correct")
	ErrSetupCodeExpired  = errors.New("the setup code has expired; issue a new one with tilecast-admin setup-code")
	ErrSetupCodeLocked   = errors.New("too many incorrect setup codes; wait 15 minutes or issue a new code with tilecast-admin setup-code")
)

const (
	// setupCodeDomain separates setup code hashes from every other hash.
	setupCodeDomain = "tilecast-setup-code-v1:"
	// setupCodeMaxFailures incorrect codes in setupCodeWindow close setup
	// for the rest of the window. The per-address login rate limit also
	// applies; this ceiling holds when an attacker uses many addresses.
	setupCodeMaxFailures = 10
	setupCodeWindow      = 15 * time.Minute
	maxSetupCodeFile     = 4 << 10
)

// SetupCode is the hash and expiry of the current setup code. The
// Supervisor writes it; the plaintext never reaches the Server's storage,
// logs, or configuration.
type SetupCode struct {
	hash      [sha256.Size]byte
	expiresAt time.Time

	mu       sync.Mutex
	failures []time.Time
}

type setupCodeFile struct {
	Version   int       `json:"version"`
	SHA256    string    `json:"sha256"`
	IssuedAt  time.Time `json:"issuedAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// LoadSetupCode reads the setup code file. A file that is missing or
// malformed is an error, so a Managed installation never falls back to
// open setup.
func LoadSetupCode(path string) (*SetupCode, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("read setup code: %w", err)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxSetupCodeFile+1))
	if err != nil {
		return nil, fmt.Errorf("read setup code: %w", err)
	}
	if len(data) > maxSetupCodeFile {
		return nil, errors.New("setup code file is too large")
	}
	return ParseSetupCode(data)
}

// ParseSetupCode decodes the setup code document.
func ParseSetupCode(data []byte) (*SetupCode, error) {
	var document setupCodeFile
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&document); err != nil {
		return nil, fmt.Errorf("setup code file: %w", err)
	}
	if document.Version != 1 {
		return nil, fmt.Errorf("setup code file version %d is not supported", document.Version)
	}
	raw, err := hex.DecodeString(document.SHA256)
	if err != nil || len(raw) != sha256.Size {
		return nil, errors.New("setup code file: sha256 must be 64 hexadecimal digits")
	}
	if document.ExpiresAt.IsZero() {
		return nil, errors.New("setup code file: expiresAt is required")
	}
	code := &SetupCode{expiresAt: document.ExpiresAt}
	copy(code.hash[:], raw)
	return code, nil
}

// NormalizeSetupCode removes separators and spaces and folds case, so a
// code can be typed as printed or without dashes.
func NormalizeSetupCode(code string) string {
	var builder strings.Builder
	for _, r := range strings.ToUpper(code) {
		if r == '-' || r == ' ' || r == '\t' {
			continue
		}
		builder.WriteRune(r)
	}
	return builder.String()
}

// HashSetupCode is the hash the Supervisor stores for a code.
func HashSetupCode(code string) [sha256.Size]byte {
	return sha256.Sum256([]byte(setupCodeDomain + NormalizeSetupCode(code)))
}

// Check verifies code at now. Every incorrect code counts toward the
// lockout, including codes tried after the code has expired.
func (c *SetupCode) Check(code string, now time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	cutoff := now.Add(-setupCodeWindow)
	recent := c.failures[:0]
	for _, failure := range c.failures {
		if failure.After(cutoff) {
			recent = append(recent, failure)
		}
	}
	c.failures = recent
	if len(c.failures) >= setupCodeMaxFailures {
		return ErrSetupCodeLocked
	}
	if strings.TrimSpace(code) == "" {
		return ErrSetupCodeRequired
	}
	presented := HashSetupCode(code)
	if subtle.ConstantTimeCompare(presented[:], c.hash[:]) != 1 {
		c.failures = append(c.failures, now)
		return ErrSetupCodeInvalid
	}
	if !now.Before(c.expiresAt) {
		return ErrSetupCodeExpired
	}
	return nil
}

// RequireSetupCode makes first-run setup require code. Tilecast Managed
// sets it; Tilecast Container does not.
func (s *Service) RequireSetupCode(code *SetupCode) {
	s.setupCode = code
}

// SetupCodeRequired reports whether first-run setup needs a setup code.
func (s *Service) SetupCodeRequired() bool {
	return s.setupCode != nil
}

// VerifySetupCode checks a setup code before the Owner account form is
// shown. It applies the same check and the same failure count as setup,
// so it gives no extra guesses, and it does not consume the code.
func (s *Service) VerifySetupCode(ctx context.Context, code string) error {
	if s.setupCode == nil {
		return ErrSetupCodeNotUsed
	}
	required, err := s.SetupRequired(ctx)
	if err != nil {
		return err
	}
	if !required {
		return ErrSetupComplete
	}
	return s.setupCode.Check(code, time.Now())
}

// ErrSetupCodeNotUsed answers a code check on an installation without a
// setup code (Tilecast Container).
var ErrSetupCodeNotUsed = errors.New("this installation does not use a setup code")
