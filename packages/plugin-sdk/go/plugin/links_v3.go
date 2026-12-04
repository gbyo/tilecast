package plugin

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Public links (docs/adr/plugin-model-v3.md, section 8a). A plugin declares a
// link kind; links.create@1 stores a target address with a short code, and
// the host answers GET /api/v1/links/{code} with 303 to that address. No
// plugin code runs for a scan.

// LinkDeclaration is one kind of public link.
type LinkDeclaration struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// Origins are the https origins a target may use. Operator is the
	// alternative: an Owner or Administrator approves the origins in Studio.
	Origins  []string `json:"origins,omitempty"`
	Operator bool     `json:"operator,omitempty"`
	// Counting is "total" for one code per target, or "screen" for one code
	// per target and screen.
	Counting string `json:"counting"`
	// MaxLifetimeDays bounds a link's expiry, at most 400 days.
	MaxLifetimeDays int `json:"maxLifetimeDays"`
}

// Link counting granularities.
const (
	LinkCountingTotal  = "total"
	LinkCountingScreen = "screen"
)

// Link bounds.
const (
	MaxLinkKinds        = 8
	MaxLinkLifetimeDays = 400
	MaxLinkOrigins      = 8
	MaxLinkTargetLength = 2048
)

var linkIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

// LinkByID returns a declared link kind.
func (m Manifest) LinkByID(id string) (LinkDeclaration, bool) {
	for _, declared := range m.Links {
		if declared.ID == id {
			return declared, true
		}
	}
	return LinkDeclaration{}, false
}

func (m Manifest) validateLinks() error {
	if len(m.Links) > MaxLinkKinds {
		return fmt.Errorf("links declares %d kinds; the limit is %d", len(m.Links), MaxLinkKinds)
	}
	seen := map[string]bool{}
	for _, link := range m.Links {
		where := "links." + link.ID
		if !linkIDPattern.MatchString(link.ID) {
			return fmt.Errorf("links: invalid id %q", link.ID)
		}
		if seen[link.ID] {
			return fmt.Errorf("links: %q is declared twice", link.ID)
		}
		seen[link.ID] = true
		if err := bounded(where+".title", link.Title, 80); err != nil {
			return err
		}
		if link.Operator == (len(link.Origins) > 0) {
			return fmt.Errorf("%s declares fixed origins or operator, exactly one", where)
		}
		if len(link.Origins) > MaxLinkOrigins {
			return fmt.Errorf("%s declares %d origins; the limit is %d", where, len(link.Origins), MaxLinkOrigins)
		}
		origins := map[string]bool{}
		for _, raw := range link.Origins {
			origin, err := ParseCanonicalOrigin(raw)
			if err != nil {
				return fmt.Errorf("%s: %w", where, err)
			}
			if origin.Scheme != "https" {
				return fmt.Errorf("%s: origin %s is not https", where, raw)
			}
			if origins[raw] {
				return fmt.Errorf("%s: origin %s is declared twice", where, raw)
			}
			origins[raw] = true
		}
		switch link.Counting {
		case LinkCountingTotal, LinkCountingScreen:
		default:
			return fmt.Errorf("%s has unknown counting %q", where, link.Counting)
		}
		if link.MaxLifetimeDays < 1 || link.MaxLifetimeDays > MaxLinkLifetimeDays {
			return fmt.Errorf("%s needs maxLifetimeDays from 1 to %d", where, MaxLinkLifetimeDays)
		}
	}
	if (len(m.Links) > 0) != declaresServiceName(m, "links.create") {
		return fmt.Errorf("a plugin that declares links declares links.create@1, and only such a plugin does")
	}
	if declaresServiceName(m, "links.stats") && len(m.Links) == 0 {
		return fmt.Errorf("links.stats@1 needs a declared link kind")
	}
	return nil
}

// LinkTargetOrigin checks a link target: an absolute https address without
// credentials or a fragment, within the length bound. It returns the
// target's canonical origin.
func LinkTargetOrigin(target string) (Origin, error) {
	if len(target) == 0 || len(target) > MaxLinkTargetLength {
		return Origin{}, fmt.Errorf("a link target is 1 to %d characters", MaxLinkTargetLength)
	}
	parsed, err := url.Parse(target)
	if err != nil || !parsed.IsAbs() || parsed.Scheme != "https" || parsed.Host == "" {
		return Origin{}, fmt.Errorf("a link target is an absolute https address")
	}
	if parsed.User != nil || parsed.Fragment != "" || strings.ContainsAny(target, " \t\r\n") {
		return Origin{}, fmt.Errorf("a link target has no credentials, fragment, or white space")
	}
	return OriginOf(parsed)
}

// LinkCreate is the input of links.create@1/create.
type LinkCreate struct {
	Kind   string `json:"kind"`
	Target string `json:"target"`
	// InstanceID optionally ties the link to an instance of the plugin.
	InstanceID *uuid.UUID `json:"instanceId,omitempty"`
	// ScreenID is required for a "screen" link kind and refused otherwise.
	ScreenID *uuid.UUID `json:"screenId,omitempty"`
	// ExpiresAt defaults to the kind's maximum lifetime and cannot pass it.
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

// Link is one public link.
type Link struct {
	Code       string     `json:"code"`
	Kind       string     `json:"kind"`
	Target     string     `json:"target"`
	InstanceID *uuid.UUID `json:"instanceId,omitempty"`
	ScreenID   *uuid.UUID `json:"screenId,omitempty"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	// URL is the public address a QR code contains. It is empty when the
	// installation has no public URL.
	URL string `json:"url"`
}

// LinkStatsQuery is the input of links.stats@1/get.
type LinkStatsQuery struct {
	Kind   string    `json:"kind,omitempty"`
	Code   string    `json:"code,omitempty"`
	From   time.Time `json:"from"`
	To     time.Time `json:"to"`
	Cursor string    `json:"cursor,omitempty"`
}

// LinkStatsPage contains a bounded portion of a scan report. Use NextCursor
// with the same filters until it is empty.
type LinkStatsPage struct {
	Items      []LinkStats `json:"items"`
	NextCursor string      `json:"nextCursor,omitempty"`
}

// LinkStats are the scans of one link on this page. A link may span pages.
type LinkStats struct {
	Link  Link        `json:"link"`
	Total int64       `json:"total"`
	Hours []LinkCount `json:"hours"`
}

// LinkCount is the scans of one link in one hour.
type LinkCount struct {
	Hour  time.Time `json:"hour"`
	Scans int64     `json:"scans"`
}

// CreateLink calls links.create@1/create. The same kind, target, instance,
// and screen return the same code while it is current.
func (s *Services) CreateLink(ctx context.Context, input LinkCreate) (Link, error) {
	var out Link
	err := s.Call(ctx, "links.create@1/create", input, &out)
	return out, err
}

// DeleteLink calls links.create@1/delete. A deleted code answers the 404
// page.
func (s *Services) DeleteLink(ctx context.Context, code string) error {
	return s.Call(ctx, "links.create@1/delete", map[string]string{"code": code}, nil)
}

// LinkStats calls links.stats@1/get.
func (s *Services) LinkStats(ctx context.Context, query LinkStatsQuery) (LinkStatsPage, error) {
	var out LinkStatsPage
	err := s.Call(ctx, "links.stats@1/get", query, &out)
	return out, err
}
