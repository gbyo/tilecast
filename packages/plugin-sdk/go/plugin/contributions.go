package plugin

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// Status is the plugin-specific part of a catalog entry. Installed,
// configured, and active are separate questions, and the core answers the
// first one: a plugin reports only what its own data says.
type Status struct {
	// Configured means the plugin has been set up at all.
	Configured bool
	// Active means the plugin is doing something right now.
	Active bool
	// InstanceCount is the number of the plugin's instances, in the manifest's
	// instanceNoun.
	InstanceCount int
	// Attention holds bounded, advisory notes. They never block installation
	// or configuration.
	Attention []Attention
}

type Attention struct {
	Code    string
	Message string
}

// Resolution tells Studio what an operator does about a removal blocker.
type Resolution string

const (
	// ResolveDelete: delete the resources through the plugin's own page.
	ResolveDelete Resolution = "delete"
	// ResolveDisable: switch the resource off rather than deleting it.
	ResolveDisable Resolution = "disable"
	// ResolveWait: the resource clears by itself once other blockers are gone.
	ResolveWait Resolution = "wait"
)

// Blocker is one kind of plugin-owned resource that still exists.
type Blocker struct {
	Kind       string
	Count      int
	Singular   string
	Plural     string
	Resolution Resolution
}

// Label is the noun for Count.
func (b Blocker) Label() string {
	if b.Count == 1 {
		return b.Singular
	}
	return b.Plural
}

// ManifestEntry is one element of the Player manifest's discriminated
// `plugins` array. Config is marshalled as the entry's `config` object.
type ManifestEntry struct {
	ID      uuid.UUID `json:"id"`
	Type    string    `json:"type"`
	Version int       `json:"version"`
	Config  any       `json:"config"`
}

// PlayerState is one Plugin API v2 state value for a Player. State is
// marshalled as a JSON object; it must be small, bounded, and free of
// configuration a Player does not need, because it is cached offline.
type PlayerState struct {
	// ID is the stable identity of the plugin's instance.
	ID uuid.UUID
	// Type and Version name a declared player.state entry.
	Type    string
	Version int
	State   any
	// Media lists verified media variants the state uses. Players download
	// and verify them, and player.media@1 addresses only these.
	Media []MediaRef
	// PluginAssets lists private plugin assets of this plugin the state
	// uses, for example ones that moderation.promote@1 created. The Server
	// resolves each to a media variant of the entry, and drops one that was
	// revoked or discarded. They count toward MaxPlayerStateMedia.
	PluginAssets []uuid.UUID
	// Fonts lists organization font library families the state uses. The
	// Server resolves each ID to its faces (verified downloads) and a
	// family that was removed is dropped, so the Player's player.fonts@1
	// binding answers null and the plugin keeps its own fallback face.
	Fonts []uuid.UUID
	// ValidUntil, when set, is enforced by the Player on its corrected clock.
	ValidUntil *time.Time
}

// FontRef names one organization font library family. Family and Faces are
// set by the Server when it resolves the reference for the manifest; a
// plugin sets only ID.
type FontRef struct {
	ID     uuid.UUID  `json:"id"`
	Family string     `json:"family,omitempty"`
	Faces  []FontFace `json:"faces,omitempty"`
}

// FontFace is one verified font file of a family.
type FontFace struct {
	AssetID      uuid.UUID `json:"assetId"`
	VariantID    uuid.UUID `json:"variantId"`
	Style        string    `json:"style"`
	WeightMin    int       `json:"weightMin"`
	WeightMax    int       `json:"weightMax"`
	UnicodeRange string    `json:"unicodeRange,omitempty"`
}

// MediaRef names one media variant.
type MediaRef struct {
	AssetID   uuid.UUID `json:"assetId"`
	VariantID uuid.UUID `json:"variantId"`
}

// DemoSeeder contributes sample data to Demo Mode, the disposable, pre-seeded
// installation used for development, screenshots, and browser tests. The host
// installs the plugin before it calls SeedDemo, and never calls it outside
// Demo Mode.
type DemoSeeder interface {
	SeedDemo(ctx context.Context, demo Demo) error
}

// Demo describes the demo installation a plugin seeds into.
type Demo struct {
	// Scenario is the demo scenario's name.
	Scenario string
	// OwnerID is the demo Owner, used as the author of seeded data.
	OwnerID uuid.UUID
	// Timezone is the scenario's IANA timezone.
	Timezone string
	// Locations are the scenario's locations by stable name, for example
	// "high_school". A plugin skips a location the scenario does not have.
	Locations map[string]uuid.UUID
}
