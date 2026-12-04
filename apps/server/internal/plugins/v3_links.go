package plugins

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	plugin "github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Public links (ADR plugin-model-v3, section 8a). The host owns the code,
// the stored target, and the hourly counters. No plugin code runs when a
// link is opened.

var (
	ErrLinkInvalid     = errors.New("invalid link")
	ErrLinkNotFound    = errors.New("link not found")
	ErrLinkUnapproved  = errors.New("the target origin is not approved for this link kind")
	ErrLinkOriginState = errors.New("the link kind does not take operator origins")
)

const (
	linkCodeLength   = 10
	linkCodeAlphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	// LinkRetention is how long the host keeps hourly counters, and links
	// that expired or were deleted.
	LinkRetention = plugin.MaxLinkLifetimeDays * 24 * time.Hour
	// Bound service responses below 64 KiB even with maximum-length targets.
	maxLinkStatsLinks = 3
	maxLinkStatsRows  = 100
	maxStudioLinks    = 100
)

func linkInvalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrLinkInvalid, fmt.Sprintf(format, args...))
}

// IsLinkCode reports whether code has the public link shape, so the public
// route refuses anything else before it reaches the database.
func IsLinkCode(code string) bool {
	if len(code) != linkCodeLength {
		return false
	}
	for _, r := range code {
		if !strings.ContainsRune(linkCodeAlphabet, r) {
			return false
		}
	}
	return true
}

func newLinkCode() (string, error) {
	var b strings.Builder
	limit := big.NewInt(int64(len(linkCodeAlphabet)))
	for range linkCodeLength {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return "", err
		}
		b.WriteByte(linkCodeAlphabet[n.Int64()])
	}
	return b.String(), nil
}

func (s *Service) linkKind(pluginID, kind string) (hostedPlugin, plugin.LinkDeclaration, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return hostedPlugin{}, plugin.LinkDeclaration{}, ErrPluginNotFound
	}
	declared, ok := hosted.manifest.LinkByID(kind)
	if !ok {
		return hostedPlugin{}, plugin.LinkDeclaration{}, linkInvalid("the plugin declares no link kind %q", kind)
	}
	return hosted, declared, nil
}

// LinkAddress is the public address a QR code contains. It is empty when
// the installation has no usable public URL.
func (s *Service) LinkAddress(code string) string {
	base, err := url.Parse(strings.TrimRight(strings.TrimSpace(s.publicURL), "/"))
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return ""
	}
	return base.String() + "/api/v1/links/" + code
}

const linkColumns = `code,plugin_id,link_kind,target,instance_id,screen_id,expires_at,created_at,deleted_at`

type linkRow struct {
	code       string
	pluginID   string
	kind       string
	target     string
	instanceID *uuid.UUID
	screenID   *uuid.UUID
	expiresAt  time.Time
	createdAt  time.Time
	deletedAt  *time.Time
}

func scanLink(row pgx.Row) (linkRow, error) {
	var out linkRow
	err := row.Scan(&out.code, &out.pluginID, &out.kind, &out.target, &out.instanceID, &out.screenID, &out.expiresAt, &out.createdAt, &out.deletedAt)
	return out, err
}

func (s *Service) publicLink(row linkRow) plugin.Link {
	return plugin.Link{Code: row.code, Kind: row.kind, Target: row.target, InstanceID: row.instanceID,
		ScreenID: row.screenID, ExpiresAt: row.expiresAt, URL: s.LinkAddress(row.code)}
}

// CreateLink returns the current code for a kind, target, instance, and
// screen, and creates one when there is none.
func (s *Service) CreateLink(ctx context.Context, pluginID string, input plugin.LinkCreate) (plugin.Link, error) {
	hosted, declared, err := s.linkKind(pluginID, input.Kind)
	if err != nil {
		return plugin.Link{}, err
	}
	origin, err := plugin.LinkTargetOrigin(input.Target)
	if err != nil {
		return plugin.Link{}, linkInvalid("%v", err)
	}
	switch declared.Counting {
	case plugin.LinkCountingScreen:
		if input.ScreenID == nil {
			return plugin.Link{}, linkInvalid("link kind %q counts by screen and needs a screen", declared.ID)
		}
	default:
		if input.ScreenID != nil {
			return plugin.Link{}, linkInvalid("link kind %q counts in total and takes no screen", declared.ID)
		}
	}
	now := s.clock.Now().UTC()
	maximum := now.Add(time.Duration(declared.MaxLifetimeDays) * 24 * time.Hour)
	expiresAt := maximum
	if input.ExpiresAt != nil {
		expiresAt = input.ExpiresAt.UTC()
		if !expiresAt.After(now) {
			return plugin.Link{}, linkInvalid("the expiry is in the past")
		}
		if expiresAt.After(maximum) {
			return plugin.Link{}, linkInvalid("link kind %q lives at most %d days", declared.ID, declared.MaxLifetimeDays)
		}
	}
	var out linkRow
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		if err := lockLinkKind(ctx, tx, pluginID, declared.ID); err != nil {
			return nil, err
		}
		if err := s.checkLinkOrigin(ctx, tx, pluginID, declared, origin.String()); err != nil {
			return nil, err
		}
		if input.InstanceID != nil {
			var owned uuid.UUID
			err := tx.QueryRow(ctx, `SELECT id FROM plugin_instances WHERE id=$1 AND plugin_id=$2 FOR KEY SHARE`, *input.InstanceID, pluginID).Scan(&owned)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, linkInvalid("the instance is not an instance of this plugin")
			}
			if err != nil {
				return nil, err
			}
		}
		if input.ScreenID != nil {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM screens WHERE id=$1)`, *input.ScreenID).Scan(&exists); err != nil {
				return nil, err
			}
			if !exists {
				return nil, linkInvalid("the screen does not exist")
			}
		}
		current, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkColumns+` FROM plugin_links
			WHERE plugin_id=$1 AND link_kind=$2 AND target=$3 AND instance_id IS NOT DISTINCT FROM $4 AND screen_id IS NOT DISTINCT FROM $5
			  AND deleted_at IS NULL FOR UPDATE`, pluginID, declared.ID, input.Target, input.InstanceID, input.ScreenID))
		switch {
		case err == nil && current.expiresAt.After(now):
			out = current
			return nil, nil
		case err == nil:
			// The current code expired: retire it so the new code is current.
			if _, err := tx.Exec(ctx, `UPDATE plugin_links SET deleted_at=$2 WHERE code=$1`, current.code, now); err != nil {
				return nil, err
			}
		case !errors.Is(err, pgx.ErrNoRows):
			return nil, err
		}
		for attempt := 0; ; attempt++ {
			code, err := newLinkCode()
			if err != nil {
				return nil, err
			}
			row, err := insertLink(ctx, tx, code, pluginID, declared.ID, input, expiresAt, now)
			var conflict *pgconn.PgError
			if errors.As(err, &conflict) && conflict.Code == "23505" && conflict.ConstraintName == "plugin_links_pkey" && attempt < 4 {
				continue
			}
			if err != nil {
				return nil, err
			}
			out = row
			break
		}
		return nil, s.auditLink(ctx, tx, "plugin.link.created", "plugin_link", pluginID, out.code, hosted.definition.Name, uuid.Nil,
			map[string]any{"kind": out.kind, "origin": origin.String(), "expiresAt": out.expiresAt})
	})
	if err != nil {
		return plugin.Link{}, err
	}
	return s.publicLink(out), nil
}

// Serialize creation and origin changes even when no current link row exists.
func lockLinkKind(ctx context.Context, tx pgx.Tx, pluginID, kind string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, "plugin-link:"+pluginID+":"+kind)
	return err
}

func insertLink(ctx context.Context, tx pgx.Tx, code, pluginID, kind string, input plugin.LinkCreate, expiresAt, now time.Time) (linkRow, error) {
	// A savepoint keeps the transaction usable after a code collision.
	nested, err := tx.Begin(ctx)
	if err != nil {
		return linkRow{}, err
	}
	row, err := scanLink(nested.QueryRow(ctx, `INSERT INTO plugin_links (code,plugin_id,link_kind,target,instance_id,screen_id,expires_at,created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING `+linkColumns, code, pluginID, kind, input.Target, input.InstanceID, input.ScreenID, expiresAt, now))
	if err != nil {
		_ = nested.Rollback(ctx)
		return linkRow{}, err
	}
	return row, nested.Commit(ctx)
}

func (s *Service) checkLinkOrigin(ctx context.Context, q queryer, pluginID string, declared plugin.LinkDeclaration, origin string) error {
	if !declared.Operator {
		for _, allowed := range declared.Origins {
			if allowed == origin {
				return nil
			}
		}
		return ErrLinkUnapproved
	}
	var approved bool
	if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM plugin_link_origins WHERE plugin_id=$1 AND link_kind=$2 AND origin=$3)`,
		pluginID, declared.ID, origin).Scan(&approved); err != nil {
		return err
	}
	if !approved {
		return ErrLinkUnapproved
	}
	return nil
}

// DeleteLink retires a code. Its counters stay until retention removes them.
func (s *Service) DeleteLink(ctx context.Context, pluginID, code string, userID uuid.UUID) error {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return ErrPluginNotFound
	}
	if !IsLinkCode(code) {
		return ErrLinkNotFound
	}
	_, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		var kind string
		err := tx.QueryRow(ctx, `UPDATE plugin_links SET deleted_at=$3 WHERE code=$1 AND plugin_id=$2 AND deleted_at IS NULL RETURNING link_kind`,
			code, pluginID, s.clock.Now().UTC()).Scan(&kind)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrLinkNotFound
		}
		if err != nil {
			return nil, err
		}
		return nil, s.auditLink(ctx, tx, "plugin.link.deleted", "plugin_link", pluginID, code, hosted.definition.Name, userID,
			map[string]any{"kind": kind})
	})
	return err
}

// linkCursor identifies a stable position in an ordered link result.
func linkCursor(code string, at *time.Time) string {
	if at == nil {
		return code
	}
	return code + "~" + at.UTC().Format(time.RFC3339Nano)
}

func parseLinkCursor(raw string) (string, *time.Time, error) {
	if raw == "" {
		return "", nil, nil
	}
	code, timestamp, hasTime := strings.Cut(raw, "~")
	if !IsLinkCode(code) {
		return "", nil, linkInvalid("invalid cursor")
	}
	if !hasTime {
		return code, nil, nil
	}
	at, err := time.Parse(time.RFC3339Nano, timestamp)
	if err != nil {
		return "", nil, linkInvalid("invalid cursor")
	}
	return code, &at, nil
}

// LinkStats returns a bounded page of hourly scans in a period of at most
// the retention. A busy link can span pages; each total covers that page.
func (s *Service) LinkStats(ctx context.Context, pluginID string, query plugin.LinkStatsQuery) (plugin.LinkStatsPage, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 || len(hosted.manifest.Links) == 0 {
		return plugin.LinkStatsPage{}, ErrPluginNotFound
	}
	if query.Kind != "" {
		if _, ok := hosted.manifest.LinkByID(query.Kind); !ok {
			return plugin.LinkStatsPage{}, linkInvalid("the plugin declares no link kind %q", query.Kind)
		}
	}
	if query.Code != "" && !IsLinkCode(query.Code) {
		return plugin.LinkStatsPage{}, linkInvalid("the code is not a link code")
	}
	from, to := query.From.UTC().Truncate(time.Hour), query.To.UTC()
	if query.From.IsZero() || query.To.IsZero() || !to.After(from) {
		return plugin.LinkStatsPage{}, linkInvalid("a period needs from before to")
	}
	if to.Sub(from) > LinkRetention {
		return plugin.LinkStatsPage{}, linkInvalid("a period is at most %d days", plugin.MaxLinkLifetimeDays)
	}
	afterCode, afterHour, err := parseLinkCursor(query.Cursor)
	if err != nil {
		return plugin.LinkStatsPage{}, err
	}
	rows, err := s.db.Query(ctx, `SELECT l.code,l.plugin_id,l.link_kind,l.target,l.instance_id,l.screen_id,l.expires_at,l.created_at,l.deleted_at,c.hour,c.scans
		FROM plugin_links l LEFT JOIN plugin_link_scans c ON c.code=l.code AND c.hour >= $4 AND c.hour < $5
		WHERE l.plugin_id=$1 AND ($2='' OR l.link_kind=$2) AND ($3='' OR l.code=$3)
		  AND l.created_at < $5 AND COALESCE(l.deleted_at,l.expires_at) >= $4
		  AND (l.code COLLATE "C" > $6 OR (l.code=$6 AND c.hour > $7::timestamptz))
		ORDER BY l.code COLLATE "C",c.hour LIMIT $8`, pluginID, query.Kind, query.Code, from, to, afterCode, afterHour, maxLinkStatsRows+1)
	if err != nil {
		return plugin.LinkStatsPage{}, err
	}
	defer rows.Close()
	out := plugin.LinkStatsPage{Items: []plugin.LinkStats{}}
	var lastCode, lastCursor string
	count := 0
	for rows.Next() {
		var link linkRow
		var hour *time.Time
		var scans *int64
		if err := rows.Scan(&link.code, &link.pluginID, &link.kind, &link.target, &link.instanceID, &link.screenID,
			&link.expiresAt, &link.createdAt, &link.deletedAt, &hour, &scans); err != nil {
			return plugin.LinkStatsPage{}, err
		}
		newLink := lastCode != link.code
		if count == maxLinkStatsRows || (newLink && len(out.Items) == maxLinkStatsLinks) {
			out.NextCursor = lastCursor
			break
		}
		if newLink {
			out.Items = append(out.Items, plugin.LinkStats{Link: s.publicLink(link), Hours: []plugin.LinkCount{}})
		}
		if hour != nil && scans != nil {
			stats := &out.Items[len(out.Items)-1]
			stats.Hours = append(stats.Hours, plugin.LinkCount{Hour: hour.UTC(), Scans: *scans})
			stats.Total += *scans
		}
		lastCode = link.code
		lastCursor = linkCursor(link.code, hour)
		count++
	}
	return out, rows.Err()
}

// ResolvedLink is what the public route needs to answer a code.
type ResolvedLink struct {
	Target string
}

// ResolveLink returns the stored target of a current code of an installed
// plugin that still declares its kind. count adds one scan to the hour.
func (s *Service) ResolveLink(ctx context.Context, code string, count bool) (ResolvedLink, error) {
	if !IsLinkCode(code) {
		return ResolvedLink{}, ErrLinkNotFound
	}
	row, err := scanLink(s.db.QueryRow(ctx, `SELECT `+linkColumns+` FROM plugin_links l
		WHERE code=$1 AND EXISTS(SELECT 1 FROM plugin_installations i WHERE i.plugin_id=l.plugin_id)`, code))
	if errors.Is(err, pgx.ErrNoRows) {
		return ResolvedLink{}, ErrLinkNotFound
	}
	if err != nil {
		return ResolvedLink{}, err
	}
	now := s.clock.Now().UTC()
	if row.deletedAt != nil || !row.expiresAt.After(now) {
		return ResolvedLink{}, ErrLinkNotFound
	}
	_, declared, err := s.linkKind(row.pluginID, row.kind)
	if err != nil {
		// The release that declared the kind is gone.
		return ResolvedLink{}, ErrLinkNotFound
	}
	origin, err := plugin.LinkTargetOrigin(row.target)
	if err != nil {
		return ResolvedLink{}, ErrLinkNotFound
	}
	if err := s.checkLinkOrigin(ctx, s.db, row.pluginID, declared, origin.String()); err != nil {
		if errors.Is(err, ErrLinkUnapproved) {
			return ResolvedLink{}, ErrLinkNotFound
		}
		return ResolvedLink{}, err
	}
	if count {
		if _, err := s.db.Exec(ctx, `INSERT INTO plugin_link_scans (code,hour,scans) VALUES ($1,$2,1)
			ON CONFLICT (code,hour) DO UPDATE SET scans=plugin_link_scans.scans+1`, code, now.Truncate(time.Hour)); err != nil {
			return ResolvedLink{}, err
		}
	}
	return ResolvedLink{Target: row.target}, nil
}

// LinkSummary is one link in Studio's list.
type LinkSummary struct {
	plugin.Link
	CreatedAt time.Time  `json:"createdAt"`
	DeletedAt *time.Time `json:"deletedAt,omitempty"`
	// Scans counts the retained hours.
	Scans int64 `json:"scans"`
}

// LinkKindSummary describes one declared link kind for Studio.
type LinkKindSummary struct {
	ID              string               `json:"id"`
	Title           string               `json:"title"`
	Counting        string               `json:"counting"`
	MaxLifetimeDays int                  `json:"maxLifetimeDays"`
	Operator        bool                 `json:"operator"`
	Origins         []string             `json:"origins"`
	ApprovedOrigins []ApprovedLinkOrigin `json:"approvedOrigins"`
	Links           []LinkSummary        `json:"links"`
	NextCursor      string               `json:"nextCursor,omitempty"`
}

// ApprovedLinkOrigin is an origin an operator approved for a link kind.
type ApprovedLinkOrigin struct {
	Origin     string     `json:"origin"`
	ApprovedBy *uuid.UUID `json:"approvedBy,omitempty"`
	ApprovedAt time.Time  `json:"approvedAt"`
}

// PluginLinks is Studio's view of one plugin's public links.
type PluginLinks struct {
	// PublicAddress is false when the installation has no public URL, so
	// phones off the local network cannot open a link.
	PublicAddress bool              `json:"publicAddress"`
	Kinds         []LinkKindSummary `json:"kinds"`
}

// ListLinks returns the declared link kinds of a plugin with their current
// and retired links, newest first, and their retained scan totals.
func (s *Service) ListLinks(ctx context.Context, pluginID string) (PluginLinks, error) {
	return s.ListLinksPage(ctx, pluginID, "", "")
}

// ListLinksPage returns the first page for every kind, or one kind at a cursor.
func (s *Service) ListLinksPage(ctx context.Context, pluginID, kindID, cursor string) (PluginLinks, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return PluginLinks{}, ErrPluginNotFound
	}
	if kindID != "" {
		if _, ok := hosted.manifest.LinkByID(kindID); !ok {
			return PluginLinks{}, linkInvalid("unknown link kind")
		}
	}
	afterCode, afterTime, err := parseLinkCursor(cursor)
	if err != nil {
		return PluginLinks{}, err
	}
	if cursor != "" && (kindID == "" || afterTime == nil) {
		return PluginLinks{}, linkInvalid("a list cursor needs a kind and timestamp")
	}
	out := PluginLinks{PublicAddress: s.LinkAddress("0000000000") != "", Kinds: []LinkKindSummary{}}
	for _, declared := range hosted.manifest.Links {
		if kindID != "" && declared.ID != kindID {
			continue
		}
		kind := LinkKindSummary{ID: declared.ID, Title: declared.Title, Counting: declared.Counting, MaxLifetimeDays: declared.MaxLifetimeDays,
			Operator: declared.Operator, Origins: append([]string{}, declared.Origins...), ApprovedOrigins: []ApprovedLinkOrigin{}, Links: []LinkSummary{}}
		if kind.Counting == "" {
			kind.Counting = plugin.LinkCountingTotal
		}
		origins, err := s.db.Query(ctx, `SELECT origin,approved_by,approved_at FROM plugin_link_origins WHERE plugin_id=$1 AND link_kind=$2 ORDER BY origin`, pluginID, declared.ID)
		if err != nil {
			return PluginLinks{}, err
		}
		kind.ApprovedOrigins, err = pgx.CollectRows(origins, func(row pgx.CollectableRow) (ApprovedLinkOrigin, error) {
			var origin ApprovedLinkOrigin
			err := row.Scan(&origin.Origin, &origin.ApprovedBy, &origin.ApprovedAt)
			return origin, err
		})
		if err != nil {
			return PluginLinks{}, err
		}
		rows, err := s.db.Query(ctx, `SELECT `+linkColumns+`,(SELECT COALESCE(sum(scans),0) FROM plugin_link_scans c WHERE c.code=l.code)
			FROM plugin_links l WHERE plugin_id=$1 AND link_kind=$2
			AND ($3::timestamptz IS NULL OR (created_at,code COLLATE "C") < ($3,$4))
			ORDER BY created_at DESC,code COLLATE "C" DESC LIMIT $5`,
			pluginID, declared.ID, afterTime, afterCode, maxStudioLinks+1)
		if err != nil {
			return PluginLinks{}, err
		}
		kind.Links, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (LinkSummary, error) {
			var link linkRow
			var scans int64
			if err := row.Scan(&link.code, &link.pluginID, &link.kind, &link.target, &link.instanceID, &link.screenID,
				&link.expiresAt, &link.createdAt, &link.deletedAt, &scans); err != nil {
				return LinkSummary{}, err
			}
			return LinkSummary{Link: s.publicLink(link), CreatedAt: link.createdAt, DeletedAt: link.deletedAt, Scans: scans}, nil
		})
		if err != nil {
			return PluginLinks{}, err
		}
		if len(kind.Links) > maxStudioLinks {
			kind.Links = kind.Links[:maxStudioLinks]
			last := kind.Links[len(kind.Links)-1]
			kind.NextCursor = linkCursor(last.Code, &last.CreatedAt)
		}
		out.Kinds = append(out.Kinds, kind)
	}
	return out, nil
}

// ApproveLinkOrigin lets a link kind that declares operator origins send
// people to origin.
func (s *Service) ApproveLinkOrigin(ctx context.Context, pluginID, kind, raw string, userID uuid.UUID) (ApprovedLinkOrigin, error) {
	hosted, declared, err := s.linkKind(pluginID, kind)
	if err != nil {
		return ApprovedLinkOrigin{}, err
	}
	if !declared.Operator {
		return ApprovedLinkOrigin{}, ErrLinkOriginState
	}
	origin, err := plugin.ParseOrigin(strings.TrimSpace(raw))
	if err != nil || origin.Scheme != "https" {
		return ApprovedLinkOrigin{}, linkInvalid("an approved origin is an https origin, such as https://example.org")
	}
	var out ApprovedLinkOrigin
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		if err := lockLinkKind(ctx, tx, pluginID, kind); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO plugin_link_origins (plugin_id,link_kind,origin,approved_by,approved_at) VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (plugin_id,link_kind,origin) DO UPDATE SET origin=EXCLUDED.origin RETURNING origin,approved_by,approved_at`,
			pluginID, kind, origin.String(), nullableUser(userID), s.clock.Now().UTC()).Scan(&out.Origin, &out.ApprovedBy, &out.ApprovedAt); err != nil {
			return nil, err
		}
		return nil, s.auditLink(ctx, tx, "plugin.link_origin.approved", "plugin_link_origin", pluginID, kind+" "+out.Origin, hosted.definition.Name, userID,
			map[string]any{"kind": kind, "origin": out.Origin})
	})
	return out, err
}

// RevokeLinkOrigin removes an approval and retires the current links of
// the kind that send people to the origin.
func (s *Service) RevokeLinkOrigin(ctx context.Context, pluginID, kind, raw string, userID uuid.UUID) error {
	hosted, declared, err := s.linkKind(pluginID, kind)
	if err != nil {
		return err
	}
	if !declared.Operator {
		return ErrLinkOriginState
	}
	origin, err := plugin.ParseOrigin(strings.TrimSpace(raw))
	if err != nil {
		return ErrLinkNotFound
	}
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		if err := lockLinkKind(ctx, tx, pluginID, kind); err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM plugin_link_origins WHERE plugin_id=$1 AND link_kind=$2 AND origin=$3`, pluginID, kind, origin.String())
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrLinkNotFound
		}
		rows, err := tx.Query(ctx, `SELECT code,target FROM plugin_links WHERE plugin_id=$1 AND link_kind=$2 AND deleted_at IS NULL`, pluginID, kind)
		if err != nil {
			return nil, err
		}
		var codes []string
		for rows.Next() {
			var code, target string
			if err := rows.Scan(&code, &target); err != nil {
				rows.Close()
				return nil, err
			}
			if targetOrigin, err := plugin.LinkTargetOrigin(target); err == nil && targetOrigin.String() == origin.String() {
				codes = append(codes, code)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		retired, err := tx.Exec(ctx, `UPDATE plugin_links SET deleted_at=$2 WHERE code=ANY($1) AND deleted_at IS NULL`, codes, s.clock.Now().UTC())
		if err != nil {
			return nil, err
		}
		return nil, s.auditLink(ctx, tx, "plugin.link_origin.revoked", "plugin_link_origin", pluginID, kind+" "+origin.String(), hosted.definition.Name, userID,
			map[string]any{"kind": kind, "origin": origin.String(), "retiredLinks": retired.RowsAffected()})
	})
	return err
}

func (s *Service) auditLink(ctx context.Context, tx pgx.Tx, action, resourceType, pluginID, id, name string, userID uuid.UUID, metadata map[string]any) error {
	metadata["pluginId"] = pluginID
	event := audit.Event{Action: action, ResourceType: resourceType, ResourceID: id, ResourceName: name, Metadata: metadata}
	if userID != uuid.Nil {
		actor := userID
		event.Actor = &actor
	}
	if userID == uuid.Nil || audit.SurfaceFrom(ctx) == "" {
		event.Surface = audit.SurfaceSystem
		event.ClientID = "tilecast-server"
	}
	return audit.RecordTx(ctx, tx, event)
}

// PurgeLinkHistory deletes counters older than the retention, and links
// that expired or were deleted more than the retention ago.
func (s *Service) PurgeLinkHistory(ctx context.Context) (int64, error) {
	cutoff := s.clock.Now().UTC().Add(-LinkRetention)
	scans, err := s.db.Exec(ctx, `DELETE FROM plugin_link_scans WHERE hour < $1`, cutoff)
	if err != nil {
		return 0, err
	}
	links, err := s.db.Exec(ctx, `DELETE FROM plugin_links WHERE LEAST(expires_at, COALESCE(deleted_at, expires_at)) < $1`, cutoff)
	if err != nil {
		return scans.RowsAffected(), err
	}
	return scans.RowsAffected() + links.RowsAffected(), nil
}
