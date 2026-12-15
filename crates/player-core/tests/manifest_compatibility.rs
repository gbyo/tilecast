#![allow(clippy::unwrap_used)]
//! The native manifest compatibility corpus, run against the one shared
//! check. Native hosts run the corpus's host conformance documents against
//! their own installed release profiles.
use std::collections::{BTreeMap, BTreeSet};

use player_core::{
    AssetPolicy, CompatibilityProfiles, ConnectedRendererProfile, ManifestAsset, ManifestIncompatibility,
    PackagedRendererProfile, RendererSupport, manifest_incompatibilities,
};
use player_types::Sha256Digest;
use player_types::bounded::ShortToken;
use serde_json::Value;

const CORPUS: &str = include_str!("fixtures/manifest-compatibility.json");

fn support(profile: &Value) -> RendererSupport {
    let token = |name: &str| ShortToken::new(name).unwrap();
    let versions = |key: &str| -> BTreeMap<ShortToken, u32> {
        profile[key]
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, version)| (token(name), u32::try_from(version.as_u64().unwrap()).unwrap()))
            .collect()
    };
    RendererSupport::new(
        profile["features"].as_array().unwrap().iter().map(|name| token(name.as_str().unwrap())).collect(),
        profile["presentationSchemas"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| u32::try_from(v.as_u64().unwrap()).unwrap())
            .collect::<BTreeSet<_>>(),
        versions("declarative"),
        versions("widgetComponents"),
    )
    .unwrap()
}

fn assets(case: &Value) -> Vec<ManifestAsset> {
    case.get("assets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|asset| ManifestAsset {
            asset_id: asset["assetId"].as_str().unwrap().parse().unwrap(),
            variant_id: asset["variantId"].as_str().unwrap().parse().unwrap(),
            digest: Sha256Digest::from_bytes([7; 32]),
            size_bytes: 1,
            mime_type: asset["mimeType"].as_str().unwrap().to_owned(),
            download_path: "/media/fixture".to_owned(),
            policy: AssetPolicy::Download,
        })
        .collect()
}

fn subject(reason: &ManifestIncompatibility) -> &str {
    match reason {
        ManifestIncompatibility::SynchronizedPlayback | ManifestIncompatibility::SpanViewport => "",
        ManifestIncompatibility::Plugin(subject)
        | ManifestIncompatibility::WidgetCapability(subject)
        | ManifestIncompatibility::ContentType(subject)
        | ManifestIncompatibility::Requirement(subject) => subject,
    }
}

fn reported(reasons: &[ManifestIncompatibility]) -> Vec<(String, String)> {
    reasons.iter().map(|reason| (reason.code().to_owned(), subject(reason).to_owned())).collect()
}

fn expected(case: &Value) -> Vec<(String, String)> {
    case["expect"]
        .as_array()
        .unwrap()
        .iter()
        .map(|pair| (pair[0].as_str().unwrap().to_owned(), pair[1].as_str().unwrap().to_owned()))
        .collect()
}

#[test]
fn the_shared_check_matches_the_corpus() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert!(cases.len() >= 20, "the corpus covers every rule");
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let packaged = PackagedRendererProfile(support(&corpus["profiles"][case["profile"].as_str().unwrap()]));
        let connected = case
            .get("connected")
            .and_then(Value::as_str)
            .map(|profile| ConnectedRendererProfile(support(&corpus["profiles"][profile])));
        let profiles = match &connected {
            Some(connected) => CompatibilityProfiles::Connected { packaged: &packaged, connected },
            None => CompatibilityProfiles::Packaged(&packaged),
        };
        let found = manifest_incompatibilities(&case["document"], &assets(case), profiles);
        assert_eq!(reported(&found), expected(case), "{name}");
    }
}

#[test]
fn host_conformance_documents_hold_for_the_reference_release_profile() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let packaged = PackagedRendererProfile(support(&corpus["profiles"]["release"]));
    let conformance = &corpus["hostConformance"];
    for case in conformance["acceptedByEveryNativeHost"].as_array().unwrap() {
        let found = manifest_incompatibilities(&case["document"], &[], CompatibilityProfiles::Packaged(&packaged));
        assert!(found.is_empty(), "{}: {found:?}", case["name"]);
    }
    for case in conformance["rejectedByEveryNativeHost"].as_array().unwrap() {
        let found = manifest_incompatibilities(&case["document"], &[], CompatibilityProfiles::Packaged(&packaged));
        assert_eq!(reported(&found), expected(case), "{}", case["name"]);
    }
}

#[test]
fn reason_codes_and_texts_are_stable() {
    let reasons = [
        (ManifestIncompatibility::SynchronizedPlayback, "presentation_incompatible_synchronized_playback"),
        (ManifestIncompatibility::SpanViewport, "presentation_incompatible_span"),
        (ManifestIncompatibility::Plugin("brand_bug".into()), "presentation_incompatible_plugin"),
        (ManifestIncompatibility::WidgetCapability("web.remote".into()), "presentation_incompatible_widget_capability"),
        (ManifestIncompatibility::ContentType("pdf".into()), "presentation_incompatible_content_type"),
        (ManifestIncompatibility::Requirement("web bundle".into()), "presentation_incompatible_requirement"),
    ];
    for (reason, code) in &reasons {
        assert_eq!(reason.code(), *code);
    }
    assert_eq!(reasons[2].0.to_string(), "the brand_bug plugin is not supported by this renderer");
    assert_eq!(reasons[5].0.to_string(), "the presentation requires web bundle");
}
