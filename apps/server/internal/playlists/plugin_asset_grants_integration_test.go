package playlists

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// privateAsset stores a private plugin asset with the given bytes and
// returns its ID and hex digest.
func (f *capabilityFixture) privateAsset(t *testing.T, pluginID, content string) (uuid.UUID, string) {
	t.Helper()
	id := uuid.New()
	digest := sha256.Sum256([]byte(content))
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,width,height,processing_status,origin,owning_plugin,created_by)
		VALUES($1,$2,'Private image','image','private.png','image/png',$3,100,800,600,'ready','form_attachment',$4,$5)`, id, f.org, digest[:], pluginID, f.user); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO plugin_feed_blobs(plugin_id,sha256,asset_id,byte_size) VALUES($1,$2,$3,100)`, pluginID, digest[:], id); err != nil {
		t.Fatal(err)
	}
	return id, hex.EncodeToString(digest[:])
}

func manifestNaming(assets map[uuid.UUID]string) *Manifest {
	manifest := &Manifest{ManifestVersion: 1}
	for id, digest := range assets {
		manifest.Assets = append(manifest.Assets, ManifestAsset{AssetID: id, VariantID: uuid.New(), SHA256: digest})
	}
	return manifest
}

// A screen's grants follow its manifest. A withdrawn digest joins the purge
// list for seven days, newest first, unless the manifest still names the
// same bytes; the list holds at most 256 digests.
func TestPluginAssetGrantsAndPurgeList(t *testing.T) {
	f := setupCapabilityFixture(t)
	if _, err := f.service.Assignment(f.ctx, f.screen); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	first, firstDigest := f.privateAsset(t, "flyers", "first")
	second, secondDigest := f.privateAsset(t, "flyers", "second")
	library := uuid.New()

	purge, err := f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{first: firstDigest, second: secondDigest, library: "00"}), f.screen, now, true)
	if err != nil || len(purge) != 0 {
		t.Fatalf("first build: purge=%v err=%v", purge, err)
	}
	var current int
	_ = f.pool.QueryRow(f.ctx, `SELECT count(*) FROM plugin_asset_screen_grants WHERE screen_id=$1 AND withdrawn_at IS NULL`, f.screen).Scan(&current)
	if current != 2 {
		t.Fatalf("current grants = %d, want only the two private assets", current)
	}

	// The second asset leaves the manifest: it is withdrawn and purged.
	purge, err = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{first: firstDigest}), f.screen, now.Add(time.Minute), true)
	if err != nil || len(purge) != 1 || purge[0] != secondDigest {
		t.Fatalf("after withdrawal: purge=%v err=%v", purge, err)
	}
	// The same bytes in the manifest for another reason stay off the list.
	purge, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{first: firstDigest, library: secondDigest}), f.screen, now.Add(2*time.Minute), true)
	if len(purge) != 0 {
		t.Fatalf("a digest the manifest names was purged: %v", purge)
	}
	// Named again, the grant is current again and leaves the list.
	purge, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{first: firstDigest, second: secondDigest}), f.screen, now.Add(3*time.Minute), true)
	if len(purge) != 0 {
		t.Fatalf("a granted digest is still purged: %v", purge)
	}
	// Both leave; the newest withdrawal comes first.
	_, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{first: firstDigest}), f.screen, now.Add(4*time.Minute), true)
	purge, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(nil), f.screen, now.Add(5*time.Minute), true)
	if len(purge) != 2 || purge[0] != firstDigest || purge[1] != secondDigest {
		t.Fatalf("purge order = %v", purge)
	}
	// After seven days the entries leave the list.
	purge, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(nil), f.screen, now.Add(purgeRetention+6*time.Minute), true)
	if len(purge) != 0 {
		t.Fatalf("purge entries outlived seven days: %v", purge)
	}

	// The list is bounded.
	many := map[uuid.UUID]string{}
	for i := 0; i < maxPurgeDigests+10; i++ {
		id, digest := f.privateAsset(t, "flyers", fmt.Sprintf("many-%d", i))
		many[id] = digest
	}
	later := now.Add(10 * 24 * time.Hour)
	_, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(many), f.screen, later, true)
	purge, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(nil), f.screen, later.Add(time.Minute), true)
	if len(purge) != maxPurgeDigests {
		t.Fatalf("purge list length = %d", len(purge))
	}

	// A revoked asset gets no grant even when a manifest names it.
	revoked, revokedDigest := f.privateAsset(t, "flyers", "revoked")
	if _, err := f.pool.Exec(f.ctx, `UPDATE plugin_feed_blobs SET revoked_at=now(),revoked_reason='taken_down' WHERE asset_id=$1`, revoked); err != nil {
		t.Fatal(err)
	}
	_, _ = f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{revoked: revokedDigest}), f.screen, later.Add(2*time.Minute), true)
	_ = f.pool.QueryRow(f.ctx, `SELECT count(*) FROM plugin_asset_screen_grants WHERE asset_id=$1`, revoked).Scan(&current)
	if current != 0 {
		t.Fatal("a revoked asset was granted")
	}
}

// Only a Player that reports manifest.purge, and hosts Plugin API v2,
// receives the purge list, as an additive key of schema version 21.
func TestPurgeListNeedsThePurgeCapability(t *testing.T) {
	f := setupCapabilityFixture(t)
	f.service.SetPluginProjector(&stateProjector{})
	_, digest := f.privateAsset(t, "flyers", "withdrawn")
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO plugin_asset_screen_grants(screen_id,asset_id,plugin_id,sha256,granted_at,withdrawn_at)
		SELECT $1,asset_id,plugin_id,sha256,now()-interval '2 hours',now()-interval '1 hour' FROM plugin_feed_blobs WHERE plugin_id='flyers'`, f.screen); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", map[string]int{plugin.PlayerPluginHostCapability: 2, "player.clock": 1})
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil || manifest.SchemaVersion != ManifestSchemaPlayerPlugins || manifest.Purge != nil {
		t.Fatalf("plugin host without purge: schema=%d purge=%v err=%v", manifest.SchemaVersion, manifest.Purge, err)
	}
	f.reportCapabilities(t, "{1,2,3}", map[string]int{PlayerPurgeCapability: 1})
	manifest, _, err = f.service.BuildManifest(f.ctx, f.screen)
	if err != nil || manifest.SchemaVersion >= ManifestSchemaPlayerPlugins || manifest.Purge != nil {
		t.Fatalf("purge without the plugin host: schema=%d purge=%v err=%v", manifest.SchemaVersion, manifest.Purge, err)
	}
	f.reportCapabilities(t, "{1,2,3}", map[string]int{plugin.PlayerPluginHostCapability: 2, "player.clock": 1, PlayerPurgeCapability: 1})
	manifest, _, err = f.service.BuildManifest(f.ctx, f.screen)
	if err != nil || manifest.SchemaVersion != ManifestSchemaPlayerPlugins || len(manifest.Purge) != 1 || manifest.Purge[0] != digest {
		t.Fatalf("purge-capable Player: schema=%d purge=%v err=%v", manifest.SchemaVersion, manifest.Purge, err)
	}
}

// A build that changes no grant writes nothing.
func TestUnchangedGrantsAreNotRewritten(t *testing.T) {
	f := setupCapabilityFixture(t)
	if _, err := f.service.Assignment(f.ctx, f.screen); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	asset, digest := f.privateAsset(t, "flyers", "kept")
	if _, err := f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{asset: digest}), f.screen, now, false); err != nil {
		t.Fatal(err)
	}
	var before, after string
	if err := f.pool.QueryRow(f.ctx, `SELECT xmin::text FROM plugin_asset_screen_grants WHERE screen_id=$1`, f.screen).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.syncPluginAssetGrants(f.ctx, manifestNaming(map[uuid.UUID]string{asset: digest}), f.screen, now.Add(time.Minute), false); err != nil {
		t.Fatal(err)
	}
	if err := f.pool.QueryRow(f.ctx, `SELECT xmin::text FROM plugin_asset_screen_grants WHERE screen_id=$1`, f.screen).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if before != after {
		t.Fatalf("an unchanged build rewrote the grant: %s -> %s", before, after)
	}
}

func TestOlderManifestCannotWithdrawNewerGrants(t *testing.T) {
	f := setupCapabilityFixture(t)
	if _, err := f.service.Assignment(f.ctx, f.screen); err != nil {
		t.Fatal(err)
	}
	asset, digest := f.privateAsset(t, "flyers", "newer")
	older := manifestNaming(nil)
	newer := manifestNaming(map[uuid.UUID]string{asset: digest})
	newer.ManifestVersion = 2
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_manifest_state SET manifest_version=2 WHERE screen_id=$1`, f.screen); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if _, err := f.service.syncPluginAssetGrants(f.ctx, newer, f.screen, now, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.syncPluginAssetGrants(f.ctx, older, f.screen, now.Add(time.Second), true); !errors.Is(err, ErrConflict) {
		t.Fatalf("older build: %v", err)
	}
	var current bool
	if err := f.pool.QueryRow(f.ctx, `SELECT withdrawn_at IS NULL FROM plugin_asset_screen_grants WHERE screen_id=$1 AND asset_id=$2`, f.screen, asset).Scan(&current); err != nil || !current {
		t.Fatalf("newer grant withdrawn: %v %v", current, err)
	}
}

// Player state names a private plugin asset by its ID. The Server resolves
// it to a variant only for the plugin that owns it, and never once revoked.
func TestStateResolvesOnlyOwnUnrevokedPluginAssets(t *testing.T) {
	f := setupCapabilityFixture(t)
	asset, _ := f.privateAsset(t, "flyers", "state")
	variant := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO asset_variants(id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256,width,height,player_compatible)
		VALUES($1,$2,'original','local',$3,'image/png',100,$4,800,600,TRUE)`, variant, asset, "originals/"+asset.String(), make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	resolved, err := f.service.resolvePluginStateAsset(f.ctx, asset, "flyers")
	if err != nil || resolved.VariantID != variant || resolved.DownloadPath == "" {
		t.Fatalf("resolved = %+v, %v", resolved, err)
	}
	if _, err := f.service.resolvePluginStateAsset(f.ctx, asset, "other_plugin"); err == nil {
		t.Fatal("another plugin's asset resolved")
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE plugin_feed_blobs SET revoked_at=now(),revoked_reason='taken_down' WHERE asset_id=$1`, asset); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.resolvePluginStateAsset(f.ctx, asset, "flyers"); err == nil {
		t.Fatal("a revoked asset resolved")
	}
}
