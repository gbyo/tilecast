package plugin

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/config-schema/go/configschema"
)

// Moderation (docs/adr/plugin-model-v3.md, section 13a). The host owns the
// review state of untrusted input. A plugin declares a queue, submits items
// with moderation.submit@1, and receives each decision in HandleModeration.
// A person with the queue's reviewer capability decides on the generated
// Studio page.

// ModerationQueue is one declared moderation queue.
type ModerationQueue struct {
	// ID is the queue identifier that moderation.submit@1 names. It never
	// changes.
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	// Fields are the item fields, at most 16. A field that holds personal
	// data declares personal.
	Fields []configschema.Field `json:"fields"`
	// Reviewer is a plugin capability of this plugin, by its short name. A
	// person who holds it decides and takes down items.
	Reviewer string `json:"reviewer"`
	// PendingRetentionDays is how long an item waits for a decision, at
	// most 30 days. Then it expires.
	PendingRetentionDays int `json:"pendingRetentionDays"`
	// MaxPending bounds the pending items. The default is 1,000.
	MaxPending int `json:"maxPending,omitempty"`
	// Media lets an item carry images. The host fetches each one through
	// the named connection declaration.
	Media *ModerationMedia `json:"media,omitempty"`
}

// ModerationMedia names the connection that item images come through.
type ModerationMedia struct {
	Connection string `json:"connection"`
}

// Moderation bounds.
const (
	MaxModerationQueues               = 8
	MaxModerationFields               = 16
	MaxModerationMedia                = 4
	MaxModerationItemBytes            = 16 << 10
	MaxModerationItemIDLength         = 80
	MaxModerationSourceLength         = 80
	MaxModerationNoteLength           = 500
	MaxModerationPendingRetentionDays = 30
	DefaultModerationMaxPending       = 1000
	MaxModerationMaxPending           = 10000
	// MaxModerationDecisions is the most items one Studio request decides.
	MaxModerationDecisions = 50
	// ModerationContentRetention is how long the host keeps the field values
	// and media of a decided or expired item.
	ModerationContentRetention = 7 * 24 * time.Hour
)

// Moderation item states.
const (
	ModerationPending   = "pending"
	ModerationApproved  = "approved"
	ModerationRejected  = "rejected"
	ModerationExpired   = "expired"
	ModerationWithdrawn = "withdrawn"
	ModerationTakenDown = "taken_down"
)

var moderationQueueIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

// ModerationQueueByID returns a declared queue.
func (m Manifest) ModerationQueueByID(id string) (ModerationQueue, bool) {
	for _, queue := range m.Moderation {
		if queue.ID == id {
			return queue, true
		}
	}
	return ModerationQueue{}, false
}

// PendingLimit returns the queue's pending limit with the default applied.
func (q ModerationQueue) PendingLimit() int {
	if q.MaxPending == 0 {
		return DefaultModerationMaxPending
	}
	return q.MaxPending
}

func (m Manifest) validateModeration() error {
	if len(m.Moderation) > MaxModerationQueues {
		return fmt.Errorf("moderation declares %d queues; the limit is %d", len(m.Moderation), MaxModerationQueues)
	}
	connections := map[string]bool{}
	for _, connection := range m.Connections {
		connections[connection.ID] = true
	}
	seen := map[string]bool{}
	for _, queue := range m.Moderation {
		where := "moderation." + queue.ID
		if !moderationQueueIDPattern.MatchString(queue.ID) {
			return fmt.Errorf("moderation: invalid id %q", queue.ID)
		}
		if seen[queue.ID] {
			return fmt.Errorf("moderation: %q is declared twice", queue.ID)
		}
		seen[queue.ID] = true
		if err := bounded(where+".title", queue.Title, 80); err != nil {
			return err
		}
		if len(queue.Description) > 280 {
			return fmt.Errorf("%s description is longer than 280 characters", where)
		}
		if len(queue.Fields) < 1 || len(queue.Fields) > MaxModerationFields {
			return fmt.Errorf("%s needs 1 to %d fields", where, MaxModerationFields)
		}
		if err := validatePluginFields(where, queue.Fields); err != nil {
			return err
		}
		if !m.declaresCapability(queue.Reviewer) {
			return fmt.Errorf("%s reviewer %q is not a capability this plugin declares", where, queue.Reviewer)
		}
		if queue.PendingRetentionDays < 1 || queue.PendingRetentionDays > MaxModerationPendingRetentionDays {
			return fmt.Errorf("%s needs pendingRetentionDays from 1 to %d", where, MaxModerationPendingRetentionDays)
		}
		if queue.MaxPending < 0 || queue.MaxPending > MaxModerationMaxPending {
			return fmt.Errorf("%s maxPending is at most %d", where, MaxModerationMaxPending)
		}
		if queue.Media != nil && !connections[queue.Media.Connection] {
			return fmt.Errorf("%s fetches media through connection %q, which the manifest does not declare", where, queue.Media.Connection)
		}
	}
	if (len(m.Moderation) > 0) != declaresServiceName(m, "moderation.submit") {
		return fmt.Errorf("a plugin that declares moderation queues declares moderation.submit@1, and only such a plugin does")
	}
	if declaresServiceName(m, "moderation.promote") && !m.moderationHasMedia() {
		return fmt.Errorf("moderation.promote@1 needs a moderation queue with media")
	}
	return nil
}

func (m Manifest) moderationHasMedia() bool {
	for _, queue := range m.Moderation {
		if queue.Media != nil {
			return true
		}
	}
	return false
}

func (m Manifest) declaresCapability(name string) bool {
	if m.Access == nil {
		return false
	}
	for _, declared := range m.Access.Capabilities {
		if declared.Name == name {
			return true
		}
	}
	return false
}

// ModerationSubmission is the input of moderation.submit@1/submit.
type ModerationSubmission struct {
	Queue string `json:"queue"`
	// ItemID is the plugin's stable ID. A repeated ID changes nothing and
	// returns the stored item.
	ItemID   string         `json:"itemId"`
	Instance *uuid.UUID     `json:"instance,omitempty"`
	Source   string         `json:"source,omitempty"`
	Fields   map[string]any `json:"fields"`
	// Media are https addresses of images, at most 4. The host fetches
	// them through Connection, a connection record of the queue's
	// connection declaration.
	Media      []string  `json:"media,omitempty"`
	Connection uuid.UUID `json:"connection,omitempty"`
}

// ModerationItemRef names one item.
type ModerationItemRef struct {
	Queue  string `json:"queue"`
	ItemID string `json:"itemId"`
}

// ModerationItem is the state of one item as the plugin sees it.
type ModerationItem struct {
	Queue       string     `json:"queue"`
	ItemID      string     `json:"itemId"`
	State       string     `json:"state"`
	SubmittedAt time.Time  `json:"submittedAt"`
	DecidedAt   *time.Time `json:"decidedAt,omitempty"`
}

// ModerationPromotion is the input of moderation.promote@1/promote: one
// media reference of an approved item, by its position.
type ModerationPromotion struct {
	Queue  string `json:"queue"`
	ItemID string `json:"itemId"`
	Media  int    `json:"media"`
}

// PluginAsset is a private plugin asset that a feed field of type
// plugin_asset or plugin state can name.
type PluginAsset struct {
	AssetID uuid.UUID `json:"assetId"`
	SHA256  string    `json:"sha256"`
}

// Decision is one moderation decision as the hook receives it.
type Decision struct {
	Queue    string     `json:"queue"`
	ItemID   string     `json:"itemId"`
	Instance *uuid.UUID `json:"instance,omitempty"`
	Source   string     `json:"source,omitempty"`
	// Decision is approved, rejected, or taken_down.
	Decision string `json:"decision"`
	Note     string `json:"note,omitempty"`
	// Fields are the item's values. A taken_down decision after the
	// content retention has none.
	Fields map[string]any `json:"fields,omitempty"`
	// Media counts the item's imported images; promote names one by its
	// position.
	Media int `json:"media"`
	// ReviewerID is the person who decided. It is empty for a retried
	// takedown.
	ReviewerID uuid.UUID `json:"reviewerId,omitempty"`
}

// ModerationHandler is implemented by a bundled plugin that declares
// moderation queues. The host calls HandleModeration with the reviewer as
// the actor for approved and rejected, and records the decision only when
// it succeeds. A taken_down decision is recorded first and retried until
// the hook succeeds. The hook must give the same result for the same item
// again.
type ModerationHandler interface {
	HandleModeration(ctx context.Context, decision Decision) error
}

// SubmitModeration calls moderation.submit@1/submit.
func (s *Services) SubmitModeration(ctx context.Context, submission ModerationSubmission) (ModerationItem, error) {
	var out ModerationItem
	err := s.Call(ctx, "moderation.submit@1/submit", submission, &out)
	return out, err
}

// WithdrawModeration calls moderation.submit@1/withdraw. Only a pending
// item can be withdrawn.
func (s *Services) WithdrawModeration(ctx context.Context, item ModerationItemRef) (ModerationItem, error) {
	var out ModerationItem
	err := s.Call(ctx, "moderation.submit@1/withdraw", item, &out)
	return out, err
}

// PromoteModeration calls moderation.promote@1/promote. It works for an
// approved item, and inside HandleModeration for the item being approved.
func (s *Services) PromoteModeration(ctx context.Context, promotion ModerationPromotion) (PluginAsset, error) {
	var out PluginAsset
	err := s.Call(ctx, "moderation.promote@1/promote", promotion, &out)
	return out, err
}
