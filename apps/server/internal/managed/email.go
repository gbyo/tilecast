package managed

import (
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strings"
	"unicode"
)

// Limits of the email settings. The Supervisor applies the same limits; a
// change must pass both.
const (
	maxEmailHost     = 253
	maxEmailUsername = 256
	maxEmailPassword = 1024
)

var emailHostLabel = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

// ValidateEmailChange checks a mail relay change before it is sent to the
// Supervisor.
func ValidateEmailChange(change EmailChange) error {
	switch change.Password.Action {
	case "keep", "clear":
		if change.Password.Value != "" {
			return errors.New("send a password only to replace the stored one")
		}
	case "replace":
		if change.Email == nil {
			return errors.New("a mail password needs a mail server")
		}
		value := change.Password.Value
		if value == "" || len(value) > maxEmailPassword || strings.ContainsAny(value, "\x00\r\n") {
			return errors.New("the mail password must be one line of 1 to 1024 characters")
		}
	default:
		return errors.New("passwordAction must be keep, replace, or clear")
	}
	email := change.Email
	if email == nil {
		return nil
	}
	if err := validateEmailHost(email.Host); err != nil {
		return err
	}
	if email.Port < 1 || email.Port > 65535 {
		return errors.New("the port must be between 1 and 65535")
	}
	if len(email.Username) > maxEmailUsername || strings.IndexFunc(email.Username, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return errors.New("the username must be at most 256 printable characters")
	}
	switch email.TLS {
	case "starttls", "implicit", "none":
	default:
		return errors.New("security must be starttls, implicit, or none")
	}
	if email.AllowPlaintextAuth && email.TLS != "none" {
		return errors.New("unencrypted sign-in applies only to an unencrypted connection")
	}
	if email.AllowInsecure && email.TLS == "none" {
		return errors.New("trusting a private certificate applies only to an encrypted connection")
	}
	if change.Password.Action == "replace" && email.Username == "" {
		return errors.New("a mail password needs a username")
	}
	if email.PasswordSet {
		return errors.New("passwordSet is derived from passwordAction")
	}
	return nil
}

func validateEmailHost(host string) error {
	if host == "" || len(host) > maxEmailHost {
		return errors.New("enter the host name of the mail server")
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if addr.Zone() != "" {
			return fmt.Errorf("email.host must not include an IPv6 zone")
		}
		return nil
	}
	for _, label := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		if !emailHostLabel.MatchString(label) {
			return errors.New("the mail server must be a host name or an IP address, without a port or scheme")
		}
	}
	return nil
}
