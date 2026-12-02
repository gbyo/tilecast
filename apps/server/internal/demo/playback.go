package demo

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

// A simulated player has no renderer, so it models playback the way the
// Player Runtime sequences it: the selected presentation from the playback
// plan, and within a playlist the item whose slot contains the current
// instant. Slots are aligned to the Unix epoch, so screens that show the same
// playlist advance together, as synchronized screens do.

// nowPlaying is what a simulated screen shows at one instant.
type nowPlaying struct {
	// Source is the heartbeat selectionSource vocabulary.
	Source     string
	ScheduleID *uuid.UUID
	PlaylistID *uuid.UUID
	LayoutID   *uuid.UUID
	Revision   int64
	// Item is the playlist item on screen; nil for a directly shown Layout.
	Item      *playlists.ManifestItem
	ItemStart time.Time
	ItemEnd   time.Time
	NextPlan  *time.Time
}

// key identifies one continuous display: a new key is a new play.
func (n nowPlaying) key() string {
	key := n.Source
	if n.PlaylistID != nil {
		key += "/p/" + n.PlaylistID.String()
	}
	if n.LayoutID != nil {
		key += "/l/" + n.LayoutID.String()
	}
	if n.Item != nil {
		key += "/i/" + n.Item.ID.String() + "/" + n.ItemStart.Format(time.RFC3339Nano)
	}
	return key
}

// contentID is the presentation shown, for the frame cache.
func (n nowPlaying) empty() bool { return n.PlaylistID == nil && n.LayoutID == nil }

// selectionSources maps playback plan sources onto the heartbeat
// selectionSource vocabulary the server accepts.
var selectionSources = map[string]string{
	"schedule": "schedule", "assignment": "direct_fallback", "takeover": "takeover", "quick_present": "quick_present",
}

// selection is the presentation the plan chose and how long that holds.
type selection struct {
	Source     string
	ScheduleID *uuid.UUID
	PlaylistID *uuid.UUID
	LayoutID   *uuid.UUID
	NextPlan   *time.Time
	ValidUntil time.Time
}

// maxSelectionAge bounds how long a selection is reused without asking the
// plan again, so a configuration change in Studio shows up promptly.
const maxSelectionAge = 15 * time.Second

// selectAt asks the plan what the screen selects at an instant. Without a
// planner the direct presentation in the manifest is used, which is what a
// player with no active schedule plays.
func selectAt(ctx context.Context, planner Planner, screenID uuid.UUID, manifest *playlists.Manifest, now time.Time, maxAge time.Duration) selection {
	result := selection{ValidUntil: now.Add(maxAge)}
	if manifest == nil {
		return result
	}
	if planner != nil {
		if plan, err := planner.At(ctx, screenID, now); err == nil && plan.Selected != nil {
			result.Source = selectionSources[plan.Selected.Source]
			result.NextPlan = plan.NextEvaluationAt
			if plan.NextEvaluationAt != nil && plan.NextEvaluationAt.Before(result.ValidUntil) {
				result.ValidUntil = *plan.NextEvaluationAt
			}
			if plan.Selected.Source == "schedule" {
				result.ScheduleID = plan.Selected.SelectionID
			}
			id := plan.Selected.ContentID
			if plan.Selected.ContentType == "layout" {
				result.LayoutID = &id
			} else {
				result.PlaylistID = &id
			}
		}
	}
	if result.PlaylistID == nil && result.LayoutID == nil {
		result.Source = "direct_fallback"
		switch {
		case manifest.Playlist != nil:
			result.PlaylistID = &manifest.Playlist.ID
		case manifest.Layout != nil:
			result.LayoutID = &manifest.Layout.ID
		case manifest.DirectFallbackPlaylist != nil:
			result.PlaylistID = &manifest.DirectFallbackPlaylist.ID
		case manifest.DirectFallbackLayout != nil:
			result.LayoutID = &manifest.DirectFallbackLayout.ID
		}
	}
	return result
}

// resolve finds what a manifest presents at an instant.
func resolve(ctx context.Context, planner Planner, screenID uuid.UUID, manifest *playlists.Manifest, now time.Time) nowPlaying {
	return playingAt(manifest, selectAt(ctx, planner, screenID, manifest, now, maxSelectionAge), now)
}

// playingAt places a selection's playlist items on the clock.
func playingAt(manifest *playlists.Manifest, chosen selection, now time.Time) nowPlaying {
	if manifest == nil {
		return nowPlaying{}
	}
	result := nowPlaying{Source: chosen.Source, ScheduleID: chosen.ScheduleID, PlaylistID: chosen.PlaylistID, LayoutID: chosen.LayoutID, NextPlan: chosen.NextPlan}
	if result.PlaylistID != nil {
		playlist := manifestPlaylist(manifest, *result.PlaylistID)
		if playlist == nil {
			return nowPlaying{}
		}
		result.Revision = playlist.Revision
		item, start, end := currentItem(playlist.Items, now)
		result.Item, result.ItemStart, result.ItemEnd = item, start, end
		if item != nil && item.LayoutID != nil {
			result.LayoutID = item.LayoutID
		}
	} else if result.LayoutID != nil {
		if layout := manifestLayout(manifest, *result.LayoutID); layout != nil {
			result.Revision = layout.Revision
		}
	}
	return result
}

func manifestPlaylist(manifest *playlists.Manifest, id uuid.UUID) *playlists.ManifestPlaylist {
	for _, candidate := range []*playlists.ManifestPlaylist{manifest.Playlist, manifest.DirectFallbackPlaylist} {
		if candidate != nil && candidate.ID == id {
			return candidate
		}
	}
	for index := range manifest.Playlists {
		if manifest.Playlists[index].ID == id {
			return &manifest.Playlists[index]
		}
	}
	return nil
}

func manifestLayout(manifest *playlists.Manifest, id uuid.UUID) *playlists.ManifestLayout {
	for _, candidate := range []*playlists.ManifestLayout{manifest.Layout, manifest.DirectFallbackLayout} {
		if candidate != nil && candidate.ID == id {
			return candidate
		}
	}
	for index := range manifest.Layouts {
		if manifest.Layouts[index].ID == id {
			return &manifest.Layouts[index]
		}
	}
	return nil
}

// defaultItemDuration is the slot of an item without a duration.
const defaultItemDuration = 10 * time.Second

func itemDuration(item playlists.ManifestItem) time.Duration {
	if item.DurationMS != nil && *item.DurationMS > 0 {
		return time.Duration(*item.DurationMS) * time.Millisecond
	}
	return defaultItemDuration
}

// currentItem returns the item whose epoch-aligned slot contains now.
func currentItem(items []playlists.ManifestItem, now time.Time) (*playlists.ManifestItem, time.Time, time.Time) {
	if len(items) == 0 {
		return nil, time.Time{}, time.Time{}
	}
	var cycle time.Duration
	for _, item := range items {
		cycle += itemDuration(item)
	}
	offset := time.Duration(now.UnixNano() % int64(cycle))
	cycleStart := now.Add(-offset)
	for index := range items {
		length := itemDuration(items[index])
		if offset < length {
			start := cycleStart
			return &items[index], start, start.Add(length)
		}
		offset -= length
		cycleStart = cycleStart.Add(length)
	}
	last := len(items) - 1
	return &items[last], now, now.Add(itemDuration(items[last]))
}

// zoneItem is the item a Layout's playlist zone shows at an instant.
func zoneItem(manifest *playlists.Manifest, placement layouts.Placement, now time.Time) *playlists.ManifestItem {
	if placement.PlaylistID == nil {
		return nil
	}
	playlist := manifestPlaylist(manifest, *placement.PlaylistID)
	if playlist == nil {
		return nil
	}
	item, _, _ := currentItem(playlist.Items, now)
	return item
}
