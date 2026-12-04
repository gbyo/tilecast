package plugins

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplelinks"
)

// A public link stores its target with a random code. The same kind,
// target, instance, and screen return the same code; a request counts one
// scan in its hour; expiry, deletion, removal, and retention end it.
func TestPublicLinks(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_links, plugin_link_origins CASCADE`); err != nil {
			t.Fatal(err)
		}
		clock := &steppedClock{now: time.Date(2026, 12, 4, 10, 15, 0, 0, time.UTC)}
		service := NewService(env.pool, nil, WithPlugins(samplelinks.New()), WithClock(clock), WithPublicURL("https://signs.example.org/"))
		if _, _, err := service.Install(env.ctx, samplelinks.ID, env.userID); err != nil {
			t.Fatal(err)
		}

		signup := plugin.LinkCreate{Kind: "signup", Target: "https://forms.example.org/volunteer?from=lobby"}
		first, err := service.CreateLink(env.ctx, samplelinks.ID, signup)
		if err != nil {
			t.Fatal(err)
		}
		if !IsLinkCode(first.Code) || first.URL != "https://signs.example.org/api/v1/links/"+first.Code {
			t.Fatalf("link = %+v", first)
		}
		if want := clock.Now().Add(30 * 24 * time.Hour); !first.ExpiresAt.Equal(want) {
			t.Fatalf("expiry = %v, want the kind's maximum %v", first.ExpiresAt, want)
		}
		again, err := service.CreateLink(env.ctx, samplelinks.ID, signup)
		if err != nil || again.Code != first.Code {
			t.Fatalf("same link = %+v, %v; want code %s", again, err, first.Code)
		}

		for name, input := range map[string]plugin.LinkCreate{
			"other origin":     {Kind: "signup", Target: "https://evil.example.net/"},
			"plain http":       {Kind: "signup", Target: "http://forms.example.org/"},
			"screen on total":  {Kind: "signup", Target: "https://forms.example.org/", ScreenID: &env.screenID},
			"no screen":        {Kind: "partner", Target: "https://partner.example.org/"},
			"unknown kind":     {Kind: "missing", Target: "https://forms.example.org/"},
			"too long":         {Kind: "signup", Target: "https://forms.example.org/", ExpiresAt: ptr(clock.Now().Add(31 * 24 * time.Hour))},
			"past":             {Kind: "signup", Target: "https://forms.example.org/", ExpiresAt: ptr(clock.Now().Add(-time.Minute))},
			"foreign instance": {Kind: "signup", Target: "https://forms.example.org/", InstanceID: ptr(uuid.New())},
		} {
			if _, err := service.CreateLink(env.ctx, samplelinks.ID, input); !errors.Is(err, ErrLinkInvalid) && !errors.Is(err, ErrLinkUnapproved) {
				t.Errorf("%s: %v", name, err)
			}
		}

		// An operator origin needs approval, and revoking it retires links.
		partner := plugin.LinkCreate{Kind: "partner", Target: "https://Partner.Example.org:443/join", ScreenID: &env.screenID}
		if _, err := service.CreateLink(env.ctx, samplelinks.ID, partner); !errors.Is(err, ErrLinkUnapproved) {
			t.Fatalf("unapproved operator origin: %v", err)
		}
		if _, err := service.ApproveLinkOrigin(env.ctx, samplelinks.ID, "signup", "https://x.example.org", env.userID); !errors.Is(err, ErrLinkOriginState) {
			t.Fatalf("approved an origin for a fixed kind: %v", err)
		}
		if _, err := service.ApproveLinkOrigin(env.ctx, samplelinks.ID, "partner", "HTTPS://Partner.Example.org:443", env.userID); err != nil {
			t.Fatal(err)
		}
		partnerLink, err := service.CreateLink(env.ctx, samplelinks.ID, partner)
		if err != nil {
			t.Fatal(err)
		}

		// Requests count by hour; the dedupe window is the route's job.
		for range 3 {
			resolved, err := service.ResolveLink(env.ctx, first.Code, true)
			if err != nil || resolved.Target != signup.Target {
				t.Fatalf("resolve = %+v, %v", resolved, err)
			}
		}
		if _, err := service.ResolveLink(env.ctx, first.Code, false); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(time.Hour))
		if _, err := service.ResolveLink(env.ctx, first.Code, true); err != nil {
			t.Fatal(err)
		}
		stats, err := service.LinkStats(env.ctx, samplelinks.ID, plugin.LinkStatsQuery{Kind: "signup", From: clock.Now().Add(-48 * time.Hour), To: clock.Now().Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
		if len(stats.Items) != 1 || stats.Items[0].Total != 4 || len(stats.Items[0].Hours) != 2 || stats.Items[0].Hours[0].Scans != 3 {
			t.Fatalf("stats = %+v", stats)
		}
		if _, err := service.LinkStats(env.ctx, samplelinks.ID, plugin.LinkStatsQuery{From: clock.Now().Add(-401 * 24 * time.Hour), To: clock.Now()}); !errors.Is(err, ErrLinkInvalid) {
			t.Fatalf("a period longer than the retention: %v", err)
		}

		if err := service.RevokeLinkOrigin(env.ctx, samplelinks.ID, "partner", "https://partner.example.org", env.userID); err != nil {
			t.Fatal(err)
		}
		if _, err := service.ResolveLink(env.ctx, partnerLink.Code, true); !errors.Is(err, ErrLinkNotFound) {
			t.Fatalf("a link to a revoked origin still resolves: %v", err)
		}

		// Expiry ends a link, and a new request for it gets a new code.
		clock.Set(first.ExpiresAt)
		if _, err := service.ResolveLink(env.ctx, first.Code, true); !errors.Is(err, ErrLinkNotFound) {
			t.Fatalf("an expired link resolves: %v", err)
		}
		renewed, err := service.CreateLink(env.ctx, samplelinks.ID, signup)
		if err != nil || renewed.Code == first.Code {
			t.Fatalf("renewed = %+v, %v", renewed, err)
		}
		if err := service.DeleteLink(env.ctx, samplelinks.ID, renewed.Code, env.userID); err != nil {
			t.Fatal(err)
		}
		if err := service.DeleteLink(env.ctx, samplelinks.ID, renewed.Code, env.userID); !errors.Is(err, ErrLinkNotFound) {
			t.Fatalf("second delete: %v", err)
		}
		if _, err := service.ResolveLink(env.ctx, renewed.Code, true); !errors.Is(err, ErrLinkNotFound) {
			t.Fatalf("a deleted link resolves: %v", err)
		}

		listed, err := service.ListLinks(env.ctx, samplelinks.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !listed.PublicAddress || len(listed.Kinds) != 2 || len(listed.Kinds[0].Links) != 2 || listed.Kinds[0].Links[1].Scans != 4 {
			t.Fatalf("list = %+v", listed)
		}

		// Removal keeps the counters but the code answers 404.
		third, err := service.CreateLink(env.ctx, samplelinks.ID, plugin.LinkCreate{Kind: "signup", Target: "https://forms.example.org/other"})
		if err != nil {
			t.Fatal(err)
		}
		if err := service.Remove(env.ctx, samplelinks.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if _, err := service.ResolveLink(env.ctx, third.Code, true); !errors.Is(err, ErrLinkNotFound) {
			t.Fatalf("a removed plugin's link resolves: %v", err)
		}
		var kept int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM plugin_link_scans`).Scan(&kept); err != nil || kept != 2 {
			t.Fatalf("counters after removal = %d, %v", kept, err)
		}

		// Retention deletes counters and ended links after 400 days.
		clock.Set(third.ExpiresAt.Add(LinkRetention + time.Hour))
		if _, err := service.PurgeLinkHistory(env.ctx); err != nil {
			t.Fatal(err)
		}
		var links, scans int
		if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT count(*) FROM plugin_links),(SELECT count(*) FROM plugin_link_scans)`).Scan(&links, &scans); err != nil {
			t.Fatal(err)
		}
		if links != 0 || scans != 0 {
			t.Fatalf("after retention: %d links, %d scan rows", links, scans)
		}
	})
}

func ptr[T any](value T) *T { return &value }
