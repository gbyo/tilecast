package playlists

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

type presentationWidgetRequirement struct {
	AssetID       uuid.UUID
	Name          string
	Provider      string
	PresetID      *string
	Configuration json.RawMessage
	Presentation  *WidgetPresentation
	// Component is presentation schema 3, which carries the empty policy.
	Component *WidgetPresentation
	// ComponentV2 preserves the released component contract for older Players.
	ComponentV2 *WidgetPresentation
	// Frame is an external Widget's executable frame claim. Manifest
	// compilation prefers it, so validation and evidence check it first too.
	Frame          *WidgetPresentation
	LayoutPlaylist bool
}

// presentationRequirementSet is everything a Player must support to show one
// piece of content.
type presentationRequirementSet struct {
	Widgets []presentationWidgetRequirement
	// V13Blocker names a reachable Widget or Data Source that needs manifest v13.
	V13Blocker string
	// ExpiringSource names a reachable Data Source whose values expire on the
	// Player.
	ExpiringSource string
}

type playerPresentationCapabilities struct {
	SchemaVersions []int32
	Native         map[string]int
	WebRuntime     int
	PlayerVersion  int
	Reported       bool
}

type presentationQuery interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// ValidatePresentationTargets checks the content reachable from one playlist or
// published Layout against every explicitly targeted screen and group member.
func (s *Service) ValidatePresentationTargets(ctx context.Context, playlistID, layoutID *uuid.UUID, screenIDs, groupIDs []uuid.UUID) error {
	return s.ValidatePresentationTargetsAt(ctx, playlistID, layoutID, screenIDs, groupIDs, nil)
}

// ValidatePresentationTargetsAt also resolves locations to the screens a
// schedule would reach there, including the members of their Display Groups.
func (s *Service) ValidatePresentationTargetsAt(ctx context.Context, playlistID, layoutID *uuid.UUID, screenIDs, groupIDs, locationIDs []uuid.UUID) error {
	if (playlistID == nil) == (layoutID == nil) {
		return invalid.New("presentation requires exactly one playlist or Layout")
	}
	contentType, contentID := "layout", layoutID
	if playlistID != nil {
		contentType, contentID = "playlist", playlistID
	}
	if err := s.ValidatePresentation(ctx, contentType, *contentID, time.Now().UTC()); err != nil {
		return err
	}
	rows, err := s.db.Query(ctx, `
		SELECT DISTINCT sc.id
		FROM screens sc
		LEFT JOIN screen_group_memberships membership ON membership.screen_id=sc.id
		WHERE sc.deleted_at IS NULL
		  AND (sc.id=ANY($1::uuid[]) OR membership.screen_group_id=ANY($2::uuid[])
		       OR sc.id IN (SELECT screen_id FROM location_target_screens($3::uuid[])))
		ORDER BY sc.id`, screenIDs, groupIDs, locationIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	targets := make([]uuid.UUID, 0, len(screenIDs))
	for rows.Next() {
		var screenID uuid.UUID
		if err = rows.Scan(&screenID); err != nil {
			return err
		}
		targets = append(targets, screenID)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	return s.validatePresentationForScreens(ctx, s.db, playlistID, layoutID, targets)
}

// ValidatePresentationForScreensInTx checks that every screen can play a
// playlist, Layout, or asset, as an assignment does. Quick Present calls it
// before it starts a session.
func (s *Service) ValidatePresentationForScreensInTx(ctx context.Context, tx pgx.Tx, contentType string, contentID uuid.UUID, screenIDs []uuid.UUID) error {
	var playlistID, layoutID, assetID *uuid.UUID
	switch contentType {
	case "playlist":
		playlistID = &contentID
	case "layout":
		layoutID = &contentID
	case "asset":
		assetID = &contentID
	default:
		return invalid.New("unsupported presentation type")
	}
	return s.validateRootForScreens(ctx, tx, playlistID, layoutID, assetID, screenIDs)
}

func (s *Service) validatePresentationForScreens(ctx context.Context, q presentationQuery, playlistID, layoutID *uuid.UUID, screenIDs []uuid.UUID) error {
	return s.validateRootForScreens(ctx, q, playlistID, layoutID, nil, screenIDs)
}

func (s *Service) validateRootForScreens(ctx context.Context, q presentationQuery, playlistID, layoutID, assetID *uuid.UUID, screenIDs []uuid.UUID) error {
	required, err := s.presentationRequirementsForRoot(ctx, q, playlistID, layoutID, assetID)
	if err != nil {
		return err
	}
	requirements, v13Blocker := required.Widgets, required.V13Blocker
	for _, screenID := range screenIDs {
		player, err := readPlayerPresentationCapabilities(ctx, q, screenID)
		if err != nil {
			return err
		}
		if required.ExpiringSource != "" && player.Native[dataExpiryCapability] < 1 {
			return fmt.Errorf("%w: %s", ErrConflict, dataExpiryError(screenDisplayName(ctx, q, screenID), required.ExpiringSource))
		}
		for _, requirement := range requirements {
			if requirement.LayoutPlaylist && player.Native[layoutPlaylistWidgetsCapability] < 1 {
				return fmt.Errorf("%w: %s cannot use Layout playlist Widget %q: requires %s@1", ErrConflict, screenDisplayName(ctx, q, screenID), requirement.Name, layoutPlaylistWidgetsCapability)
			}
		}
		if !player.Reported {
			if v13Blocker != "" {
				screenName := screenDisplayName(ctx, q, screenID)
				return fmt.Errorf("%w: %s", ErrConflict, sourceCapabilityError(screenName, v13Blocker))
			}
			for _, requirement := range requirements {
				if requirement.Presentation == nil {
					return fmt.Errorf("%w: %v", ErrConflict, checkPresentationCompatibility(ctx, q, screenID, requirement.Name, componentRequirement(requirement), player))
				}
			}
			continue
		}
		for _, requirement := range requirements {
			if err := checkWidgetCompatibility(ctx, q, screenID, requirement, player); err != nil {
				return fmt.Errorf("%w: %v", ErrConflict, err)
			}
		}
	}
	return nil
}

// presentationRequirements returns the compiled Widget presentation requirements
// reachable from a playlist or Layout, plus the first Data Source (or Widget)
// that requires manifest v13 and the first Data Source that expires. Reachability
// mirrors manifest generation: playlist items, nested playlists, Layout widget,
// data_source, and playlist dependencies, and every Data Source referenced by a
// reachable Widget's configuration.
// orgPrivateHTTP reports website.private_http_enabled for the singleton
// organization, false when unreadable. It mirrors
// settings.Service.Organization without depending on the settings package:
// the merged default is false, so an absent key fails closed the same way.
// orgTimezone is the organization's regional timezone, or UTC.
func (s *Service) orgTimezone(ctx context.Context) string {
	var values []byte
	if err := s.db.QueryRow(ctx, `SELECT settings FROM organization_runtime_settings`).Scan(&values); err != nil {
		return "UTC"
	}
	var v map[string]any
	if err := json.Unmarshal(values, &v); err != nil {
		return "UTC"
	}
	if timezone, _ := v["organization.timezone"].(string); timezone != "" {
		return timezone
	}
	return "UTC"
}

func (s *Service) orgPrivateHTTP(ctx context.Context) bool {
	return orgPrivateHTTPFrom(ctx, s.db)
}

func orgPrivateHTTPFrom(ctx context.Context, q presentationQuery) bool {
	var values []byte
	if err := q.QueryRow(ctx, `SELECT settings FROM organization_runtime_settings`).Scan(&values); err != nil {
		return false
	}
	var v map[string]any
	if err := json.Unmarshal(values, &v); err != nil {
		return false
	}
	enabled, _ := v["website.private_http_enabled"].(bool)
	return enabled
}

func (s *Service) presentationRequirements(ctx context.Context, q presentationQuery, playlistID, layoutID *uuid.UUID) (presentationRequirementSet, error) {
	return s.presentationRequirementsForRoot(ctx, q, playlistID, layoutID, nil)
}

func (s *Service) presentationRequirementsForRoot(ctx context.Context, q presentationQuery, playlistID, layoutID, assetID *uuid.UUID) (presentationRequirementSet, error) {
	zoneWidgets, err := layoutPlaylistWidgets(ctx, q, rootIDs(playlistID), rootIDs(layoutID))
	if err != nil {
		return presentationRequirementSet{}, err
	}
	allowPrivateHTTP := orgPrivateHTTPFrom(ctx, q)
	// Effective availability is evaluated once per requirements pass: a
	// plugin-owned provider whose plugin is not installed cannot be
	// assigned or projected, while preserved rows stay in the database.
	// This reads before the widget rows open below because q may be a
	// transaction pinned to one connection.
	installed, err := plugins.InstalledSet(ctx, q)
	if err != nil {
		return presentationRequirementSet{}, err
	}
	// A tag playlist keeps its manual items for a switch back to static
	// playback but plays only its matching media, so only a static
	// playlist's items count here, as in readiness.
	rows, err := q.Query(ctx, `
		WITH RECURSIVE refs(kind,id) AS (
			SELECT 'playlist', $1::uuid WHERE $1::uuid IS NOT NULL
			UNION
			SELECT 'layout', $2::uuid WHERE $2::uuid IS NOT NULL
			UNION
			SELECT next.kind,next.id
			FROM refs ref
			CROSS JOIN LATERAL (
				SELECT 'layout'::text AS kind,item.layout_id AS id
				FROM playlist_items item
				JOIN playlists owner ON owner.id=item.playlist_id AND owner.source_type='static'
				WHERE ref.kind='playlist' AND item.playlist_id=ref.id AND item.layout_id IS NOT NULL
				UNION
				SELECT 'playlist'::text,dependency.dependency_id
				FROM layouts layout
				JOIN `+layoutgraph.VisibleDependencies+` dependency
				  ON dependency.revision_id=layout.published_revision_id
				 AND dependency.dependency_type='playlist'
				WHERE ref.kind='layout' AND layout.id=ref.id
			) next
		),
		selected_widgets AS (
			SELECT item.asset_id
			FROM playlist_items item
			JOIN playlists owner ON owner.id=item.playlist_id AND owner.source_type='static'
			WHERE item.playlist_id IN (SELECT id FROM refs WHERE kind='playlist')
			  AND item.asset_id IS NOT NULL
			UNION
			SELECT dependency.dependency_id
			FROM layouts layout
			JOIN `+layoutgraph.VisibleDependencies+` dependency
			  ON dependency.revision_id=layout.published_revision_id
			 AND dependency.dependency_type='widget'
			WHERE layout.id IN (SELECT id FROM refs WHERE kind='layout')
			UNION
			SELECT $3::uuid WHERE $3::uuid IS NOT NULL
		)
		SELECT asset.id,asset.name,widget.provider,widget.preset_id,widget.configuration
		FROM selected_widgets selected
		JOIN widgets widget ON widget.asset_id=selected.asset_id
		JOIN assets asset ON asset.id=widget.asset_id
		WHERE asset.deleted_at IS NULL
		ORDER BY asset.name,widget.asset_id`, playlistID, layoutID, assetID)
	if err != nil {
		return presentationRequirementSet{}, err
	}
	defer rows.Close()
	requirements := []presentationWidgetRequirement{}
	v13Blocker := ""
	sourceIDs := []uuid.UUID{}
	for rows.Next() {
		var requirement presentationWidgetRequirement
		if err = rows.Scan(&requirement.AssetID, &requirement.Name, &requirement.Provider, &requirement.PresetID, &requirement.Configuration); err != nil {
			return presentationRequirementSet{}, err
		}
		if err = s.requireWidgetSourceUsable(installed, requirement.Name, requirement.Provider); err != nil {
			// A conflict the author can resolve by installing the plugin,
			// reported exactly as manifest generation reports it.
			return presentationRequirementSet{}, fmt.Errorf("%w: %v", ErrConflict, err)
		}
		sourceIDs = append(sourceIDs, s.widgetDataSourceIDs(requirement.Provider, requirement.Configuration)...)
		requirement.Presentation, err = s.compileWidgetPresentationForPreset(requirement.Provider, requirement.PresetID, requirement.Configuration, allowPrivateHTTP)
		if err != nil {
			return presentationRequirementSet{}, fmt.Errorf("compile Widget %q: %w", requirement.Name, err)
		}
		requirement.Component, err = s.compileWidgetComponent(requirement.Provider, requirement.Configuration)
		if err != nil {
			return presentationRequirementSet{}, fmt.Errorf("compile Widget %q: %w", requirement.Name, err)
		}
		requirement.ComponentV2, err = s.compileWidgetComponentForSchema(requirement.Provider, requirement.Configuration, componentPresentationSchemaLegacy)
		if err != nil {
			return presentationRequirementSet{}, fmt.Errorf("compile Widget %q: %w", requirement.Name, err)
		}
		requirement.Frame, err = s.compileWidgetFrameComponent(requirement.Provider, requirement.Configuration)
		if err != nil {
			return presentationRequirementSet{}, fmt.Errorf("compile Widget %q: %w", requirement.Name, err)
		}
		if zoneWidgets[requirement.AssetID] {
			requirement.LayoutPlaylist = true
			requireLayoutPlaylistWidgets(requirement.Presentation)
			requireLayoutPlaylistWidgets(requirement.Component)
			requireLayoutPlaylistWidgets(requirement.ComponentV2)
			requireLayoutPlaylistWidgets(requirement.Frame)
		}
		if requirement.Presentation == nil && requirement.Component == nil && requirement.ComponentV2 == nil && requirement.Frame == nil {
			continue
		}
		if v13Blocker == "" && s.widgetRequiresV13(requirement.Provider) {
			v13Blocker = "Widget “" + requirement.Name + "”"
		}
		requirements = append(requirements, requirement)
	}
	if err = rows.Err(); err != nil {
		return presentationRequirementSet{}, err
	}
	// Data Sources bound directly through Layout text or visibility bindings are
	// reachable without any Widget; include them alongside Widget-referenced Sources.
	if layoutID != nil || playlistID != nil {
		bindingRows, bindingErr := q.Query(ctx, `
			WITH RECURSIVE refs(kind,id) AS (
				SELECT 'playlist', $1::uuid WHERE $1::uuid IS NOT NULL
				UNION
				SELECT 'layout', $2::uuid WHERE $2::uuid IS NOT NULL
				UNION
				SELECT next.kind,next.id
				FROM refs ref
				CROSS JOIN LATERAL (
					SELECT 'layout'::text AS kind,item.layout_id AS id
					FROM playlist_items item
					JOIN playlists owner ON owner.id=item.playlist_id AND owner.source_type='static'
					WHERE ref.kind='playlist' AND item.playlist_id=ref.id AND item.layout_id IS NOT NULL
					UNION
					SELECT 'playlist'::text,dependency.dependency_id
					FROM layouts layout
					JOIN `+layoutgraph.VisibleDependencies+` dependency
					  ON dependency.revision_id=layout.published_revision_id
					 AND dependency.dependency_type='playlist'
					WHERE ref.kind='layout' AND layout.id=ref.id
				) next
			)
			SELECT dependency.dependency_id
			FROM layouts layout
			JOIN `+layoutgraph.VisibleDependencies+` dependency
			  ON dependency.revision_id=layout.published_revision_id
			 AND dependency.dependency_type='data_source'
			WHERE layout.id IN (SELECT id FROM refs WHERE kind='layout')`, playlistID, layoutID)
		if bindingErr != nil {
			return presentationRequirementSet{}, bindingErr
		}
		for bindingRows.Next() {
			var id uuid.UUID
			if err = bindingRows.Scan(&id); err != nil {
				bindingRows.Close()
				return presentationRequirementSet{}, err
			}
			sourceIDs = append(sourceIDs, id)
		}
		if err = bindingRows.Err(); err != nil {
			bindingRows.Close()
			return presentationRequirementSet{}, err
		}
		bindingRows.Close()
	}
	// A preserved plugin-owned Data Source is never a usable assignment
	// target while its plugin is missing, just like a plugin-owned
	// Widget above.
	if err = s.requireReachableSourcesUsable(ctx, q, installed, sourceIDs); err != nil {
		return presentationRequirementSet{}, err
	}
	if v13Blocker == "" {
		blocker, blockerErr := s.reachableSourceRequiringV13(ctx, q, uniqueUUIDs(sourceIDs))
		if blockerErr != nil {
			return presentationRequirementSet{}, blockerErr
		}
		v13Blocker = blocker
	}
	expiring, err := s.reachableSourceRequiringExpiry(ctx, q, uniqueUUIDs(sourceIDs))
	if err != nil {
		return presentationRequirementSet{}, err
	}
	return presentationRequirementSet{Widgets: requirements, V13Blocker: v13Blocker, ExpiringSource: expiring}, nil
}

// requireReachableSourcesUsable refuses an assignment that reaches a
// Data Source whose provider comes from a plugin that is not installed.
// Unknown rows pass through: missing rows fail later with the existing
// unavailable-source error.
func (s *Service) requireReachableSourcesUsable(ctx context.Context, q presentationQuery, installed map[string]bool, sourceIDs []uuid.UUID) error {
	for _, id := range uniqueUUIDs(sourceIDs) {
		var provider, name string
		err := q.QueryRow(ctx, `SELECT provider,name FROM data_sources WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&provider, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err := s.requireDataSourceSourceUsable(installed, name, provider); err != nil {
			return fmt.Errorf("%w: %v", ErrConflict, err)
		}
	}
	return nil
}

// reachableSourceRequiringV13 returns the name of the first Data Source among the
// given IDs that requires manifest v13, or "" when none do. The requirement is
// read from the injected definition catalog, never from hardcoded provider lists.
func (s *Service) reachableSourceRequiringV13(ctx context.Context, q presentationQuery, sourceIDs []uuid.UUID) (string, error) {
	for _, id := range sourceIDs {
		var provider, name string
		err := q.QueryRow(ctx, `SELECT provider,name FROM data_sources WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&provider, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return "", err
		}
		if s.sourceRequiresV13(provider) {
			return "Data Source “" + name + "”", nil
		}
	}
	return "", nil
}

// widgetRequiresV13 reports whether a Widget provider needs manifest v13, using
// the injected definition catalog as the single source of truth.
func (s *Service) widgetRequiresV13(provider string) bool {
	definition, ok := s.definitions.Widget(provider)
	return ok && definition.RequiresManifestV13
}

// sourceRequiresV13 reports whether a Data Source provider needs manifest v13,
// using the injected definition catalog as the single source of truth.
func (s *Service) sourceRequiresV13(provider string) bool {
	definition, ok := s.definitions.DataSource(provider)
	return ok && definition.RequiresManifestV13
}

func readPlayerPresentationCapabilities(ctx context.Context, q presentationQuery, screenID uuid.UUID) (playerPresentationCapabilities, error) {
	var result playerPresentationCapabilities
	err := q.QueryRow(ctx, `
		SELECT COALESCE(presentation_schema_versions,'{}'::int[]),
		       COALESCE(native_presentation_capabilities,'{}'::jsonb),
		       COALESCE(web_runtime_version,0),
		       COALESCE(player_version_code,0),
		       presentation_reported_at IS NOT NULL OR cardinality(presentation_schema_versions)>0
		FROM screen_player_status
		WHERE screen_id=$1`, screenID).
		Scan(&result.SchemaVersions, &result.Native, &result.WebRuntime, &result.PlayerVersion, &result.Reported)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, nil
	}
	return result, err
}

func checkPresentationCompatibility(ctx context.Context, q presentationQuery, screenID uuid.UUID, name string, presentation *WidgetPresentation, player playerPresentationCapabilities) error {
	if presentation == nil {
		return nil
	}
	supported, capabilities := presentationSupported(presentation, player)
	if supported {
		return nil
	}
	return errors.New(widgetCapabilityError(screenDisplayName(ctx, q, screenID), name, presentation, player, capabilities))
}

// checkWidgetCompatibility accepts a Widget when the Player renders its
// component or, failing that, its compatibility presentation. A Widget without
// a compatibility presentation is reported against its component.
func checkWidgetCompatibility(ctx context.Context, q presentationQuery, screenID uuid.UUID, requirement presentationWidgetRequirement, player playerPresentationCapabilities) error {
	presentation, _ := widgetCompatibilityTarget(requirement, player)
	return checkPresentationCompatibility(ctx, q, screenID, requirement.Name, presentation, player)
}

// Validation, structured evidence and manifest compilation choose the same
// renderer target: the first supported component contract (an external
// Widget's executable frame, then the current and released schemas),
// otherwise the compatibility presentation. A Widget without one is reported
// against its component.
func widgetCompatibilityTarget(requirement presentationWidgetRequirement, player playerPresentationCapabilities) (*WidgetPresentation, string) {
	for _, component := range []*WidgetPresentation{requirement.Frame, requirement.Component, requirement.ComponentV2} {
		if component != nil {
			if supported, _ := presentationSupported(component, player); supported {
				return component, "component"
			}
		}
	}
	if requirement.Presentation == nil {
		return componentRequirement(requirement), "component"
	}
	return requirement.Presentation, "compatibility"
}

func componentRequirement(requirement presentationWidgetRequirement) *WidgetPresentation {
	for _, component := range []*WidgetPresentation{requirement.Component, requirement.ComponentV2, requirement.Frame} {
		if component != nil {
			return component
		}
	}
	return nil
}

// widgetCapabilityError describes exactly why a screen cannot display a Widget:
// the screen (when known), the Widget name, and the required and reported
// presentation schema and capability versions. It never exposes database IDs.
func widgetCapabilityError(screen, name string, presentation *WidgetPresentation, player playerPresentationCapabilities, capabilities []string) string {
	var b strings.Builder
	b.WriteString(screenClause(screen))
	fmt.Fprintf(&b, " cannot display “%s”.\n\nRequired:\npresentation schema v%d", name, presentation.SchemaVersion)
	for _, capability := range capabilities {
		fmt.Fprintf(&b, "\n%s@%d", capability, presentation.RequiredCapabilities[capability])
	}
	fmt.Fprintf(&b, "\n\nReported:\npresentation schema %s", reportedSchemaVersions(player.SchemaVersions))
	for _, capability := range capabilities {
		reported := player.Native[capability]
		if capability == "web.remote" {
			reported = player.WebRuntime
		}
		fmt.Fprintf(&b, "\n%s@%d", capability, reported)
	}
	return b.String()
}

// sourceCapabilityError describes why a screen cannot use content that needs
// manifest v13 when the target Player has not reported compatible capabilities.
// blocker names the reachable Widget or Data Source (already quoted).
func sourceCapabilityError(screen, blocker string) string {
	return fmt.Sprintf("%s cannot use %s.\n\nRequired:\nData Document v1 and manifest v13\n\nThe Player has not reported compatible presentation capabilities.",
		screenClause(screen), blocker)
}

func screenClause(screen string) string {
	if screen == "" {
		return "This screen"
	}
	return fmt.Sprintf("This screen “%s”", screen)
}

// screenDisplayName returns the screen's name for user-facing messages, or ""
// when it cannot be resolved. Errors are non-fatal: messages simply omit the name.
func screenDisplayName(ctx context.Context, q presentationQuery, screenID uuid.UUID) string {
	if q == nil || screenID == uuid.Nil {
		return ""
	}
	var name string
	if err := q.QueryRow(ctx, `SELECT name FROM screens WHERE id=$1 AND deleted_at IS NULL`, screenID).Scan(&name); err != nil {
		return ""
	}
	return name
}

func reportedSchemaVersions(versions []int32) string {
	if len(versions) == 0 {
		return "none"
	}
	values := make([]string, 0, len(versions))
	for _, version := range versions {
		values = append(values, fmt.Sprint(version))
	}
	return strings.Join(values, ", ")
}
