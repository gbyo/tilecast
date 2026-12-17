package playlists

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrScopeChanged answers a default-content change whose confirmed scope no
// longer matches the screens the change would reach, for example because
// the screen joined a Display Group or the group gained a member.
var ErrScopeChanged = errors.New("the screens this change reaches have changed")

// AssignmentScope names the screens that a change to one screen's default
// content reaches. A screen in a Display Group changes the group's default,
// which every member plays, also when the group has no default yet.
type AssignmentScope struct {
	// Kind is "screen" or "group".
	Kind        string     `json:"kind"`
	GroupID     *uuid.UUID `json:"groupId,omitempty"`
	GroupName   string     `json:"groupName,omitempty"`
	MemberCount int        `json:"memberCount"`
	// Fingerprint identifies the scope. A client that confirmed a scope
	// sends it back; the Server refuses the change when it differs.
	Fingerprint string `json:"fingerprint"`
}

type scopeQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// assignmentScope reads the scope of a default-content change to a screen.
func assignmentScope(ctx context.Context, db scopeQuerier, screenID uuid.UUID) (AssignmentScope, []uuid.UUID, error) {
	var groupID *uuid.UUID
	var groupName *string
	if err := db.QueryRow(ctx, `SELECT m.screen_group_id,g.name FROM screens sc
		LEFT JOIN screen_group_memberships m ON m.screen_id=sc.id
		LEFT JOIN screen_groups g ON g.id=m.screen_group_id
		WHERE sc.id=$1`, screenID).Scan(&groupID, &groupName); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AssignmentScope{}, nil, ErrNotFound
		}
		return AssignmentScope{}, nil, err
	}
	if groupID == nil {
		targets := []uuid.UUID{screenID}
		return AssignmentScope{Kind: "screen", MemberCount: 1, Fingerprint: scopeFingerprint(nil, targets)}, targets, nil
	}
	rows, err := db.Query(ctx, `SELECT screen_id FROM screen_group_memberships WHERE screen_group_id=$1 ORDER BY screen_id`, *groupID)
	if err != nil {
		return AssignmentScope{}, nil, err
	}
	defer rows.Close()
	targets := []uuid.UUID{}
	for rows.Next() {
		var target uuid.UUID
		if err := rows.Scan(&target); err != nil {
			return AssignmentScope{}, nil, err
		}
		targets = append(targets, target)
	}
	if err := rows.Err(); err != nil {
		return AssignmentScope{}, nil, err
	}
	scope := AssignmentScope{Kind: "group", GroupID: groupID, MemberCount: len(targets), Fingerprint: scopeFingerprint(groupID, targets)}
	if groupName != nil {
		scope.GroupName = *groupName
	}
	return scope, targets, nil
}

// scopeFingerprint hashes the group and its sorted members. It names no
// screen by itself and carries no secret.
func scopeFingerprint(groupID *uuid.UUID, targets []uuid.UUID) string {
	ids := make([]string, len(targets))
	for i, target := range targets {
		ids[i] = target.String()
	}
	sort.Strings(ids)
	group := "screen"
	if groupID != nil {
		group = "group:" + groupID.String()
	}
	sum := sha256.Sum256([]byte(group + "|" + strings.Join(ids, ",")))
	return hex.EncodeToString(sum[:16])
}

// checkScope compares a confirmed fingerprint with the current scope. An
// empty fingerprint means the caller did not confirm a scope, which older
// clients do; their behavior is unchanged.
func checkScope(expected string, scope AssignmentScope) error {
	if expected != "" && expected != scope.Fingerprint {
		return ErrScopeChanged
	}
	return nil
}

// Scope returns the scope of a default-content change to a screen.
func (s *Service) Scope(ctx context.Context, screenID uuid.UUID) (AssignmentScope, error) {
	scope, _, err := assignmentScope(ctx, s.db, screenID)
	return scope, err
}
