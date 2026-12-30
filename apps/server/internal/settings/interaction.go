package settings

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
)

// VisitorInputKey allows visitors to use the actions of a presentation. The
// Server enforces it when it builds the manifest of a screen, so each Player
// obeys it without a rule of its own.
const VisitorInputKey = "player.interaction.enabled"

// screenOnlyKeys are policy keys that a Display Group cannot set. The screens
// of a Display Group play in sync, so they never take visitor input.
var screenOnlyKeys = []string{"edge.airplay.beta_enabled", VisitorInputKey}

func refuseScreenOnlyKeys(values map[string]any) error {
	for _, key := range screenOnlyKeys {
		if _, ok := values[key]; ok {
			return invalid.Errorf("setting_not_allowed_at_scope: %s", key)
		}
	}
	return nil
}

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// VisitorInputAllowed resolves the switch for one screen: the screen, then the
// organization, then the default.
func VisitorInputAllowed(ctx context.Context, q queryer, screen uuid.UUID) (bool, error) {
	var allowed bool
	err := q.QueryRow(ctx, `
		SELECT COALESCE(
			(SELECT p.policy->$2 FROM screen_player_policies p WHERE p.screen_id=s.id),
			(SELECT o.settings->$2 FROM organization_runtime_settings o WHERE o.organization_id=s.organization_id),
			'true'::jsonb)='true'::jsonb
		FROM screens s WHERE s.id=$1`, screen, VisitorInputKey).Scan(&allowed)
	return allowed, err
}

// writeScreenPolicy runs a policy write and refreshes the manifest when the
// write turned visitor input on or off. Another write keeps the manifest,
// because a new one can restart playback.
func writeScreenPolicy(ctx context.Context, tx pgx.Tx, screen uuid.UUID, reason string, write func() error) ([]manifestNote, error) {
	before, err := VisitorInputAllowed(ctx, tx, screen)
	if err != nil {
		return nil, err
	}
	if err = write(); err != nil {
		return nil, err
	}
	after, err := VisitorInputAllowed(ctx, tx, screen)
	if err != nil || before == after {
		return nil, err
	}
	return scanManifestNotes(tx.Query(ctx, `
		INSERT INTO screen_manifest_state(screen_id,manifest_version,changed_at,change_reason)
		VALUES($1,1,now(),$2)
		ON CONFLICT(screen_id) DO UPDATE SET
			previous_manifest_version=screen_manifest_state.manifest_version,
			manifest_version=screen_manifest_state.manifest_version+1,
			changed_at=now(),change_reason=$2
		RETURNING screen_id,manifest_version`, screen, reason))
}
