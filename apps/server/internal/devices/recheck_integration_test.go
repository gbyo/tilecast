package devices

import (
	"errors"
	"testing"

	"github.com/google/uuid"
)

func enrolledPrincipal(t *testing.T) (*Service, DevicePrincipal, uuid.UUID) {
	t.Helper()
	ctx, _, owner, service := browserEnvironment(t)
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
	screen, err := service.ApprovePairing(ctx, pairing.ID, owner.User.ID, "Lobby", nil, "", "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	claim, err := service.PollPairing(ctx, pairing.ID, pairing.PollSecret)
	if err != nil {
		t.Fatal(err)
	}
	enrollment, err := service.Enroll(ctx, pairing.ID, claim.EnrollmentToken)
	if err != nil {
		t.Fatal(err)
	}
	principal, err := service.AuthenticateDevice(ctx, enrollment.DeviceCredential)
	if err != nil || principal.ScreenID != screen.ID {
		t.Fatalf("authenticate: %#v %v", principal, err)
	}
	return service, principal, owner.User.ID
}

func TestRecheckDeviceCatchesRevocationAndDisabling(t *testing.T) {
	service, principal, owner := enrolledPrincipal(t)
	ctx := t.Context()
	if err := service.RecheckDevice(ctx, principal); err != nil {
		t.Fatalf("an active credential must pass: %v", err)
	}
	if err := service.SetEnabled(ctx, principal.ScreenID, owner, false); err != nil {
		t.Fatal(err)
	}
	if err := service.RecheckDevice(ctx, principal); !errors.Is(err, ErrDisabledScreen) {
		t.Fatalf("disabled screen: got %v", err)
	}
	if err := service.SetEnabled(ctx, principal.ScreenID, owner, true); err != nil {
		t.Fatal(err)
	}
	if err := service.Revoke(ctx, principal.ScreenID, owner, "lost"); err != nil {
		t.Fatal(err)
	}
	if err := service.RecheckDevice(ctx, principal); !errors.Is(err, ErrRevokedCredential) {
		t.Fatalf("revoked credential: got %v", err)
	}
}
