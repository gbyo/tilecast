package oauth

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// WatchDelegationRedirectURI is the redirect URI recorded with a Watch
// delegation code. The code never travels through a browser: the iPhone
// app receives it in an API response and gives it to the Watch, which
// redeems it at the token endpoint with this value.
const WatchDelegationRedirectURI = "urn:tilecast:watch-delegation"

// watchDelegationLifetime bounds how long the iPhone and the Watch have to
// complete one delegation over WatchConnectivity.
const watchDelegationLifetime = 5 * time.Minute

// delegatedScopes is the ceiling of a delegated grant. The Watch reads the
// fleet and takes operational actions; it never administers accounts.
var delegatedScopes = []string{"read", "write"}

// A PKCE S256 challenge is the unpadded base64url SHA-256 digest: 43
// characters.
var s256Challenge = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

var (
	// ErrDelegationParent means the presenting grant cannot delegate: it
	// is not a live Tilecast for iOS grant of this user.
	ErrDelegationParent = errors.New("only a live Tilecast for iOS grant can delegate")
	// ErrDelegationScope means the parent grant has no scope to delegate.
	ErrDelegationScope = errors.New("the grant has no scope that can be delegated")
)

// Delegation is one pending Watch delegation.
type Delegation struct {
	Code      string
	GrantID   uuid.UUID
	ExpiresAt time.Time
}

// Delegate creates a Tilecast for Apple Watch grant as a child of a live
// Tilecast for iOS grant, and a single-use code that the Watch redeems with
// its own PKCE verifier. The Watch keeps its own rotating refresh token, so
// the two devices never present the same one.
//
// The child grant carries at most read and write scope. Revoking the parent
// revokes the child (see migration 00168). A new delegation revokes every
// earlier Watch grant of the same parent, so a re-paired Watch does not
// leave a live credential on the device it replaced.
func (s *Service) Delegate(ctx context.Context, userID, parentGrantID uuid.UUID, challenge string) (Delegation, error) {
	if !s256Challenge.MatchString(challenge) {
		return Delegation{}, ErrBadChallenge
	}
	raw, err := randomSecret(32)
	if err != nil {
		return Delegation{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Delegation{}, fmt.Errorf("begin delegation: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var parentScopes []string
	err = tx.QueryRow(ctx, `SELECT scopes FROM api_grants
		WHERE id=$1 AND user_id=$2 AND kind='oauth' AND client_id=$3 AND revoked_at IS NULL FOR UPDATE`,
		parentGrantID, userID, ClientIOS).Scan(&parentScopes)
	if errors.Is(err, pgx.ErrNoRows) {
		return Delegation{}, ErrDelegationParent
	}
	if err != nil {
		return Delegation{}, fmt.Errorf("read parent grant: %w", err)
	}
	scopes := make([]string, 0, len(delegatedScopes))
	for _, scope := range delegatedScopes {
		if slices.Contains(parentScopes, scope) || slices.Contains(parentScopes, "admin") ||
			(scope == "read" && slices.Contains(parentScopes, "write")) {
			scopes = append(scopes, scope)
		}
	}
	if len(scopes) == 0 {
		return Delegation{}, ErrDelegationScope
	}
	if _, err := tx.Exec(ctx, `UPDATE api_grants SET revoked_at=now()
		WHERE parent_grant_id=$1 AND client_id=$2 AND revoked_at IS NULL`, parentGrantID, ClientWatch); err != nil {
		return Delegation{}, fmt.Errorf("revoke earlier delegations: %w", err)
	}
	grantID := uuid.New()
	if _, err := tx.Exec(ctx, `INSERT INTO api_grants(id,user_id,kind,client_id,scopes,parent_grant_id) VALUES($1,$2,'oauth',$3,$4,$5)`,
		grantID, userID, ClientWatch, scopes, parentGrantID); err != nil {
		return Delegation{}, fmt.Errorf("record delegated grant: %w", err)
	}
	expires := time.Now().UTC().Add(watchDelegationLifetime)
	if _, err := tx.Exec(ctx, `INSERT INTO oauth_authorization_codes(code_hash,grant_id,redirect_uri,code_challenge,expires_at)
		VALUES($1,$2,$3,$4,$5)`, hashSecret(raw), grantID, WatchDelegationRedirectURI, challenge, expires); err != nil {
		return Delegation{}, fmt.Errorf("record delegation code: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return Delegation{}, fmt.Errorf("commit delegation: %w", err)
	}
	return Delegation{Code: raw, GrantID: grantID, ExpiresAt: expires}, nil
}
