package auth_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/hostrecovery"
)

// The host recovery path replaces the password, signs the account out
// everywhere, keeps its second factors, and leaves an audit entry.
func TestSetPasswordFromHost(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer lockPool.Close()
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if _, err := lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, "TRUNCATE sessions, audit_logs, users, organization_settings CASCADE"); err != nil {
		t.Fatal(err)
	}

	service := auth.NewService(pool, time.Hour)
	const forgotten = "forgotten password one"
	const replacement = "replacement password two"
	setup, err := service.Setup(ctx, auth.SetupInput{OrganizationName: "Host Library", OwnerName: "Only Owner", Username: "owner", Password: forgotten})
	if err != nil {
		t.Fatal(err)
	}
	owner := setup.User
	var oldHash string
	if err := pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, owner.ID).Scan(&oldHash); err != nil {
		t.Fatal(err)
	}
	if !auth.VerifyPassword(oldHash, forgotten) {
		t.Fatal("the old password must verify before recovery")
	}
	_, secret, err := service.BeginTOTPEnrollment(ctx, owner.ID, "Host Library", owner.Username)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.ConfirmTOTPEnrollment(ctx, owner.ID, auth.TestingTOTPCode(t, secret, time.Now())); err != nil {
		t.Fatal(err)
	}

	oldLogin, err := service.Login(ctx, auth.LoginInput{Username: "owner", Password: forgotten}, auth.MFAPolicyNone)
	if err != nil || oldLogin.Challenge == nil {
		t.Fatalf("old password should lead to a second-factor challenge: %#v %v", oldLogin, err)
	}

	codes, err := service.GenerateRecoveryCodes(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	finishCodeLogin, err := service.TestingPrepareCodeLogin(ctx, oldLogin.Challenge.Token, codes[0], auth.MFAPolicyNone)
	if err != nil {
		t.Fatal(err)
	}
	if err := hostrecovery.SetPasswordFromHost(ctx, pool, owner.ID, "too short"); err == nil {
		t.Fatal("a short password was accepted")
	}
	if err := hostrecovery.SetPasswordFromHost(ctx, pool, uuid.New(), replacement); !errors.Is(err, hostrecovery.ErrAccountNotFound) {
		t.Fatalf("unknown account: %v", err)
	}
	if err := hostrecovery.SetPasswordFromHost(ctx, pool, owner.ID, replacement); err != nil {
		t.Fatal(err)
	}

	if result, err := service.TestingFinishPasswordLogin(ctx, owner.ID, owner.Username, oldHash, auth.MFAPolicyNone); !errors.Is(err, auth.ErrInvalidCredentials) || result.Session != nil || result.Challenge != nil {
		t.Fatalf("password verified before recovery must not issue a session or challenge: %#v %v", result, err)
	}
	if session, err := service.TestingCompletePasswordChallengeLogin(ctx, owner.ID, oldHash, auth.MFAPolicyNone); !errors.Is(err, auth.ErrInvalidChallenge) || session.Token != "" {
		t.Fatalf("second factor verified before recovery must not issue a session: %v", err)
	}

	if session, err := finishCodeLogin(); !errors.Is(err, auth.ErrInvalidChallenge) || session.Token != "" {
		t.Fatalf("verified recovery code must not be spent by a stale sign-in: %v", err)
	}
	if _, err := service.CompleteChallenge(ctx, oldLogin.Challenge.Token, auth.TestingTOTPCode(t, secret, time.Now()), auth.MFAPolicyNone); !errors.Is(err, auth.ErrInvalidChallenge) {
		t.Fatalf("old sign-in challenge: %v", err)
	}
	if _, err := service.Login(ctx, auth.LoginInput{Username: "owner", Password: forgotten}, auth.MFAPolicyNone); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("old password: %v", err)
	}
	result, err := service.Login(ctx, auth.LoginInput{Username: "owner", Password: replacement}, auth.MFAPolicyNone)
	if err != nil || result.Challenge == nil {
		t.Fatalf("new password should lead to the second-factor challenge: %#v %v", result, err)
	}
	var sessions, audits int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM sessions WHERE user_id=$1), (SELECT count(*) FROM audit_logs WHERE action='auth.password_set_from_host' AND resource_id=$2 AND user_id IS NULL AND calling_surface='system' AND client_id='tilecast-server')`, owner.ID, owner.ID.String()).Scan(&sessions, &audits); err != nil {
		t.Fatal(err)
	}
	if sessions != 0 || audits != 1 {
		t.Fatalf("sessions=%d audit entries=%d", sessions, audits)
	}
	if session, err := service.CompleteChallenge(ctx, result.Challenge.Token, codes[0], auth.MFAPolicyNone); err != nil || session.Token == "" {
		t.Fatalf("recovery code must remain usable with the new password: %v", err)
	}
}
