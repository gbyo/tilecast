package plugins

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"strings"
)

// Personal-data retention removes a field value from the stored upstream
// record. The provider usually publishes the same record again at its next
// poll. A salted fingerprint of the removed value lets the host see that the
// value is the one it removed, so the value does not come back to screens and
// its retention period does not restart. A different value, or no value,
// clears the fingerprint. The salt is random for each removal; the
// fingerprint cannot name a value that the provider does not publish again.

// purgedEntry returns "salt:fingerprint" for a value that retention removes.
func purgedEntry(value any) string {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	return hex.EncodeToString(salt) + ":" + purgedFingerprint(salt, value)
}

func purgedFingerprint(salt []byte, value any) string {
	encoded, _ := json.Marshal(value)
	sum := sha256.Sum256(append(append([]byte{}, salt...), encoded...))
	return hex.EncodeToString(sum[:])
}

// matchesPurged reports whether value is the value an entry removed.
func matchesPurged(entry string, value any) bool {
	saltHex, fingerprint, ok := strings.Cut(entry, ":")
	if !ok {
		return false
	}
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(fingerprint), []byte(purgedFingerprint(salt, value))) == 1
}

// withoutPurged returns the values that stay after the fields retention
// removed are taken out, and the entries that still apply. The values map
// is not changed.
func withoutPurged(values map[string]any, purged map[string]string) (map[string]any, map[string]string) {
	if len(purged) == 0 {
		return values, nil
	}
	kept := make(map[string]any, len(values))
	for key, value := range values {
		kept[key] = value
	}
	applying := map[string]string{}
	for key, entry := range purged {
		if value, present := values[key]; present && matchesPurged(entry, value) {
			delete(kept, key)
			applying[key] = entry
		}
	}
	return kept, applying
}
