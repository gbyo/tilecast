package auth_test

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// Concurrent submissions must not get around the single-use and
// attempt-cap rules that sequential requests already respect.
func TestMultiFactorConcurrentSubmissions(t *testing.T) {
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
	const password = "correct horse battery staple"
	setup, err := service.Setup(ctx, auth.SetupInput{OrganizationName: "Race Library", OwnerName: "Race Owner", Username: "owner", Password: password})
	if err != nil {
		t.Fatal(err)
	}
	owner := setup.User
	_, secret, err := service.BeginTOTPEnrollment(ctx, owner.ID, "Race Library", owner.Username)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.ConfirmTOTPEnrollment(ctx, owner.ID, auth.TestingTOTPCode(t, secret, time.Now())); err != nil {
		t.Fatal(err)
	}
	recovery, err := service.GenerateRecoveryCodes(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	challenge := func() string {
		t.Helper()
		result, err := service.Login(ctx, auth.LoginInput{Username: owner.Username, Password: password}, auth.MFAPolicyNone)
		if err != nil || result.Challenge == nil {
			t.Fatalf("login: %#v %v", result, err)
		}
		return result.Challenge.Token
	}
	race := func(n int, submit func(i int) error) []error {
		var wg sync.WaitGroup
		start := make(chan struct{})
		results := make([]error, n)
		for i := range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				results[i] = submit(i)
			}()
		}
		close(start)
		wg.Wait()
		return results
	}
	successes := func(results []error) int {
		count := 0
		for _, err := range results {
			if err == nil {
				count++
			}
		}
		return count
	}

	// One authenticator code, submitted on several challenges at once, opens
	// one session.
	tokens := make([]string, 8)
	for i := range tokens {
		tokens[i] = challenge()
	}
	code := auth.TestingTOTPCode(t, secret, time.Now().Add(30*time.Second))
	results := race(len(tokens), func(i int) error {
		_, err := service.CompleteChallenge(ctx, tokens[i], code, auth.MFAPolicyNone)
		return err
	})
	if got := successes(results); got != 1 {
		t.Fatalf("one authenticator code opened %d sessions: %v", got, results)
	}

	// Two correct recovery codes on one challenge open one session.
	token := challenge()
	results = race(2, func(i int) error {
		_, err := service.CompleteChallenge(ctx, token, recovery[i], auth.MFAPolicyNone)
		return err
	})
	if got := successes(results); got != 1 {
		t.Fatalf("one challenge opened %d sessions: %v", got, results)
	}

	// The losing request must not spend its recovery code.
	for i, err := range results {
		if err != nil {
			if _, err := service.CompleteChallenge(ctx, challenge(), recovery[i], auth.MFAPolicyNone); err != nil {
				t.Fatalf("losing recovery code was spent: %v", err)
			}
		}
	}

	// Wrong codes sent at once are still held to the attempt cap.
	token = challenge()
	wrong := auth.TestingTOTPCode(t, secret, time.Now().Add(time.Hour))
	results = race(20, func(int) error {
		_, err := service.CompleteChallenge(ctx, token, wrong, auth.MFAPolicyNone)
		return err
	})
	evaluated := 0
	for _, err := range results {
		switch {
		case errors.Is(err, auth.ErrInvalidCode):
			evaluated++
		case errors.Is(err, auth.ErrChallengeExhausted), errors.Is(err, auth.ErrInvalidChallenge):
		default:
			t.Fatalf("unexpected result: %v", err)
		}
	}
	if evaluated > 5 {
		t.Fatalf("%d codes were checked on one challenge, want at most 5", evaluated)
	}
	if _, err := service.CompleteChallenge(ctx, token, auth.TestingTOTPCode(t, secret, time.Now().Add(60*time.Second)), auth.MFAPolicyNone); err == nil {
		t.Fatal("an exhausted challenge accepted a correct code")
	}

	// A reset and an overlapping valid recovery-code submission must not
	// deadlock. Either sign-in finishes first or the reset invalidates it.
	token = challenge()
	results = race(2, func(i int) error {
		if i == 0 {
			_, err := service.CompleteChallenge(ctx, token, recovery[2], auth.MFAPolicyNone)
			return err
		}
		return service.ResetFactors(ctx, owner.ID, nil)
	})
	if results[1] != nil {
		t.Fatalf("factor reset failed: %v", results[1])
	}
	if err := results[0]; err != nil && !errors.Is(err, auth.ErrInvalidChallenge) && !errors.Is(err, auth.ErrInvalidCode) {
		t.Fatalf("concurrent sign-in failed unexpectedly: %v", err)
	}
}
