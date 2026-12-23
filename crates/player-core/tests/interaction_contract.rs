#![allow(clippy::unwrap_used)]
use player_core::{InteractionSession, interaction_holds_change};
use serde_json::Value;

#[test]
fn a_waiting_change_follows_the_shared_interaction_corpus() {
    let corpus: Value =
        serde_json::from_str(include_str!("../../../packages/player-contracts/fixtures/interaction.json")).unwrap();
    let cases = corpus["holds"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let session = case["sessionActive"].as_bool().unwrap().then(|| InteractionSession {
            elapsed_ms: case["sessionElapsedMs"].as_u64().unwrap(),
            max_session_seconds: case["maxSessionSeconds"].as_u64().unwrap(),
        });
        assert_eq!(
            interaction_holds_change(
                session,
                case["urgent"].as_bool().unwrap(),
                case["alreadyWaited"].as_bool().unwrap()
            ),
            case["expected"].as_bool().unwrap(),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn an_attract_loop_needs_an_unsynchronized_screen() {
    let playlist = serde_json::json!({"id": "loop", "interaction": {"startLayoutId": "start"}});
    let document = serde_json::json!({"syncGroup": null, "layouts": [{"id": "start"}]});
    assert_eq!(player_core::attract_start_layout(&document, &playlist), Some("start"));
    assert_eq!(
        player_core::attract_start_layout(&document, &serde_json::json!({"id": "loop", "interaction": null})),
        None
    );
    // The items of a loop stay display-only without the start page.
    let unavailable = serde_json::json!({"layouts": [{"id": "other"}]});
    assert_eq!(player_core::attract_start_layout(&unavailable, &playlist), Some("start"));
    let synchronized = serde_json::json!({"syncGroup": {"id": "lobby"}, "layouts": [{"id": "start"}]});
    assert_eq!(player_core::attract_start_layout(&synchronized, &playlist), None);
}
