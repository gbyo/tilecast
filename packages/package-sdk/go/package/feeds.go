package packagemanifest

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/packages/config-schema/go/configschema"
)

// FeedService is the service grant a package publishes its feeds through.
// A feed and the grant require each other.
const FeedService = "feeds.publish"

// Feed bounds of version 6. They are the bounds of a Plugin Manifest API 3
// feed, which the Server holds both declarations to. The TypeScript
// validator mirrors them.
const (
	MaxFeeds              = 8
	MaxFeedFields         = 16
	MinFeedRefreshSeconds = 60
	MaxFeedRefreshSeconds = 7 * 24 * 60 * 60
	MaxFeedValueLength    = 4096
	MaxFeedVersion        = 999
	// MaxFeedProviderIDLength bounds "<package id>.<feed id>", the stored
	// Data Source provider identity.
	MaxFeedProviderIDLength = 80
	// MaxFeedValidity is the longest time a publication of an installed
	// package stays valid. It bounds how long a Player that is offline shows
	// the data of third-party code.
	MaxFeedValidity = 72 * time.Hour
)

var (
	feedIDPattern       = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
	feedFieldKeyPattern = regexp.MustCompile(`^[a-z][A-Za-z0-9_]{0,63}$`)
)

// FeedControls are the configuration controls a feed field may use: typed
// scalars only.
var FeedControls = []string{"text", "multiline_text", "select", "number", "integer", "boolean", "date", "datetime", "url"}

// Feed declares one dataset a version 6 package publishes with
// feeds.publish@1. The host stores it, keeps it as one Data Source of the
// organization, and stops Players from showing it after it expires. An
// installed feed is an organization dataset of typed scalar fields: it has
// no instances, images, operator overrides, or personal fields.
type Feed struct {
	ID string `json:"id"`
	// Version changes when the fields change.
	Version     IntegerNum `json:"version"`
	Title       string     `json:"title"`
	Description string     `json:"description,omitempty"`
	// ExpectedRefreshSeconds is how often the package publishes. A dataset
	// with no publication for twice this time is late in Content Health.
	ExpectedRefreshSeconds IntegerNum           `json:"expectedRefreshSeconds"`
	Fields                 []configschema.Field `json:"fields"`
}

// ProviderID is the Data Source provider identity of the feed.
func (f Feed) ProviderID(packageID string) string { return packageID + "." + f.ID }

// FeedByID returns the declaration with id.
func (m Manifest) FeedByID(id string) (Feed, bool) {
	for _, feed := range m.Feeds {
		if feed.ID == id {
			return feed, true
		}
	}
	return Feed{}, false
}

// validateFeeds checks the version 6 feed declarations. A feed is useful
// only through feeds.publish@1, and that service publishes only a declared
// feed, so each requires the other.
func validateFeeds(m Manifest) error {
	granted := m.Capabilities != nil && slices.ContainsFunc(m.Capabilities.Services, func(grant ServiceGrant) bool { return grant.ID == FeedService })
	if m.APIVersion < 6 {
		if m.Feeds != nil {
			return fmt.Errorf("package manifest: feeds require apiVersion 6")
		}
		if granted {
			return fmt.Errorf("package manifest: the %s service grant requires apiVersion 6", FeedService)
		}
		return nil
	}
	if m.Feeds != nil && len(m.Feeds) == 0 {
		return fmt.Errorf("package manifest: feeds must hold 1 to %d declarations", MaxFeeds)
	}
	if len(m.Feeds) > 0 && m.Runtime == nil {
		return fmt.Errorf("package manifest: feeds require a runtime module")
	}
	if len(m.Feeds) > 0 && !granted {
		return fmt.Errorf("package manifest: feeds require the %s service grant", FeedService)
	}
	if granted && len(m.Feeds) == 0 {
		return fmt.Errorf("package manifest: the %s service grant requires at least one feed", FeedService)
	}
	if len(m.Feeds) > MaxFeeds {
		return fmt.Errorf("package manifest: feeds must hold 1 to %d declarations", MaxFeeds)
	}
	seen := make(map[string]bool, len(m.Feeds))
	for _, feed := range m.Feeds {
		if !feedIDPattern.MatchString(feed.ID) {
			return fmt.Errorf("package manifest: feed id %q must be a lowercase identity such as screens", feed.ID)
		}
		if seen[feed.ID] {
			return fmt.Errorf("package manifest: feed ids must be unique")
		}
		seen[feed.ID] = true
		provider := feed.ProviderID(m.PackageID)
		if len(provider) > MaxFeedProviderIDLength {
			return fmt.Errorf("package manifest: feed %q has a Data Source provider identity %q longer than %d characters", feed.ID, provider, MaxFeedProviderIDLength)
		}
		// A Data Source provider starts with a letter, so a package whose ID
		// starts with a digit cannot declare feeds.
		if provider[0] < 'a' || provider[0] > 'z' {
			return fmt.Errorf("package manifest: feed %q has a Data Source provider identity %q; feeds need a package id that starts with a lowercase letter", feed.ID, provider)
		}
		if feed.Version < 1 || feed.Version > MaxFeedVersion {
			return fmt.Errorf("package manifest: feed %q version must be 1 to %d", feed.ID, MaxFeedVersion)
		}
		if !boundedText(feed.Title, 80) {
			return fmt.Errorf("package manifest: feed %q title must be 1 to 80 characters", feed.ID)
		}
		if feed.Description != "" && !boundedText(feed.Description, 280) {
			return fmt.Errorf("package manifest: feed %q description must be 1 to 280 characters", feed.ID)
		}
		if feed.ExpectedRefreshSeconds < MinFeedRefreshSeconds || feed.ExpectedRefreshSeconds > MaxFeedRefreshSeconds {
			return fmt.Errorf("package manifest: feed %q expectedRefreshSeconds must be %d to %d", feed.ID, MinFeedRefreshSeconds, MaxFeedRefreshSeconds)
		}
		if len(feed.Fields) < 1 || len(feed.Fields) > MaxFeedFields {
			return fmt.Errorf("package manifest: feed %q must hold 1 to %d fields", feed.ID, MaxFeedFields)
		}
		for _, field := range feed.Fields {
			if !feedFieldKeyPattern.MatchString(field.Key) {
				return fmt.Errorf("package manifest: feed %q field key %q must start with a lowercase letter and hold letters, digits, and underscores", feed.ID, field.Key)
			}
			if strings.TrimSpace(field.Label) == "" || !boundedText(field.Label, 80) {
				return fmt.Errorf("package manifest: feed %q field %q label must be 1 to 80 characters", feed.ID, field.Key)
			}
			if !slices.Contains(FeedControls, field.Control) {
				return fmt.Errorf("package manifest: feed %q field %q uses control %q; a feed field is %s", feed.ID, field.Key, field.Control, strings.Join(FeedControls, ", "))
			}
			if field.Default != nil {
				return fmt.Errorf("package manifest: feed %q field %q has a default; a publication supplies every value", feed.ID, field.Key)
			}
			if (field.Control == "text" || field.Control == "multiline_text") && (field.MaxLength < 1 || field.MaxLength > MaxFeedValueLength) {
				return fmt.Errorf("package manifest: feed %q field %q needs a maxLength of 1 to %d", feed.ID, field.Key, MaxFeedValueLength)
			}
		}
		if err := configschema.ValidateFields(feed.Fields, configschema.ProfilePackage); err != nil {
			return fmt.Errorf("package manifest: feed %q: %v", feed.ID, err)
		}
	}
	return nil
}
