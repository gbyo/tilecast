package backup

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/version"
)

// lastSchemaWithoutSecrets is the version before the plugin secret store.
const lastSchemaWithoutSecrets = 142

// The restore command backs up the existing database before it replaces
// it, without migrating it first. A database older than the secret store
// must still back up.
func TestBackupOfADatabaseOlderThanTheSecretStore(t *testing.T) {
	baseURL := os.Getenv("TEST_DATABASE_URL")
	if baseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	scratchURL := scratchDatabase(t, ctx, baseURL)
	if err := database.MigrateTo(ctx, scratchURL, lastSchemaWithoutSecrets); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, scratchURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Before secrets',$1)`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	media, updates, backups := filepath.Join(root, "media"), filepath.Join(root, "updates"), filepath.Join(root, "backups")
	for _, dir := range []string{filepath.Join(media, "originals"), filepath.Join(media, "variants"), filepath.Join(media, "thumbnails"), updates, backups} {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	result, err := Create(ctx, CreateOptions{DB: pool, MediaRoot: media, UpdatesRoot: updates, BackupRoot: backups, Kind: KindManual,
		Build: version.CurrentBuild(), Limits: Limits{MaxFiles: 100000, MaxExpandedBytes: 1 << 34}})
	if err != nil {
		t.Fatalf("backup of a schema %d database: %v", lastSchemaWithoutSecrets, err)
	}
	if result.Manifest.PluginSecrets != nil {
		t.Fatalf("a database without the secret store names secrets: %+v", result.Manifest.PluginSecrets)
	}
	if result.Manifest.SchemaVersion != lastSchemaWithoutSecrets {
		t.Fatalf("schema version = %d", result.Manifest.SchemaVersion)
	}
}

func scratchDatabase(t *testing.T, ctx context.Context, baseURL string) string {
	t.Helper()
	parsed, err := url.Parse(baseURL)
	if err != nil {
		t.Fatal(err)
	}
	name := "tilecast_scratch_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	admin, err := pgx.Connect(ctx, baseURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %s`, name)); err != nil {
		admin.Close(ctx)
		t.Skipf("cannot create a scratch database: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(context.Background(), fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, name))
		admin.Close(context.Background())
	})
	parsed.Path = "/" + name
	return parsed.String()
}
