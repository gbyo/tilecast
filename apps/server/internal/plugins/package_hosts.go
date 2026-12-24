package plugins

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Installed extension packages (manifest version 5) reuse the host-owned
// organization settings, secrets, and connection records of Plugin Manifest
// API 3. The host reads the declarations from the active installation, never
// from guest input, and keeps every rule of a bundled plugin: one owner ID
// per row, revisions, audit, and secrets that plugin code never reads.
//
// Version 6 feeds use the feed tables the same way.
//
// A package adds restrictions of its own. Its settings are organization
// settings only. Its connections reach fixed HTTPS hosts, with the methods
// the manifest declares and no request body. See docs/packages.md#settings.

// isPackageID reports whether id names an installed package. A bundled
// plugin ID is snake_case without a dot; a package ID always has a dot.
func isPackageID(id string) bool {
	return strings.Contains(id, ".")
}

// packageHosted is the package half of a hostedPlugin.
type packageHosted struct {
	connections []packagemanifest.Connection
}

// connection returns the package declaration of a connection.
func (p *packageHosted) connection(id string) (packagemanifest.Connection, bool) {
	for _, connection := range p.connections {
		if connection.ID == id {
			return connection, true
		}
	}
	return packagemanifest.Connection{}, false
}

// declared returns the settings and connection declarations of a bundled
// plugin or an installed package. A package that is not installed answers
// ErrPluginNotFound, like an unknown plugin.
func (s *Service) declared(ctx context.Context, q queryer, id string) (hostedPlugin, error) {
	if !isPackageID(id) {
		hosted, ok := s.hostedPlugin(id)
		if !ok {
			return hostedPlugin{}, ErrPluginNotFound
		}
		return hosted, nil
	}
	var raw []byte
	err := q.QueryRow(ctx, `SELECT manifest FROM installed_packages WHERE package_id=$1`, id).Scan(&raw)
	return s.parseDeclared(id, raw, err)
}

// ActivationBinding names the package activation a guest invocation runs
// under. A request prepared for it uses the declarations of that activation
// or none.
type ActivationBinding struct {
	Digest string
	Epoch  uuid.UUID
}

// declaredFor is declared for the activation a guest runs under. An update,
// rollback, or removal that commits first answers ErrPluginNotFound, so a
// retired guest never reads the declarations of its replacement.
func (s *Service) declaredFor(ctx context.Context, q queryer, id string, binding *ActivationBinding) (hostedPlugin, error) {
	if binding == nil || !isPackageID(id) {
		return s.declared(ctx, q, id)
	}
	var raw []byte
	err := q.QueryRow(ctx, `SELECT manifest FROM installed_packages WHERE package_id=$1 AND digest=$2 AND execution_epoch=$3`,
		id, binding.Digest, binding.Epoch).Scan(&raw)
	return s.parseDeclared(id, raw, err)
}

func (s *Service) parseDeclared(id string, raw []byte, err error) (hostedPlugin, error) {
	if errors.Is(err, pgx.ErrNoRows) {
		return hostedPlugin{}, ErrPluginNotFound
	}
	if err != nil {
		return hostedPlugin{}, err
	}
	manifest, err := packagemanifest.Parse(raw)
	if err != nil {
		// The installer validated this document. A failure here means a
		// newer release wrote it; the package has no usable declarations.
		s.logger.Warn("installed package manifest does not parse", "package", id, "error", err)
		return hostedPlugin{}, ErrPluginNotFound
	}
	return packageHostedPlugin(manifest), nil
}

// packageHostedPlugin maps package declarations onto the Plugin Manifest
// API 3 shapes the settings and connection host reads. It carries no plugin
// code: a package has no settings validator, no projector, and no routes.
func packageHostedPlugin(manifest packagemanifest.Manifest) hostedPlugin {
	pkg := &packageHosted{}
	converted := plugin.Manifest{APIVersion: 3, ID: manifest.PackageID, Name: manifest.Name}
	if fields := manifest.OrganizationSettings(); len(fields) > 0 {
		converted.Settings = &plugin.Settings{Organization: fields}
	}
	if manifest.Capabilities != nil {
		pkg.connections = manifest.Capabilities.Connections
		for _, declaration := range manifest.Capabilities.Connections {
			origins := make([]string, 0, len(declaration.Hosts))
			for _, host := range declaration.Hosts {
				origins = append(origins, plugin.SchemeHTTPS+"://"+host)
			}
			converted.Connections = append(converted.Connections, plugin.Connection{
				ID: declaration.ID, Title: declaration.Title, Description: declaration.Description,
				Type: plugin.ConnectionHTTP, Origins: plugin.ConnectionOrigins{Fixed: origins},
				MaxResponseBytes: declaration.ResponseLimit(), TimeoutSeconds: declaration.Timeout(),
			})
		}
	}
	converted.Feeds = packageFeeds(manifest)
	return hostedPlugin{manifest: converted, definition: Definition{ID: manifest.PackageID, Name: manifest.Name}, pkg: pkg}
}

// packageInstalled reports whether a package is installed now.
func packageInstalled(ctx context.Context, q queryer, id string) (bool, error) {
	var installed bool
	err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM installed_packages WHERE package_id=$1)`, id).Scan(&installed)
	return installed, err
}

// lockPackageInstallation holds a share lock on the installation row until
// the transaction ends. Removal, update, and rollback lock the row for
// update, so a settings or connection write cannot slip past a removal that
// deletes the package's rows.
func lockPackageInstallation(ctx context.Context, tx pgx.Tx, id string) error {
	var locked string
	err := tx.QueryRow(ctx, `SELECT package_id FROM installed_packages WHERE package_id=$1 FOR SHARE`, id).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrPluginNotInstalled
	}
	return err
}

// CodeMethodNotDeclared answers a package request with a method its
// connection does not declare, or with a body.
const CodeMethodNotDeclared = "method_not_declared"

// packageFetchRefusal applies the package rules to one http.fetch@1
// request: a declared method and no body.
func packageFetchRefusal(hosted hostedPlugin, connection resolvedConnection, request ConnectionRequest) *FetchFailure {
	if hosted.pkg == nil {
		return nil
	}
	declaration, ok := hosted.pkg.connection(connection.declaration.ID)
	if !ok {
		return fetchFailure(outbound.CodeConnectionUnavailable)
	}
	if !slices.Contains(declaration.Methods, request.Method) {
		return &FetchFailure{Code: CodeMethodNotDeclared, Message: "The package does not declare this method for the connection."}
	}
	if len(request.Body) > 0 {
		return &FetchFailure{Code: CodeMethodNotDeclared, Message: "A package connection sends no request body."}
	}
	return nil
}

// DeletePackageDataInTx removes the host-owned settings, secrets, and
// connection records of a package. The installer calls it in the
// transaction that removes the package, so a reinstalled package starts
// without the previous installation's configuration or credentials.
func DeletePackageDataInTx(ctx context.Context, tx pgx.Tx, packageID string) error {
	if !isPackageID(packageID) {
		return errors.New("plugins: not a package ID")
	}
	for _, statement := range []string{
		`DELETE FROM plugin_connection_references WHERE plugin_id=$1`,
		`DELETE FROM plugin_connections WHERE plugin_id=$1`,
		`DELETE FROM plugin_secrets WHERE plugin_id=$1`,
		`DELETE FROM plugin_settings WHERE plugin_id=$1`,
	} {
		if _, err := tx.Exec(ctx, statement, packageID); err != nil {
			return err
		}
	}
	return nil
}

// GetPackageSettings returns the organization settings of an installed
// package. A bundled plugin ID answers ErrPluginNotFound: a bundled plugin
// serves its settings on its own generated routes.
func (s *Service) GetPackageSettings(ctx context.Context, packageID string) (SettingsDocument, error) {
	if !isPackageID(packageID) {
		return SettingsDocument{}, ErrPluginNotFound
	}
	return s.GetSettings(ctx, packageID, scopeOrganization, uuid.Nil)
}

// UpdatePackageSettings replaces the organization settings of an installed
// package, with the rules of UpdateSettings.
func (s *Service) UpdatePackageSettings(ctx context.Context, packageID string, userID uuid.UUID, write SettingsWrite) (SettingsDocument, error) {
	if !isPackageID(packageID) {
		return SettingsDocument{}, ErrPluginNotFound
	}
	return s.UpdateSettings(ctx, packageID, scopeOrganization, uuid.Nil, userID, write)
}
