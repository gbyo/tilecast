package regional

import (
	"errors"
	"strings"
	"time"
)

// NormalizeTimezone validates an IANA timezone and trims surrounding space.
// Server-local and fixed legacy abbreviations are not portable defaults.
func NormalizeTimezone(value string) (string, error) {
	if len(value) > 2000 {
		return "", errors.New("timezone must be a bounded string")
	}
	value = strings.TrimSpace(value)
	switch value {
	case "", "Local", "EST", "EDT", "CST", "CDT", "MST", "MDT", "PST", "PDT":
		return "", errors.New("timezone must be a canonical IANA timezone")
	}
	if _, err := time.LoadLocation(value); err != nil {
		return "", errors.New("timezone must be a canonical IANA timezone")
	}
	return value, nil
}
