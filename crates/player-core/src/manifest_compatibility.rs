//! The one native manifest compatibility check.
//!
//! Before a host prepares a manifest, it asks whether its renderer can show
//! everything in the manifest. Edge, Android and the Windows and macOS host
//! layer each kept a copy of this check, and the copies drifted. This
//! module is the only copy. Hosts supply their renderer profiles; the rules
//! and the stable reason codes are here.
//!
//! Unsupported content never disappears silently: each item that a renderer
//! cannot show returns a typed [`ManifestIncompatibility`], and the host
//! reports its code. The only content that the check ignores on purpose is
//! a plugin kind that the catalog retired (see [`is_retired_plugin`]).
//!
//! This is the preparation check. The activation check is
//! [`crate::RendererActivation::incompatibilities`], which runs against the
//! connected profile of the renderer that receives the activation.
use std::collections::BTreeMap;

use player_types::bounded::ShortToken;
use serde_json::Value;

use crate::manifest_resources::ManifestAsset;
use crate::renderer_profile::{ConnectedRendererProfile, PackagedRendererProfile, RendererRequirement};

/// A precise reason a presentation cannot run on this renderer. The codes
/// are a stable contract with the server and Studio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestIncompatibility {
    SynchronizedPlayback,
    SpanViewport,
    Plugin(String),
    WidgetCapability(String),
    ContentType(String),
    Requirement(String),
}

impl ManifestIncompatibility {
    pub fn code(&self) -> &'static str {
        match self {
            Self::SynchronizedPlayback => "presentation_incompatible_synchronized_playback",
            Self::SpanViewport => "presentation_incompatible_span",
            Self::Plugin(_) => "presentation_incompatible_plugin",
            Self::WidgetCapability(_) => "presentation_incompatible_widget_capability",
            Self::ContentType(_) => "presentation_incompatible_content_type",
            Self::Requirement(_) => "presentation_incompatible_requirement",
        }
    }
}

impl std::fmt::Display for ManifestIncompatibility {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SynchronizedPlayback => f.write_str("synchronized group playback is not supported by this renderer"),
            Self::SpanViewport => f.write_str("the Span canvas or panel geometry is malformed"),
            Self::Plugin(kind) => write!(f, "the {kind} plugin is not supported by this renderer"),
            Self::WidgetCapability(name) => write!(f, "a widget needs renderer capability {name}"),
            Self::ContentType(kind) => write!(f, "content type {kind} is not supported by this renderer"),
            Self::Requirement(name) => write!(f, "the presentation requires {name}"),
        }
    }
}

/// The renderer support that a preparation check consults. The two
/// profiles never substitute for each other.
#[derive(Debug, Clone, Copy)]
pub enum CompatibilityProfiles<'a> {
    /// The installed release only. Hosts that prepare before a renderer
    /// connects use this; activation then checks the connected profile.
    Packaged(&'a PackagedRendererProfile),
    /// The installed release and the live connection. Both must accept
    /// each Widget capability, and a connection that advertises no
    /// presentation schema accepts nothing.
    Connected { packaged: &'a PackagedRendererProfile, connected: &'a ConnectedRendererProfile },
}

impl CompatibilityProfiles<'_> {
    fn packaged(&self) -> &PackagedRendererProfile {
        match self {
            Self::Packaged(packaged) | Self::Connected { packaged, .. } => packaged,
        }
    }

    fn accepts(&self, requirement: &RendererRequirement) -> bool {
        match self {
            Self::Packaged(packaged) => packaged.check(requirement).is_ok(),
            Self::Connected { packaged, connected } => packaged.check_connected(connected, requirement).is_ok(),
        }
    }

    /// Renderer features (`status-surfaces-v1`, `plugin.<kind>`, ...) come
    /// from the installed release. The connected features are checked at
    /// activation through the presentation's renderer requirements.
    fn supports_feature(&self, feature: &str) -> bool {
        self.packaged().0.supports_feature(feature)
    }
}

/// Plugin kinds that the catalog retired. Hosts ignore their manifest
/// entries and play on, so a stale cached manifest never blocks
/// activation. Unknown kinds still reject.
pub fn is_retired_plugin(kind: &str) -> bool {
    matches!(kind, "noise_meter" | "brand_bug")
}

/// Every playlist a manifest carries: the assigned playlist, the direct
/// fallback playlist and the scheduled playlists.
pub fn manifest_playlists(document: &Value) -> impl Iterator<Item = &Value> {
    ["playlist", "directFallbackPlaylist"]
        .into_iter()
        .filter_map(|key| document.get(key).filter(|value| !value.is_null()))
        .chain(document.get("playlists").and_then(Value::as_array).into_iter().flatten())
}

/// The Layout that the first touch on a full-screen Playlist opens, or `None`
/// when the Playlist is not an attract loop. A synchronized screen never takes
/// visitor input. A Layout that the manifest does not carry gives `None`, so
/// the Playlist still plays.
pub fn attract_start_layout<'a>(document: &Value, playlist: &'a Value) -> Option<&'a str> {
    if document.get("syncGroup").is_some_and(|group| !group.is_null()) {
        return None;
    }
    let start = playlist.get("interaction")?.get("startLayoutId")?.as_str()?;
    document
        .get("layouts")?
        .as_array()?
        .iter()
        .any(|layout| layout.get("id").and_then(Value::as_str) == Some(start))
        .then_some(start)
}

/// The largest Span canvas edge, panel edge, offset and bezel, in pixels.
pub const MAX_SPAN_EDGE: u64 = 65_536;

/// This screen's panel of a Span canvas, in the Runtime's `RuntimeViewport`
/// shape, or `None` for a Mirror screen. Both objects must be present and
/// the panel must lie inside the canvas; the server validates the same
/// geometry.
pub fn span_viewport(document: &Value) -> Result<Option<Value>, ManifestIncompatibility> {
    let present = |key: &str| document.get(key).filter(|value| !value.is_null());
    let (canvas, viewport) = match (present("canvas"), present("viewport")) {
        (None, None) => return Ok(None),
        (Some(canvas), Some(viewport)) => (canvas, viewport),
        _ => return Err(ManifestIncompatibility::SpanViewport),
    };
    let field = |value: &Value, key: &str, max: u64| {
        value.get(key).and_then(Value::as_u64).filter(|n| *n <= max).ok_or(ManifestIncompatibility::SpanViewport)
    };
    let (canvas_width, canvas_height) =
        (field(canvas, "width", MAX_SPAN_EDGE)?, field(canvas, "height", MAX_SPAN_EDGE)?);
    let (x, y) = (field(viewport, "x", MAX_SPAN_EDGE)?, field(viewport, "y", MAX_SPAN_EDGE)?);
    let (width, height) = (field(viewport, "width", MAX_SPAN_EDGE)?, field(viewport, "height", MAX_SPAN_EDGE)?);
    let rotation = field(viewport, "rotation", 270)?;
    let order = field(viewport, "order", 1_024)?;
    if width == 0 || height == 0 || x + width > canvas_width || y + height > canvas_height || rotation % 90 != 0 {
        return Err(ManifestIncompatibility::SpanViewport);
    }
    let mut out = serde_json::json!({"x": x, "y": y, "width": width, "height": height, "rotation": rotation,
        "order": order, "canvasWidth": canvas_width, "canvasHeight": canvas_height});
    for key in ["bezelLeft", "bezelTop", "bezelRight", "bezelBottom"] {
        if let Some(value) = viewport.get(key).filter(|value| !value.is_null()) {
            out[key] = serde_json::json!(
                value.as_u64().filter(|n| *n <= MAX_SPAN_EDGE).ok_or(ManifestIncompatibility::SpanViewport)?
            );
        }
    }
    Ok(Some(out))
}

/// The `requiredCapabilities` entry `name: version` in its namespace: a
/// name that starts with `widget.` is a Widget component, every other name
/// is a declarative capability. `None` when the entry is malformed.
pub fn widget_capability_requirement(name: &str, version: &Value) -> Option<RendererRequirement> {
    let version = version.as_u64().and_then(|v| u32::try_from(v).ok()).filter(|v| *v > 0)?;
    let name = ShortToken::new(name).ok()?;
    Some(if name.as_str().starts_with("widget.") {
        RendererRequirement::WidgetComponent { name, version }
    } else {
        RendererRequirement::Declarative { name, version }
    })
}

/// Everything in `document` that this renderer cannot safely provide. An
/// empty list means compatible. Each reason appears once, in manifest
/// order.
pub fn manifest_incompatibilities(
    document: &Value,
    assets: &[ManifestAsset],
    profiles: CompatibilityProfiles<'_>,
) -> Vec<ManifestIncompatibility> {
    if let CompatibilityProfiles::Connected { connected, .. } = profiles
        && connected.presentation_schemas().is_empty()
    {
        return vec![ManifestIncompatibility::Requirement("renderer support".to_owned())];
    }
    let mut out = Vec::new();
    let mut push = |reason: ManifestIncompatibility| {
        if !out.contains(&reason) {
            out.push(reason);
        }
    };
    for widget in document.get("widgets").and_then(Value::as_array).into_iter().flatten() {
        let Some(presentation) = widget.get("presentation").filter(|value| !value.is_null()) else { continue };
        match presentation.get("kind").and_then(Value::as_str) {
            Some("native") => {}
            // The Runtime mounts the component; its required
            // `widget.<type>` capability is checked below.
            Some("component") => {}
            // Remote pages run in the host's isolated remote web surface;
            // their `web.remote` capability is checked below. A bundled web
            // Widget needs a verified package runtime that no native host
            // has.
            Some("web")
                if presentation.get("web").and_then(|web| web.get("mode")).and_then(Value::as_str)
                    == Some("remote") => {}
            Some("web") => push(ManifestIncompatibility::Requirement("web bundle".to_owned())),
            _ => push(ManifestIncompatibility::WidgetCapability("presentation kind".to_owned())),
        }
        for (name, version) in presentation.get("requiredCapabilities").and_then(Value::as_object).into_iter().flatten()
        {
            if widget_capability_requirement(name, version).is_none_or(|required| !profiles.accepts(&required)) {
                push(ManifestIncompatibility::WidgetCapability(name.chars().take(64).collect()));
            }
        }
    }
    let by_variant: BTreeMap<(uuid::Uuid, uuid::Uuid), &ManifestAsset> =
        assets.iter().map(|asset| ((asset.asset_id, asset.variant_id), asset)).collect();
    for playlist in manifest_playlists(document) {
        for item in playlist.get("items").and_then(Value::as_array).into_iter().flatten() {
            let kind = item.get("assetType").and_then(Value::as_str).unwrap_or("");
            if item.get("layoutId").is_some_and(|id| !id.is_null()) || kind == "widget" {
                continue;
            }
            match kind {
                // Website items play in the remote web surface. An item
                // without a usable Website is skipped at projection, as the
                // reference player does.
                "website" => {
                    if !(profiles.supports_feature("website") && profiles.supports_feature("remote-web-v1")) {
                        push(ManifestIncompatibility::ContentType("website".to_owned()));
                    }
                    continue;
                }
                "image" | "video" => {}
                other => push(ManifestIncompatibility::ContentType(other.chars().take(32).collect())),
            }
            let variant = item.get("variantId").and_then(Value::as_str).and_then(|v| v.parse().ok());
            let asset = item.get("assetId").and_then(Value::as_str).and_then(|a| a.parse().ok());
            let Some(asset) = asset.zip(variant).and_then(|key| by_variant.get(&key)) else { continue };
            if !(asset.mime_type.starts_with("image/") || asset.mime_type.starts_with("video/")) {
                push(ManifestIncompatibility::ContentType(asset.mime_type.chars().take(32).collect()));
            }
            // `stream` and `automatic` delivery need no incompatibility:
            // every byte is verified before use, so such items download into
            // the store like any other. One too large for the store fails
            // preparation with the store's typed reason and the committed
            // presentation stays.
        }
    }
    if let Err(reason) = crate::manifest_timing::sync_group(document) {
        push(reason);
    }
    if span_viewport(document).is_err() {
        push(ManifestIncompatibility::SpanViewport);
    }
    // A schedule's `displayAction` is not a presentation requirement: the
    // display task applies it when a provider exists and reports the typed
    // reason when none does.
    for plugin in document.get("plugins").and_then(Value::as_array).into_iter().flatten() {
        if crate::plugin_host::is_runtime_plugin_data(plugin) {
            continue;
        }
        let kind = plugin.get("type").and_then(Value::as_str).unwrap_or("unknown");
        if is_retired_plugin(kind) {
            continue;
        }
        if !profiles.supports_feature(&format!("plugin.{kind}")) {
            push(ManifestIncompatibility::Plugin(kind.chars().take(32).collect()));
        }
    }
    out
}
