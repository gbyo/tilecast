package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

type updateSelection struct {
	ReleaseID     uuid.UUID   `json:"releaseId"`
	ScreenIDs     []uuid.UUID `json:"screenIds"`
	GroupIDs      []uuid.UUID `json:"groupIds"`
	AllowUncached bool        `json:"allowUncached,omitempty"`
}

type deploymentRelease struct {
	family, architecture, hash string
	minimumUpdaterVersion      string
	versionCode, size          int64
	minimumBridgeCode          int64
	minimumSDK                 *int
}

type resolvedUpdateTarget struct {
	ID                 uuid.UUID `json:"screenId"`
	Name               string    `json:"screenName"`
	Current            *int64    `json:"currentVersionCode"`
	Family             string    `json:"playerFamily"`
	Architecture       string    `json:"playerArchitecture"`
	Outcome            string    `json:"outcome"`
	Reason             *string   `json:"reason"`
	RecentlyContacted  bool      `json:"recentlyContacted"`
	sdk                *int
	updaterUnconfirmed bool
	permission         string
	state              string
}

type updatePreview struct {
	TargetCount         int                    `json:"targetCount"`
	EligibleCount       int                    `json:"eligibleCount"`
	AlreadyCurrentCount int                    `json:"alreadyCurrentCount"`
	OfflineCount        int                    `json:"offlineCount"`
	BlockedCount        int                    `json:"blockedCount"`
	Screens             []resolvedUpdateTarget `json:"screens"`
}

// Both callers read release verification and targets in one transaction.
// Preview uses a read-only snapshot; creation obtains a fresh snapshot and
// retains the existing family filtering, canary, and command behavior.
func resolveUpdateSelection(ctx context.Context, tx pgx.Tx, input updateSelection, lockRelease bool, service *updates.Service) (deploymentRelease, []resolvedUpdateTarget, error) {
	var release deploymentRelease
	query := `SELECT player_family,architecture,version_code,minimum_sdk,apk_size,apk_sha256,COALESCE(manifest->>'minimumUpdaterVersion','') FROM player_releases WHERE id=$1 AND ((verification_status='verified' AND cache_status='cached')`
	// An advisory plan may use a signed manifest before the artifact is cached.
	// Creation always requires the fully verified artifact, even if a caller
	// somehow supplies AllowUncached to this internal resolver.
	if input.AllowUncached && !lockRelease {
		query += ` OR (source='github' AND verification_status='verified_manifest' AND cache_status IN ('missing','downloading'))`
	}
	query += `)`
	if lockRelease {
		// Preserve creation's protection against concurrent artifact removal.
		query += ` FOR SHARE`
	}
	err := tx.QueryRow(ctx, query, input.ReleaseID).Scan(&release.family, &release.architecture, &release.versionCode, &release.minimumSDK, &release.size, &release.hash, &release.minimumUpdaterVersion)
	if err != nil {
		return release, nil, err
	}
	if release.family == updates.FamilyEdge || release.family == updates.FamilyWindows {
		release.minimumBridgeCode = service.RequiredNativeBridge(release.versionCode)
	}
	rows, err := tx.Query(ctx, `SELECT DISTINCT s.id,s.name,ps.player_version_code,ps.android_sdk,COALESCE(ps.install_permission_status,'unknown'),COALESCE(s.last_heartbeat_at>now()-interval '15 minutes',false),COALESCE(ps.player_architecture,''),`+screenFamilySQL+`,
		CASE WHEN $3 THEN EXISTS (
			SELECT 1 FROM screen_update_states st
			JOIN update_deployments d ON d.id=st.deployment_id
			JOIN player_releases r ON r.id=d.release_id
			WHERE st.screen_id=s.id AND st.expected_version_code=ps.player_version_code
				AND r.player_family='edge' AND d.status IN ('active','paused') AND st.state IN ('installing','reconnecting')
		) ELSE false END
		FROM screens s LEFT JOIN screen_player_status ps ON ps.screen_id=s.id WHERE s.deleted_at IS NULL AND s.organization_id=(SELECT id FROM organization_settings WHERE singleton) AND (s.id=ANY($1) OR EXISTS(SELECT 1 FROM screen_group_memberships m JOIN screen_groups g ON g.id=m.screen_group_id WHERE m.screen_id=s.id AND g.deleted_at IS NULL AND m.screen_group_id=ANY($2))) ORDER BY s.id`, input.ScreenIDs, input.GroupIDs, release.minimumUpdaterVersion != "" || (release.family == updates.FamilyEdge && release.minimumBridgeCode > 0))
	if err != nil {
		return release, nil, err
	}
	defer rows.Close()
	targets := []resolvedUpdateTarget{}
	for rows.Next() {
		var target resolvedUpdateTarget
		if err := rows.Scan(&target.ID, &target.Name, &target.Current, &target.sdk, &target.permission, &target.RecentlyContacted, &target.Architecture, &target.Family, &target.updaterUnconfirmed); err != nil {
			return release, nil, err
		}
		evaluateUpdateTarget(release, &target)
		targets = append(targets, target)
	}
	return release, targets, rows.Err()
}

func evaluateUpdateTarget(release deploymentRelease, target *resolvedUpdateTarget) {
	target.state, target.Outcome, target.Reason = "pending", "eligible", nil
	if !target.RecentlyContacted {
		target.state, target.Outcome = "offline", "offline"
	}
	reason := ""
	if target.Family != release.family {
		reason = fmt.Sprintf("This release requires %s; this screen runs %s.", familyLabel(release.family), familyLabel(target.Family))
	} else if !updates.ScreenMatchesRelease(release.family, release.architecture, target.Family, target.Architecture) {
		reported := target.Architecture
		if reported == "" {
			reported = "an unknown architecture"
		}
		reason = fmt.Sprintf("This release requires %s architecture, but this screen reports %s.", release.architecture, reported)
	} else if release.minimumSDK != nil && target.sdk != nil && *target.sdk < *release.minimumSDK {
		reason = fmt.Sprintf("This release requires Android SDK %d, but this screen reports SDK %d.", *release.minimumSDK, *target.sdk)
	} else if release.minimumUpdaterVersion != "" {
		minimum, valid := updates.EdgeVersionCode(release.minimumUpdaterVersion)
		if !valid || target.Current == nil || *target.Current < minimum {
			reason = fmt.Sprintf("Install and confirm Tilecast Edge %s or later on this screen first.", release.minimumUpdaterVersion)
		} else if target.updaterUnconfirmed {
			reason = "Wait for this screen to confirm its current Tilecast Edge update."
		}
	}
	if reason == "" && release.minimumBridgeCode > 0 {
		if target.Current == nil || *target.Current < release.minimumBridgeCode {
			reason = "Install the Player release-signing bridge before updating this screen to an ML-DSA-65 release."
		} else if target.updaterUnconfirmed {
			reason = "Wait for this screen to confirm its current Tilecast Edge update."
		}
	}
	if reason != "" {
		target.state, target.Outcome, target.Reason = "incompatible", "incompatible", &reason
	}
	// Preserve the existing no-downgrade precedence within a family.
	if target.Family == release.family && target.Current != nil && *target.Current >= release.versionCode {
		target.state, target.Outcome, target.Reason = "already_current", "already_current", nil
	}
}

func (s *server) previewUpdateDeployment(w http.ResponseWriter, r *http.Request) {
	var input updateSelection
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, 400, "invalid_request", err.Error())
		return
	}
	if input.ReleaseID == uuid.Nil || len(input.ScreenIDs)+len(input.GroupIDs) == 0 {
		writeError(w, 422, "update_deployment_invalid", "A release and at least one target are required.")
		return
	}
	if !s.authorizeUpdateTargets(w, r, input.ScreenIDs, input.GroupIDs) {
		return
	}
	tx, err := s.db.BeginTx(r.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	defer tx.Rollback(r.Context())
	_, targets, err := resolveUpdateSelection(r.Context(), tx, input, false, s.updates)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 422, "player_release_not_verified", "Only fully verified cached releases can be deployed.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	ids := make([]uuid.UUID, 0, len(targets))
	for _, target := range targets {
		ids = append(ids, target.ID)
	}
	if !s.authorizeUpdateTargets(w, r, ids, nil) {
		return
	}
	preview := updatePreview{TargetCount: len(targets), Screens: targets}
	for _, target := range targets {
		switch target.Outcome {
		case "incompatible":
			preview.BlockedCount++
		case "already_current":
			preview.AlreadyCurrentCount++
		case "offline":
			preview.OfflineCount++
			preview.EligibleCount++
		default:
			preview.EligibleCount++
		}
	}
	writeJSON(w, 200, map[string]any{"data": preview})
}

// authorizeUpdateTargets decides the screens and groups of an update
// deployment, all or nothing. It runs on the selection and again on the
// screens the selection resolved to.
func (s *server) authorizeUpdateTargets(w http.ResponseWriter, r *http.Request, screens, groups []uuid.UUID) bool {
	return s.decide(w, r, notFoundFor(objectScreen), func(z *authz.Authorizer, actor authz.Actor) error {
		return z.Selection(r.Context(), actor, auth.CapScreenManage, authz.Selection{ScreenIDs: screens, GroupIDs: groups})
	})
}
