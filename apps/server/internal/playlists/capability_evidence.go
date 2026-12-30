package playlists

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
)

var ErrUnpublishedPresentation = errors.New("Layout is not published")

type PresentationRequirementEvidence struct {
	SchemaVersion int            `json:"schemaVersion"`
	Capabilities  map[string]int `json:"capabilities"`
	Supported     *bool          `json:"supported"`
}

type WidgetCapabilityEvidence struct {
	AssetID          uuid.UUID                        `json:"assetId"`
	Name             string                           `json:"name"`
	Status           string                           `json:"status"`
	Reason           string                           `json:"reason"`
	SelectedRenderer string                           `json:"selectedRenderer,omitempty"`
	Component        *PresentationRequirementEvidence `json:"component,omitempty"`
	Compatibility    *PresentationRequirementEvidence `json:"compatibility,omitempty"`
}

// CapabilityEvidence describes reported presentation support, not content
// readiness, device decoder behavior, or proof that the Player rendered it.
type CapabilityEvidence struct {
	ScreenID            uuid.UUID                  `json:"screenId"`
	Status              string                     `json:"status"`
	Reason              string                     `json:"reason"`
	Reported            bool                       `json:"reported"`
	SchemaVersions      []int32                    `json:"schemaVersions"`
	NativeCapabilities  map[string]int             `json:"nativeCapabilities"`
	WebRuntimeVersion   int                        `json:"webRuntimeVersion"`
	RequiresManifestV13 bool                       `json:"requiresManifestV13"`
	Widgets             []WidgetCapabilityEvidence `json:"widgets"`
}

// PresentationCapabilityEvidenceInTx shares the assignment validator's graph,
// compilation, renderer choice, and capability comparison. The caller owns the
// transaction and must authorize Screen/content access before exposing evidence.
func (s *Service) PresentationCapabilityEvidenceInTx(ctx context.Context, tx pgx.Tx, screenID uuid.UUID, contentType string, contentID uuid.UUID) (CapabilityEvidence, error) {
	if screenID == uuid.Nil || contentID == uuid.Nil {
		return CapabilityEvidence{}, invalid.New("Screen and content are required")
	}
	var playlistID, layoutID, assetID *uuid.UUID
	var rootQuery string
	switch contentType {
	case "playlist":
		playlistID = &contentID
		rootQuery = `SELECT EXISTS(SELECT 1 FROM playlists WHERE id=$1 AND deleted_at IS NULL)`
	case "layout":
		layoutID = &contentID
		rootQuery = `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL)`
	case "asset":
		assetID = &contentID
		rootQuery = `SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND deleted_at IS NULL)`
	default:
		return CapabilityEvidence{}, invalid.New("unsupported presentation type")
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM screens WHERE id=$1 AND deleted_at IS NULL)`, screenID).Scan(&exists); err != nil {
		return CapabilityEvidence{}, err
	}
	if !exists {
		return CapabilityEvidence{}, ErrNotFound
	}
	if err := tx.QueryRow(ctx, rootQuery, contentID).Scan(&exists); err != nil {
		return CapabilityEvidence{}, err
	}
	if !exists {
		return CapabilityEvidence{}, ErrNotFound
	}
	if contentType == "layout" {
		var published bool
		if err := tx.QueryRow(ctx, `SELECT published_revision_id IS NOT NULL FROM layouts WHERE id=$1`, contentID).Scan(&published); err != nil {
			return CapabilityEvidence{}, err
		}
		if !published {
			return CapabilityEvidence{}, fmt.Errorf("%w: %w", ErrConflict, ErrUnpublishedPresentation)
		}
	}
	required, err := s.presentationRequirementsForRoot(ctx, tx, playlistID, layoutID, assetID)
	if err != nil {
		return CapabilityEvidence{}, err
	}
	player, err := readPlayerPresentationCapabilities(ctx, tx, screenID)
	if err != nil {
		return CapabilityEvidence{}, err
	}
	report := capabilityEvidence(screenID, required.Widgets, required.V13Blocker != "", player)
	if required.ExpiringSource != "" && player.Native[dataExpiryCapability] < 1 {
		report.Status, report.Reason = "blocked", "data_expiry_unsupported"
	}
	return report, nil
}

func capabilityEvidence(screenID uuid.UUID, requirements []presentationWidgetRequirement, requiresV13 bool, player playerPresentationCapabilities) CapabilityEvidence {
	report := CapabilityEvidence{ScreenID: screenID, Status: "supported", Reason: "reported_requirements_supported", Reported: player.Reported, SchemaVersions: slices.Clone(player.SchemaVersions), NativeCapabilities: maps.Clone(player.Native), WebRuntimeVersion: player.WebRuntime, RequiresManifestV13: requiresV13, Widgets: []WidgetCapabilityEvidence{}}
	if report.SchemaVersions == nil {
		report.SchemaVersions = []int32{}
	}
	slices.Sort(report.SchemaVersions)
	if report.NativeCapabilities == nil {
		report.NativeCapabilities = map[string]int{}
	}
	if !player.Reported {
		report.Status = "unknown"
		report.Reason = "player_capabilities_not_reported"
	}
	if len(requirements) == 0 && !requiresV13 {
		report.Status = "not_applicable"
		report.Reason = "no_widget_presentation_requirements"
	}
	if requiresV13 && !player.Reported {
		report.Status = "blocked"
		report.Reason = "manifest_v13_capabilities_not_reported"
	}
	for _, requirement := range requirements {
		widget := widgetCapabilityEvidence(requirement, player)
		if requirement.LayoutPlaylist && player.Native[layoutPlaylistWidgetsCapability] < 1 {
			widget.Status = "blocked"
			widget.Reason = "layout_playlist_widgets_unsupported"
			report.Status = "blocked"
			report.Reason = "layout_playlist_widgets_unsupported"
		}
		report.Widgets = append(report.Widgets, widget)
		if widget.Status == "blocked" && report.Status != "blocked" {
			report.Status = "blocked"
			report.Reason = "widget_requirements_unsupported"
		}
	}
	return report
}

func widgetCapabilityEvidence(requirement presentationWidgetRequirement, player playerPresentationCapabilities) WidgetCapabilityEvidence {
	target, renderer := widgetCompatibilityTarget(requirement, player)
	// The component evidence describes the component contract that would be
	// sent: an external Widget's frame when this Player runs it.
	component := requirement.Component
	if renderer == "component" && target == requirement.Frame && target != nil {
		component = target
	}
	evidence := WidgetCapabilityEvidence{AssetID: requirement.AssetID, Name: requirement.Name, Component: requirementEvidence(component, player), Compatibility: requirementEvidence(requirement.Presentation, player)}
	if !player.Reported {
		evidence.Status = "unknown"
		evidence.Reason = "player_capabilities_not_reported"
		// Existing assignment validation permits the legacy path only when a
		// compatibility presentation exists and no v13 dependency blocks it.
		if requirement.Presentation == nil && componentRequirement(requirement) != nil {
			evidence.Status = "blocked"
			evidence.Reason = "component_capabilities_not_reported"
		}
		return evidence
	}
	if target == nil {
		evidence.Status = "supported"
		evidence.Reason = "no_presentation_requirements"
		return evidence
	}
	supported, _ := presentationSupported(target, player)
	if !supported {
		evidence.Status = "blocked"
		evidence.Reason = "presentation_requirements_unsupported"
		return evidence
	}
	evidence.Status = "supported"
	evidence.Reason = "reported_requirements_supported"
	evidence.SelectedRenderer = renderer
	return evidence
}

func requirementEvidence(presentation *WidgetPresentation, player playerPresentationCapabilities) *PresentationRequirementEvidence {
	if presentation == nil {
		return nil
	}
	var supported *bool
	if player.Reported {
		value, _ := presentationSupported(presentation, player)
		supported = &value
	}
	capabilities := maps.Clone(presentation.RequiredCapabilities)
	if capabilities == nil {
		capabilities = map[string]int{}
	}
	return &PresentationRequirementEvidence{SchemaVersion: presentation.SchemaVersion, Capabilities: capabilities, Supported: supported}
}
