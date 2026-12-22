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
