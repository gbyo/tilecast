package httpapi

import (
	"context"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

type recommendedRelease struct {
	id uuid.UUID
	deploymentRelease
}

type updateRecommendation struct {
	ScreenID     uuid.UUID  `json:"screenId"`
	ReleaseID    *uuid.UUID `json:"releaseId,omitempty"`
	DeploymentID *uuid.UUID `json:"deploymentId,omitempty"`
	Status       string     `json:"status"`
	Reason       *string    `json:"reason,omitempty"`
}

// Recommendations are advisory, derived from signed Stable manifests. Keep
// compatibility decisions with the deployment preflight, not in Studio.
// Releases arrive in descending version order, with cached builds preferred
// for the same version. An older compatible bridge can precede a newer build.
func recommendUpdate(target resolvedUpdateTarget, releases []recommendedRelease) updateRecommendation {
	result := updateRecommendation{ScreenID: target.ID, Status: "unavailable"}
	if target.Current == nil || *target.Current <= 0 {
		result.Status = "unknown"
		return result
	}
	for _, candidate := range releases {
		if !updates.ScreenMatchesRelease(candidate.family, candidate.architecture, target.Family, target.Architecture) {
			continue
		}
		evaluateUpdateTarget(candidate.deploymentRelease, &target)
		switch target.Outcome {
		case "eligible", "offline":
			result.Status, result.ReleaseID, result.Reason = "available", &candidate.id, nil
			return result
		case "incompatible":
			if result.Reason == nil {
				result.Reason = target.Reason
			}
		case "already_current":
			if result.Reason == nil {
				result.Status = "current"
			}
			return result
		}
	}
	return result
}

func (s *server) listUpdateRecommendations(w http.ResponseWriter, r *http.Request) {
	access, ok := s.callerAccess(w, r)
	if !ok {
		return
	}
	items, err := s.updateRecommendationsFor(r.Context(), access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"items": items}})
}

// updateRecommendationsFor recommends a Player update for each active screen
// within the caller's screen access.
func (s *server) updateRecommendationsFor(ctx context.Context, access authz.ScreenAccess) ([]updateRecommendation, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `SELECT id,player_family,architecture,version_code,minimum_sdk,COALESCE(manifest->>'minimumUpdaterVersion','') FROM player_releases
		WHERE channel='stable' AND ((verification_status='verified' AND cache_status='cached') OR (source='github' AND verification_status='verified_manifest' AND cache_status IN ('missing','downloading')))
		ORDER BY version_code DESC,(cache_status='cached') DESC,id`)
	if err != nil {
		return nil, err
	}
	releases := []recommendedRelease{}
	for rows.Next() {
		var v recommendedRelease
		if err := rows.Scan(&v.id, &v.family, &v.architecture, &v.versionCode, &v.minimumSDK, &v.minimumUpdaterVersion); err != nil {
			rows.Close()
			return nil, err
		}
		v.minimumBridgeCode = s.updates.RequiredNativeBridge(v.family, v.versionCode)
		releases = append(releases, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// The same screen scope predicate used by the inventory and rollout lists.
	// A download-only target that is ready has staged its artifact, not
	// installed it. Do not mask the next install recommendation. Other ready
	// targets are still awaiting installation and keep their rollout link.
	filter, args := "", []any{}
	if !access.All {
		filter = ` AND ` + access.ScreenSQL("s", "$1")
		args = append(args, access.UserID)
	}
	rows, err = tx.Query(ctx, `SELECT s.id,ps.player_version_code,ps.android_sdk,COALESCE(ps.player_architecture,''),`+screenFamilySQL+`,s.enabled,
		COALESCE(s.last_heartbeat_at>now()-interval '15 minutes',false),
		EXISTS(SELECT 1 FROM screen_update_states st JOIN update_deployments d ON d.id=st.deployment_id JOIN player_releases pr ON pr.id=d.release_id WHERE st.screen_id=s.id AND st.expected_version_code=ps.player_version_code AND pr.player_family='edge' AND d.status IN ('active','paused') AND st.state IN ('installing','reconnecting')),
		(SELECT d.id FROM screen_update_states st JOIN update_deployments d ON d.id=st.deployment_id WHERE st.screen_id=s.id AND d.status IN ('pending','active','paused') AND st.state NOT IN ('succeeded','cancelled','already_current') AND NOT (d.mode='download_only' AND st.state='ready') ORDER BY d.created_at DESC,d.id LIMIT 1)
		FROM screens s LEFT JOIN screen_player_status ps ON ps.screen_id=s.id
		WHERE s.deleted_at IS NULL AND s.archived_at IS NULL AND s.organization_id=(SELECT id FROM organization_settings WHERE singleton)
		AND EXISTS(SELECT 1 FROM device_credentials c WHERE c.screen_id=s.id AND c.revoked_at IS NULL)`+filter+` ORDER BY s.name,s.id LIMIT 500`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []updateRecommendation{}
	for rows.Next() {
		var target resolvedUpdateTarget
		var enabled bool
		var deployment *uuid.UUID
		if err := rows.Scan(&target.ID, &target.Current, &target.sdk, &target.Architecture, &target.Family, &enabled, &target.RecentlyContacted, &target.updaterUnconfirmed, &deployment); err != nil {
			return nil, err
		}
		if deployment != nil {
			items = append(items, updateRecommendation{ScreenID: target.ID, Status: "updating", DeploymentID: deployment})
			continue
		}
		if !enabled {
			items = append(items, updateRecommendation{ScreenID: target.ID, Status: "unavailable"})
			continue
		}
		items = append(items, recommendUpdate(target, releases))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
