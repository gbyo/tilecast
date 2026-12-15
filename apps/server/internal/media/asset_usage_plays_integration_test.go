package media

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// The asset detail says which playlists and Layouts play the asset. A tag
// playlist keeps a manual item it does not play, and a Layout can name the
// asset in a draft or an older revision but not in its published one. Both
// stay in the usage, for deletion checks, without counting as playback.
func TestAssetUsageSaysWhatPlaysTheAsset(t *testing.T) {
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
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Usage", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	var org uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	asset, static, tagged := uuid.New(), uuid.New(), uuid.New()
	plays, draftOnly, older := uuid.New(), uuid.New(), uuid.New()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,origin,system_managed,created_by)VALUES($1,$2,'Welcome','image','welcome.png','image/png',$3,100,'ready','library',FALSE,$4)`, asset, org, make([]byte, 32), owner.User.ID)
	exec(`INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Lobby loop','','static',$3)`, static, org, owner.User.ID)
	exec(`INSERT INTO playlists(id,organization_id,name,description,source_type,tag_match,created_by)VALUES($1,$2,'Tagged loop','','tag','any',$3)`, tagged, org, owner.User.ID)
	for _, playlist := range []uuid.UUID{static, tagged} {
		exec(`INSERT INTO playlist_items(id,playlist_id,asset_id,position)VALUES($1,$2,$3,0)`, uuid.New(), playlist, asset)
	}
	// layout adds a Layout with published revision `revisions` and the
	// revisions whose index is in `naming` name the asset.
	layout := func(id uuid.UUID, name string, revisions int, naming ...int) {
		t.Helper()
		exec(`INSERT INTO layouts(id,organization_id,name,orientation,canvas_width,canvas_height,draft_document,created_by)VALUES($1,$2,$3,'landscape',1920,1080,'{}'::jsonb,$4)`, id, org, name, owner.User.ID)
		var published uuid.UUID
		for number := 1; number <= revisions; number++ {
			revision := uuid.New()
			exec(`INSERT INTO layout_revisions(id,layout_id,revision,document,document_sha256,published_by)VALUES($1,$2,$3,'{}'::jsonb,$4,$5)`, revision, id, number, strings.Repeat("a", 64), owner.User.ID)
			for _, index := range naming {
				if index == number {
					exec(`INSERT INTO layout_revision_dependencies(revision_id,dependency_type,dependency_id)VALUES($1,'asset',$2)`, revision, asset)
				}
			}
			published = revision
		}
		exec(`UPDATE layouts SET published_revision_id=$2 WHERE id=$1`, id, published)
	}
	layout(plays, "Plays", 1, 1)
	layout(draftOnly, "Draft only", 1)
	exec(`INSERT INTO layout_draft_dependencies(layout_id,dependency_type,dependency_id)VALUES($1,'asset',$2)`, draftOnly, asset)
	layout(older, "Older revision", 2, 1)

	detail, err := NewService(pool, deleteOnlyStorage{}, Config{}).GetAsset(ctx, asset)
	if err != nil {
		t.Fatal(err)
	}
	playlists := map[uuid.UUID]bool{}
	for _, usage := range detail.PlaylistsUsing {
		playlists[usage.ID] = usage.Plays
	}
	if len(playlists) != 2 || !playlists[static] || playlists[tagged] {
		t.Fatalf("playlist usage %+v", detail.PlaylistsUsing)
	}
	layouts := map[uuid.UUID]LayoutUsage{}
	for _, usage := range detail.LayoutUsage {
		layouts[usage.ID] = usage
	}
	if len(layouts) != 3 || !layouts[plays].Plays || layouts[draftOnly].Plays || layouts[older].Plays || !layouts[older].Published {
		t.Fatalf("layout usage %+v", detail.LayoutUsage)
	}
}
