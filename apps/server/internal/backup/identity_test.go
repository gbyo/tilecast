package backup

import (
	"errors"
	"testing"
)

func TestCheckIdentity(t *testing.T) {
	const archived, other = "5b0b4b0e-1111-4111-8111-111111111111", "9c9c9c9c-2222-4222-8222-222222222222"
	plan := func(current string) RestorePlan {
		return RestorePlan{Manifest: Manifest{InstallationID: archived}, CurrentInstallationID: current, IdentityMismatch: current != "" && current != archived}
	}
	cases := []struct {
		name  string
		plan  RestorePlan
		opts  ApplyOptions
		fresh bool
		want  error
	}{
		{"same installation", plan(archived), ApplyOptions{}, false, nil},
		{"mismatch refused", plan(other), ApplyOptions{}, true, ErrIdentityMismatch},
		{"mismatch confirmed", plan(other), ApplyOptions{ConfirmIdentityMismatch: true}, false, nil},
		{"expected onto a fresh installation", plan(other), ApplyOptions{ExpectInstallationID: archived}, true, nil},
		{"expected onto an installation in use", plan(other), ApplyOptions{ExpectInstallationID: archived}, false, ErrNotFresh},
		{"expected identity differs", plan(other), ApplyOptions{ExpectInstallationID: other}, true, ErrUnexpectedIdentity},
		{"expected and same installation in use", plan(archived), ApplyOptions{ExpectInstallationID: archived}, false, ErrNotFresh},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := checkIdentity(tc.plan, tc.opts, tc.fresh); !errors.Is(err, tc.want) {
				t.Fatalf("checkIdentity = %v, want %v", err, tc.want)
			}
		})
	}
	if err := checkIdentity(plan(other), ApplyOptions{ExpectInstallationID: archived, ConfirmIdentityMismatch: true}, true); err == nil {
		t.Fatal("an expected identity was combined with a confirmed mismatch")
	}
}
