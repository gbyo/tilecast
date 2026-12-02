// Command qualification serves a disposable, signed TUF release repository
// on a loopback address for the Tilecast Managed qualification harness
// (scripts/qualification/managed). It describes one release built from the
// branch under test, so a qualification VM can run the verified release
// path of tilecast-supervisor init with --trust-root.
//
// Every key is generated at start and kept only in memory. Nothing it
// signs is trusted by a production Supervisor, and the repository is gone
// when the process stops. It is not part of the Supervisor package.
//
// Faults for the signed-flow checks are requested on the same loopback
// listener: POST /_control/{publish,expire,tamper,rollback,rotate-root,
// rotate-targets,unavailable,available}. rollback serves the first
// timestamp again, so a client that refreshed after a publish must refuse
// it.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/theupdateframework/go-tuf/v2/metadata"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release/releasetest"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

type options struct {
	dir, listen, version, commit, serverImage, postgresImage, releases string
	serverPlatforms, packages                                          string
}

func main() {
	var o options
	flag.StringVar(&o.dir, "dir", "", "empty directory for the repository; root.json is written there")
	flag.StringVar(&o.listen, "listen", "127.0.0.1:8700", "loopback address to serve the repository on")
	flag.StringVar(&o.version, "version", "", "release version, for example 0.28.0")
	flag.StringVar(&o.commit, "commit", "", "full Git commit of the release and its Server image")
	flag.StringVar(&o.serverImage, "server-image", "", "ghcr.io/gbyo/tilecast-server@sha256:...")
	flag.StringVar(&o.serverPlatforms, "server-platforms", "linux/amd64,linux/arm64", "platforms of the Server image")
	flag.StringVar(&o.postgresImage, "postgres-image", "", "docker.io/library/postgres:TAG@sha256:...")
	flag.StringVar(&o.packages, "packages", "", "comma-separated tilecast-supervisor .deb files of the release")
	flag.StringVar(&o.releases, "releases", "https://github.com/gbyo/tilecast/releases/download", "base URL of the package downloads")
	flag.Parse()
	if err := run(o); err != nil {
		log.Fatal(err)
	}
}

func run(o options) error {
	host, _, err := net.SplitHostPort(o.listen)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return fmt.Errorf("--listen must be a loopback address, not %q", o.listen)
	}
	handler, inventory, err := newRepository(o)
	if err != nil {
		return err
	}
	log.Printf("serving %s %s on http://%s (metadata /metadata/, targets /targets/)", inventory.Channel, inventory.Version, o.listen)
	server := &http.Server{Addr: o.listen, Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	return server.ListenAndServe()
}

// newRepository signs the repository in o.dir and returns its handler.
func newRepository(o options) (http.Handler, release.Inventory, error) {
	if o.dir == "" {
		return nil, release.Inventory{}, errors.New("--dir is required")
	}
	if entries, err := os.ReadDir(o.dir); err == nil && len(entries) > 0 {
		return nil, release.Inventory{}, fmt.Errorf("%s is not empty", o.dir)
	}
	inventory, err := o.inventory()
	if err != nil {
		return nil, release.Inventory{}, err
	}
	if err := inventory.Validate(); err != nil {
		return nil, release.Inventory{}, err
	}
	repo, err := releasetest.New(o.dir)
	if err != nil {
		return nil, release.Inventory{}, err
	}
	if err := repo.AddJSONTarget("releases/"+inventory.Version+".json", inventory); err != nil {
		return nil, release.Inventory{}, err
	}
	if err := repo.AddJSONTarget("channels/"+inventory.Channel+".json", release.Channel{SchemaVersion: 1, Channel: inventory.Channel, Version: inventory.Version}); err != nil {
		return nil, release.Inventory{}, err
	}
	if err := repo.Publish(); err != nil {
		return nil, release.Inventory{}, err
	}
	if err := writeRoot(repo, o.dir); err != nil {
		return nil, release.Inventory{}, err
	}
	first, err := repo.ReadMetadata("timestamp.json")
	if err != nil {
		return nil, release.Inventory{}, err
	}

	var unavailable atomic.Bool
	var mu sync.Mutex
	files := http.FileServer(http.Dir(o.dir))
	mux := http.NewServeMux()
	mux.HandleFunc("POST /_control/{fault}", func(w http.ResponseWriter, r *http.Request) {
		fault := r.PathValue("fault")
		mu.Lock()
		err := apply(repo, inventory, fault, first, &unavailable)
		mu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		log.Printf("fault %s applied", fault)
		fmt.Fprintln(w, "ok")
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		if unavailable.Load() {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		files.ServeHTTP(w, r)
	})
	return mux, inventory, nil
}

func (o options) inventory() (release.Inventory, error) {
	channel := deployment.ChannelStable
	if release.IsBeta(o.version) {
		channel = deployment.ChannelBeta
	}
	inventory := release.Inventory{
		SchemaVersion: release.InventorySchemaVersion, Version: o.version, Channel: channel,
		Commit: o.commit, ServerCommit: o.commit,
		Server:        release.Image{Image: o.serverImage, Platforms: strings.Split(o.serverPlatforms, ",")},
		Services:      release.Services{Postgres: release.Image{Image: o.postgresImage, Platforms: []string{"linux/amd64", "linux/arm64"}}},
		Compatibility: release.Compatibility{DeploymentSchema: deployment.SchemaVersion, SupervisorProtocol: state.ProtocolVersion},
	}
	for _, file := range strings.Split(o.packages, ",") {
		if file == "" {
			continue
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return release.Inventory{}, err
		}
		name := filepath.Base(file)
		arch := strings.TrimSuffix(name[strings.LastIndex(name, "_")+1:], ".deb")
		sum := sha256.Sum256(data)
		inventory.Supervisor.Packages = append(inventory.Supervisor.Packages, release.Package{
			Platform: "linux/" + arch, Format: "deb", URL: fmt.Sprintf("%s/v%s/%s", o.releases, o.version, name),
			SHA256: hex.EncodeToString(sum[:]), SizeBytes: int64(len(data)),
		})
	}
	return inventory, nil
}

func writeRoot(repo *releasetest.Repository, dir string) error {
	root, err := repo.RootJSON()
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "root.json"), root, 0o644)
}

func apply(repo *releasetest.Repository, inventory release.Inventory, fault string, first []byte, unavailable *atomic.Bool) error {
	name := "releases/" + inventory.Version + ".json"
	switch fault {
	case "expire":
		repo.Expires = time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
		return repo.Publish()
	case "tamper":
		tampered := inventory
		tampered.Server.Image = "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("0", 64)
		data, err := json.MarshalIndent(tampered, "", "  ")
		if err != nil {
			return err
		}
		return repo.TamperTarget(name, data)
	case "publish":
		return repo.Publish()
	case "rollback":
		return repo.OverwriteMetadata("timestamp.json", first)
	case "rotate-root", "rotate-targets":
		role := metadata.ROOT
		if fault == "rotate-targets" {
			role = metadata.TARGETS
		}
		if err := repo.RotateKey(role); err != nil {
			return err
		}
		return repo.Publish()
	case "unavailable":
		unavailable.Store(true)
		return nil
	case "available":
		unavailable.Store(false)
		return nil
	}
	return fmt.Errorf("unknown fault %q", fault)
}
