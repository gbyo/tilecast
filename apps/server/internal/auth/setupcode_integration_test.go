package auth_test

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A Managed installation creates its first Owner only with the setup
// code, and only once, even when several browsers submit the correct code
// at the same moment.
func TestSetupCodeGatesFirstOwner(t *testing.T) {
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

	hash := auth.HashSetupCode("K7QM-4RTX-9WZC")
	code, err := auth.ParseSetupCode([]byte(fmt.Sprintf(`{"version":1,"sha256":%q,"issuedAt":%q,"expiresAt":%q}`,
		hex.EncodeToString(hash[:]), time.Now().UTC().Format(time.RFC3339), time.Now().Add(time.Hour).UTC().Format(time.RFC3339))))
	if err != nil {
		t.Fatal(err)
	}
	service := auth.NewService(pool, time.Hour)
	service.RequireSetupCode(code)
	input := func(username, setupCode string) auth.SetupInput {
		return auth.SetupInput{OrganizationName: "District", OwnerName: "Owner", Username: username, Password: "correct horse battery staple", SetupCode: setupCode}
	}

	if _, err := service.Setup(ctx, input("intruder", "")); !errors.Is(err, auth.ErrSetupCodeRequired) {
		t.Fatalf("no code: %v", err)
	}
	if _, err := service.Setup(ctx, input("intruder", "K7QM-4RTX-9WZD")); !errors.Is(err, auth.ErrSetupCodeInvalid) {
		t.Fatalf("wrong code: %v", err)
	}
	if required, err := service.SetupRequired(ctx); err != nil || !required {
		t.Fatalf("setup must still be open: %v %v", required, err)
	}
	// Studio checks the code before it asks for the account. The check does
	// not consume the code, and a wrong code counts toward the lockout.
	if err := service.VerifySetupCode(ctx, "k7qm 4rtx 9wzc"); err != nil {
		t.Fatalf("verify correct code: %v", err)
	}
	if err := service.VerifySetupCode(ctx, "AAAA-AAAA-AAAA"); !errors.Is(err, auth.ErrSetupCodeInvalid) {
		t.Fatalf("verify wrong code: %v", err)
	}

	var wg sync.WaitGroup
	results := make([]error, 4)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, results[i] = service.Setup(ctx, input(fmt.Sprintf("owner%d", i), "k7qm 4rtx 9wzc"))
		}(i)
	}
	wg.Wait()
	succeeded := 0
	for _, err := range results {
		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, auth.ErrSetupComplete):
		default:
			t.Fatalf("concurrent setup: %v", err)
		}
	}
	if succeeded != 1 {
		t.Fatalf("%d setups succeeded, want exactly 1", succeeded)
	}
	var owners int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE role='owner'`).Scan(&owners); err != nil || owners != 1 {
		t.Fatalf("owners = %d, %v", owners, err)
	}
	for _, setupCode := range []string{"", "K7QM-4RTX-9WZD", "K7QM-4RTX-9WZC"} {
		if _, err := service.Setup(ctx, input("late", setupCode)); !errors.Is(err, auth.ErrSetupComplete) {
			t.Fatalf("submission after setup: %v", err)
		}
	}
	now := time.Now().UTC()
	for range 10 {
		_ = code.Check("K7QM-4RTX-9WZD", now)
	}
	if err := code.Check("K7QM-4RTX-9WZC", now); !errors.Is(err, auth.ErrSetupCodeLocked) {
		t.Fatalf("test setup code should be locked: %v", err)
	}
	if _, err := service.Setup(ctx, input("late", "K7QM-4RTX-9WZC")); !errors.Is(err, auth.ErrSetupComplete) {
		t.Fatalf("locked code after setup: %v", err)
	}
	expired, err := auth.ParseSetupCode([]byte(fmt.Sprintf(`{"version":1,"sha256":%q,"issuedAt":%q,"expiresAt":%q}`,
		hex.EncodeToString(hash[:]), now.Add(-2*time.Hour).Format(time.RFC3339), now.Add(-time.Hour).Format(time.RFC3339))))
	if err != nil {
		t.Fatal(err)
	}
	service.RequireSetupCode(expired)
	if _, err := service.Setup(ctx, input("late", "K7QM-4RTX-9WZC")); !errors.Is(err, auth.ErrSetupComplete) {
		t.Fatalf("expired code after setup: %v", err)
	}
	// A stale form with a wrong or missing code learns that setup is
	// complete; it is not a code failure and does not count as an attempt.
	for _, stale := range []string{"", "K7QM-4RTX-9WZD"} {
		if _, err := service.Setup(ctx, input("stale", stale)); !errors.Is(err, auth.ErrSetupComplete) {
			t.Fatalf("stale setup with code %q: %v", stale, err)
		}
	}
	if err := service.VerifySetupCode(ctx, "K7QM-4RTX-9WZC"); !errors.Is(err, auth.ErrSetupComplete) {
		t.Fatalf("verify after setup: %v", err)
	}
}
