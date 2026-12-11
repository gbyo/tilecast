package auth

import (
	"context"
	"encoding/base32"
	"testing"
	"time"

	"github.com/google/uuid"
)

// TestingFinishPasswordLogin continues a password sign-in after verification.
// Tests can change the password between verification and issuance, without
// depending on goroutine scheduling or timing the password hash.
func (s *Service) TestingFinishPasswordLogin(ctx context.Context, userID uuid.UUID, username, verifiedHash string, policy MFAPolicy) (LoginResult, error) {
	return s.finishPasswordLogin(ctx, userID, username, verifiedHash, policy)
}

func (s *Service) TestingCompletePasswordChallengeLogin(ctx context.Context, userID uuid.UUID, verifiedHash string, policy MFAPolicy) (Session, error) {
	return s.completePasswordChallengeLogin(ctx, userID, verifiedHash, "totp", policy, nil)
}

// TestingTOTPCode computes the code an authenticator app would show for a
// base32 secret, so integration tests can complete a real enrollment.
func TestingTOTPCode(t testing.TB, secret string, at time.Time) string {
	t.Helper()
	raw, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatalf("decode authenticator secret: %v", err)
	}
	return totpCode(raw, at.Unix()/int64(totpPeriod.Seconds()))
}

// TestingPrepareCodeLogin pauses a password-backed code sign-in after verifying
// the factor but before atomically claiming it and creating the session.
func (s *Service) TestingPrepareCodeLogin(ctx context.Context, token, code string, policy MFAPolicy) (func() (Session, error), error) {
	record, err := s.loadChallenge(ctx, token, "login")
	if err != nil {
		return nil, err
	}
	if record.userID == nil {
		return nil, ErrInvalidChallenge
	}
	hash, err := s.passwordChallengeHash(ctx, record)
	if err != nil {
		return nil, err
	}
	verified, err := s.verifyCode(ctx, *record.userID, code)
	if err != nil {
		return nil, err
	}
	if verified == nil {
		return nil, ErrInvalidCode
	}
	return func() (Session, error) {
		return s.completeVerifiedCodeLogin(ctx, record, hash, verified, policy)
	}, nil
}
