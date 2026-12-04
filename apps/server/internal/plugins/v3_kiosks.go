package plugins

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	plugin "github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Plugin kiosks (docs/adr/plugin-access-and-sessions.md, "Kiosk"). A kiosk
// is a shared device that shows one plugin page with a set of that plugin's
// capabilities and no personal account. Its credential is a random cookie
// value; the Server stores only the SHA-256 hash of it and of the
// single-use enrollment code.

var (
	ErrKioskInvalid  = errors.New("invalid kiosk")
	ErrKioskNotFound = errors.New("kiosk not found")
	// ErrKioskEnrollment is the one answer to a code that is wrong, used,
	// or expired, so a guess learns nothing.
	ErrKioskEnrollment = errors.New("the enrollment code is not valid")
	// ErrKioskCredential is the one answer to a missing, revoked, expired,
	// or unknown kiosk credential.
	ErrKioskCredential = errors.New("the kiosk is not enrolled")
)

const (
	// KioskEnrollmentLifetime is how long an enrollment code works.
	KioskEnrollmentLifetime = 10 * time.Minute
	// MaxKioskLifetimeDays bounds a kiosk's life.
	MaxKioskLifetimeDays = 365
	kioskCodeAlphabet    = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
	kioskCodeLength      = 8
	// kioskUseInterval bounds how often a request writes last_used_at.
	kioskUseInterval = time.Minute
)

func kioskInvalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrKioskInvalid, fmt.Sprintf(format, args...))
}

// KioskStatus is the computed state of a kiosk.
type KioskStatus string

const (
	KioskPending           KioskStatus = "enrollment_pending"
	KioskEnrollmentExpired KioskStatus = "enrollment_expired"
	KioskActive            KioskStatus = "active"
	KioskExpired           KioskStatus = "expired"
	KioskRevoked           KioskStatus = "revoked"
	// KioskUnavailable: the plugin is not installed or no longer declares
	// the page. The kiosk reaches nothing until that changes.
	KioskUnavailable KioskStatus = "plugin_unavailable"
)

// Kiosk is one kiosk as Studio lists it. It never holds a credential.
type Kiosk struct {
	ID                  uuid.UUID   `json:"id"`
	Name                string      `json:"name"`
	PluginID            string      `json:"pluginId"`
	PluginName          string      `json:"pluginName"`
	PageID              string      `json:"pageId"`
	PageTitle           string      `json:"pageTitle"`
	InstanceID          *uuid.UUID  `json:"instanceId,omitempty"`
	Capabilities        []string    `json:"capabilities"`
	CreatedBy           *uuid.UUID  `json:"createdBy,omitempty"`
	CreatedAt           time.Time   `json:"createdAt"`
	ExpiresAt           time.Time   `json:"expiresAt"`
	RevokedAt           *time.Time  `json:"revokedAt,omitempty"`
	EnrollmentExpiresAt *time.Time  `json:"enrollmentExpiresAt,omitempty"`
	EnrolledAt          *time.Time  `json:"enrolledAt,omitempty"`
	LastUsedAt          *time.Time  `json:"lastUsedAt,omitempty"`
	Status              KioskStatus `json:"status"`
}

// KioskEnrollment is a new enrollment code. Studio shows it once.
type KioskEnrollment struct {
	Kiosk     Kiosk     `json:"kiosk"`
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// KioskInput creates a kiosk.
type KioskInput struct {
	Name          string     `json:"name"`
	PluginID      string     `json:"pluginId"`
	PageID        string     `json:"pageId"`
	InstanceID    *uuid.UUID `json:"instanceId,omitempty"`
	Capabilities  []string   `json:"capabilities"`
	ExpiresInDays int        `json:"expiresInDays,omitempty"`
}

// KioskPageOption is one page an operator can enroll a kiosk for.
type KioskPageOption struct {
	PluginID     string                  `json:"pluginId"`
	PluginName   string                  `json:"pluginName"`
	ID           string                  `json:"id"`
	Title        string                  `json:"title"`
	Description  string                  `json:"description,omitempty"`
	Route        string                  `json:"route"`
	InstanceKind string                  `json:"instanceKind,omitempty"`
	Capabilities []KioskCapabilityOption `json:"capabilities"`
}

// KioskCapabilityOption is a capability a kiosk page offers.
type KioskCapabilityOption struct {
	Name        string   `json:"name"`
	Key         string   `json:"key"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Requires    []string `json:"requires,omitempty"`
}

// KioskIdentity is an authenticated kiosk request.
type KioskIdentity struct {
	ID         uuid.UUID
	Name       string
	PluginID   string
	PageID     string
	Route      string
	InstanceID *uuid.UUID
	// Capabilities are the full keys the kiosk holds now: its granted
	// names that the page still offers.
	Capabilities []string
	CreatedBy    uuid.UUID
	CSRFToken    string
	ExpiresAt    time.Time
}

// KioskSession is what an enrolled device receives once.
type KioskSession struct {
	Identity   KioskIdentity
	Credential string
}

func hashKioskSecret(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func newKioskCode() (string, error) {
	var b strings.Builder
	limit := big.NewInt(int64(len(kioskCodeAlphabet)))
	for range kioskCodeLength {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return "", err
		}
		b.WriteByte(kioskCodeAlphabet[n.Int64()])
	}
	return b.String(), nil
}

// FormatKioskCode groups a code as Studio shows it: ABCD-EFGH.
func FormatKioskCode(code string) string {
	if len(code) != kioskCodeLength {
		return code
	}
	return code[:4] + "-" + code[4:]
}

// normalizeKioskCode accepts any letter case, spaces, and dashes.
func normalizeKioskCode(input string) (string, bool) {
	var b strings.Builder
	for _, r := range strings.ToUpper(input) {
		switch {
		case r == ' ' || r == '-':
			continue
		case strings.ContainsRune(kioskCodeAlphabet, r):
			b.WriteRune(r)
		default:
			return "", false
		}
		if b.Len() > kioskCodeLength {
			return "", false
		}
	}
	return b.String(), b.Len() == kioskCodeLength
}

func (s *Service) kioskPage(pluginID, pageID string) (hostedPlugin, plugin.KioskPageDeclaration, bool) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return hostedPlugin{}, plugin.KioskPageDeclaration{}, false
	}
	page, ok := hosted.manifest.KioskPage(pageID)
	return hosted, page, ok
}

// KioskPages lists the kiosk pages of installed plugins.
func (s *Service) KioskPages(ctx context.Context) ([]KioskPageOption, error) {
	out := []KioskPageOption{}
	for _, hosted := range s.hosted {
		manifest := hosted.manifest
		if manifest.APIVersion < 3 || manifest.Access == nil || len(manifest.Access.Kiosks) == 0 {
			continue
		}
		installed, err := s.IsInstalled(ctx, manifest.ID)
		if err != nil {
			return nil, err
		}
		if !installed {
			continue
		}
		for _, page := range manifest.Access.Kiosks {
			option := KioskPageOption{PluginID: manifest.ID, PluginName: hosted.definition.Name, ID: page.ID, Title: page.Title,
				Description: page.Description, Route: page.Route, InstanceKind: page.InstanceKind, Capabilities: []KioskCapabilityOption{}}
			for _, name := range page.Capabilities {
				declared, _ := manifest.CapabilityByName(name)
				option.Capabilities = append(option.Capabilities, KioskCapabilityOption{Name: name, Key: plugin.PluginCapabilityKey(manifest.ID, name),
					Title: declared.Title, Description: declared.Description, Requires: declared.Requires})
			}
			out = append(out, option)
		}
	}
	slices.SortFunc(out, func(a, b KioskPageOption) int {
		return strings.Compare(a.PluginName+"\x00"+a.Title, b.PluginName+"\x00"+b.Title)
	})
	return out, nil
}

const kioskColumns = `id,name,plugin_id,page_id,instance_id,capabilities,created_by,created_at,expires_at,revoked_at,enrollment_expires_at,enrolled_at,last_used_at,credential_hash IS NOT NULL`

// scanKiosk reads kioskColumns, then any extra columns into extra.
func (s *Service) scanKiosk(row pgx.Row, extra ...any) (Kiosk, error) {
	var out Kiosk
	var credential bool
	targets := []any{&out.ID, &out.Name, &out.PluginID, &out.PageID, &out.InstanceID, &out.Capabilities, &out.CreatedBy, &out.CreatedAt,
		&out.ExpiresAt, &out.RevokedAt, &out.EnrollmentExpiresAt, &out.EnrolledAt, &out.LastUsedAt, &credential}
	if err := row.Scan(append(targets, extra...)...); err != nil {
		return Kiosk{}, err
	}
	out.PluginName = out.PluginID
	hosted, page, ok := s.kioskPage(out.PluginID, out.PageID)
	if ok {
		out.PluginName = hosted.definition.Name
		out.PageTitle = page.Title
	}
	now := s.clock.Now()
	switch {
	case out.RevokedAt != nil:
		out.Status = KioskRevoked
	case !out.ExpiresAt.After(now):
		out.Status = KioskExpired
	case !ok:
		out.Status = KioskUnavailable
	case credential:
		out.Status = KioskActive
	case out.EnrollmentExpiresAt != nil && out.EnrollmentExpiresAt.After(now):
		out.Status = KioskPending
	default:
		out.Status = KioskEnrollmentExpired
	}
	return out, nil
}

// ListKiosks returns every kiosk, newest first.
func (s *Service) ListKiosks(ctx context.Context) ([]Kiosk, error) {
	rows, err := s.db.Query(ctx, `SELECT `+kioskColumns+` FROM plugin_kiosks ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Kiosk{}
	for rows.Next() {
		kiosk, err := s.scanKiosk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, kiosk)
	}
	if out, err = s.installedKiosks(ctx, out); err != nil {
		return nil, err
	}
	return out, rows.Err()
}

// installedKiosks marks the kiosks of plugins that are not installed.
func (s *Service) installedKiosks(ctx context.Context, kiosks []Kiosk) ([]Kiosk, error) {
	installed := map[string]bool{}
	for index, kiosk := range kiosks {
		if kiosk.Status != KioskActive && kiosk.Status != KioskPending && kiosk.Status != KioskEnrollmentExpired {
			continue
		}
		present, seen := installed[kiosk.PluginID]
		if !seen {
			var err error
			if present, err = s.IsInstalled(ctx, kiosk.PluginID); err != nil {
				return nil, err
			}
			installed[kiosk.PluginID] = present
		}
		if !present {
			kiosks[index].Status = KioskUnavailable
		}
	}
	return kiosks, nil
}

// CreateKiosk creates a kiosk and its first enrollment code.
func (s *Service) CreateKiosk(ctx context.Context, input KioskInput, userID uuid.UUID) (KioskEnrollment, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" || len([]rune(name)) > 80 {
		return KioskEnrollment{}, kioskInvalid("a kiosk name has 1 to 80 characters")
	}
	hosted, page, ok := s.kioskPage(input.PluginID, input.PageID)
	if !ok {
		return KioskEnrollment{}, kioskInvalid("the plugin declares no kiosk page %q", input.PageID)
	}
	if err := s.RequireInstalled(ctx, input.PluginID); err != nil {
		return KioskEnrollment{}, err
	}
	capabilities, err := kioskCapabilities(hosted.manifest, page, input.Capabilities)
	if err != nil {
		return KioskEnrollment{}, err
	}
	days := input.ExpiresInDays
	if days == 0 {
		days = MaxKioskLifetimeDays
	}
	if days < 1 || days > MaxKioskLifetimeDays {
		return KioskEnrollment{}, kioskInvalid("a kiosk lives from 1 to %d days", MaxKioskLifetimeDays)
	}
	now := s.clock.Now().UTC()
	code, err := newKioskCode()
	if err != nil {
		return KioskEnrollment{}, err
	}
	id := uuid.New()
	var kiosk Kiosk
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		if page.InstanceKind != "" {
			if input.InstanceID == nil {
				return nil, kioskInvalid("the page %q needs an instance", page.ID)
			}
			var owned bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM plugin_instances WHERE id=$1 AND plugin_id=$2 AND kind=$3)`,
				*input.InstanceID, input.PluginID, page.InstanceKind).Scan(&owned); err != nil {
				return nil, err
			}
			if !owned {
				return nil, kioskInvalid("the instance is not a %s of this plugin", page.InstanceKind)
			}
		} else if input.InstanceID != nil {
			return nil, kioskInvalid("the page %q takes no instance", page.ID)
		}
		var err error
		kiosk, err = s.scanKiosk(tx.QueryRow(ctx, `INSERT INTO plugin_kiosks (id,name,plugin_id,page_id,instance_id,capabilities,created_by,created_at,expires_at,enrollment_hash,enrollment_expires_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING `+kioskColumns,
			id, name, input.PluginID, page.ID, input.InstanceID, capabilities, nullableUser(userID), now,
			now.Add(time.Duration(days)*24*time.Hour), hashKioskSecret(code), now.Add(KioskEnrollmentLifetime)))
		if err != nil {
			return nil, err
		}
		return nil, s.auditKiosk(ctx, tx, "plugin.kiosk.created", kiosk, userID, map[string]any{
			"page": page.ID, "capabilities": capabilities, "expiresAt": kiosk.ExpiresAt})
	})
	if err != nil {
		return KioskEnrollment{}, err
	}
	return KioskEnrollment{Kiosk: kiosk, Code: FormatKioskCode(code), ExpiresAt: *kiosk.EnrollmentExpiresAt}, nil
}

// kioskCapabilities checks a requested set against the page: every name is
// offered, and every plugin requirement of a name is in the set.
func kioskCapabilities(manifest plugin.Manifest, page plugin.KioskPageDeclaration, requested []string) ([]string, error) {
	if len(requested) == 0 {
		return nil, kioskInvalid("a kiosk holds at least one capability")
	}
	set := map[string]bool{}
	for _, name := range requested {
		if !slices.Contains(page.Capabilities, name) {
			return nil, kioskInvalid("the page %q does not offer %q", page.ID, name)
		}
		set[name] = true
	}
	for name := range set {
		declared, _ := manifest.CapabilityByName(name)
		for _, required := range declared.Requires {
			if !set[required] {
				return nil, kioskInvalid("%q needs %q as well", name, required)
			}
		}
	}
	out := make([]string, 0, len(set))
	for name := range set {
		out = append(out, name)
	}
	slices.Sort(out)
	return out, nil
}

// RenewKioskEnrollment issues a new enrollment code. The device that holds
// the current credential is signed out, so the new code moves the kiosk.
func (s *Service) RenewKioskEnrollment(ctx context.Context, id, userID uuid.UUID) (KioskEnrollment, error) {
	code, err := newKioskCode()
	if err != nil {
		return KioskEnrollment{}, err
	}
	now := s.clock.Now().UTC()
	var kiosk Kiosk
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		var err error
		kiosk, err = s.scanKiosk(tx.QueryRow(ctx, `UPDATE plugin_kiosks SET enrollment_hash=$2, enrollment_expires_at=$3,
			credential_hash=NULL, csrf_token=NULL, enrolled_at=NULL
			WHERE id=$1 AND revoked_at IS NULL AND expires_at > $4 RETURNING `+kioskColumns,
			id, hashKioskSecret(code), now.Add(KioskEnrollmentLifetime), now))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrKioskNotFound
		}
		if err != nil {
			return nil, err
		}
		return nil, s.auditKiosk(ctx, tx, "plugin.kiosk.enrollment_renewed", kiosk, userID, map[string]any{})
	})
	if err != nil {
		return KioskEnrollment{}, err
	}
	return KioskEnrollment{Kiosk: kiosk, Code: FormatKioskCode(code), ExpiresAt: *kiosk.EnrollmentExpiresAt}, nil
}

// RevokeKiosk ends a kiosk for good. The next request of the device fails.
func (s *Service) RevokeKiosk(ctx context.Context, id, userID uuid.UUID) (Kiosk, error) {
	now := s.clock.Now().UTC()
	var kiosk Kiosk
	_, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		var err error
		kiosk, err = s.scanKiosk(tx.QueryRow(ctx, `UPDATE plugin_kiosks SET revoked_at=$2, revoked_by=$3,
			credential_hash=NULL, csrf_token=NULL, enrollment_hash=NULL, enrollment_expires_at=NULL
			WHERE id=$1 AND revoked_at IS NULL RETURNING `+kioskColumns, id, now, nullableUser(userID)))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrKioskNotFound
		}
		if err != nil {
			return nil, err
		}
		return nil, s.auditKiosk(ctx, tx, "plugin.kiosk.revoked", kiosk, userID, map[string]any{})
	})
	return kiosk, err
}

// EnrollKiosk consumes an enrollment code once and returns the kiosk
// credential. A wrong, used, or expired code gets ErrKioskEnrollment.
func (s *Service) EnrollKiosk(ctx context.Context, input string) (KioskSession, error) {
	code, ok := normalizeKioskCode(input)
	if !ok {
		return KioskSession{}, ErrKioskEnrollment
	}
	credential, err := randomToken()
	if err != nil {
		return KioskSession{}, err
	}
	csrf, err := randomToken()
	if err != nil {
		return KioskSession{}, err
	}
	now := s.clock.Now().UTC()
	var session KioskSession
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		kiosk, err := s.scanKiosk(tx.QueryRow(ctx, `UPDATE plugin_kiosks SET enrollment_hash=NULL, enrollment_expires_at=NULL,
			enrolled_at=$2, credential_hash=$3, csrf_token=$4, last_used_at=$2
			WHERE enrollment_hash=$1 AND enrollment_expires_at > $2 AND revoked_at IS NULL AND expires_at > $2
			RETURNING `+kioskColumns, hashKioskSecret(code), now, hashKioskSecret(credential), csrf))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrKioskEnrollment
		}
		if err != nil {
			return nil, err
		}
		identity, err := s.kioskIdentity(kiosk, csrf)
		if err != nil {
			return nil, err
		}
		session = KioskSession{Identity: identity, Credential: credential}
		var creator uuid.UUID
		if kiosk.CreatedBy != nil {
			creator = *kiosk.CreatedBy
		}
		return nil, s.auditKiosk(audit.WithClient(audit.WithSurface(ctx, audit.SurfaceKiosk), "kiosk:"+kiosk.ID.String(), kiosk.Name),
			tx, "plugin.kiosk.enrolled", kiosk, creator, map[string]any{})
	})
	return session, err
}

// AuthenticateKiosk resolves a kiosk credential. Revocation and expiry take
// effect on the next request.
func (s *Service) AuthenticateKiosk(ctx context.Context, credential string) (KioskIdentity, error) {
	if credential == "" || len(credential) > 128 {
		return KioskIdentity{}, ErrKioskCredential
	}
	hash := hashKioskSecret(credential)
	var stored, csrf string
	kiosk, err := s.scanKiosk(s.db.QueryRow(ctx, `SELECT `+kioskColumns+`,credential_hash,csrf_token FROM plugin_kiosks WHERE credential_hash=$1`, hash), &stored, &csrf)
	if errors.Is(err, pgx.ErrNoRows) {
		return KioskIdentity{}, ErrKioskCredential
	}
	if err != nil {
		return KioskIdentity{}, err
	}
	if subtle.ConstantTimeCompare([]byte(stored), []byte(hash)) != 1 || kiosk.Status != KioskActive {
		return KioskIdentity{}, ErrKioskCredential
	}
	if installed, err := s.IsInstalled(ctx, kiosk.PluginID); err != nil {
		return KioskIdentity{}, err
	} else if !installed {
		return KioskIdentity{}, ErrKioskCredential
	}
	identity, err := s.kioskIdentity(kiosk, csrf)
	if err != nil {
		return KioskIdentity{}, err
	}
	now := s.clock.Now().UTC()
	if kiosk.LastUsedAt == nil || now.Sub(*kiosk.LastUsedAt) >= kioskUseInterval {
		if _, err := s.db.Exec(ctx, `UPDATE plugin_kiosks SET last_used_at=$2 WHERE id=$1`, kiosk.ID, now); err != nil {
			return KioskIdentity{}, err
		}
	}
	return identity, nil
}

func (s *Service) kioskIdentity(kiosk Kiosk, csrf string) (KioskIdentity, error) {
	hosted, page, ok := s.kioskPage(kiosk.PluginID, kiosk.PageID)
	if !ok {
		return KioskIdentity{}, ErrKioskCredential
	}
	identity := KioskIdentity{ID: kiosk.ID, Name: kiosk.Name, PluginID: kiosk.PluginID, PageID: kiosk.PageID, Route: page.Route,
		InstanceID: kiosk.InstanceID, CSRFToken: csrf, ExpiresAt: kiosk.ExpiresAt, Capabilities: []string{}}
	if kiosk.CreatedBy != nil {
		identity.CreatedBy = *kiosk.CreatedBy
	}
	for _, name := range kiosk.Capabilities {
		// A later release may stop offering a capability on the page; the
		// kiosk then no longer holds it.
		if slices.Contains(page.Capabilities, name) {
			if _, declared := hosted.manifest.CapabilityByName(name); declared {
				identity.Capabilities = append(identity.Capabilities, plugin.PluginCapabilityKey(kiosk.PluginID, name))
			}
		}
	}
	return identity, nil
}

func (s *Service) auditKiosk(ctx context.Context, tx pgx.Tx, action string, kiosk Kiosk, userID uuid.UUID, metadata map[string]any) error {
	metadata["pluginId"] = kiosk.PluginID
	metadata["kioskName"] = kiosk.Name
	if kiosk.CreatedBy != nil {
		metadata["createdBy"] = kiosk.CreatedBy.String()
	}
	event := audit.Event{Action: action, ResourceType: "plugin_kiosk", ResourceID: kiosk.ID.String(), ResourceName: kiosk.Name, Metadata: metadata}
	if userID != uuid.Nil {
		actor := userID
		event.Actor = &actor
	}
	if audit.SurfaceFrom(ctx) == "" {
		event.Surface = audit.SurfaceSystem
		event.ClientID = "tilecast-server"
	}
	return audit.RecordTx(ctx, tx, event)
}
