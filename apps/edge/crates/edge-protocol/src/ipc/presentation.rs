//! The prepared presentation a renderer is asked to show.
//!
//! This is the renderer contract of the shared trusted web runtime (today the
//! DOM runtime in `apps/player-linux/src/renderer`, loaded unmodified by the
//! WPE host). Field names and meanings match that runtime's
//! `RendererPresentation`/`RendererItem`, so behavior established by the
//! reference implementation carries over exactly.
//!
//! # Media references
//!
//! Every media reference anywhere in a presentation (item `src`, layout zone
//! images, render-tree image nodes, plugin assets) is a **content URI**:
//!
//! ```text
//! tcmedia://sha256/<64 lowercase hex>
//! ```
//!
//! and every digest used must be listed in the activation's `content`.
//! [`validate_content_references`] enforces both. Renderer hosts implement the
//! `tcmedia` scheme by resolving the digest in the daemon's content store;
//! they never accept a path. The legacy `tcmedia://variant/<asset>/<variant>`
//! form is not valid on this protocol.
//!
//! The daemon only activates a presentation whose content objects are all
//! verified and pinned in the CAS, so a renderer never sees partial bytes.
//!
//! Nested render payloads (`widget`, `layout`, `viewport`, `website`) are
//! carried as bounded JSON whose schema is owned by the web runtime's render
//! tree (`apps/player-linux/src/core/render-tree.ts`). The daemon validates
//! their media references and size, not their inner structure.

use serde::{Deserialize, Serialize};

use crate::airplay::{AirplayPin, ReceiverName, SessionId as AirplaySessionId};
use crate::bounded::{SafeText, ShortToken};
use crate::digest::Sha256Digest;

pub const CONTENT_URI_PREFIX: &str = "tcmedia://sha256/";
pub const MAX_ITEMS: usize = 500;
pub const MAX_CONTENT_REFS: usize = 1024;

/// Builds the content URI for a digest.
pub fn content_uri(digest: &Sha256Digest) -> String {
    format!("{CONTENT_URI_PREFIX}{}", digest.to_hex())
}

/// Parses a content URI. Returns `None` for anything that is not exactly
/// `tcmedia://sha256/<digest>`.
pub fn parse_content_uri(value: &str) -> Option<Sha256Digest> {
    value.strip_prefix(CONTENT_URI_PREFIX).and_then(|hex| Sha256Digest::parse(hex).ok())
}

/// One immutable object a presentation uses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContentRef {
    pub sha256: Sha256Digest,
    pub size_bytes: u64,
    pub mime_type: SafeText<127>,
}

/// One verified sandbox-frame document a presentation executes. The digest
/// selects bytes from the frame domain; the package pair identifies the
/// frame-table entry the Runtime joins. Frames are always documents; the
/// serving layer names `text/html` itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrameRef {
    #[serde(default, skip_serializing_if = "player_types::frames::FrameKind::is_widget")]
    pub kind: player_types::frames::FrameKind,
    pub package_id: SafeText<128>,
    pub package_digest: Sha256Digest,
    pub sha256: Sha256Digest,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    Image,
    Video,
    Website,
    Widget,
    Layout,
    Youtube,
}

/// A playlist item, mirroring the web runtime's `RendererItem`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresentationItem {
    pub id: SafeText<160>,
    pub kind: ItemKind,
    pub src: SafeText<2048>,
    pub duration_ms: Option<u64>,
    pub fit_mode: ShortToken,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<ShortToken>,
    pub audio_enabled: bool,
    pub volume: f64,
    pub video_start_offset_ms: Option<u64>,
    pub video_end_offset_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widget: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<serde_json::Value>,
}

/// Renderer features a presentation needs beyond what its item kinds say.
///
/// The daemon's projection knows what a presentation needs (a Widget item
/// whose server-compiled presentation is `kind: "web"`, a Layout with a web
/// Widget placement) and records it here, so the renderer never infers it
/// from provider names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresentationFeature {
    RemoteWebV1,
    Website,
    Youtube,
    SpanViewportV1,
}

impl PresentationFeature {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RemoteWebV1 => "remote-web-v1",
            Self::Website => "website",
            Self::Youtube => "youtube",
            Self::SpanViewportV1 => "span-viewport-v1",
        }
    }
}

/// Fields shared by the idle, disabled and unavailable status surfaces.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusSurface {
    pub title: SafeText<120>,
    pub message: SafeText<480>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<SafeText<32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<SafeText<32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_src: Option<SafeText<128>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer_text: Option<SafeText<240>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<SafeText<120>>,
}

/// Phone setup on the setup surface (docs/phone-setup.md), tagged by `state`
/// exactly like the web runtime's `PhoneSetupStateV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PhoneSetupDocument {
    /// Show `url`, the setup page address, as a QR code.
    Ready {
        url: SafeText<4096>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<SafeText<8>>,
        /// The last address from a phone could not be used.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        rejected: bool,
    },
    Confirm {
        url: SafeText<512>,
        code: SafeText<8>,
    },
    /// The session reached its time limit; offer to resume it.
    Paused {},
    /// The setup relay cannot be reached; show no QR code.
    Unavailable {},
}

/// The present capability of one AirPlay session's forwarded stream: 64
/// lowercase hexadecimal characters, the random 32-byte token that
/// `MediaRegistry::grant_present` mints for each grant. It is not an AirPlay
/// session ID. The Runtime shows it as `tcpresent://cap/<token>`, and the
/// renderer relays the session's loopback RTP only for the token of the
/// current activation (docs/tilecast-edge-airplay.md §5).
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct PresentSourceId(String);

impl PresentSourceId {
    pub fn new(value: impl Into<String>) -> Option<Self> {
        let value = value.into();
        (value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
            .then_some(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for PresentSourceId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PresentSourceId(<redacted>)")
    }
}

impl<'de> Deserialize<'de> for PresentSourceId {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let value = String::deserialize(d)?;
        Self::new(value).ok_or_else(|| serde::de::Error::custom("invalid present source ID"))
    }
}

/// How the screen's Presentation Network join goes, as the ready page shows
/// it (docs/presentation-networks.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresentationNetworkState {
    Joining,
    Connected,
    Failed,
}

/// The presentation union, tagged by `state` exactly like the web runtime.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PresentationDocument {
    /// No server configured yet; the runtime shows its setup surface.
    Setup {
        #[serde(rename = "phoneSetup", default, skip_serializing_if = "Option::is_none")]
        phone_setup: Option<PhoneSetupDocument>,
    },
    Pairing {
        code: SafeText<16>,
        #[serde(rename = "approvalUrl")]
        approval_url: SafeText<512>,
        #[serde(rename = "organizationName", default, skip_serializing_if = "Option::is_none")]
        organization_name: Option<SafeText<120>>,
    },
    Idle(StatusSurface),
    Disabled(StatusSurface),
    Unavailable(StatusSurface),
    SafeMode {
        reason: SafeText<240>,
    },
    Sleep {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        display: Option<ShortToken>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<SafeText<240>>,
        #[serde(rename = "textColor", default, skip_serializing_if = "Option::is_none")]
        text_color: Option<SafeText<32>>,
        /// Play the startup animation when the screen wakes. Absent means the
        /// Runtime default (on).
        #[serde(rename = "wakeAnimation", default, skip_serializing_if = "Option::is_none")]
        wake_animation: Option<bool>,
    },
    Playing {
        items: Vec<PresentationItem>,
        takeover: bool,
        generation: u64,
        /// True when the daemon's synchronized timeline owns occurrence
        /// changes; the renderer then never advances the playlist itself and
        /// follows `sync.position`.
        #[serde(default)]
        synchronized: bool,
        /// Explicit requirements from the projection; see
        /// [`PresentationFeature`]. At most one of each.
        #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "features")]
        requires: Vec<PresentationFeature>,
    },
    /// Single-screen AirPlay Present (docs/tilecast-edge-airplay.md §6). The
    /// Runtime shows the ready page with the PIN until a sender connects.
    /// `sourceId` is present only for a renderer that advertised
    /// [`super::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO`]; the Runtime
    /// then shows the forwarded stream once `connected` is true.
    ExternalPresentation {
        #[serde(rename = "sessionId")]
        session_id: AirplaySessionId,
        #[serde(rename = "receiverName")]
        receiver_name: ReceiverName,
        /// Shown on the screen so a presenter can type it. Not logged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pin: Option<AirplayPin>,
        /// RFC 3339, for the "Available until" line.
        #[serde(rename = "expiresAt")]
        expires_at: SafeText<40>,
        #[serde(default)]
        connected: bool,
        #[serde(rename = "presentationNetwork", default, skip_serializing_if = "Option::is_none")]
        presentation_network: Option<PresentationNetworkState>,
        #[serde(rename = "sourceId", default, skip_serializing_if = "Option::is_none")]
        source_id: Option<PresentSourceId>,
    },
}

fn features<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<PresentationFeature>, D::Error> {
    let list = Vec::<PresentationFeature>::deserialize(d)?;
    if list.len() > 8 {
        return Err(serde::de::Error::custom("too many presentation features"));
    }
    Ok(list)
}

impl PresentationDocument {
    pub fn state_name(&self) -> &'static str {
        match self {
            Self::Setup { .. } => "setup",
            Self::Pairing { .. } => "pairing",
            Self::Idle(_) => "idle",
            Self::Disabled(_) => "disabled",
            Self::Unavailable(_) => "unavailable",
            Self::SafeMode { .. } => "safe-mode",
            Self::Sleep { .. } => "sleep",
            Self::Playing { .. } => "playing",
            Self::ExternalPresentation { .. } => "external-presentation",
        }
    }

    /// Renderer features this presentation needs, in the vocabulary a
    /// renderer advertises in `renderer.ready`. The daemon activates only
    /// presentations whose requirements the connected renderer advertises;
    /// otherwise the screen reports the presentation as incompatible instead
    /// of silently dropping content (docs/tilecast-edge.md §10.4).
    pub fn required_features(&self) -> Vec<&'static str> {
        let mut features = vec!["status-surfaces-v1"];
        if let Self::Playing { items, synchronized, requires, .. } = self {
            let mut add = |feature: &'static str| {
                if !features.contains(&feature) {
                    features.push(feature);
                }
            };
            for item in items {
                match item.kind {
                    ItemKind::Image => add("image"),
                    ItemKind::Video => add("video"),
                    ItemKind::Website => {
                        add("website");
                        add("remote-web-v1");
                    }
                    ItemKind::Widget => add("render-tree-v1"),
                    ItemKind::Layout => add("layout-v1"),
                    ItemKind::Youtube => {
                        add("youtube");
                        add("remote-web-v1");
                    }
                }
            }
            for feature in requires {
                add(feature.as_str());
            }
            if *synchronized {
                add("synchronized-playback-v1");
            }
            if items.iter().any(|item| item.viewport.is_some()) {
                add("span-viewport-v1");
            }
        }
        features
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PresentationError {
    #[error("invalid renderer requirements")]
    InvalidRequirements,
    #[error("presentation has too many items")]
    TooManyItems,
    #[error("presentation lists too many content objects")]
    TooManyContentRefs,
    #[error("malformed content URI: {0}")]
    MalformedContentUri(String),
    #[error("content {0} is referenced but not listed")]
    UnlistedContent(String),
    #[error("non-finite or out-of-range volume")]
    InvalidVolume,
}

/// Checks that every `tcmedia:` reference in `value` is a valid content URI
/// listed in `content`, and that item fields are within range.
pub fn validate_content_references(
    document: &PresentationDocument,
    content: &[ContentRef],
) -> Result<(), PresentationError> {
    if content.len() > MAX_CONTENT_REFS {
        return Err(PresentationError::TooManyContentRefs);
    }
    if let PresentationDocument::Playing { items, .. } = document {
        if items.len() > MAX_ITEMS {
            return Err(PresentationError::TooManyItems);
        }
        for item in items {
            if !item.volume.is_finite() || !(0.0..=1.0).contains(&item.volume) {
                return Err(PresentationError::InvalidVolume);
            }
        }
    }
    let value = serde_json::to_value(document).unwrap_or_default();
    validate_value(&value, content)
}

/// The same check for any bounded JSON payload (for example plugin state).
pub fn validate_value(value: &serde_json::Value, content: &[ContentRef]) -> Result<(), PresentationError> {
    match value {
        serde_json::Value::String(text) => {
            if text.to_ascii_lowercase().starts_with("tcmedia:") {
                let digest =
                    parse_content_uri(text).ok_or_else(|| PresentationError::MalformedContentUri(truncate(text)))?;
                if !content.iter().any(|item| item.sha256 == digest) {
                    return Err(PresentationError::UnlistedContent(digest.short()));
                }
            }
            Ok(())
        }
        serde_json::Value::Array(items) => items.iter().try_for_each(|item| validate_value(item, content)),
        serde_json::Value::Object(members) => members.values().try_for_each(|item| validate_value(item, content)),
        _ => Ok(()),
    }
}

fn truncate(value: &str) -> String {
    value.chars().take(48).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HEX: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    fn item(src: &str) -> serde_json::Value {
        json!({
            "id": "item-1", "kind": "image", "src": src, "durationMs": 10000,
            "fitMode": "contain", "audioEnabled": false, "volume": 1.0,
            "videoStartOffsetMs": null, "videoEndOffsetMs": null
        })
    }

    fn content() -> Vec<ContentRef> {
        vec![ContentRef {
            sha256: Sha256Digest::parse(HEX).expect("digest"),
            size_bytes: 0,
            mime_type: SafeText::new("image/png").expect("mime"),
        }]
    }

    #[test]
    fn decodes_web_runtime_shapes() {
        let idle: PresentationDocument = serde_json::from_value(json!({
            "state": "idle", "title": "Tilecast", "message": "No content assigned."
        }))
        .expect("idle");
        assert_eq!(idle.state_name(), "idle");
        let playing: PresentationDocument = serde_json::from_value(json!({
            "state": "playing", "items": [item(&format!("tcmedia://sha256/{HEX}"))],
            "takeover": false, "generation": 3
        }))
        .expect("playing");
        assert_eq!(playing.required_features(), vec!["status-surfaces-v1", "image"]);
        validate_content_references(&playing, &content()).expect("references valid");
        assert!(serde_json::from_value::<PresentationDocument>(json!({"state": "hologram"})).is_err());
        assert!(
            serde_json::from_value::<PresentationDocument>(json!({"state": "safe-mode", "reason": "x", "more": 1}))
                .is_err()
        );
    }

    #[test]
    fn external_presentation_carries_only_an_opaque_source() {
        let source = "0123456789abcdef".repeat(4);
        let document: PresentationDocument = serde_json::from_value(json!({
            "state": "external-presentation", "sessionId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
            "receiverName": "Lobby", "pin": "0000", "expiresAt": "2026-11-13T18:00:00Z",
            "connected": true, "sourceId": source
        }))
        .expect("external presentation");
        assert_eq!(document.state_name(), "external-presentation");
        assert_eq!(document.required_features(), vec!["status-surfaces-v1"]);
        let debug = format!("{document:?}");
        assert!(!debug.contains("0000") && !debug.contains(&source), "{debug}");
        for source in [
            "0123456789ABCDEF".repeat(4),
            "tcpresent://cap/".to_owned() + &"a".repeat(64),
            "a".repeat(63),
            "127.0.0.1:42000".to_owned(),
        ] {
            assert!(
                serde_json::from_value::<PresentationDocument>(json!({
                    "state": "external-presentation", "sessionId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
                    "receiverName": "Lobby", "expiresAt": "2026-11-13T18:00:00Z", "sourceId": source
                }))
                .is_err()
            );
        }
        assert!(
            serde_json::from_value::<PresentationDocument>(json!({
                "state": "external-presentation", "sessionId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
                "receiverName": "Lobby", "expiresAt": "2026-11-13T18:00:00Z", "videoPort": 42000
            }))
            .is_err()
        );
    }

    #[test]
    fn rejects_unlisted_legacy_and_nested_references() {
        let doc = |src: &str| -> PresentationDocument {
            serde_json::from_value(json!({
                "state": "playing", "items": [item(src)], "takeover": false, "generation": 1
            }))
            .expect("doc")
        };
        assert!(matches!(
            validate_content_references(&doc("tcmedia://variant/a/b"), &content()),
            Err(PresentationError::MalformedContentUri(_))
        ));
        let other = "a".repeat(64);
        assert!(matches!(
            validate_content_references(&doc(&format!("tcmedia://sha256/{other}")), &content()),
            Err(PresentationError::UnlistedContent(_))
        ));
        let mut nested = item("https://example.org");
        nested["kind"] = json!("layout");
        nested["layout"] = json!({"zones": [{"image": {"src": "TCMEDIA://sha256/../../etc"}}]});
        let doc: PresentationDocument = serde_json::from_value(json!({
            "state": "playing", "items": [nested], "takeover": false, "generation": 1
        }))
        .expect("doc");
        assert!(validate_content_references(&doc, &content()).is_err());
    }
}
