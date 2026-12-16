#![allow(clippy::unwrap_used)]
use player_core::{Dependencies, PlayerCore, Source};
use player_state::{OpenOptions, StateDb};
use player_types::time::{ManualClock, Timestamp};
use serde_json::{Value, json};

#[test]
fn native_selection_preserves_the_shared_schedule_corpus() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../packages/manifest-schema/schedule-fixtures.json")).unwrap();
    let fallback = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let dir = tempfile::tempdir().unwrap();
    let db = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
    let clock = ManualClock::new(Timestamp::from_unix_seconds(0).unwrap());
    let core = PlayerCore::new(Dependencies { state: db, clock: clock.clone() });
    for case in cases {
        clock.set(Timestamp::parse(case["now"].as_str().unwrap()).unwrap());
        let document = json!({"directFallbackPlaylist": {"id": fallback}, "schedules": case["schedules"]});
        let selected = core.select(&document).unwrap();
        let expected = case["expectedPlaylistId"].as_str().unwrap();
        assert_eq!(
            selected.playlist_id.unwrap().to_string(),
            if expected == "fallback" { fallback } else { expected },
            "{}",
            case["name"]
        );
        assert_eq!(
            selected.schedule_id.map(|id| id.to_string()),
            case.get("expectedScheduleId").and_then(Value::as_str).map(str::to_owned),
            "{}",
            case["name"]
        );
        assert_eq!(
            selected.source,
            if case["expectedSource"] == "schedule" { Source::Schedule } else { Source::Direct },
            "{}",
            case["name"]
        );
    }
}

/// Offline, a native Player walks its own schedule to the timeline the
/// Server forecasts for a Browser Player. The Server checks the same file in
/// apps/server/internal/playbackplan/agenda_forecast_test.go.
#[test]
fn native_selection_follows_the_shared_forecast_timeline() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../packages/manifest-schema/schedule-forecast-fixtures.json"))
            .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let db = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
    let clock = ManualClock::new(Timestamp::from_unix_seconds(0).unwrap());
    let core = PlayerCore::new(Dependencies { state: db, clock: clock.clone() });
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let fallback = case["fallbackPlaylistId"].as_str().unwrap();
        let document = json!({"directFallbackPlaylist": {"id": fallback}, "schedules": case["schedules"]});
        let from = Timestamp::parse(case["from"].as_str().unwrap()).unwrap().unix_millis();
        let until = from + 24 * 60 * 60 * 1000;
        let mut walked: Vec<(i64, i64, Option<String>, String)> = Vec::new();
        let mut at = from;
        while at < until {
            clock.set(Timestamp::from_unix_millis(at).unwrap());
            let selected = core.select(&document).unwrap();
            let end = selected.next_transition_ms.filter(|next| *next < until).unwrap_or(until);
            assert!(end > at, "{name}: no progress at {at}");
            let entry =
                (at, end, selected.schedule_id.map(|id| id.to_string()), selected.playlist_id.unwrap().to_string());
            match walked.last_mut() {
                Some(last) if last.2 == entry.2 && last.3 == entry.3 => last.1 = end,
                _ => walked.push(entry),
            }
            at = end;
        }
        let expected: Vec<(i64, i64, Option<String>, String)> = case["segments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|segment| {
                (
                    Timestamp::parse(segment["start"].as_str().unwrap()).unwrap().unix_millis(),
                    Timestamp::parse(segment["end"].as_str().unwrap()).unwrap().unix_millis(),
                    segment.get("scheduleId").and_then(Value::as_str).map(str::to_owned),
                    segment["playlistId"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        assert_eq!(walked, expected, "{name}");
    }
}
