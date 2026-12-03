package settings

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ImportPolicy is a policy in a portable settings document. The source
// revision is not a precondition on the receiving installation.
type ImportPolicy struct {
	ID       uuid.UUID
	Priority int
	Values   map[string]any
}

// ValidateImport checks the same policy targets and values in preview and
// apply. Apply repeats these checks inside its write transaction.
func (s *Service) ValidateImport(ctx context.Context, values map[string]any, groups, screens []ImportPolicy) error {
	if err := s.ValidateOrganizationReplacement(ctx, values); err != nil {
		return err
	}
	for _, targets := range []struct {
		policies []ImportPolicy
		group    bool
	}{{groups, true}, {screens, false}} {
		seen := make(map[uuid.UUID]bool)
		for _, policy := range targets.policies {
			if seen[policy.ID] {
				return fmt.Errorf("invalid_setting_value: duplicate policy target %s", policy.ID)
			}
			seen[policy.ID] = true
			if targets.group {
				if policy.Priority < -1000 || policy.Priority > 1000 {
					return errors.New("invalid_setting_value: policy priority")
				}
				if _, ok := policy.Values["edge.airplay.beta_enabled"]; ok {
					return errors.New("setting_not_allowed_at_scope: edge.airplay.beta_enabled")
				}
			}
			if _, err := Validate(policy.Values, ScopePolicy); err != nil {
				return err
			}
			var id uuid.UUID
			query := `SELECT id FROM screens WHERE id=$1 AND archived_at IS NULL FOR SHARE`
			if targets.group {
				query = `SELECT id FROM screen_groups WHERE id=$1 AND deleted_at IS NULL FOR SHARE`
			}
			if err := s.db.QueryRow(ctx, query, policy.ID).Scan(&id); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return fmt.Errorf("invalid_setting_value: policy target %s not found", policy.ID)
				}
				return err
			}
		}
	}
	return nil
}

// Import commits the organization replacement, scheduling defaults, policies,
// audit records and revision changes together. Publish only committed notices.
func (s *Service) Import(ctx context.Context, user uuid.UUID, revision int64, values map[string]any, groups, screens []ImportPolicy) (Document, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Document{}, err
	}
	defer tx.Rollback(ctx)
	notices := &importNotices{configs: make(map[uuid.UUID]int64), manifests: make(map[uuid.UUID]int64)}
	writer := &Service{db: tx, notifier: notices, limits: s.limits}
	if err := writer.ValidateImport(ctx, values, groups, screens); err != nil {
		return Document{}, err
	}
	updated, err := writer.UpdateOrganization(ctx, user, revision, values)
	if err != nil {
		return Document{}, err
	}
	for _, policy := range groups {
		current, err := writer.GroupPolicy(ctx, policy.ID)
		if err != nil {
			return Document{}, err
		}
		if _, err := writer.PutGroupPolicy(ctx, user, policy.ID, current.Revision, policy.Priority, policy.Values); err != nil {
			return Document{}, err
		}
	}
	for _, policy := range screens {
		current, err := writer.ScreenPolicy(ctx, policy.ID)
		if err != nil {
			return Document{}, err
		}
		if _, err := writer.PutScreenPolicy(ctx, user, policy.ID, current.Revision, policy.Values); err != nil {
			return Document{}, err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id)VALUES($1,$2,'settings.imported','organization','singleton')`, uuid.New(), user); err != nil {
		return Document{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Document{}, err
	}
	for id, revision := range notices.configs {
		s.notify([]note{{id: id, revision: revision}})
	}
	for id, version := range notices.manifests {
		s.notifyManifests([]manifestNote{{id: id, version: version}})
	}
	return updated, nil
}

type importNotices struct {
	configs, manifests map[uuid.UUID]int64
}

func (n *importNotices) ConfigChanged(id uuid.UUID, revision int64)  { n.configs[id] = revision }
func (n *importNotices) ManifestChanged(id uuid.UUID, version int64) { n.manifests[id] = version }
