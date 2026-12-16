package httpapi

import (
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/previews"
)

func TestOperationsScreenPresentations(t *testing.T) {
	online := devices.Screen{ID: uuid.New(), Enabled: true, HasActiveCredential: true, Status: devices.StatusOnline}
	owner := opsPermissions{SendCommands: true, AssignContent: true}
	find := func(items []opsPresentation, id string) *opsPresentation {
		for index := range items {
			if items[index].ID == id {
				return &items[index]
			}
		}
		return nil
	}

	items := opsScreenPresentations(online, opsPreviewFrom(online, previews.Metadata{Status: "available"}), owner, true)
	if live := find(items, "watch_live"); live == nil || !live.Available || live.Reason != "" ||
		live.Path != "/__native/modal/live-stream/"+online.ID.String() {
		t.Fatalf("watch_live for a connected screen = %#v", live)
	}
	if showNow := find(items, "show_now"); showNow == nil || !showNow.Available {
		t.Fatalf("show_now for an Owner = %#v", showNow)
	}

	cases := []struct {
		name    string
		screen  devices.Screen
		failure string
		write   bool
		reason  string
	}{
		{"read-only credential", online, "", false, "permission_denied"},
		{"protected content", online, "sensitive_admin", true, "protected_content"},
		{"offline", devices.Screen{ID: online.ID, Enabled: true, HasActiveCredential: true, Status: devices.StatusOffline}, "", true, "not_connected"},
		{"disabled", devices.Screen{ID: online.ID, Enabled: false, HasActiveCredential: true, Status: devices.StatusOnline}, "", true, "screen_disabled"},
		{"revoked", devices.Screen{ID: online.ID, Enabled: true, Status: devices.StatusOnline}, "", true, "no_active_credential"},
	}
	for _, tc := range cases {
		preview := opsPreviewFrom(tc.screen, previews.Metadata{Status: "available", CaptureFailureStatus: tc.failure})
		live := find(opsScreenPresentations(tc.screen, preview, owner, tc.write), "watch_live")
		if live == nil || live.Available || live.Reason != tc.reason {
			t.Errorf("%s: watch_live = %#v, want reason %q", tc.name, live, tc.reason)
		}
	}

	viewer := opsPermissions{}
	if showNow := find(opsScreenPresentations(online, nil, viewer, true), "show_now"); showNow != nil {
		t.Fatalf("show_now offered without the assignment permission: %#v", showNow)
	}
}

func TestOperationsPreviewMarksProtectedContent(t *testing.T) {
	screen := devices.Screen{Enabled: true, HasActiveCredential: true, Status: devices.StatusOnline}
	preview := opsPreviewFrom(screen, previews.Metadata{Status: "unavailable", CaptureFailureStatus: "sensitive_pin"})
	if !preview.Protected || preview.CaptureAvailable || preview.CaptureReason != "protected_content" {
		t.Fatalf("protected preview = %#v", preview)
	}
}
