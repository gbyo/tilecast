package httpapi

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
)

const enrollReauthPassword = "correct horse battery staple"

// authenticatorCode computes the RFC 6238 code an authenticator app shows for
// the base32 secret that enrollment returns.
func authenticatorCode(t *testing.T, secret string, at time.Time) string {
	t.Helper()
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatalf("decode authenticator secret: %v", err)
	}
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(at.Unix()/30))
	mac := hmac.New(sha1.New, key)
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := binary.BigEndian.Uint32(sum[offset:offset+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", value%1_000_000)
}

func confirmBody(code, password string) string {
	raw, _ := json.Marshal(map[string]string{"code": code, "password": password})
	return string(raw)
}

func reauthPasswordBody(password string) string {
	raw, _ := json.Marshal(map[string]string{"password": password})
	return string(raw)
}

func beginAuthenticator(t *testing.T, call userAuthCall) string {
	t.Helper()
	status, body := call.do(http.MethodPost, "/api/v1/me/security/totp", "", "", true)
	if status != http.StatusOK {
		t.Fatalf("begin authenticator = %d %v", status, body)
	}
	data, _ := body["data"].(map[string]any)
	secret, _ := data["secret"].(string)
	if secret == "" {
		t.Fatalf("begin authenticator returned no secret: %v", body)
	}
	return secret
}

func authenticatorEnrolled(t *testing.T, call userAuthCall) bool {
	t.Helper()
	status, body := call.do(http.MethodGet, "/api/v1/me/security", "", "", false)
	if status != http.StatusOK {
		t.Fatalf("security status = %d %v", status, body)
	}
	data, _ := body["data"].(map[string]any)
	enrolled, _ := data["totpEnrolled"].(bool)
	return enrolled
}

// A session cookie alone must not be enough to add a factor: whoever holds a
// stolen cookie could otherwise keep access after the session is revoked.
// Removing a factor already needs the password; confirming one does too.
func TestAuthenticatorEnrollmentRequiresPassword(t *testing.T) {
	withUserAuthServer(t, func(call userAuthCall, _ *oauth.Service, _ uuid.UUID, _ *pgxpool.Pool) {
		secret := beginAuthenticator(t, call)
		code := authenticatorCode(t, secret, time.Now())

		// The code alone, as a borrowed session would send it, then a wrong
		// password.
		for _, attempt := range []struct{ name, body string }{
			{"missing", `{"code":"` + code + `"}`},
			{"wrong", confirmBody(code, "not the password")},
		} {
			status, body := call.do(http.MethodPost, "/api/v1/me/security/totp/confirm", "", attempt.body, true)
			if status != http.StatusForbidden || errorCode(body) != "password_required" {
				t.Fatalf("%s password: confirm = %d %v, want 403 password_required", attempt.name, status, body)
			}
			if authenticatorEnrolled(t, call) {
				t.Fatalf("%s password: authenticator was enrolled", attempt.name)
			}
		}

		status, body := call.do(http.MethodPost, "/api/v1/me/security/totp/confirm", "", confirmBody(code, enrollReauthPassword), true)
		if status != http.StatusOK {
			t.Fatalf("confirm with password = %d %v", status, body)
		}
		if !authenticatorEnrolled(t, call) {
			t.Fatal("authenticator was not enrolled with the correct password")
		}
	})
}

func TestPasskeyRegistrationRequiresPassword(t *testing.T) {
	withUserAuthServer(t, func(call userAuthCall, _ *oauth.Service, userID uuid.UUID, pool *pgxpool.Pool) {
		if err := call.auth.ConfigurePasskeys(auth.WebAuthnConfig{RPID: "tilecast.example.org", Origins: []string{"https://tilecast.example.org"}, RPDisplayName: "Tilecast"}, ""); err != nil {
			t.Fatal(err)
		}
		challenges := func() int {
			var count int
			if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM mfa_challenges WHERE user_id=$1 AND purpose='passkey_registration'`, userID).Scan(&count); err != nil {
				t.Fatal(err)
			}
			return count
		}

		// The finishing request needs this step's challenge, so a rejected
		// start must not leave one behind.
		if status, body := call.do(http.MethodPost, "/api/v1/me/security/passkeys/options", "", "{}", true); status != http.StatusForbidden || errorCode(body) != "password_required" {
			t.Fatalf("missing password: options = %d %v, want 403 password_required", status, body)
		}
		if status, body := call.do(http.MethodPost, "/api/v1/me/security/passkeys/options", "", reauthPasswordBody("not the password"), true); status != http.StatusForbidden || errorCode(body) != "password_required" {
			t.Fatalf("wrong password: options = %d %v, want 403 password_required", status, body)
		}
		if count := challenges(); count != 0 {
			t.Fatalf("rejected starts left %d registration challenges", count)
		}

		status, body := call.do(http.MethodPost, "/api/v1/me/security/passkeys/options", "", reauthPasswordBody(enrollReauthPassword), true)
		if status != http.StatusOK {
			t.Fatalf("options with password = %d %v", status, body)
		}
		data, _ := body["data"].(map[string]any)
		if token, _ := data["challengeToken"].(string); token == "" {
			t.Fatalf("options returned no challenge token: %v", body)
		}
		if count := challenges(); count != 1 {
			t.Fatalf("registration challenges = %d, want 1", count)
		}
	})
}

// The organization can force enrollment at sign-in. That session came from a
// password sign-in, so the user can give the password again and enroll.
func TestForcedEnrollmentWithPassword(t *testing.T) {
	withUserAuthServer(t, func(call userAuthCall, _ *oauth.Service, _ uuid.UUID, _ *pgxpool.Pool) {
		result, err := call.auth.Login(t.Context(), auth.LoginInput{Username: "userauth-owner", Password: enrollReauthPassword}, auth.MFAPolicyAll)
		if err != nil || result.Session == nil {
			t.Fatalf("login: %v", err)
		}
		if !result.Session.EnrollmentPending {
			t.Fatal("a policy-covered sign-in without a factor must owe enrollment")
		}
		call.session = result.Session
		enrollmentRequired := func() bool {
			status, body := call.do(http.MethodGet, "/api/v1/auth/status", "", "", false)
			if status != http.StatusOK {
				t.Fatalf("auth status = %d %v", status, body)
			}
			data, _ := body["data"].(map[string]any)
			required, _ := data["mfaEnrollmentRequired"].(bool)
			return required
		}
		if !enrollmentRequired() {
			t.Fatal("auth status does not report the enrollment gate")
		}

		secret := beginAuthenticator(t, call)
		code := authenticatorCode(t, secret, time.Now())
		if status, body := call.do(http.MethodPost, "/api/v1/me/security/totp/confirm", "", `{"code":"`+code+`"}`, true); status != http.StatusForbidden {
			t.Fatalf("confirm without password = %d %v", status, body)
		}
		if status, body := call.do(http.MethodPost, "/api/v1/me/security/totp/confirm", "", confirmBody(code, enrollReauthPassword), true); status != http.StatusOK {
			t.Fatalf("confirm with password = %d %v", status, body)
		}
		if enrollmentRequired() {
			t.Fatal("enrollment gate stayed set after the authenticator was confirmed")
		}
	})
}
