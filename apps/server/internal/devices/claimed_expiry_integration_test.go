package devices

import (
	"errors"
	"testing"

	"github.com/google/uuid"
)

func claimedPairing(t *testing.T) (PairingCreated, PollResult, *Service, func(string, ...any)) {
	t.Helper()
	ctx, pool, owner, service := browserEnvironment(t)
	identity, err := service.Identity(ctx)
	if err != nil {
		t.Fatal(err)
	}
	pairing, err := service.CreatePairing(ctx, identity.InstallationID, DeviceMetadata{
		PlayerInstallationID: uuid.NewString(), Platform: "android-tv", Manufacturer: "Google", Model: "ADT-3",
		AndroidVersion: "14", PlayerVersion: "0.2.0", ScreenWidth: 1920, ScreenHeight: 1080, Density: 2,
		Locale: "en-US", Timezone: "America/New_York", ApproximateAddress: "192.168.1.42",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.ApprovePairing(ctx, pairing.ID, owner.User.ID, "Lobby", nil, "", "", "", false); err != nil {
		t.Fatal(err)
	}
	claim, err := service.PollPairing(ctx, pairing.ID, pairing.PollSecret)
	if err != nil || claim.EnrollmentToken == "" {
		t.Fatalf("claim: %#v %v", claim, err)
	}
	backdate := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	return pairing, claim, service, backdate
}

func TestEnrollmentTokenExpiresAfterThePairingWindow(t *testing.T) {
	pairing, claim, service, exec := claimedPairing(t)
	ctx := t.Context()
	exec(`UPDATE device_pairing_sessions SET claimed_at=now()-interval '11 minutes' WHERE id=$1`, pairing.ID)
	if _, err := service.Enroll(ctx, pairing.ID, "wrong-token"); !errors.Is(err, ErrWrongSecret) {
		t.Fatalf("a wrong token must not expire the session, got %v", err)
	}
	if _, err := service.Enroll(ctx, pairing.ID, claim.EnrollmentToken); !errors.Is(err, ErrExpired) {
		t.Fatalf("expected expired enrollment, got %v", err)
	}
	if _, err := service.Enroll(ctx, pairing.ID, claim.EnrollmentToken); !errors.Is(err, ErrExpired) {
		t.Fatalf("an expired session must stay unusable, got %v", err)
	}
	var credentials int
	var hashed bool
	if err := service.db.QueryRow(ctx, `SELECT (SELECT count(*) FROM device_credentials),(SELECT enrollment_token_hash IS NOT NULL FROM device_pairing_sessions WHERE id=$1)`, pairing.ID).Scan(&credentials, &hashed); err != nil {
		t.Fatal(err)
	}
	if credentials != 0 || hashed {
		t.Fatalf("expired token left credentials=%d tokenHash=%v", credentials, hashed)
	}
}

func TestEnrollmentTokenWorksInsideThePairingWindow(t *testing.T) {
	pairing, claim, service, exec := claimedPairing(t)
	exec(`UPDATE device_pairing_sessions SET claimed_at=now()-interval '9 minutes' WHERE id=$1`, pairing.ID)
	if _, err := service.Enroll(t.Context(), pairing.ID, claim.EnrollmentToken); err != nil {
		t.Fatalf("enroll inside the window: %v", err)
	}
}

func TestStaleClaimedSessionsAreSweptWithTheirTokens(t *testing.T) {
	pairing, claim, service, exec := claimedPairing(t)
	exec(`UPDATE device_pairing_sessions SET claimed_at=now()-interval '11 minutes' WHERE id=$1`, pairing.ID)
	expireClaimedPairings(t.Context(), service.db)
	var status string
	var hashed bool
	if err := service.db.QueryRow(t.Context(), `SELECT status,enrollment_token_hash IS NOT NULL FROM device_pairing_sessions WHERE id=$1`, pairing.ID).Scan(&status, &hashed); err != nil {
		t.Fatal(err)
	}
	if status != "expired" || hashed {
		t.Fatalf("status=%s tokenHash=%v", status, hashed)
	}
	if _, err := service.Enroll(t.Context(), pairing.ID, claim.EnrollmentToken); !errors.Is(err, ErrExpired) {
		t.Fatalf("expected swept enrollment to report expiry, got %v", err)
	}
}
