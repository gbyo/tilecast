use serde_json::json;
use tilecast_package_guest::{CallError, http, settings};

#[test]
fn settings_read_values_and_secret_states() {
    let document: settings::Settings = serde_json::from_value(json!({
        "values": {"github": "6f1c2d4e-0000-4000-8000-000000000001", "repositories": ["example/signs", 3, "example/docs"]},
        "secrets": {"token": "set", "spare": "not_set"},
        "revision": 4
    }))
    .unwrap();
    assert_eq!(document.string("github"), Some("6f1c2d4e-0000-4000-8000-000000000001"));
    assert_eq!(document.strings("repositories"), vec!["example/signs", "example/docs"]);
    assert!(document.secret_is_set("token"));
    assert!(!document.secret_is_set("spare"));
    assert!(!document.secret_is_set("absent"));
    assert_eq!(document.revision, 4);
    // A secret value is never part of the document.
    assert!(document.string("token").is_none());
}

#[test]
fn a_request_names_a_secret_and_never_holds_it() {
    let request = http::Request::get("conn-1", "/repos/example/signs")
        .header("Accept", "application/vnd.github+json")
        .secret_header("Authorization", "token", "Bearer ");
    let wire: serde_json::Value = serde_json::from_slice(&http::encode(&request).unwrap()).unwrap();
    assert_eq!(
        wire,
        json!({
            "connection": "conn-1", "method": "GET", "url": "/repos/example/signs",
            "headers": [
                {"name": "Accept", "value": "application/vnd.github+json"},
                {"name": "Authorization", "secret": {"scope": "organization", "key": "token", "prefix": "Bearer "}}
            ]
        })
    );
    assert!(wire.get("body").is_none());
}

#[test]
fn responses_decode_base64_bodies_and_refusals() {
    let response =
        http::decode(br#"{"ok":true,"data":{"status":200,"headers":{"Etag":["\"a\""]},"body":"eyJvayI6dHJ1ZX0="}}"#)
            .unwrap();
    assert!(response.ok());
    assert_eq!(response.body, br#"{"ok":true}"#);
    assert_eq!(response.header("etag"), Some("\"a\""));
    let empty = http::decode(br#"{"ok":true,"data":{"status":304,"headers":{},"body":null}}"#).unwrap();
    assert!(!empty.ok());
    assert!(empty.body.is_empty());
    match http::decode(br#"{"ok":false,"error":{"code":"method_not_declared","message":"no"}}"#) {
        Err(CallError::Domain(error)) => assert_eq!(error.code, "method_not_declared"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn package_bounds_match_the_server() {
    // The Server's room for one answer: 64 KiB of headers escaped as six
    // bytes each plus 8 KiB of structure, around a base64 body.
    assert_eq!(http::MAX_ANSWER_BYTES, (1usize << 20).div_ceil(3) * 4 + 6 * (64 << 10) + (8 << 10));
    assert_eq!(http::REQUEST, "http.fetch@1/request");
    assert_eq!(settings::GET, "settings.read@1/get");
}
