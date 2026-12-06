package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

func TestAndroidReleaseNeverTargetsMacOSScreens(t *testing.T) {
	f := newEdgeFixture(t)
	mac := f.screen(t, "macOS", "macos", "macos", "aarch64", 1)
	unreported := f.screen(t, "macOS without family", "macos", "", "", 1)
	mismatched := f.screen(t, "macOS with Android family", "macos", "android", "", 1)
	android := f.screen(t, "Android TV", "android-tv", "android", "", 1)

	release := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO player_releases(id,platform,player_family,source,channel,version_code,version_name,release_notes,published_at,apk_name,apk_size,apk_sha256,signing_certificate_sha256,manifest,manifest_signature,cache_status,verification_status,imported_by)
		VALUES($1,'android','android','upload','stable',111,'0.11.1','',now(),'tilecast-player.apk',4096,repeat('f',64),'','{}'::jsonb,'signature','cached','verified',$2)`, release, f.user); err != nil {
		t.Fatal(err)
	}

	if id, _ := f.deploy(t, release, mac, unreported, mismatched); id != uuid.Nil {
		t.Fatal("Android release with only macOS targets must be refused")
	}
	deployment, count := f.deploy(t, release, mac, unreported, mismatched, android)
	if deployment == uuid.Nil || count != 1 || f.state(t, deployment, android) == "not_targeted" {
		t.Fatalf("expected only the Android TV in the deployment, got %d targets", count)
	}
	for _, screen := range []uuid.UUID{mac, unreported, mismatched} {
		if state := f.state(t, deployment, screen); state != "not_targeted" {
			t.Fatalf("Android release reached macOS screen %s: state %q", screen, state)
		}
	}
}
