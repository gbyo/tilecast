package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/ids"
	"github.com/tilecast/tilecast/apps/server/internal/regional"
)

var (
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrSetupComplete      = errors.New("initial setup has already been completed")
	ErrUnauthenticated    = errors.New("authentication required")
	ErrInactive           = errors.New("user account is inactive")
	usernamePattern       = regexp.MustCompile(`^[a-zA-Z0-9._@+-]{3,254}$`)
)

type User struct {
	ID          uuid.UUID  `json:"id"`
	Name        string     `json:"name"`
	Username    string     `json:"username"`
	Role        string     `json:"role"`
	Active      bool       `json:"active"`
	CreatedAt   time.Time  `json:"createdAt"`
	LastLoginAt *time.Time `json:"lastLoginAt,omitempty"`
}

type Session struct {
	User      User
	Token     string
	CSRFToken string
	ExpiresAt time.Time
	// AuthMethod records the factor that completed the sign-in.
	AuthMethod string
	// EnrollmentPending marks a session that satisfied its password but owes
	// the organization a second factor. Such a session may reach only the
	// enrollment endpoints.
	EnrollmentPending bool
}

type SetupInput struct {
	OrganizationName string
	OwnerName        string
	Username         string
	Password         string
	// SetupCode is required when the installation configures one.
	SetupCode string
	// Timezone, when set, is a validated IANA timezone that becomes the
	// organization default for schedules and settings.
	Timezone string
}

type LoginInput struct {
	Username string
	Password string
}

type Service struct {
	db                 *pgxpool.Pool
	sessionTTL         time.Duration
	dummyPassword      string
	webauthn           *webauthn.WebAuthn
	passkeyUnavailable string
	// setupCode, when set, gates first-run setup. See setupcode.go.
	setupCode *SetupCode
}

func NewService(db *pgxpool.Pool, sessionTTL time.Duration) *Service {
	dummy, _ := HashPassword("tilecast invalid credential sentinel")
	return &Service{db: db, sessionTTL: sessionTTL, dummyPassword: dummy}
}

func (s *Service) SetupRequired(ctx context.Context) (bool, error) {
	var count int
	if err := s.db.QueryRow(ctx, "SELECT count(*) FROM users").Scan(&count); err != nil {
		return false, fmt.Errorf("count users: %w", err)
	}
	return count == 0, nil
}

func (s *Service) Setup(ctx context.Context, input SetupInput) (Session, error) {
	// A stale setup form must report that setup is closed, even if it
	// submits an invalid or expired code. The locked check below still
	// serializes concurrent submissions that both see setup open here.
	required, err := s.SetupRequired(ctx)
	if err != nil {
		return Session{}, err
	}
	if !required {
		return Session{}, ErrSetupComplete
	}
	// Check the code before spending time on the password hash.
	if s.setupCode != nil {
		// A finished installation answers "complete" before the code is
		// judged, so a stale form gets no code error and burns no attempts.
		required, err := s.SetupRequired(ctx)
		if err != nil {
			return Session{}, err
		}
		if !required {
			return Session{}, ErrSetupComplete
		}
		if err := s.setupCode.Check(input.SetupCode, time.Now()); err != nil {
			return Session{}, err
		}
	}
	if input.Timezone != "" {
		input.Timezone, err = regional.NormalizeTimezone(input.Timezone)
		if err != nil {
			return Session{}, err
		}
	}
	input.OrganizationName = strings.TrimSpace(input.OrganizationName)
	input.OwnerName = strings.TrimSpace(input.OwnerName)
	input.Username = strings.ToLower(strings.TrimSpace(input.Username))
	if err := validateSetup(input); err != nil {
		return Session{}, err
	}
	passwordHash, err := HashPassword(input.Password)
	if err != nil {
		return Session{}, err
	}

	// Read committed, not serializable: the advisory lock serializes every
	// setup, and each statement after it must see the Owner that an
	// earlier setup committed. A serializable transaction takes its
	// snapshot at the lock statement, before it waits, so a concurrent
	// setup saw no users and failed on the organization key instead of
	// reporting that setup is complete.
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Session{}, fmt.Errorf("begin setup: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(7421037)"); err != nil {
		return Session{}, fmt.Errorf("lock setup: %w", err)
	}
	var count int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM users").Scan(&count); err != nil {
		return Session{}, fmt.Errorf("check setup state: %w", err)
	}
	if count != 0 {
		return Session{}, ErrSetupComplete
	}

	user := User{ID: ids.New(ctx), Name: input.OwnerName, Username: input.Username, Role: "owner", Active: true, CreatedAt: time.Now().UTC()}
	timezone := input.Timezone
	if timezone == "" {
		timezone = "UTC"
	}
	var organizationID uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO organization_settings (organization_name, default_timezone) VALUES ($1,$2) RETURNING id`, input.OrganizationName, timezone).Scan(&organizationID); err != nil {
		return Session{}, fmt.Errorf("create organization: %w", err)
	}
	if input.Timezone != "" {
		// Settings read organization.timezone; schedules read default_timezone.
		// Settings updates keep the two equal, so setup writes both.
		if _, err := tx.Exec(ctx, `INSERT INTO organization_runtime_settings (organization_id, settings) VALUES ($1, jsonb_build_object('organization.timezone', $2::text))`, organizationID, input.Timezone); err != nil {
			return Session{}, fmt.Errorf("store organization timezone: %w", err)
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO users (id, name, username, password_hash, role, active, created_at, last_login_at) VALUES ($1,$2,$3,$4,$5,TRUE,$6,$6)`, user.ID, user.Name, user.Username, passwordHash, user.Role, user.CreatedAt); err != nil {
		return Session{}, fmt.Errorf("create owner: %w", err)
	}
	// The Owner is never restricted, but an explicit policy keeps the
	// account's access well defined if it is ever moved to another role.
	if _, err := tx.Exec(ctx, `INSERT INTO user_content_access(user_id,library_mode,tag_mode) VALUES($1,'all','all')`, user.ID); err != nil {
		return Session{}, fmt.Errorf("create owner content access: %w", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO user_screen_access(user_id,mode) VALUES($1,'all')`, user.ID); err != nil {
		return Session{}, fmt.Errorf("create owner screen access: %w", err)
	}
	user.LastLoginAt = &user.CreatedAt

	session, err := s.createSession(ctx, tx, user, "password", false)
	if err != nil {
		return Session{}, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs (id, user_id, action, resource_type, resource_id) VALUES ($1,$2,'organization.setup','organization','singleton')`, uuid.New(), user.ID); err != nil {
		return Session{}, fmt.Errorf("record setup audit log: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return Session{}, fmt.Errorf("commit setup: %w", err)
	}
	return session, nil
}

// LoginResult is either a completed sign-in or a pending second factor.
// Exactly one field is set.
type LoginResult struct {
	Session   *Session
	Challenge *Challenge
}

// Login verifies a password. When the account has a confirmed second factor
// the result is a challenge rather than a session: no cookie is issued until
// the second factor is presented.
func (s *Service) Login(ctx context.Context, input LoginInput, policy MFAPolicy) (LoginResult, error) {
	username := strings.ToLower(strings.TrimSpace(input.Username))
	var userID uuid.UUID
	var passwordHash string
	err := s.db.QueryRow(ctx, `SELECT id,password_hash FROM users WHERE lower(username)=$1`, username).Scan(&userID, &passwordHash)
	if errors.Is(err, pgx.ErrNoRows) {
		VerifyPassword(s.dummyPassword, input.Password)
		return LoginResult{}, ErrInvalidCredentials
	}
	if err != nil {
		return LoginResult{}, fmt.Errorf("find user: %w", err)
	}
	if !VerifyPassword(passwordHash, input.Password) {
		return LoginResult{}, ErrInvalidCredentials
	}
	return s.finishPasswordLogin(ctx, userID, username, passwordHash, policy)
}

// finishPasswordLogin serializes session or challenge issuance with password
// changes and host recovery. Do the expensive password verification before
// taking the lock, then check that the verified hash is still current.
func (s *Service) finishPasswordLogin(ctx context.Context, userID uuid.UUID, username, verifiedHash string, policy MFAPolicy) (LoginResult, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return LoginResult{}, fmt.Errorf("begin password sign-in: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	user, err := lockVerifiedPasswordAccount(ctx, tx, userID, verifiedHash)
	if err != nil {
		return LoginResult{}, err
	}
	if strings.ToLower(user.Username) != username {
		return LoginResult{}, ErrInvalidCredentials
	}

	factors, err := readFactors(ctx, tx, user.ID)
	if err != nil {
		return LoginResult{}, err
	}
	if factors.Enrolled {
		methods := []string{}
		if factors.TOTPEnrolled {
			methods = append(methods, "totp")
		}
		if len(factors.Passkeys) > 0 && s.webauthn != nil {
			methods = append(methods, "passkey")
		}
		if factors.RecoveryCodesRemaining > 0 {
			methods = append(methods, "recovery_code")
		}
		// An account whose only factor is a passkey, on an installation where
		// passkeys cannot run, and with no recovery codes left, has nothing it
		// can present. Issuing a challenge there would hand the user a screen
		// with no way forward; say so instead, so they know to ask an
		// administrator for a reset.
		if len(methods) == 0 {
			return LoginResult{}, ErrNoUsableFactor
		}
		token, err := createChallenge(ctx, tx, &user.ID, "login", nil)
		if err != nil {
			return LoginResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return LoginResult{}, fmt.Errorf("commit password challenge: %w", err)
		}
		return LoginResult{Challenge: &Challenge{Token: token, Methods: methods, Expires: time.Now().UTC().Add(challengeTTL)}}, nil
	}

	session, err := s.recordLogin(ctx, tx, user, "password", policy.AppliesTo(user.Role))
	if err != nil {
		return LoginResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return LoginResult{}, fmt.Errorf("commit password sign-in: %w", err)
	}
	return LoginResult{Session: &session}, nil
}

// completeLogin records the sign-in and issues the session. A user the policy
// covers but who has no factor is admitted with the enrollment gate set, so
// they can enroll instead of being locked out by a policy change.
func (s *Service) completeLogin(ctx context.Context, user User, method string, policy MFAPolicy) (Session, error) {
	pending := false
	if policy.AppliesTo(user.Role) {
		factors, err := s.Factors(ctx, user.ID)
		if err != nil {
			return Session{}, err
		}
		pending = !factors.Enrolled
	}
	return s.recordLogin(ctx, s.db, user, method, pending)
}

// completePasswordChallengeLogin must also check the password behind the
// challenge: recovery may have committed while the factor was verified.
func (s *Service) completePasswordChallengeLogin(ctx context.Context, userID uuid.UUID, verifiedHash, method string, policy MFAPolicy, consume func(pgx.Tx) error) (Session, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Session{}, fmt.Errorf("begin second-factor sign-in: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	user, err := lockVerifiedPasswordAccount(ctx, tx, userID, verifiedHash)
	if errors.Is(err, ErrInvalidCredentials) || errors.Is(err, ErrInactive) {
		return Session{}, ErrInvalidChallenge
	}
	if err != nil {
		return Session{}, err
	}
	if consume != nil {
		if err := consume(tx); err != nil {
			return Session{}, err
		}
	}
	pending := false
	if policy.AppliesTo(user.Role) {
		factors, err := readFactors(ctx, tx, user.ID)
		if err != nil {
			return Session{}, err
		}
		pending = !factors.Enrolled
	}
	session, err := s.recordLogin(ctx, tx, user, method, pending)
	if err != nil {
		return Session{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Session{}, fmt.Errorf("commit second-factor sign-in: %w", err)
	}
	return session, nil
}

func lockVerifiedPasswordAccount(ctx context.Context, tx pgx.Tx, userID uuid.UUID, verifiedHash string) (User, error) {
	var user User
	var currentHash string
	err := tx.QueryRow(ctx, `SELECT id,name,username,password_hash,role,active,created_at,last_login_at FROM users WHERE id=$1 FOR NO KEY UPDATE`, userID).Scan(
		&user.ID, &user.Name, &user.Username, &currentHash, &user.Role, &user.Active, &user.CreatedAt, &user.LastLoginAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrInvalidCredentials
	}
	if err != nil {
		return User{}, fmt.Errorf("lock sign-in account: %w", err)
	}
	if currentHash != verifiedHash {
		return User{}, ErrInvalidCredentials
	}
	if !user.Active {
		return User{}, ErrInactive
	}
	return user, nil
}

func (s *Service) recordLogin(ctx context.Context, db querier, user User, method string, pending bool) (Session, error) {
	now := time.Now().UTC()
	if _, err := db.Exec(ctx, `UPDATE users SET last_login_at=$1 WHERE id=$2`, now, user.ID); err != nil {
		return Session{}, fmt.Errorf("update last login: %w", err)
	}
	user.LastLoginAt = &now
	return s.createSession(ctx, db, user, method, pending)
}
func (s *Service) VerifyCurrentPassword(ctx context.Context, userID uuid.UUID, password string) bool {
	var hash string
	if s.db.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1 AND active=TRUE`, userID).Scan(&hash) != nil {
		return false
	}
	return VerifyPassword(hash, password)
}

type querier interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func (s *Service) createSession(ctx context.Context, db querier, user User, method string, enrollmentPending bool) (Session, error) {
	return s.createGrantSession(ctx, db, user, nil, method, enrollmentPending)
}

func (s *Service) createGrantSession(ctx context.Context, db querier, user User, grantID *uuid.UUID, method string, enrollmentPending bool) (Session, error) {
	token, err := randomToken(32)
	if err != nil {
		return Session{}, err
	}
	csrf, err := randomToken(24)
	if err != nil {
		return Session{}, err
	}
	expires := time.Now().UTC().Add(s.sessionTTL)
	hash := sha256.Sum256([]byte(token))
	if _, err := db.Exec(ctx, `INSERT INTO sessions (id,user_id,token_hash,csrf_token,expires_at,auth_method,enrollment_pending,api_grant_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		uuid.New(), user.ID, hash[:], csrf, expires, method, enrollmentPending, grantID); err != nil {
		return Session{}, fmt.Errorf("create session: %w", err)
	}
	return Session{User: user, Token: token, CSRFToken: csrf, ExpiresAt: expires, AuthMethod: method, EnrollmentPending: enrollmentPending}, nil
}

// IssueSession starts an ordinary dashboard session for an active account
// after a separate trusted ceremony (Demo Mode or the one-time iOS OAuth
// exchange). The session is stored, expires, carries its own CSRF token,
// and is revoked by logout exactly like one produced by Login.
func (s *Service) IssueSession(ctx context.Context, userID uuid.UUID, method string) (Session, error) {
	return s.IssueSessionWithEnrollment(ctx, userID, method, false)
}

// IssueSessionWithEnrollment preserves the current MFA enrollment gate when
// a browser authorization is exchanged after the policy changes.
func (s *Service) IssueSessionWithEnrollment(ctx context.Context, userID uuid.UUID, method string, enrollmentPending bool) (Session, error) {
	user, err := s.sessionUser(ctx, userID)
	if err != nil {
		return Session{}, err
	}
	return s.createSession(ctx, s.db, user, method, enrollmentPending)
}

// IssueGrantSession starts the one Studio session that belongs to an API
// grant, replacing any earlier session of the same grant. The session ends
// when the grant is revoked, and signing it out revokes the grant.
func (s *Service) IssueGrantSession(ctx context.Context, userID, grantID uuid.UUID, method string, enrollmentPending bool) (Session, error) {
	user, err := s.sessionUser(ctx, userID)
	if err != nil {
		return Session{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Session{}, fmt.Errorf("begin grant session: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE api_grant_id=$1`, grantID); err != nil {
		return Session{}, fmt.Errorf("replace grant session: %w", err)
	}
	session, err := s.createGrantSession(ctx, tx, user, &grantID, method, enrollmentPending)
	if err != nil {
		return Session{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Session{}, fmt.Errorf("commit grant session: %w", err)
	}
	return session, nil
}

// RevokeUserSessions ends every dashboard session of a user, and revokes
// each grant that backs one, because such a grant could otherwise mint a
// replacement session. It also revokes the user's Tilecast for iOS grants
// that no session references: their refresh tokens could still start a new
// Studio session, so leaving them would not sign the user out everywhere.
// Callers use it when a password, factor, or account change must sign the
// user out everywhere.
func RevokeUserSessions(ctx context.Context, db querier, userID uuid.UUID) error {
	if _, err := db.Exec(ctx, `UPDATE api_grants SET revoked_at=now()
		WHERE revoked_at IS NULL AND id IN (SELECT api_grant_id FROM sessions WHERE user_id=$1 AND api_grant_id IS NOT NULL)`, userID); err != nil {
		return fmt.Errorf("revoke session grants: %w", err)
	}
	// The client ID is oauth.ClientIOS spelled out: importing oauth here
	// would cycle with its tests, which import auth.
	if _, err := db.Exec(ctx, `UPDATE api_grants SET revoked_at=now()
		WHERE revoked_at IS NULL AND user_id=$1 AND client_id='tilecast-ios'`, userID); err != nil {
		return fmt.Errorf("revoke iOS grants: %w", err)
	}
	if _, err := db.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, userID); err != nil {
		return fmt.Errorf("revoke sessions: %w", err)
	}
	return nil
}

func (s *Service) sessionUser(ctx context.Context, userID uuid.UUID) (User, error) {
	var user User
	err := s.db.QueryRow(ctx, `SELECT id,name,username,role,active,created_at,last_login_at FROM users WHERE id=$1`, userID).Scan(
		&user.ID, &user.Name, &user.Username, &user.Role, &user.Active, &user.CreatedAt, &user.LastLoginAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrUnauthenticated
	}
	if err != nil {
		return User{}, fmt.Errorf("find session user: %w", err)
	}
	if !user.Active {
		return User{}, ErrInactive
	}
	return user, nil
}

func (s *Service) Authenticate(ctx context.Context, token string) (Session, error) {
	if token == "" {
		return Session{}, ErrUnauthenticated
	}
	hash := sha256.Sum256([]byte(token))
	var session Session
	err := s.db.QueryRow(ctx, `
		SELECT u.id,u.name,u.username,u.role,u.active,u.created_at,u.last_login_at,s.csrf_token,s.expires_at,s.auth_method,s.enrollment_pending
		FROM sessions s JOIN users u ON u.id=s.user_id
		LEFT JOIN api_grants g ON g.id=s.api_grant_id
		WHERE s.token_hash=$1 AND s.expires_at>now() AND g.revoked_at IS NULL`, hash[:]).Scan(
		&session.User.ID, &session.User.Name, &session.User.Username, &session.User.Role, &session.User.Active,
		&session.User.CreatedAt, &session.User.LastLoginAt, &session.CSRFToken, &session.ExpiresAt,
		&session.AuthMethod, &session.EnrollmentPending,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrUnauthenticated
	}
	if err != nil {
		return Session{}, fmt.Errorf("read session: %w", err)
	}
	if !session.User.Active {
		return Session{}, ErrInactive
	}
	session.Token = token
	_, _ = s.db.Exec(ctx, `UPDATE sessions SET last_seen_at=now() WHERE token_hash=$1 AND last_seen_at<now()-interval '5 minutes'`, hash[:])
	return session, nil
}

func (s *Service) Logout(ctx context.Context, token string, userID uuid.UUID) error {
	hash := sha256.Sum256([]byte(token))
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin logout: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var grantID *uuid.UUID
	err = tx.QueryRow(ctx, `DELETE FROM sessions WHERE token_hash=$1 RETURNING api_grant_id`, hash[:]).Scan(&grantID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("delete session: %w", err)
	}
	// Signing out of a session that an app authorization produced signs the
	// app out as well, so its native credential cannot mint a new session.
	if grantID != nil {
		revoked, err := tx.Exec(ctx, `UPDATE api_grants SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL`, *grantID)
		if err != nil {
			return fmt.Errorf("revoke session grant: %w", err)
		}
		if revoked.RowsAffected() > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO audit_logs (id,user_id,action,resource_type,resource_id,api_grant_id) VALUES ($1,$2,'oauth.grant_revoked','oauth_grant',$3,$4)`,
				uuid.New(), userID, grantID.String(), *grantID); err != nil {
				return fmt.Errorf("record grant revocation audit log: %w", err)
			}
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs (id,user_id,action,resource_type,resource_id) VALUES ($1,$2,'auth.logout','session',NULL)`, uuid.New(), userID); err != nil {
		return fmt.Errorf("record logout audit log: %w", err)
	}
	return tx.Commit(ctx)
}

func validateSetup(input SetupInput) error {
	if length := utf8.RuneCountInString(input.OrganizationName); length < 2 || length > 120 {
		return errors.New("organization name must be between 2 and 120 characters")
	}
	if length := utf8.RuneCountInString(input.OwnerName); length < 2 || length > 120 {
		return errors.New("owner name must be between 2 and 120 characters")
	}
	if !usernamePattern.MatchString(input.Username) {
		return errors.New("username must be 3 to 254 characters and contain only letters, numbers, or . _ @ + -")
	}
	return ValidatePasswordLength(input.Password)
}

func randomToken(size int) (string, error) {
	value := make([]byte, size)
	if _, err := rand.Read(value); err != nil {
		return "", fmt.Errorf("generate secure token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(value), nil
}
