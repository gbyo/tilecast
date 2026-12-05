//! Native manifest identity and resource claims; presentation fields remain opaque.
use crate::OriginBlobSource;
use player_types::{ScreenId, Sha256Digest};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const NATIVE_MANIFEST_SCHEMAS: std::ops::RangeInclusive<u32> = 11..=21;

/// Route an already validated manifest member to the independently gated
/// frame channel. External packages never become bundled feature IDs.
pub fn is_external_runtime_plugin(plugin: &Value) -> bool {
    plugin.get("type").and_then(Value::as_str) == Some("external_plugin")
        && plugin.get("version").and_then(Value::as_u64) == Some(1)
}
const MAX_ASSETS: usize = 1024;
const MAX_PLAYLISTS: usize = 128;
const MAX_ITEMS: usize = 4096;
const MAX_LAYOUTS: usize = 128;
const MAX_WIDGETS: usize = 256;
const MAX_DATA_SOURCES: usize = 256;
const MAX_PLUGINS: usize = 64;
/// The purge list bound the Server enforces (docs/player-core.md#purge-list).
pub const MAX_PURGE_DIGESTS: usize = 256;
/// Server bundle cap (`MaxWidgetPayloadBytes`); a larger claim is corrupt.
const MAX_BUNDLE_BYTES: u64 = 1 << 20;
/// Server frame cap (`sandbox.MaxFrameBytes`): a maximum-size bundle
/// plus the bootstrap template with headroom. A larger claim is corrupt.
const MAX_FRAME_BYTES: u64 = (1 << 20) + (1 << 16);
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestAsset {
    pub asset_id: uuid::Uuid,
    pub variant_id: uuid::Uuid,
    pub digest: Sha256Digest,
    pub size_bytes: u64,
    pub mime_type: String,
    pub download_path: String,
    /// Resolved from every playlist item that plays this variant.
    /// References outside playlists (layouts, branding, website
    /// fallbacks, plugins) always demand a verified download.
    pub policy: AssetPolicy,
}

/// A playlist item's delivery policy, merged across every item that plays
/// one variant: `Download` anywhere wins, then `Stream`, else `Automatic`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AssetPolicy {
    Download,
    #[default]
    Automatic,
    Stream,
}

impl AssetPolicy {
    fn merge(self, other: Self) -> Self {
        match (self, other) {
            (Self::Download, _) | (_, Self::Download) => Self::Download,
            (Self::Stream, _) | (_, Self::Stream) => Self::Stream,
            _ => Self::Automatic,
        }
    }
}

/// Why a video is stream-backed rather than downloaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamReason {
    /// The manifest says `stream` and no use demands a download.
    Explicit,
    /// `automatic` and larger than half the cache limit.
    Oversize,
}

/// One video the renderer reads through bounded authenticated range
/// fetches instead of a verified local object. The digest, size, MIME
/// type, and player download path are the manifest's immutable claims.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamClaim {
    pub digest: Sha256Digest,
    pub size_bytes: u64,
    pub mime_type: String,
    pub download_path: String,
    pub reason: StreamReason,
}

/// One external Widget player bundle claim: the verified package digest
/// it was built from plus the bundle hash, size, and download path the
/// Player verifies before activation. Presentation fields stay opaque;
/// only this explicit resource metadata is extracted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestBundle {
    pub package_id: String,
    pub package_digest: Sha256Digest,
    pub digest: Sha256Digest,
    pub size_bytes: u64,
    pub download_path: String,
}

/// One external Widget sandbox frame claim: the verified package digest
/// it was assembled from plus the frame document hash, size, and
/// download path the Player verifies before activation. The frame is a
/// distinct CAS resource from the raw bundle, never the same bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestFrame {
    pub kind: player_types::frames::FrameKind,
    pub package_id: String,
    pub package_digest: Sha256Digest,
    pub digest: Sha256Digest,
    pub size_bytes: u64,
    pub download_path: String,
}

#[derive(Debug, Clone)]
pub struct NativeManifest {
    /// SHA-256 of the manifest's stable encoding ([`crate::manifest_digest`]).
    pub digest: Sha256Digest,
    pub document: Value,
    pub version: i64,
    pub screen_id: ScreenId,
    pub assets: Vec<ManifestAsset>,
    /// Every declared variant. Preparation partitions these by delivery
    /// policy, media kind, and the store threshold: `download` assets and
    /// non-video must be verified before the candidate is pending, while
    /// eligible videos become stream claims instead of downloads.
    pub required_downloads: Vec<ManifestAsset>,
    /// Every claimed Widget bundle must be verified alongside the variants.
    pub required_bundles: Vec<ManifestBundle>,
    /// Every claimed Widget frame must be verified alongside the variants.
    pub required_frames: Vec<ManifestFrame>,
    /// Digests of withdrawn private plugin assets. When this manifest is
    /// promoted, Core deletes each cached object on the list that no live
    /// manifest pins (docs/player-core.md#purge-list).
    pub purge: Vec<Sha256Digest>,
}

#[derive(Debug, thiserror::Error, Clone, PartialEq, Eq)]
pub enum NativeManifestError {
    #[error("manifest structure is invalid")]
    Structure,
    #[error("manifest schema is unsupported")]
    Schema,
    #[error("manifest targets another screen")]
    Screen,
    #[error("manifest exceeds the supported item or asset bound")]
    Bound,
    #[error("manifest contains an invalid media asset")]
    Asset,
    #[error("manifest references an unavailable or ambiguous media variant")]
    Reference,
    #[error("manifest has an unsupported delivery policy")]
    DeliveryPolicy,
    #[error("manifest schedule is invalid")]
    Schedule,
    #[error("manifest contains an invalid Widget bundle claim")]
    Bundle,
    #[error("manifest contains an invalid Widget frame claim")]
    Frame,
}

impl NativeManifestError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::Structure => "manifest_structure_invalid",
            Self::Schema => "manifest_schema_unsupported",
            Self::Screen => "manifest_wrong_screen",
            Self::Bound => "manifest_bound_exceeded",
            Self::Asset => "manifest_asset_invalid",
            Self::Reference => "manifest_reference_invalid",
            Self::DeliveryPolicy => "manifest_delivery_policy_invalid",
            Self::Schedule => "manifest_schedule_invalid",
            Self::Bundle => "manifest_bundle_invalid",
            Self::Frame => "manifest_frame_invalid",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireManifest {
    schema_version: u32,
    manifest_version: i64,
    screen_id: ScreenId,
    mode: String,
    assets: Vec<WireAsset>,
    playlist: Option<WirePlaylist>,
    direct_fallback_playlist: Option<WirePlaylist>,
    playlists: Vec<WirePlaylist>,
    #[serde(default)]
    layouts: Vec<Value>,
    #[serde(default)]
    widgets: Vec<Value>,
    #[serde(default)]
    data_sources: Vec<Value>,
    #[serde(default)]
    plugins: Vec<Value>,
    #[serde(default)]
    purge: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireAsset {
    asset_id: uuid::Uuid,
    variant_id: uuid::Uuid,
    sha256: String,
    file_size: i64,
    mime_type: String,
    download_path: String,
}

#[derive(Deserialize)]
struct WirePlaylist {
    items: Vec<WireItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireItem {
    asset_id: uuid::Uuid,
    variant_id: Option<uuid::Uuid>,
    asset_type: String,
    layout_id: Option<uuid::Uuid>,
    delivery_policy: String,
}

fn exact_asset(
    value: &Value,
    asset_key: &str,
    variant_key: &str,
    catalog: &BTreeMap<(uuid::Uuid, uuid::Uuid), usize>,
    forced_downloads: &mut BTreeSet<(uuid::Uuid, uuid::Uuid)>,
) -> Result<Option<usize>, NativeManifestError> {
    let Some(asset) = value.get(asset_key).filter(|value| !value.is_null()) else { return Ok(None) };
    let asset: uuid::Uuid =
        asset.as_str().ok_or(NativeManifestError::Reference)?.parse().map_err(|_| NativeManifestError::Reference)?;
    let variant: uuid::Uuid = value
        .get(variant_key)
        .and_then(Value::as_str)
        .ok_or(NativeManifestError::Reference)?
        .parse()
        .map_err(|_| NativeManifestError::Reference)?;
    // References outside playlists carry no delivery policy, so they always
    // demand a verified download, even when a playlist would stream.
    forced_downloads.insert((asset, variant));
    catalog.get(&(asset, variant)).copied().map(Some).ok_or(NativeManifestError::Reference)
}

fn valid_package_id(value: &str) -> bool {
    // Mirrors the server's qualified package identity loosely: bounded,
    // dotted, dotless segments. The exact registry is the server's; Core
    // only refuses what is structurally unusable as evidence.
    if value.len() < 3 || value.len() > 128 || !value.contains('.') {
        return false;
    }
    value.split('.').all(|segment| {
        !segment.is_empty()
            && segment.len() <= 64
            && segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            && segment.bytes().next().is_some_and(|byte| byte.is_ascii_alphanumeric())
    })
}

/// Extracts one Widget's external bundle claim, if it carries a package
/// block. Everything else about the presentation stays opaque. A
/// malformed claim fails the manifest: a Player must never activate a
/// component it cannot verify.
fn extract_bundle(widget: &Value) -> Result<Option<ManifestBundle>, NativeManifestError> {
    let Some(package) = widget.pointer("/presentation/component/package").filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let object = package.as_object().ok_or(NativeManifestError::Bundle)?;
    // A frame block is a v19 claim: the frame extractor owns it, and the
    // bundle fields it omits must not fail bundle extraction.
    if object.get("frame").is_some_and(|frame| !frame.is_null()) {
        return Ok(None);
    }
    let package_id = object.get("packageId").and_then(Value::as_str).ok_or(NativeManifestError::Bundle)?;
    if !valid_package_id(package_id) {
        return Err(NativeManifestError::Bundle);
    }
    let package_digest = object
        .get("digest")
        .and_then(Value::as_str)
        .and_then(|value| value.strip_prefix("sha256:"))
        .ok_or(NativeManifestError::Bundle)
        .and_then(|hex| Sha256Digest::parse(hex).map_err(|_| NativeManifestError::Bundle))?;
    let digest = object
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or(NativeManifestError::Bundle)
        .and_then(|hex| Sha256Digest::parse(hex).map_err(|_| NativeManifestError::Bundle))?;
    let size_bytes = u64::try_from(object.get("fileSize").and_then(Value::as_i64).ok_or(NativeManifestError::Bundle)?)
        .map_err(|_| NativeManifestError::Bundle)?;
    if size_bytes == 0 || size_bytes > MAX_BUNDLE_BYTES {
        return Err(NativeManifestError::Bundle);
    }
    let download_path = object.get("downloadPath").and_then(Value::as_str).ok_or(NativeManifestError::Bundle)?;
    if crate::OriginBlobSource::validate_path(download_path).is_err() {
        return Err(NativeManifestError::Bundle);
    }
    Ok(Some(ManifestBundle {
        package_id: package_id.to_owned(),
        package_digest,
        digest,
        size_bytes,
        download_path: download_path.to_owned(),
    }))
}

/// Extracts one Widget's external frame claim, if its package block
/// carries a `frame` object. A malformed claim fails the manifest: a
/// Player must never activate a component it cannot verify.
fn extract_frame(widget: &Value) -> Result<Option<ManifestFrame>, NativeManifestError> {
    let Some(package) = widget.pointer("/presentation/component/package").filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let object = package.as_object().ok_or(NativeManifestError::Frame)?;
    let Some(frame) = object.get("frame").filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let frame = frame.as_object().ok_or(NativeManifestError::Frame)?;
    let package_id = object.get("packageId").and_then(Value::as_str).ok_or(NativeManifestError::Frame)?;
    if !valid_package_id(package_id) {
        return Err(NativeManifestError::Frame);
    }
    let package_digest = object
        .get("digest")
        .and_then(Value::as_str)
        .and_then(|value| value.strip_prefix("sha256:"))
        .ok_or(NativeManifestError::Frame)
        .and_then(|hex| Sha256Digest::parse(hex).map_err(|_| NativeManifestError::Frame))?;
    let digest = frame
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or(NativeManifestError::Frame)
        .and_then(|hex| Sha256Digest::parse(hex).map_err(|_| NativeManifestError::Frame))?;
    let size_bytes = u64::try_from(frame.get("fileSize").and_then(Value::as_i64).ok_or(NativeManifestError::Frame)?)
        .map_err(|_| NativeManifestError::Frame)?;
    if size_bytes == 0 || size_bytes > MAX_FRAME_BYTES {
        return Err(NativeManifestError::Frame);
    }
    let download_path = frame.get("downloadPath").and_then(Value::as_str).ok_or(NativeManifestError::Frame)?;
    if crate::OriginBlobSource::validate_path(download_path).is_err() {
        return Err(NativeManifestError::Frame);
    }
    Ok(Some(ManifestFrame {
        kind: player_types::frames::FrameKind::Widget,
        package_id: package_id.to_owned(),
        package_digest,
        digest,
        size_bytes,
        download_path: download_path.to_owned(),
    }))
}

fn extract_plugin_frame(plugin: &Value) -> Result<ManifestFrame, NativeManifestError> {
    use player_types::frames::FrameKind;
    let invalid = || NativeManifestError::Frame;
    let object = plugin.as_object().ok_or_else(invalid)?;
    if object.get("version").and_then(Value::as_u64) != Some(1)
        || !object
            .get("definitionVersion")
            .and_then(Value::as_u64)
            .is_some_and(|version| (1..=1_000_000).contains(&version))
    {
        return Err(invalid());
    }
    let package = plugin.get("package").and_then(Value::as_object).ok_or_else(invalid)?;
    let id = plugin.get("id").and_then(Value::as_str).ok_or_else(invalid)?;
    let package_id = package.get("packageId").and_then(Value::as_str).ok_or_else(invalid)?;
    let local_id = id.strip_prefix(package_id).and_then(|suffix| suffix.strip_prefix('.')).ok_or_else(invalid)?;
    if !valid_package_id(package_id)
        || id.len() > 128
        || local_id.is_empty()
        || local_id.len() > 80
        || !local_id.as_bytes()[0].is_ascii_lowercase()
        || !local_id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        || package.get("contributionId").and_then(Value::as_str) != Some(id)
    {
        return Err(invalid());
    }
    let package_digest = package
        .get("packageDigest")
        .and_then(Value::as_str)
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .ok_or_else(invalid)?;
    let package_digest = Sha256Digest::parse(package_digest).map_err(|_| invalid())?;
    let frame = package.get("frame").and_then(Value::as_object).ok_or_else(invalid)?;
    let digest = frame.get("sha256").and_then(Value::as_str).ok_or_else(invalid)?;
    let digest = Sha256Digest::parse(digest).map_err(|_| invalid())?;
    let size_bytes = frame.get("fileSize").and_then(Value::as_u64).ok_or_else(invalid)?;
    let download_path = frame.get("downloadPath").and_then(Value::as_str).ok_or_else(invalid)?;
    if size_bytes == 0
        || size_bytes > MAX_FRAME_BYTES
        || download_path != format!("/api/v1/player/packages/{package_id}/plugins/{local_id}/frame")
        || OriginBlobSource::validate_path(download_path).is_err()
    {
        return Err(invalid());
    }
    let runtime = plugin.get("runtime").and_then(Value::as_object).ok_or_else(invalid)?;
    if !matches!(runtime.get("tier").and_then(Value::as_str), Some("emergency" | "live" | "scheduled" | "ambient")) {
        return Err(invalid());
    }
    let surfaces = runtime.get("surfaces").and_then(Value::as_array).ok_or_else(invalid)?;
    let mut unique = BTreeSet::new();
    if surfaces.is_empty()
        || surfaces.len() > 7
        || !surfaces.iter().all(|slot| {
            matches!(
                slot.as_str(),
                Some(
                    "strip.top"
                        | "strip.bottom"
                        | "corner.top-left"
                        | "corner.top-right"
                        | "corner.bottom-left"
                        | "corner.bottom-right"
                        | "overlay"
                )
            ) && unique.insert(slot.as_str())
        })
    {
        return Err(invalid());
    }
    let state = plugin.get("state").filter(|state| state.is_object()).ok_or_else(invalid)?;
    let mut nodes = 0;
    if serde_json::to_vec(state).map_err(|_| invalid())?.len() > 16 * 1024
        || !bounded_plugin_state(state, 0, &mut nodes)
        || plugin
            .get("validUntil")
            .and_then(Value::as_str)
            .is_none_or(|deadline| deadline.len() > 64 || player_types::Timestamp::parse(deadline).is_err())
    {
        return Err(invalid());
    }
    Ok(ManifestFrame {
        kind: FrameKind::ExternalPlugin,
        package_id: package_id.to_owned(),
        package_digest,
        digest,
        size_bytes,
        download_path: download_path.to_owned(),
    })
}

pub(crate) fn bounded_plugin_state(value: &Value, depth: usize, nodes: &mut usize) -> bool {
    *nodes += 1;
    if depth > 16 || *nodes > 2048 {
        return false;
    }
    match value {
        Value::Array(values) => values.iter().all(|value| bounded_plugin_state(value, depth + 1, nodes)),
        Value::Object(values) => values.values().all(|value| bounded_plugin_state(value, depth + 1, nodes)),
        _ => true,
    }
}

fn check_layout(
    layout: &Value,
    catalog: &BTreeMap<(uuid::Uuid, uuid::Uuid), usize>,
    forced_downloads: &mut BTreeSet<(uuid::Uuid, uuid::Uuid)>,
) -> Result<(), NativeManifestError> {
    let document = layout.get("document").ok_or(NativeManifestError::Structure)?;
    layout.get("id").and_then(Value::as_str).ok_or(NativeManifestError::Structure)?;
    if let Some(canvas) = document.get("canvas") {
        exact_asset(canvas, "backgroundAssetId", "backgroundVariantId", catalog, forced_downloads)?;
    }
    if let Some(placements) = document.get("placements") {
        let placements = placements.as_array().ok_or(NativeManifestError::Structure)?;
        if placements.len() > MAX_ITEMS {
            return Err(NativeManifestError::Bound);
        }
        for placement in placements {
            if placement.get("type").and_then(Value::as_str) == Some("asset") {
                exact_asset(placement, "assetId", "variantId", catalog, forced_downloads)?;
            }
        }
    }
    Ok(())
}

impl NativeManifest {
    pub async fn verify_content(
        &self,
        store: &player_cas::ContentStore,
    ) -> Result<Vec<Sha256Digest>, crate::ManifestPreparationError> {
        crate::manifest_content::verify_content(store, self).await
    }

    pub async fn prepare_content<P: crate::ManifestSourcePlan>(
        &self,
        store: &player_cas::ContentStore,
        plan: &P,
    ) -> Result<crate::PreparedContent, crate::ManifestPreparationError> {
        crate::manifest_content::prepare_content(store, plan, self).await
    }
    /// Re-validates a stored document (offline start, activation).
    pub fn parse(
        document: Value,
        expected_screen: ScreenId,
        digest: Sha256Digest,
    ) -> Result<Self, NativeManifestError> {
        if serde_json::to_vec(&document).map_or(true, |bytes| bytes.len() > player_client::client::MAX_MANIFEST_BYTES) {
            return Err(NativeManifestError::Bound);
        }
        let wire: WireManifest =
            serde_json::from_value(document.clone()).map_err(|_| NativeManifestError::Structure)?;
        if !NATIVE_MANIFEST_SCHEMAS.contains(&wire.schema_version)
            || wire.mode != "presentation"
            || wire.manifest_version < 0
        {
            return Err(NativeManifestError::Schema);
        }
        if wire.screen_id != expected_screen {
            return Err(NativeManifestError::Screen);
        }
        if wire.assets.len() > MAX_ASSETS
            || wire.playlists.len() > MAX_PLAYLISTS
            || wire.layouts.len() > MAX_LAYOUTS
            || wire.widgets.len() > MAX_WIDGETS
            || wire.data_sources.len() > MAX_DATA_SOURCES
            || wire.plugins.len() > MAX_PLUGINS
            || wire.purge.len() > MAX_PURGE_DIGESTS
        {
            return Err(NativeManifestError::Bound);
        }
        // The purge list is an additive key of v21.
        if !wire.purge.is_empty() && wire.schema_version < 21 {
            return Err(NativeManifestError::Schema);
        }
        let purge = wire
            .purge
            .iter()
            .map(|digest| Sha256Digest::parse(digest).map_err(|_| NativeManifestError::Structure))
            .collect::<Result<Vec<_>, _>>()?;
        let mut assets = Vec::with_capacity(wire.assets.len());
        let mut by_variant = BTreeMap::new();
        let mut by_digest = BTreeMap::new();
        for source in wire.assets {
            let digest =
                Sha256Digest::parse_legacy_case_insensitive(&source.sha256).map_err(|_| NativeManifestError::Asset)?;
            let size_bytes = u64::try_from(source.file_size).map_err(|_| NativeManifestError::Asset)?;
            if size_bytes == 0
                || source.mime_type.is_empty()
                || source.mime_type.len() > 127
                || !source.mime_type.is_ascii()
                || source.mime_type.bytes().any(|byte| byte.is_ascii_control())
                || OriginBlobSource::validate_path(&source.download_path).is_err()
                || by_variant.insert((source.asset_id, source.variant_id), assets.len()).is_some()
                || by_digest.insert(digest, size_bytes).is_some_and(|old| old != size_bytes)
            {
                return Err(NativeManifestError::Asset);
            }
            assets.push(ManifestAsset {
                // Resolved below, once every playlist item and every
                // policy-less reference has been seen.
                policy: AssetPolicy::Download,
                asset_id: source.asset_id,
                variant_id: source.variant_id,
                digest,
                size_bytes,
                mime_type: source.mime_type,
                download_path: source.download_path,
            });
        }
        let widget_ids: BTreeSet<uuid::Uuid> = wire
            .widgets
            .iter()
            .filter_map(|widget| widget.get("assetId").and_then(Value::as_str).and_then(|id| id.parse().ok()))
            .collect();
        let layout_ids: BTreeSet<uuid::Uuid> = document
            .get("layouts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .chain(["layout", "directFallbackLayout"].into_iter().filter_map(|key| document.get(key)))
            .filter_map(|layout| layout.get("id").and_then(Value::as_str).and_then(|id| id.parse().ok()))
            .collect();
        let mut item_count = 0;
        let mut item_policies: BTreeMap<(uuid::Uuid, uuid::Uuid), AssetPolicy> = BTreeMap::new();
        for playlist in wire.playlist.into_iter().chain(wire.direct_fallback_playlist).chain(wire.playlists) {
            item_count += playlist.items.len();
            if item_count > MAX_ITEMS {
                return Err(NativeManifestError::Bound);
            }
            for item in playlist.items {
                if !matches!(item.delivery_policy.as_str(), "download" | "stream" | "automatic") {
                    return Err(NativeManifestError::DeliveryPolicy);
                }
                if let Some(layout) = item.layout_id {
                    if !layout_ids.contains(&layout) {
                        return Err(NativeManifestError::Reference);
                    }
                    continue;
                }
                match item.asset_type.as_str() {
                    "widget" => {
                        if !widget_ids.contains(&item.asset_id) {
                            return Err(NativeManifestError::Reference);
                        }
                        continue;
                    }
                    "website" => continue,
                    _ => {}
                }
                let Some(variant) = item.variant_id else { return Err(NativeManifestError::Reference) };
                by_variant.get(&(item.asset_id, variant)).ok_or(NativeManifestError::Reference)?;
                let policy = match item.delivery_policy.as_str() {
                    "download" => AssetPolicy::Download,
                    "stream" => AssetPolicy::Stream,
                    _ => AssetPolicy::Automatic,
                };
                item_policies
                    .entry((item.asset_id, variant))
                    .and_modify(|merged| *merged = merged.merge(policy))
                    .or_insert(policy);
            }
        }
        let mut forced_downloads: BTreeSet<(uuid::Uuid, uuid::Uuid)> = BTreeSet::new();
        if let Some(branding) = document.get("branding").filter(|value| !value.is_null()) {
            exact_asset(branding, "logoAssetId", "logoVariantId", &by_variant, &mut forced_downloads)?;
        }
        if let Some(websites) = document.get("websites") {
            for website in websites.as_array().ok_or(NativeManifestError::Structure)? {
                exact_asset(website, "fallbackImageAssetId", "fallbackVariantId", &by_variant, &mut forced_downloads)?;
            }
        }
        for key in ["layout", "directFallbackLayout"] {
            if let Some(layout) = document.get(key).filter(|value| !value.is_null()) {
                check_layout(layout, &by_variant, &mut forced_downloads)?;
            }
        }
        for layout in &wire.layouts {
            check_layout(layout, &by_variant, &mut forced_downloads)?;
        }
        let mut state_entries = 0;
        for plugin in &wire.plugins {
            if plugin.get("type").and_then(Value::as_str) == Some("brand_bug")
                && let Some(config) = plugin.get("config")
            {
                exact_asset(config, "imageAssetId", "imageVariantId", &by_variant, &mut forced_downloads)?;
            }
            if plugin.get("type").and_then(Value::as_str) == Some(crate::plugin_host::PLUGIN_STATE_TYPE) {
                // Plugin API v2 state exists only from v21, and only in the
                // shape and bounds the Server produces.
                if wire.schema_version < 21 {
                    return Err(NativeManifestError::Schema);
                }
                state_entries += 1;
                if state_entries > crate::plugin_host::MAX_STATE_ENTRIES {
                    return Err(NativeManifestError::Bound);
                }
                let references =
                    crate::plugin_host::validate_plugin_state(plugin).map_err(|_| NativeManifestError::Structure)?;
                for key in references.all() {
                    // Declared plugin media and font files are verified
                    // downloads like any other reference outside a playlist.
                    forced_downloads.insert(key);
                    if !by_variant.contains_key(&key) {
                        return Err(NativeManifestError::Reference);
                    }
                }
            }
        }
        crate::resolve(&document, 0).map_err(|_| NativeManifestError::Schedule)?;
        crate::resolve_display_policy(&document, 0).map_err(|_| NativeManifestError::Schedule)?;
        // Package blocks exist only from v18. An older document carrying
        // one is corrupt: no released server emits that combination.
        if wire.schema_version < 18
            && wire.widgets.iter().any(|widget| widget.pointer("/presentation/component/package").is_some())
        {
            return Err(NativeManifestError::Schema);
        }
        // Frame blocks exist only from v19.
        if wire.schema_version < 19
            && wire.widgets.iter().any(|widget| {
                widget.pointer("/presentation/component/package/frame").is_some_and(|frame| !frame.is_null())
            })
        {
            return Err(NativeManifestError::Schema);
        }
        let mut required_bundles = Vec::new();
        let mut seen_bundle = BTreeSet::new();
        let mut required_frames = Vec::new();
        let mut seen_frame = BTreeSet::new();
        for widget in &wire.widgets {
            // A widget claims at most one artifact: a frame block takes
            // the frame path, anything else takes the bundle path.
            if let Some(frame) = extract_frame(widget)? {
                // Keep every authorization identity even when the CAS bytes match.
                if seen_frame.insert((frame.kind, frame.package_id.clone(), frame.package_digest, frame.digest)) {
                    required_frames.push(frame);
                }
                continue;
            }
            let Some(bundle) = extract_bundle(widget)? else { continue };
            // One CAS object per bundle digest; the package digest is
            // activation evidence, not a second fetch.
            if !seen_bundle.insert(bundle.digest) {
                continue;
            }
            required_bundles.push(bundle);
        }
        let mut plugin_ids = BTreeSet::new();
        for plugin in &wire.plugins {
            if plugin.get("type").and_then(Value::as_str) != Some("external_plugin") {
                continue;
            }
            if wire.schema_version < 20 {
                return Err(NativeManifestError::Schema);
            }
            let frame = extract_plugin_frame(plugin)?;
            if !plugin_ids.insert(plugin.get("id").and_then(Value::as_str))
                || plugin_ids.len() > 32
                || required_frames.iter().any(|existing| {
                    existing.digest == frame.digest
                        && (existing.size_bytes != frame.size_bytes || existing.kind != frame.kind)
                })
            {
                return Err(NativeManifestError::Frame);
            }
            if seen_frame.insert((frame.kind, frame.package_id.clone(), frame.package_digest, frame.digest)) {
                required_frames.push(frame);
            }
        }
        // A variant streams only when every one of its uses allows it: any
        // policy-less reference (layout, branding, fallback, plugin) or any
        // `download` playlist item keeps it a verified download.
        for asset in &mut assets {
            let key = (asset.asset_id, asset.variant_id);
            asset.policy = if forced_downloads.contains(&key) {
                AssetPolicy::Download
            } else {
                item_policies.get(&key).copied().unwrap_or(AssetPolicy::Download)
            };
        }
        let required_downloads = assets.clone();
        Ok(Self {
            digest,
            document,
            version: wire.manifest_version,
            screen_id: wire.screen_id,
            assets,
            required_downloads,
            required_bundles,
            required_frames,
            purge,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn presentation_options_are_opaque_while_resource_claims_remain_validated() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let asset = uuid::Uuid::from_u128(2);
        let variant = uuid::Uuid::from_u128(3);
        let layout = uuid::Uuid::from_u128(4);
        let digest = Sha256Digest::of(b"verified bytes");
        let document = json!({
            "schemaVersion":11, "manifestVersion":1, "screenId":screen, "mode":"presentation",
            "assets":[{"assetId":asset,"variantId":variant,"sha256":digest,"fileSize":14,
                "mimeType":"image/png","downloadPath":format!("/api/v1/player/assets/{asset}/variants/{variant}")}],
            "playlist":{"id":uuid::Uuid::from_u128(5),"items":[{"id":uuid::Uuid::from_u128(6),
                "assetId":asset,"variantId":variant,"assetType":"image","deliveryPolicy":"download",
                "transition":"future-transition","fitMode":"future-fit","durationMs":1000}]},
            "playlists":[],"schedules":[],"widgets":[],"dataSources":[],"plugins":[],
            "websites":[{"futureWebsiteOption":{"value":true},"fallbackImageAssetId":asset,"fallbackVariantId":variant}],
            "layouts":[{"id":layout,"document":{"unknownLayoutProperty":{"nested":[1,2,3]},
                "canvas":{"backgroundAssetId":asset,"backgroundVariantId":variant},
                "placements":[{"type":"asset","assetId":asset,"variantId":variant,"futureVisualOption":true}]}}]
        });
        let identity = crate::manifest_digest(&document);
        let prepared = NativeManifest::parse(document.clone(), screen, identity).unwrap();
        assert_eq!(prepared.document, document);
        assert_eq!(prepared.required_downloads.len(), 1);
        assert_eq!(prepared.required_downloads[0].digest, digest);
        let mut invalid = document;
        invalid["layouts"][0]["document"]["canvas"]["backgroundVariantId"] = json!(uuid::Uuid::from_u128(99));
        assert!(matches!(NativeManifest::parse(invalid, screen, identity), Err(NativeManifestError::Reference)));
    }

    fn bundle_document(screen: ScreenId, schema: u32) -> Value {
        let widget = uuid::Uuid::from_u128(10);
        let bundle = Sha256Digest::of(b"widget code");
        let package = Sha256Digest::of(b"package");
        json!({
            "schemaVersion":schema, "manifestVersion":3, "screenId":screen, "mode":"presentation",
            "assets":[],
            "playlist":{"id":uuid::Uuid::from_u128(5),"items":[{"id":uuid::Uuid::from_u128(6),
                "assetId":widget,"assetType":"widget","deliveryPolicy":"download"}]},
            "playlists":[],"schedules":[],"dataSources":[],"plugins":[],
            "widgets":[{"assetId":widget,"name":"Scores","provider":"acme.athletics.scoreboard",
                "presentation":{"schemaVersion":3,"kind":"component",
                    "requiredCapabilities":{"widget.external-runtime":1},
                    "component":{"type":"acme.athletics.scoreboard","version":2,
                        "config":{},"dataSources":[],"media":[],"empty":"render",
                        "package":{"packageId":"acme.athletics",
                            "digest":format!("sha256:{}", package.to_hex()),
                            "sha256":bundle.to_hex(),"fileSize":11,
                            "downloadPath":"/api/v1/player/packages/acme.athletics/widgets/scoreboard"}}}}],
        })
    }

    #[test]
    fn external_bundle_claims_are_extracted_while_presentations_stay_opaque() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let bundle = Sha256Digest::of(b"widget code");
        let package = Sha256Digest::of(b"package");
        let document = bundle_document(screen, 18);
        let identity = crate::manifest_digest(&document);
        let prepared = NativeManifest::parse(document.clone(), screen, identity).unwrap();
        assert_eq!(prepared.document, document);
        assert_eq!(prepared.required_bundles.len(), 1);
        let claim = &prepared.required_bundles[0];
        assert_eq!(claim.package_id, "acme.athletics");
        assert_eq!(claim.package_digest, package);
        assert_eq!(claim.digest, bundle);
        assert_eq!(claim.size_bytes, 11);
        assert_eq!(claim.download_path, "/api/v1/player/packages/acme.athletics/widgets/scoreboard");
        // One object per bundle digest no matter how many Widgets share it.
        let mut shared = document.clone();
        shared["widgets"] = json!([shared["widgets"][0].clone(), shared["widgets"][0].clone()]);
        let identity = crate::manifest_digest(&shared);
        let prepared = NativeManifest::parse(shared, screen, identity).unwrap();
        assert_eq!(prepared.required_bundles.len(), 1);
    }

    fn frame_document(screen: ScreenId, schema: u32) -> Value {
        let widget = uuid::Uuid::from_u128(10);
        let frame = Sha256Digest::of(b"frame document");
        let package = Sha256Digest::of(b"package");
        json!({
            "schemaVersion":schema, "manifestVersion":3, "screenId":screen, "mode":"presentation",
            "assets":[],
            "playlist":{"id":uuid::Uuid::from_u128(5),"items":[{"id":uuid::Uuid::from_u128(6),
                "assetId":widget,"assetType":"widget","deliveryPolicy":"download"}]},
            "playlists":[],"schedules":[],"dataSources":[],"plugins":[],
            "widgets":[{"assetId":widget,"name":"Scores","provider":"acme.athletics.scoreboard",
                "presentation":{"schemaVersion":3,"kind":"component",
                    "requiredCapabilities":{"widget.external-runtime":2},
                    "component":{"type":"acme.athletics.scoreboard","version":2,
                        "config":{},"dataSources":[],"media":[],"empty":"render",
                        "package":{"packageId":"acme.athletics",
                            "digest":format!("sha256:{}", package.to_hex()),
                            "frame":{"sha256":frame.to_hex(),"fileSize":14,
                                "downloadPath":"/api/v1/player/packages/acme.athletics/widgets/scoreboard/frame"}}}}}],
        })
    }

    fn plugin_entry(package: &str, local: &str) -> Value {
        json!({
            "id": format!("{package}.{local}"), "type":"external_plugin", "version":1,"definitionVersion":1,
            "package":{"packageId":package,"packageDigest":format!("sha256:{}", Sha256Digest::of(b"package")),
                "contributionId":format!("{package}.{local}"),
                "frame":{"sha256":Sha256Digest::of(b"plugin frame").to_hex(),"fileSize":12,
                    "downloadPath":format!("/api/v1/player/packages/{package}/plugins/{local}/frame")}},
            "runtime":{"tier":"live","surfaces":["corner.bottom-left"]},"state":{"count":12},
            "validUntil":"2026-10-13T12:01:15Z"
        })
    }

    /// Plugin API v2 state is Runtime data: v21 only, bounded, and its media
    /// is a forced verified download that must be in the asset catalog.
    #[test]
    fn plugin_state_requires_schema_21_and_declared_media_in_the_catalog() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let asset = uuid::Uuid::from_u128(2);
        let variant = uuid::Uuid::from_u128(3);
        let digest = Sha256Digest::of(b"verified bytes");
        let state = json!({"id":"beacon-1","type":"plugin_state","version":1,"plugin":"sample_beacon",
            "definitionVersion":1,"stateType":"sample_beacon","stateVersion":1,"state":{"label":"Lobby"},
            "media":[{"assetId":asset,"variantId":variant}]});
        let mut document = json!({
            "schemaVersion":21, "manifestVersion":1, "screenId":screen, "mode":"presentation",
            "assets":[{"assetId":asset,"variantId":variant,"sha256":digest,"fileSize":14,
                "mimeType":"image/png","downloadPath":format!("/api/v1/player/assets/{asset}/variants/{variant}")}],
            "playlists":[],"schedules":[],"widgets":[],"dataSources":[],"plugins":[state.clone()],
        });
        let prepared = NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)).unwrap();
        assert_eq!(prepared.required_downloads.len(), 1);
        assert_eq!(prepared.required_downloads[0].policy, AssetPolicy::Download);

        document["schemaVersion"] = json!(20);
        assert!(matches!(
            NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)),
            Err(NativeManifestError::Schema)
        ));
        document["schemaVersion"] = json!(21);
        document["assets"] = json!([]);
        assert!(matches!(
            NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)),
            Err(NativeManifestError::Reference)
        ));
        let mut unknown = state;
        unknown["version"] = json!(2);
        unknown["media"] = json!([]);
        document["plugins"] = json!([unknown]);
        assert!(matches!(
            NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)),
            Err(NativeManifestError::Structure)
        ));
    }

    #[test]
    fn plugin_frames_require_schema_20_and_keep_every_package_authorization_identity() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let mut document = frame_document(screen, 20);
        document["plugins"] = json!([plugin_entry("acme.presence", "badge"), plugin_entry("other.presence", "badge")]);
        let prepared = NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)).unwrap();
        assert_eq!(prepared.document, document);
        assert_eq!(prepared.required_frames.len(), 3);
        assert_eq!(prepared.required_frames[0].kind, player_types::frames::FrameKind::Widget);
        assert_eq!(prepared.required_frames[1].kind, player_types::frames::FrameKind::ExternalPlugin);
        assert_eq!(prepared.required_frames[1].digest, prepared.required_frames[2].digest);
        assert_ne!(prepared.required_frames[1].package_id, prepared.required_frames[2].package_id);
        document["schemaVersion"] = json!(19);
        assert!(matches!(
            NativeManifest::parse(document.clone(), screen, crate::manifest_digest(&document)),
            Err(NativeManifestError::Schema)
        ));
    }

    #[test]
    fn plugin_execution_claims_are_strict_and_state_is_bounded() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let document = frame_document(screen, 20);
        for (pointer, value) in [
            ("/version", json!(2)),
            ("/definitionVersion", json!(0)),
            ("/package/contributionId", json!("other.presence.badge")),
            ("/package/packageDigest", json!("sha256:invalid")),
            ("/package/frame/sha256", json!("invalid")),
            ("/package/frame/fileSize", json!(0)),
            ("/package/frame/fileSize", json!(MAX_FRAME_BYTES + 1)),
            ("/package/frame/downloadPath", json!("/api/v1/player/packages/other.presence/plugins/badge/frame")),
            ("/runtime/tier", json!("root")),
            ("/runtime/surfaces", json!(["overlay", "overlay"])),
            ("/state", json!([12])),
            ("/state", json!({"text":"x".repeat(16 * 1024)})),
            ("/validUntil", json!("tomorrow")),
        ] {
            let mut entry = plugin_entry("acme.presence", "badge");
            *entry.pointer_mut(pointer).unwrap() = value;
            let mut invalid = document.clone();
            invalid["plugins"] = json!([entry]);
            assert!(
                matches!(
                    NativeManifest::parse(invalid.clone(), screen, crate::manifest_digest(&invalid)),
                    Err(NativeManifestError::Frame)
                ),
                "accepted {pointer}"
            );
        }
        let mut deep = json!(null);
        for _ in 0..20 {
            deep = json!({"nested":deep});
        }
        let mut entry = plugin_entry("acme.presence", "badge");
        entry["state"] = deep;
        let mut invalid = document.clone();
        invalid["plugins"] = json!([entry]);
        assert!(matches!(
            NativeManifest::parse(invalid.clone(), screen, crate::manifest_digest(&invalid)),
            Err(NativeManifestError::Frame)
        ));
        let entry = plugin_entry("acme.presence", "badge");
        invalid["plugins"] = json!([entry.clone(), entry]);
        assert!(matches!(
            NativeManifest::parse(invalid.clone(), screen, crate::manifest_digest(&invalid)),
            Err(NativeManifestError::Frame)
        ));
    }

    #[test]
    fn external_frame_claims_are_extracted_while_presentations_stay_opaque() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let frame = Sha256Digest::of(b"frame document");
        let package = Sha256Digest::of(b"package");
        let document = frame_document(screen, 19);
        let identity = crate::manifest_digest(&document);
        let prepared = NativeManifest::parse(document.clone(), screen, identity).unwrap();
        assert_eq!(prepared.document, document);
        assert_eq!(prepared.required_bundles.len(), 0);
        assert_eq!(prepared.required_frames.len(), 1);
        let claim = &prepared.required_frames[0];
        assert_eq!(claim.package_id, "acme.athletics");
        assert_eq!(claim.package_digest, package);
        assert_eq!(claim.digest, frame);
        assert_eq!(claim.size_bytes, 14);
        assert_eq!(claim.download_path, "/api/v1/player/packages/acme.athletics/widgets/scoreboard/frame");
        // One object per frame digest no matter how many Widgets share it.
        let mut shared = document.clone();
        shared["widgets"] = json!([shared["widgets"][0].clone(), shared["widgets"][0].clone()]);
        let identity = crate::manifest_digest(&shared);
        let prepared = NativeManifest::parse(shared, screen, identity).unwrap();
        assert_eq!(prepared.required_frames.len(), 1);
    }

    #[test]
    fn malformed_frame_claims_fail_the_manifest() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let mutate_package = |key: &str, value: Value| {
            let mut document = frame_document(screen, 19);
            document["widgets"][0]["presentation"]["component"]["package"][key] = value;
            let identity = crate::manifest_digest(&document);
            NativeManifest::parse(document, screen, identity)
        };
        let mutate_frame = |key: &str, value: Value| {
            let mut document = frame_document(screen, 19);
            document["widgets"][0]["presentation"]["component"]["package"]["frame"][key] = value;
            let identity = crate::manifest_digest(&document);
            NativeManifest::parse(document, screen, identity)
        };
        for (key, value) in
            [("packageId", json!("not a package")), ("digest", json!("deadbeef")), ("digest", json!("sha256:xyz"))]
        {
            assert!(
                matches!(mutate_package(key, value), Err(NativeManifestError::Frame)),
                "claim with bad {key} parsed"
            );
        }
        for (key, value) in [
            ("sha256", json!("xyz")),
            ("sha256", json!("00")),
            ("fileSize", json!(0)),
            ("fileSize", json!(2 * 1024 * 1024)),
            ("downloadPath", json!("/api/v1/system/identity")),
            ("downloadPath", json!("/api/v1/player/../escape")),
        ] {
            assert!(matches!(mutate_frame(key, value), Err(NativeManifestError::Frame)), "frame with bad {key} parsed");
        }
        let mut missing = frame_document(screen, 19);
        missing["widgets"][0]["presentation"]["component"]["package"]["frame"]
            .as_object_mut()
            .unwrap()
            .remove("sha256");
        let identity = crate::manifest_digest(&missing);
        assert!(matches!(NativeManifest::parse(missing, screen, identity), Err(NativeManifestError::Frame)));
        // A frame block below v19 is corrupt: no server emits it there.
        for schema in [17, 18] {
            let older = frame_document(screen, schema);
            let identity = crate::manifest_digest(&older);
            assert!(matches!(NativeManifest::parse(older, screen, identity), Err(NativeManifestError::Schema)));
        }
    }

    #[test]
    fn malformed_bundle_claims_fail_the_manifest() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let mutate = |key: &str, value: Value| {
            let mut document = bundle_document(screen, 18);
            document["widgets"][0]["presentation"]["component"]["package"][key] = value;
            let identity = crate::manifest_digest(&document);
            NativeManifest::parse(document, screen, identity)
        };
        for (key, value) in [
            ("packageId", json!("not a package")),
            ("packageId", json!("tilecast")),
            ("digest", json!("deadbeef")),
            ("digest", json!("sha256:xyz")),
            ("sha256", json!("xyz")),
            ("sha256", json!("00")),
            ("fileSize", json!(0)),
            ("fileSize", json!(2 * 1024 * 1024)),
            ("downloadPath", json!("/api/v1/system/identity")),
            ("downloadPath", json!("/api/v1/player/../escape")),
        ] {
            assert!(matches!(mutate(key, value), Err(NativeManifestError::Bundle)), "claim with bad {key} parsed");
        }
        let mut missing = bundle_document(screen, 18);
        missing["widgets"][0]["presentation"]["component"]["package"].as_object_mut().unwrap().remove("sha256");
        let identity = crate::manifest_digest(&missing);
        assert!(matches!(NativeManifest::parse(missing, screen, identity), Err(NativeManifestError::Bundle)));
        // A package block below v18 is corrupt: no server emits it there.
        let older = bundle_document(screen, 17);
        let identity = crate::manifest_digest(&older);
        assert!(matches!(NativeManifest::parse(older, screen, identity), Err(NativeManifestError::Schema)));
    }

    fn policy_asset(asset: uuid::Uuid, variant: uuid::Uuid, mime: &str, size: u64) -> Value {
        json!({
            "assetId": asset, "variantId": variant,
            "sha256": Sha256Digest::of(format!("{asset}{variant}").as_bytes()).to_hex(),
            "fileSize": size, "mimeType": mime,
            "downloadPath": format!("/api/v1/player/assets/{asset}/variants/{variant}"),
        })
    }

    fn policy_item(asset: uuid::Uuid, variant: uuid::Uuid, policy: &str) -> Value {
        json!({
            "id": uuid::Uuid::new_v4(), "assetId": asset, "variantId": variant,
            "assetType": "video", "deliveryPolicy": policy,
        })
    }

    fn policy_document(screen: ScreenId, assets: Vec<Value>, items: Vec<Value>, extra: Value) -> Value {
        let mut document = json!({
            "schemaVersion": 11, "manifestVersion": 1, "screenId": screen, "mode": "presentation",
            "assets": assets,
            "playlist": {"id": uuid::Uuid::from_u128(5), "items": items},
            "playlists": [], "schedules": [], "widgets": [], "dataSources": [], "plugins": [],
        });
        for (key, value) in extra.as_object().unwrap() {
            document[key] = value.clone();
        }
        document
    }

    fn parse_policy(document: Value, screen: ScreenId) -> NativeManifest {
        let identity = crate::manifest_digest(&document);
        NativeManifest::parse(document, screen, identity).expect("policy manifest parses")
    }

    #[test]
    fn delivery_policy_merges_across_items_with_download_winning() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let (a1, v1) = (uuid::Uuid::from_u128(21), uuid::Uuid::from_u128(22));
        let (a2, v2) = (uuid::Uuid::from_u128(23), uuid::Uuid::from_u128(24));
        let (a3, v3) = (uuid::Uuid::from_u128(25), uuid::Uuid::from_u128(26));
        let document = policy_document(
            screen,
            vec![
                policy_asset(a1, v1, "video/mp4", 100),
                policy_asset(a2, v2, "video/mp4", 100),
                policy_asset(a3, v3, "video/mp4", 100),
            ],
            vec![
                policy_item(a1, v1, "automatic"),
                policy_item(a1, v1, "stream"),
                policy_item(a2, v2, "stream"),
                policy_item(a2, v2, "download"),
                policy_item(a3, v3, "automatic"),
            ],
            json!({}),
        );
        let manifest = parse_policy(document, screen);
        let policy = |asset: uuid::Uuid| manifest.assets.iter().find(|a| a.asset_id == asset).expect("asset").policy;
        assert_eq!(policy(a1), AssetPolicy::Stream);
        assert_eq!(policy(a2), AssetPolicy::Download);
        assert_eq!(policy(a3), AssetPolicy::Automatic);
        // Small videos: only the explicit stream settles as a stream.
        let claims = crate::stream_claims(&manifest, 1000);
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0].reason, StreamReason::Explicit);
        assert_eq!(claims[0].mime_type, "video/mp4");
    }

    #[test]
    fn policy_less_references_force_a_verified_download() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let (a1, v1) = (uuid::Uuid::from_u128(31), uuid::Uuid::from_u128(32));
        let (a2, v2) = (uuid::Uuid::from_u128(33), uuid::Uuid::from_u128(34));
        let document = policy_document(
            screen,
            vec![policy_asset(a1, v1, "video/mp4", 100), policy_asset(a2, v2, "video/mp4", 100)],
            vec![policy_item(a1, v1, "stream"), policy_item(a2, v2, "stream")],
            json!({
                "layouts": [{"id": uuid::Uuid::from_u128(4), "document": {"placements": [
                    {"type": "asset", "assetId": a1, "variantId": v1},
                ]}}],
                "websites": [{"fallbackImageAssetId": a2, "fallbackVariantId": v2}],
            }),
        );
        let manifest = parse_policy(document, screen);
        assert!(manifest.assets.iter().all(|asset| asset.policy == AssetPolicy::Download));
        assert!(crate::stream_claims(&manifest, 1000).is_empty());
    }

    #[test]
    fn oversize_automatic_videos_stream_while_images_download() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let (big, big_v) = (uuid::Uuid::from_u128(41), uuid::Uuid::from_u128(42));
        let (small, small_v) = (uuid::Uuid::from_u128(43), uuid::Uuid::from_u128(44));
        let (img, img_v) = (uuid::Uuid::from_u128(45), uuid::Uuid::from_u128(46));
        let document = policy_document(
            screen,
            vec![
                policy_asset(big, big_v, "video/mp4", 10_000),
                policy_asset(small, small_v, "video/mp4", 100),
                policy_asset(img, img_v, "image/png", 10_000),
            ],
            vec![
                policy_item(big, big_v, "automatic"),
                policy_item(small, small_v, "automatic"),
                policy_item(img, img_v, "stream"),
            ],
            json!({}),
        );
        let manifest = parse_policy(document, screen);
        let claims = crate::stream_claims(&manifest, 1000);
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0].reason, StreamReason::Oversize);
        assert_eq!(claims[0].size_bytes, 10_000);
        // The stream-policy image still downloads: the fallback is video-only.
        assert!(manifest.assets.iter().find(|a| a.asset_id == img).is_some());
    }

    #[test]
    fn unknown_delivery_policy_fails_the_manifest() {
        let screen = ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let (asset, variant) = (uuid::Uuid::from_u128(51), uuid::Uuid::from_u128(52));
        let document = policy_document(
            screen,
            vec![policy_asset(asset, variant, "video/mp4", 100)],
            vec![policy_item(asset, variant, "torrent")],
            json!({}),
        );
        let identity = crate::manifest_digest(&document);
        assert!(matches!(NativeManifest::parse(document, screen, identity), Err(NativeManifestError::DeliveryPolicy)));
    }
}
