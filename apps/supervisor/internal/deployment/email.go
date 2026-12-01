package deployment

import (
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strings"
	"unicode"
)

// Mail transport security modes. They are the values of TILECAST_SMTP_TLS.
const (
	EmailTLSStartTLS = "starttls"
	EmailTLSImplicit = "implicit"
	EmailTLSNone     = "none"
)

// EmailSettings is the mail relay that Tilecast Server uses for
// notifications. The Supervisor owns it in a Managed installation because
// the Server reads it from its environment at start. The password is not
// part of the desired state: it is the smtp_password secret file, and
// PasswordSet records only whether that file is in use.
type EmailSettings struct {
	Host               string `json:"host"`
	Port               int    `json:"port"`
	Username           string `json:"username,omitempty"`
	TLS                string `json:"tls"`
	AllowInsecure      bool   `json:"allowInsecure,omitempty"`
	AllowPlaintextAuth bool   `json:"allowPlaintextAuth,omitempty"`
	PasswordSet        bool   `json:"passwordSet,omitempty"`
}

// Limits of the email settings. The Server applies the same limits.
const (
	MaxEmailHostLength     = 253
	MaxEmailUsernameLength = 256
	MaxEmailPasswordLength = 1024
)

var hostLabel = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

// Validate checks every field. A value that reaches the Server environment
// can contain no control character, so it cannot add a variable.
func (e EmailSettings) Validate() error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	if err := ValidateEmailHost(e.Host); err != nil {
		add("%v", err)
	}
	if e.Port < 1 || e.Port > 65535 {
		add("email.port must be between 1 and 65535")
	}
	if len(e.Username) > MaxEmailUsernameLength || !printable(e.Username) {
		add("email.username must be at most %d printable characters", MaxEmailUsernameLength)
	}
	switch e.TLS {
	case EmailTLSStartTLS, EmailTLSImplicit, EmailTLSNone:
	default:
		add("email.tls must be starttls, implicit, or none")
	}
	if e.AllowPlaintextAuth && e.TLS != EmailTLSNone {
		add("email.allowPlaintextAuth applies only when email.tls is none")
	}
	if e.AllowInsecure && e.TLS == EmailTLSNone {
		add("email.allowInsecure applies only to an encrypted connection")
	}
	if e.PasswordSet && e.Username == "" {
		add("a mail password needs a username")
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	return nil
}

// ValidateEmailHost accepts a DNS name or an IP address, without a port,
// scheme, or path.
func ValidateEmailHost(host string) error {
	if host == "" || len(host) > MaxEmailHostLength {
		return fmt.Errorf("email.host must be a host name of 1 to %d characters", MaxEmailHostLength)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if addr.Zone() != "" {
			return fmt.Errorf("email.host must not include an IPv6 zone")
		}
		return nil
	}
	for _, label := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		if !hostLabel.MatchString(label) {
			return errors.New("email.host must be a host name or an IP address, without a port or scheme")
		}
	}
	return nil
}

// ValidateEmailPassword checks a mail password before it becomes a secret.
func ValidateEmailPassword(password string) error {
	if password == "" || len(password) > MaxEmailPasswordLength {
		return fmt.Errorf("%w: the mail password must be 1 to %d characters", ErrInvalid, MaxEmailPasswordLength)
	}
	if strings.ContainsAny(password, "\x00\r\n") {
		return fmt.Errorf("%w: the mail password must be one line", ErrInvalid)
	}
	return nil
}

func printable(value string) bool {
	for _, r := range value {
		if !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}
