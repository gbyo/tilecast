//! Shared native timing rules for a verified manifest: availability windows,
//! synchronized group anchors, and effective item durations.
//!
//! Edge, Android and the Windows and macOS host layer each kept a copy of
//! these rules. The copies agreed, so this module keeps their behavior. A
//! synchronized group plays the same items on the same anchor with the same
//! effective durations on every member, so every native host must compute
//! them in the same way.
use serde_json::Value;

use crate::manifest_compatibility::{ManifestIncompatibility, manifest_playlists};
use crate::schedule::{Selection, Source};

/// An `availableFrom` or `expiresAt` value is not an RFC 3339 timestamp, or
/// the window is empty. Hosts report `manifest_structure_invalid`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("availability window is invalid")]
pub struct InvalidAvailability;

/// The half-open availability window `[availableFrom, expiresAt)` of an
/// asset or playlist item, in Unix milliseconds. An absent bound is open.
pub fn availability_window(value: &Value) -> Result<(Option<i64>, Option<i64>), InvalidAvailability> {
    let parse = |key: &str| -> Result<Option<i64>, InvalidAvailability> {
        match value.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(text)) => player_types::Timestamp::parse(text)
                .map(|value| Some(value.unix_millis()))
                .map_err(|_| InvalidAvailability),
            _ => Err(InvalidAvailability),
        }
    };
    let from = parse("availableFrom")?;
    let until = parse("expiresAt")?;
    if from.zip(until).is_some_and(|(from, until)| from >= until) {
        return Err(InvalidAvailability);
    }
    Ok((from, until))
}

/// Whether `now_ms` is inside the half-open availability window.
pub fn available_at(value: &Value, now_ms: i64) -> Result<bool, InvalidAvailability> {
    let (from, until) = availability_window(value)?;
    Ok(from.is_none_or(|from| now_ms >= from) && until.is_none_or(|until| now_ms < until))
}

/// The first availability boundary after `now_ms` of any asset or playlist
/// item. Hosts re-project the presentation at that instant.
pub fn next_availability_transition(document: &Value, now_ms: i64) -> Result<Option<i64>, InvalidAvailability> {
    let mut next = None;
    let mut observe = |value: &Value| -> Result<(), InvalidAvailability> {
        let (from, until) = availability_window(value)?;
        for boundary in [from, until].into_iter().flatten().filter(|at| *at > now_ms) {
            next = Some(next.map_or(boundary, |current: i64| current.min(boundary)));
        }
        Ok(())
    };
    for asset in document.get("assets").and_then(Value::as_array).into_iter().flatten() {
        observe(asset)?;
    }
    for playlist in manifest_playlists(document) {
        for item in playlist.get("items").and_then(Value::as_array).into_iter().flatten() {
            observe(item)?;
        }
    }
    Ok(next)
}

/// A manifest's synchronized group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncGroup {
    pub id: String,
    /// The group's playback epoch, in Unix milliseconds.
    pub epoch_ms: i64,
}

/// The synchronized group of `document`, `None` when the screen is not in
/// one. A group with an empty or over-long id or an unreadable epoch is
/// [`ManifestIncompatibility::SynchronizedPlayback`]: the screen must not
/// play out of step with the other members.
pub fn sync_group(document: &Value) -> Result<Option<SyncGroup>, ManifestIncompatibility> {
    let Some(group) = document.get("syncGroup").filter(|group| !group.is_null()) else { return Ok(None) };
    let id = group
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 64)
        .ok_or(ManifestIncompatibility::SynchronizedPlayback)?;
    let epoch_ms = group
        .get("playbackEpoch")
        .and_then(Value::as_str)
        .and_then(|epoch| epoch.parse::<jiff::Timestamp>().ok())
        .ok_or(ManifestIncompatibility::SynchronizedPlayback)?
        .as_millisecond();
    Ok(Some(SyncGroup { id: id.to_owned(), epoch_ms }))
}

/// A synchronized group's timeline for one presentation: every member
/// places the same items on the same anchor with the same effective
/// durations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupTiming {
    pub group_id: String,
    /// Corrected Unix milliseconds.
    pub anchor_ms: i64,
    pub durations_ms: Vec<u64>,
}

/// The group timeline for the selected content, or `None` when the screen is
/// not in a valid synchronized group or nothing plays. A takeover, a Quick
/// Present or a schedule anchors at its own start when the selection has
/// one; direct content anchors at the group's epoch. `durations_ms` runs
/// only for a group.
pub fn group_timing(
    document: &Value,
    selection: &Selection,
    durations_ms: impl FnOnce() -> Vec<u64>,
) -> Option<GroupTiming> {
    let group = sync_group(document).ok().flatten()?;
    let durations_ms = durations_ms();
    if durations_ms.is_empty() {
        return None;
    }
    let anchor_ms = match selection.source {
        Source::Takeover | Source::QuickPresent | Source::Schedule => {
            selection.playback_anchor_ms.unwrap_or(group.epoch_ms)
        }
        Source::Direct | Source::None => group.epoch_ms,
    };
    Some(GroupTiming { group_id: group.id, anchor_ms, durations_ms })
}

/// What a host projected for one item, as far as timing needs it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProjectedItemTiming<'a> {
    /// The projected kind: `image`, `video`, `website`, `widget`, `layout`
    /// or `youtube`.
    pub kind: &'a str,
    pub duration_ms: Option<u64>,
    pub video_start_offset_ms: Option<u64>,
    pub video_end_offset_ms: Option<u64>,
}

/// The fallback duration of an item whose kind has no natural end.
pub const DEFAULT_REFERENCE_ITEM_MS: u64 = 30_000;
/// The fallback duration of an image, and of a video with no known length.
pub const DEFAULT_MEDIA_ITEM_MS: u64 = 10_000;

/// How long an item plays in a synchronized group timeline. An authored
/// duration wins; a video plays from its start offset to its end offset or
/// to the end of its asset. `item` is the manifest's playlist item and
/// `asset_duration_seconds` the length of its asset, when known.
pub fn effective_duration_ms(
    built: ProjectedItemTiming<'_>,
    item: Option<&Value>,
    asset_duration_seconds: Option<f64>,
) -> u64 {
    let authored = item.and_then(|item| item.get("durationMs")).and_then(Value::as_u64).filter(|ms| *ms > 0);
    let explicit = if built.kind == "video" { authored } else { authored.or(built.duration_ms) };
    if let Some(ms) = explicit.filter(|ms| *ms > 0) {
        return ms;
    }
    match built.kind {
        "website" | "widget" | "layout" | "youtube" => DEFAULT_REFERENCE_ITEM_MS,
        "video" => {
            let offset = |key: &str| item.and_then(|item| item.get(key)).and_then(Value::as_u64);
            let start = offset("videoStartOffsetMs").or(built.video_start_offset_ms).unwrap_or(0);
            let asset_ms = asset_duration_seconds
                .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
                .map(|seconds| (seconds * 1_000.0).round() as u64);
            match offset("videoEndOffsetMs").or(built.video_end_offset_ms).or(asset_ms) {
                Some(end) => end.saturating_sub(start).max(1),
                None => DEFAULT_MEDIA_ITEM_MS,
            }
        }
        _ => DEFAULT_MEDIA_ITEM_MS,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const EPOCH_MS: i64 = 1_772_953_200_000; // 2026-03-08T07:00:00Z

    fn selection(source: Source, anchor: Option<i64>) -> Selection {
        Selection {
            playlist_id: None,
            layout_id: None,
            schedule_id: None,
            takeover_id: None,
            source,
            next_transition_ms: None,
            playback_anchor_ms: anchor,
        }
    }

    fn timing(kind: &str) -> ProjectedItemTiming<'_> {
        ProjectedItemTiming { kind, duration_ms: None, video_start_offset_ms: None, video_end_offset_ms: None }
    }

    #[test]
    fn availability_is_half_open_and_crosses_dst_as_instants() {
        // 2026-03-08 is the New York spring-forward day: offsets change, instants do not.
        let item = json!({"availableFrom": "2026-03-08T01:30:00-05:00", "expiresAt": "2026-03-08T03:30:00-04:00"});
        let (from, until) = availability_window(&item).unwrap();
        assert_eq!(until.unwrap() - from.unwrap(), 3_600_000);
        assert!(!available_at(&item, from.unwrap() - 1).unwrap());
        assert!(available_at(&item, from.unwrap()).unwrap());
        assert!(available_at(&item, until.unwrap() - 1).unwrap());
        assert!(!available_at(&item, until.unwrap()).unwrap());
        assert!(available_at(&json!({"availableFrom": null}), 0).unwrap());
    }

    #[test]
    fn malformed_or_empty_windows_are_invalid() {
        for value in [
            json!({"availableFrom": "tomorrow"}),
            json!({"expiresAt": 5}),
            json!({"availableFrom": "2026-03-08T07:00:00Z", "expiresAt": "2026-03-08T07:00:00Z"}),
            json!({"availableFrom": "2026-03-08 07:00:00"}),
        ] {
            assert_eq!(availability_window(&value), Err(InvalidAvailability), "{value}");
        }
    }

    #[test]
    fn next_transition_is_the_nearest_future_boundary_of_assets_and_items() {
        let document = json!({
            "assets": [{"expiresAt": "2026-03-08T09:00:00Z"}],
            "playlist": {"items": [{"availableFrom": "2026-03-08T08:00:00Z"}]},
            "playlists": [{"items": [{"availableFrom": "2026-03-08T06:00:00Z"}]}]
        });
        assert_eq!(next_availability_transition(&document, EPOCH_MS).unwrap(), Some(EPOCH_MS + 3_600_000));
        assert_eq!(next_availability_transition(&document, EPOCH_MS + 2 * 3_600_000).unwrap(), None);
        assert_eq!(
            next_availability_transition(&json!({"playlist": {"items": [{"expiresAt": 1}]}}), 0),
            Err(InvalidAvailability)
        );
    }

    #[test]
    fn sync_groups_need_an_id_and_an_instant() {
        assert_eq!(sync_group(&json!({})), Ok(None));
        assert_eq!(sync_group(&json!({"syncGroup": null})), Ok(None));
        assert_eq!(
            sync_group(&json!({"syncGroup": {"id": "lobby", "playbackEpoch": "2026-03-08T02:00:00-05:00"}})),
            Ok(Some(SyncGroup { id: "lobby".into(), epoch_ms: EPOCH_MS }))
        );
        for group in [
            json!({"id": "", "playbackEpoch": "2026-03-08T07:00:00Z"}),
            json!({"id": "x".repeat(65), "playbackEpoch": "2026-03-08T07:00:00Z"}),
            json!({"id": "lobby"}),
            json!({"id": "lobby", "playbackEpoch": "soon"}),
        ] {
            assert_eq!(
                sync_group(&json!({ "syncGroup": group })),
                Err(ManifestIncompatibility::SynchronizedPlayback),
                "{group}"
            );
        }
    }

    #[test]
    fn group_anchor_follows_the_selection_source() {
        let document = json!({"syncGroup": {"id": "lobby", "playbackEpoch": "2026-03-08T07:00:00Z"}});
        let anchored = |source, anchor| group_timing(&document, &selection(source, anchor), || vec![5]).unwrap();
        for source in [Source::Takeover, Source::QuickPresent, Source::Schedule] {
            assert_eq!(anchored(source, Some(42)).anchor_ms, 42);
            assert_eq!(anchored(source, None).anchor_ms, EPOCH_MS);
        }
        for source in [Source::Direct, Source::None] {
            assert_eq!(anchored(source, Some(42)).anchor_ms, EPOCH_MS);
        }
        assert_eq!(
            anchored(Source::Direct, None),
            GroupTiming { group_id: "lobby".into(), anchor_ms: EPOCH_MS, durations_ms: vec![5] }
        );
        assert_eq!(group_timing(&document, &selection(Source::Direct, None), Vec::new), None);
        assert_eq!(group_timing(&json!({}), &selection(Source::Direct, None), || unreachable!()), None);
    }

    #[test]
    fn effective_durations_match_the_reference_player() {
        let authored = json!({"durationMs": 7_000});
        assert_eq!(effective_duration_ms(timing("image"), Some(&authored), None), 7_000);
        assert_eq!(effective_duration_ms(timing("image"), None, None), DEFAULT_MEDIA_ITEM_MS);
        for kind in ["website", "widget", "layout", "youtube"] {
            assert_eq!(effective_duration_ms(timing(kind), None, None), DEFAULT_REFERENCE_ITEM_MS);
        }
        let built = ProjectedItemTiming { duration_ms: Some(4_000), ..timing("image") };
        assert_eq!(effective_duration_ms(built, Some(&json!({"durationMs": 0})), None), 4_000);
        // A video ignores the projected default and plays its own length.
        let video = ProjectedItemTiming { duration_ms: Some(4_000), ..timing("video") };
        assert_eq!(effective_duration_ms(video, None, Some(12.3456)), 12_346);
        assert_eq!(effective_duration_ms(video, Some(&json!({"videoStartOffsetMs": 2_000})), Some(12.0)), 10_000);
        assert_eq!(
            effective_duration_ms(video, Some(&json!({"videoStartOffsetMs": 9_000, "videoEndOffsetMs": 9_000})), None),
            1
        );
        let trimmed = ProjectedItemTiming { video_end_offset_ms: Some(3_000), ..video };
        assert_eq!(effective_duration_ms(trimmed, None, Some(60.0)), 3_000);
        assert_eq!(effective_duration_ms(video, None, Some(f64::NAN)), DEFAULT_MEDIA_ITEM_MS);
        assert_eq!(effective_duration_ms(video, Some(&authored), None), 7_000);
    }
}
