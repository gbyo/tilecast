//! Manifest projection: the verified manifest, resolved at one corrected
//! instant, as the `RuntimePresentation` JSON the shared Runtime renders.
//!
//! The semantics are the reference hosts': native selection through Core,
//! availability windows, item defaults from the accepted player
//! configuration, content references for every media object, and a
//! projection context (manifest subset plus media aliases) the Runtime
//! projects widget and layout references from.
//!
//! Remote web renders in host-layer child views (`capabilities.remoteWeb`
//! is `host-view`): Website items project with the server's Website
//! configuration plus the player configuration's `website` overrides,
//! and web/YouTube Widgets flow through their `requiredCapabilities`
//! like any other Widget.

use player_core::{ManifestAsset, NativeManifest, Selection, Source, VerifiedContentRef, VerifiedFrameRef};
use serde_json::Value;
use std::collections::BTreeMap;

use crate::player_config::PlayerConfig;

pub const CONTENT_URI_PREFIX: &str = "tcmedia://sha256/";
const LAYOUT_ITEM_PREFIX: &str = "layout-";
/// Largest projection context carried to the Runtime.
pub const MAX_PROJECTION_BYTES: usize = 3 * 1024 * 1024;

/// Builds the content URI for a digest. The Runtime never sees this form:
/// the port substitutes granted `tcmedia://cap/` URIs before sending.
pub fn content_uri(digest: &player_types::Sha256Digest) -> String {
    format!("{CONTENT_URI_PREFIX}{}", digest.to_hex())
}

/// Parses a content URI. Returns `None` for anything that is not exactly
/// `tcmedia://sha256/<digest>`.
pub fn parse_content_uri(value: &str) -> Option<player_types::Sha256Digest> {
    value.strip_prefix(CONTENT_URI_PREFIX).and_then(|hex| player_types::Sha256Digest::parse(hex).ok())
}

#[derive(Debug, thiserror::Error, Clone, PartialEq, Eq)]
pub enum ProjectionError {
    #[error("manifest structure is invalid")]
    Structure,
    #[error("manifest references an unavailable or ambiguous media variant")]
    Reference,
    #[error("manifest schedule is invalid")]
    Schedule,
    #[error("manifest exceeds the supported projection bound")]
    Bound,
    #[error("manifest contains an invalid frame claim")]
    Frame,
    #[error("presentation is incompatible with this renderer: {0}")]
    Incompatible(Incompatibility),
}

impl ProjectionError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::Structure => "manifest_structure_invalid",
            Self::Reference => "manifest_reference_invalid",
            Self::Schedule => "manifest_schedule_invalid",
            Self::Bound => "manifest_bound_exceeded",
            Self::Frame => "manifest_frame_invalid",
            Self::Incompatible(reason) => reason.code(),
        }
    }
}

/// A precise reason a presentation cannot run on this renderer (shared
/// with every native host; see `player_core::manifest_incompatibilities`).
pub use player_core::ManifestIncompatibility as Incompatibility;

/// A synchronized group's timeline for one presentation (shared with every
/// native host).
pub use player_core::GroupTiming;

/// One media alias: manifest asset/variant identity to a content URI the
/// port substitutes a grant for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaAlias {
    pub asset_id: uuid::Uuid,
    pub variant_id: uuid::Uuid,
    pub uri: String,
}

/// What the Runtime shows and why.
#[derive(Debug, Clone)]
pub struct ResolvedPresentation {
    /// The `RuntimePresentation` JSON.
    pub document: Value,
    /// The shared timeline of a synchronized group, when the screen belongs
    /// to one and shows a playlist.
    pub timing: Option<GroupTiming>,
    pub content: Vec<VerifiedContentRef>,
    /// Every verified frame claim of the manifest, granted alongside the
    /// content so the port can authorize the projection's frame table.
    pub frames: Vec<VerifiedFrameRef>,
    /// The `ProjectionContextV1` JSON, when an item needs Runtime projection.
    pub projection: Option<Value>,
    pub plugins: Vec<Value>,
    pub plugin_aliases: Vec<MediaAlias>,
    pub selection: Selection,
    pub next_transition_ms: Option<i64>,
}

use player_core::manifest_playlists as playlists_of;

fn available_at(value: &Value, now_ms: i64) -> Result<bool, ProjectionError> {
    player_core::available_at(value, now_ms).map_err(|_| ProjectionError::Structure)
}

fn next_availability_transition(document: &Value, now_ms: i64) -> Result<Option<i64>, ProjectionError> {
    player_core::next_availability_transition(document, now_ms).map_err(|_| ProjectionError::Structure)
}

/// This screen's panel of a Span canvas, or `None` for a Mirror screen.
pub use player_core::span_viewport;

/// Everything in `document` a renderer with `features` cannot safely
/// provide. An empty list means compatible. The host prepares against the
/// installed release; the connected renderer's support is checked at
/// activation.
pub fn incompatibilities(
    document: &Value,
    assets: &[ManifestAsset],
    features: crate::host::RendererFeatures,
) -> Vec<Incompatibility> {
    player_core::manifest_incompatibilities(
        document,
        assets,
        player_core::CompatibilityProfiles::Packaged(&crate::renderer_adapter::packaged_profile(features)),
    )
}

/// The timing fields of a projected Runtime item.
fn projected_timing(built: &Value) -> player_core::ProjectedItemTiming<'_> {
    player_core::ProjectedItemTiming {
        kind: built.get("kind").and_then(Value::as_str).unwrap_or(""),
        duration_ms: built.get("durationMs").and_then(Value::as_u64),
        video_start_offset_ms: built.get("videoStartOffsetMs").and_then(Value::as_u64),
        video_end_offset_ms: built.get("videoEndOffsetMs").and_then(Value::as_u64),
    }
}

pub struct Projector<'a> {
    native: &'a NativeManifest,
}

impl std::fmt::Debug for Projector<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Projector").finish_non_exhaustive()
    }
}

impl<'a> Projector<'a> {
    pub fn new(native: &'a NativeManifest) -> Self {
        Self { native }
    }

    fn document(&self) -> &Value {
        &self.native.document
    }

    fn asset(&self, asset_id: &str, variant_id: &str) -> Option<&ManifestAsset> {
        let key: (uuid::Uuid, uuid::Uuid) = (asset_id.parse().ok()?, variant_id.parse().ok()?);
        self.native.assets.iter().find(|asset| (asset.asset_id, asset.variant_id) == key)
    }

    fn asset_value(&self, asset: &ManifestAsset) -> Option<&Value> {
        self.document().get("assets")?.as_array()?.iter().find(|value| {
            value.get("assetId").and_then(Value::as_str) == Some(&asset.asset_id.to_string())
                && value.get("variantId").and_then(Value::as_str) == Some(&asset.variant_id.to_string())
        })
    }

    fn content_ref(asset: &ManifestAsset) -> Result<VerifiedContentRef, ProjectionError> {
        Ok(VerifiedContentRef {
            sha256: asset.digest,
            size_bytes: asset.size_bytes,
            mime_type: player_types::bounded::SafeText::new(asset.mime_type.clone())
                .map_err(|_| ProjectionError::Structure)?,
            // The Windows host requires downloads; stream-backed claims
            // are an Edge capability it does not advertise.
            stream: None,
        })
    }

    /// Every distinct package/frame authorization identity. CAS may share
    /// identical bytes; the Runtime still needs each package's table entry.
    fn frame_refs(&self) -> Result<Vec<VerifiedFrameRef>, ProjectionError> {
        let mut frames = Vec::with_capacity(self.native.required_frames.len());
        for claim in &self.native.required_frames {
            if frames.iter().any(|existing: &VerifiedFrameRef| {
                existing.sha256 == claim.digest
                    && existing.kind == claim.kind
                    && existing.package_id.as_str() == claim.package_id
                    && existing.package_digest == claim.package_digest
            }) {
                continue;
            }
            frames.push(VerifiedFrameRef {
                kind: claim.kind,
                package_id: player_types::bounded::SafeText::new(claim.package_id.clone())
                    .map_err(|_| ProjectionError::Frame)?,
                package_digest: claim.package_digest,
                sha256: claim.digest,
                size_bytes: claim.size_bytes,
            });
        }
        Ok(frames)
    }

    fn widget(&self, asset_id: &str) -> Option<&Value> {
        self.document()
            .get("widgets")?
            .as_array()?
            .iter()
            .find(|widget| widget.get("assetId").and_then(Value::as_str) == Some(asset_id))
    }

    /// A Website asset as the reference player builds it: the server's
    /// Website configuration, with the player configuration's `website`
    /// overrides. Returns `false` when the manifest has no usable Website
    /// for the asset; the caller then skips the item.
    fn website_item(
        &self,
        built: &mut Value,
        asset_id: &str,
        config: &PlayerConfig,
        now_ms: i64,
        content: &mut BTreeMap<player_types::Sha256Digest, VerifiedContentRef>,
    ) -> Result<bool, ProjectionError> {
        let Some(site) = self
            .document()
            .get("websites")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|site| site.get("assetId").and_then(Value::as_str) == Some(asset_id))
        else {
            return Ok(false);
        };
        let url = site.get("url").and_then(Value::as_str).unwrap_or("");
        if !crate::remote_web::valid_url(url) {
            return Ok(false);
        }
        let string = |key: &str| site.get(key).and_then(Value::as_str).unwrap_or("");
        let positive = |key: &str| site.get(key).and_then(Value::as_u64).filter(|value| *value > 0);
        let website = &config.runtime.website;
        let mut fallback_src = Value::Null;
        if let Some(fallback) = site.get("fallbackImageAssetId").and_then(Value::as_str) {
            let variant = site.get("fallbackVariantId").and_then(Value::as_str);
            let asset = self.native.assets.iter().find(|asset| {
                asset.asset_id.to_string() == fallback
                    && variant.is_none_or(|variant| asset.variant_id.to_string() == variant)
                    && self.asset_value(asset).is_some_and(|value| available_at(value, now_ms).unwrap_or(false))
            });
            if let Some(asset) = asset {
                fallback_src = Value::String(content_uri(&asset.digest));
                content.entry(asset.digest).or_insert(Self::content_ref(asset)?);
            }
        }
        let hosts: Vec<Value> = site
            .get("allowedHosts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .take(crate::remote_web::MAX_HOSTS)
            .map(|host| Value::String(host.chars().take(crate::remote_web::MAX_HOST).collect()))
            .collect();
        built["kind"] = Value::String("website".into());
        built["src"] = Value::String(url.to_owned());
        built["website"] = serde_json::json!({
            "loadTimeoutSeconds": website.timeout_seconds.or(positive("loadTimeoutSeconds")).unwrap_or(20),
            "refreshIntervalSeconds": site.get("refreshIntervalSeconds").and_then(Value::as_u64),
            "zoomPercent": positive("zoomPercent").or(website.default_zoom_percent).unwrap_or(100),
            "javascriptEnabled": site.get("javascriptEnabled").and_then(Value::as_bool).unwrap_or(true),
            "domStorageEnabled": site.get("domStorageEnabled").and_then(Value::as_bool).unwrap_or(true),
            "cookiePolicy": website.cookie_policy.as_deref().unwrap_or(match string("cookiePolicy") {
                "" => "first_party",
                policy => policy,
            }),
            "reloadPolicy": match string("reloadPolicy") { "" => "on_each_activation", policy => policy },
            "customUserAgent": string("customUserAgent").chars().take(256).collect::<String>(),
            "scrollX": site.get("scrollX").and_then(Value::as_u64).unwrap_or(0),
            "scrollY": site.get("scrollY").and_then(Value::as_u64).unwrap_or(0),
            "backgroundColor": match string("backgroundColor") { "" => "#0E141B", color => color },
            "failureBehavior": match string("failureBehavior") {
                "" => website.default_failure_behavior.as_deref().unwrap_or("placeholder"),
                behavior => behavior,
            },
            "fallbackSrc": fallback_src,
            "allowedHosts": hosts,
        });
        Ok(true)
    }

    /// A branded status surface, with the manifest's logo when one is
    /// available.
    #[allow(clippy::too_many_arguments)]
    fn status(
        &self,
        state: &str,
        title: &str,
        message: &str,
        status: &str,
        now_ms: i64,
        config: &PlayerConfig,
    ) -> Result<(Value, Vec<VerifiedContentRef>), ProjectionError> {
        let mut content = Vec::new();
        let logo = self
            .document()
            .get("branding")
            .filter(|value| !value.is_null())
            .and_then(|branding| {
                self.asset(branding.get("logoAssetId")?.as_str()?, branding.get("logoVariantId")?.as_str()?)
            })
            .filter(|asset| self.asset_value(asset).is_some_and(|value| available_at(value, now_ms).unwrap_or(false)));
        let logo_src = match logo {
            Some(asset) => {
                content.push(Self::content_ref(asset)?);
                Some(content_uri(&asset.digest))
            }
            None => None,
        };
        let branding = &config.runtime.branding;
        let mut surface = serde_json::json!({
            "state": state,
            "title": title.chars().take(120).collect::<String>(),
            "message": message.chars().take(480).collect::<String>(),
            "backgroundColor": branding.background(),
            "textColor": branding.text(),
            "status": status,
        });
        if let Some(logo_src) = logo_src {
            surface["logoSrc"] = Value::String(logo_src);
        }
        if let Some(footer) = branding.footer_text.as_deref() {
            surface["footerText"] = Value::String(footer.chars().take(240).collect());
        }
        Ok((surface, content))
    }

    /// The branded surface for a screen whose playback an administrator
    /// disabled (the reference player's `brandingFallback`).
    pub fn disabled_surface(
        &self,
        now_ms: i64,
        config: &PlayerConfig,
    ) -> Result<(Value, Vec<VerifiedContentRef>), ProjectionError> {
        let branding = &config.runtime.branding;
        self.status(
            "disabled",
            branding.disabled_title.as_deref().unwrap_or("Screen disabled"),
            branding.disabled_message.as_deref().unwrap_or(""),
            "disabled",
            now_ms,
            config,
        )
    }

    /// The manifest subset the trusted runtime's `renderWidget` and
    /// `renderLayout` read, plus the media map for every asset variant.
    fn projection(&self, config: &PlayerConfig) -> Result<(Value, Vec<VerifiedContentRef>), ProjectionError> {
        let mut manifest = serde_json::Map::new();
        for key in [
            "screenId",
            "assets",
            "playlist",
            "directFallbackPlaylist",
            "playlists",
            "websites",
            "widgets",
            "dataSources",
            "layouts",
            "layout",
            "canvas",
            "viewport",
        ] {
            if let Some(value) = self.document().get(key).filter(|value| !value.is_null()) {
                manifest.insert(key.to_owned(), value.clone());
            }
        }
        let mut media = Vec::with_capacity(self.native.assets.len());
        let mut content = Vec::with_capacity(self.native.assets.len());
        for asset in &self.native.assets {
            media.push(serde_json::json!({
                "assetId": asset.asset_id.to_string(),
                "variantId": asset.variant_id.to_string(),
                "uri": content_uri(&asset.digest),
            }));
            if !content.iter().any(|existing: &VerifiedContentRef| existing.sha256 == asset.digest) {
                content.push(Self::content_ref(asset)?);
            }
        }
        let manifest = Value::Object(manifest);
        if serde_json::to_vec(&manifest).map_or(true, |bytes| bytes.len() > MAX_PROJECTION_BYTES) {
            return Err(ProjectionError::Bound);
        }
        let mut context = serde_json::json!({"schema": 1, "clockOffsetMs": 0, "manifest": manifest, "media": media});
        if !config.runtime.playback.context.is_empty() {
            context["playback"] = Value::Object(config.runtime.playback.context.clone());
        }
        context["website"] = config.runtime.website.projection_context();
        Ok((context, content))
    }

    /// Supported built-in plugins, their media aliases and content.
    #[allow(clippy::type_complexity)]
    fn plugins(&self) -> Result<(Vec<Value>, Vec<MediaAlias>, Vec<VerifiedContentRef>), ProjectionError> {
        let mut plugins = Vec::new();
        let mut aliases = Vec::new();
        let mut content = Vec::new();
        for plugin in self.document().get("plugins").and_then(Value::as_array).into_iter().flatten() {
            if player_core::is_runtime_plugin_data(plugin) {
                for (asset_id, variant_id) in player_core::plugin_state_media(plugin) {
                    let asset =
                        self.asset(&asset_id.to_string(), &variant_id.to_string()).ok_or(ProjectionError::Reference)?;
                    if !aliases.iter().any(|alias: &MediaAlias| {
                        alias.asset_id == asset.asset_id && alias.variant_id == asset.variant_id
                    }) {
                        aliases.push(MediaAlias {
                            asset_id: asset.asset_id,
                            variant_id: asset.variant_id,
                            uri: content_uri(&asset.digest),
                        });
                    }
                    if !content.iter().any(|existing: &VerifiedContentRef| existing.sha256 == asset.digest) {
                        content.push(Self::content_ref(asset)?);
                    }
                }
                plugins.push(plugin.clone());
                continue;
            }
            let kind = plugin.get("type").and_then(Value::as_str).unwrap_or("");
            if player_core::is_retired_plugin(kind) {
                tracing::warn!(component = "manifest", event = "retired_plugin_ignored", kind);
                continue;
            }
            if !crate::renderer_adapter::profile::FEATURES.contains(&format!("plugin.{kind}").as_str()) {
                return Err(ProjectionError::Incompatible(Incompatibility::Plugin(kind.chars().take(32).collect())));
            }
            plugins.push(plugin.clone());
        }
        Ok((plugins, aliases, content))
    }

    /// The group timeline when this screen is in a synchronized group. The
    /// anchor is the takeover's, the Quick Present's or the active schedule
    /// window's start, and otherwise the group's playback epoch.
    fn group_timing(&self, selection: &Selection, items: &[Value], source: &[Value]) -> Option<GroupTiming> {
        player_core::group_timing(self.document(), selection, || {
            items
                .iter()
                .map(|built| {
                    let item = source
                        .iter()
                        .find(|item| item.get("id").and_then(Value::as_str) == built.get("id").and_then(Value::as_str));
                    self.effective_duration_ms(built, item)
                })
                .collect()
        })
    }

    /// The reference player's effective duration, from the shared rule.
    fn effective_duration_ms(&self, built: &Value, item: Option<&Value>) -> u64 {
        let asset_seconds = item.and_then(|item| {
            let asset = self.asset(item.get("assetId")?.as_str()?, item.get("variantId")?.as_str()?)?;
            self.asset_value(asset)?.get("durationSeconds")?.as_f64()
        });
        player_core::effective_duration_ms(projected_timing(built), item, asset_seconds)
    }

    /// Resolves the server-compiled manifest at one corrected server instant
    /// under the accepted player configuration.
    pub fn resolve(&self, now_ms: i64, config: &PlayerConfig) -> Result<ResolvedPresentation, ProjectionError> {
        let selection = player_core::resolve(self.document(), now_ms).map_err(|_| ProjectionError::Schedule)?;
        let availability = next_availability_transition(self.document(), now_ms)?;
        let next_transition_ms = match (selection.next_transition_ms, availability) {
            (Some(schedule), Some(content)) => Some(schedule.min(content)),
            (Some(value), None) | (None, Some(value)) => Some(value),
            (None, None) => None,
        };
        let (plugins, plugin_aliases, plugin_content) = self.plugins()?;
        let frames = self.frame_refs()?;
        let finish =
            |document: Value, mut content: Vec<VerifiedContentRef>, projection: Option<Value>, selection: Selection| {
                for reference in &plugin_content {
                    if !content.iter().any(|existing| existing.sha256 == reference.sha256) {
                        content.push(reference.clone());
                    }
                }
                ResolvedPresentation {
                    document,
                    timing: None,
                    content,
                    frames: frames.clone(),
                    projection,
                    plugins: plugins.clone(),
                    plugin_aliases: plugin_aliases.clone(),
                    selection,
                    next_transition_ms,
                }
            };

        if let (Some(layout_id), None) = (selection.layout_id, selection.playlist_id) {
            let (projection, content) = self.projection(config)?;
            let document = serde_json::json!({
                "state": "playing",
                "items": [{
                    "id": format!("{LAYOUT_ITEM_PREFIX}{layout_id}"),
                    "kind": "layout",
                    "src": "",
                    "durationMs": Value::Null,
                    "fitMode": "contain",
                    "transition": "none",
                    "audioEnabled": false,
                    "volume": 0.0,
                    "videoStartOffsetMs": Value::Null,
                    "videoEndOffsetMs": Value::Null,
                    "layout": {"layoutId": layout_id.to_string()},
                }],
                "generation": self.native.version.max(0) as u64,
                "synchronized": false,
            });
            return Ok(finish(document, content, Some(projection), selection));
        }

        let Some(playlist_id) = selection.playlist_id else {
            let branding = &config.runtime.branding;
            let (document, content) = self.status(
                "idle",
                branding.no_content_title.as_deref().unwrap_or("No content assigned"),
                branding.no_content_message.as_deref().unwrap_or(""),
                "no_content",
                now_ms,
                config,
            )?;
            return Ok(finish(document, content, None, selection));
        };
        let playlist = playlists_of(self.document())
            .find(|playlist| playlist.get("id").and_then(Value::as_str) == Some(&playlist_id.to_string()))
            .ok_or(ProjectionError::Reference)?;
        let source_items = playlist.get("items").and_then(Value::as_array).ok_or(ProjectionError::Structure)?;
        let mut items = Vec::with_capacity(source_items.len());
        let mut content_by_digest = BTreeMap::new();
        let mut needs_projection = false;
        let mut skipped_unsupported = false;
        let span = span_viewport(self.document()).map_err(ProjectionError::Incompatible)?;
        // Images are cropped to the panel, as on Electron; Layouts are
        // clipped by the shared projector; Span video is a server-made panel
        // variant and is played as it is.
        for item in source_items {
            if !available_at(item, now_ms)? {
                continue;
            }
            let item_id = item.get("id").and_then(Value::as_str).ok_or(ProjectionError::Structure)?;
            let asset_type = item.get("assetType").and_then(Value::as_str).unwrap_or("");
            let authored_duration = match item.get("durationMs") {
                Some(Value::Number(value)) => Some(value.as_u64().ok_or(ProjectionError::Structure)?),
                None | Some(Value::Null) => None,
                _ => return Err(ProjectionError::Structure),
            };
            let settings = crate::player_config::item_settings(
                item.as_object().ok_or(ProjectionError::Structure)?,
                &config.runtime.playback,
                authored_duration,
            );
            let number = |key: &str| -> Result<Option<u64>, ProjectionError> {
                match item.get(key) {
                    None | Some(Value::Null) => Ok(None),
                    Some(Value::Number(value)) => value.as_u64().map(Some).ok_or(ProjectionError::Structure),
                    _ => Err(ProjectionError::Structure),
                }
            };
            let mut built = serde_json::json!({
                "id": item_id.chars().take(128).collect::<String>(),
                "kind": "image",
                "src": "",
                "durationMs": settings.duration_ms,
                "fitMode": settings.fit_mode,
                "transition": settings.transition,
                "audioEnabled": settings.audio_enabled,
                "volume": settings.volume,
                "videoStartOffsetMs": Value::Null,
                "videoEndOffsetMs": Value::Null,
            });
            if let Some(layout_id) = item.get("layoutId").and_then(Value::as_str) {
                built["kind"] = Value::String("layout".into());
                built["layout"] = serde_json::json!({ "layoutId": layout_id });
                needs_projection = true;
                items.push(built);
                continue;
            }
            let asset_id = item.get("assetId").and_then(Value::as_str).ok_or(ProjectionError::Reference)?;
            if asset_type == "widget" || self.widget(asset_id).is_some() {
                self.widget(asset_id).ok_or(ProjectionError::Reference)?;
                built["kind"] = Value::String("widget".into());
                built["widget"] = serde_json::json!({ "widgetAssetId": asset_id });
                needs_projection = true;
                items.push(built);
                continue;
            }
            if asset_type == "website" {
                if !self.website_item(&mut built, asset_id, config, now_ms, &mut content_by_digest)? {
                    skipped_unsupported = true;
                    continue;
                }
                items.push(built);
                continue;
            }
            let variant_id = item.get("variantId").and_then(Value::as_str).ok_or(ProjectionError::Reference)?;
            let asset = self.asset(asset_id, variant_id).ok_or(ProjectionError::Reference)?;
            let asset_value = self.asset_value(asset).ok_or(ProjectionError::Reference)?;
            if !available_at(asset_value, now_ms)? {
                continue;
            }
            let kind = if asset.mime_type.starts_with("image/") {
                "image"
            } else if asset.mime_type.starts_with("video/") {
                "video"
            } else {
                return Err(ProjectionError::Incompatible(Incompatibility::ContentType(
                    asset.mime_type.chars().take(32).collect(),
                )));
            };
            built["kind"] = Value::String(kind.into());
            if kind == "video" {
                built["videoStartOffsetMs"] = number("videoStartOffsetMs")?.into();
                built["videoEndOffsetMs"] = number("videoEndOffsetMs")?.into();
            } else if let Some(span) = span.clone() {
                built["viewport"] = span;
            }
            built["src"] = Value::String(content_uri(&asset.digest));
            content_by_digest.entry(asset.digest).or_insert(Self::content_ref(asset)?);
            items.push(built);
        }
        // Synchronized groups fail closed: removing an entry changes their
        // shared timeline.
        let synchronized = self.document().get("syncGroup").is_some_and(|group| !group.is_null());
        if items.is_empty() || (synchronized && skipped_unsupported) {
            let (document, content) = self.status(
                "unavailable",
                "Content unavailable",
                "Assigned content is not currently available.",
                "unavailable",
                now_ms,
                config,
            )?;
            return Ok(finish(document, content, None, selection));
        }
        let mut content: Vec<VerifiedContentRef> = content_by_digest.into_values().collect();
        // The runtime projects the start Layout itself, also for plain media.
        let mut start_layout = player_core::attract_start_layout(self.document(), playlist);
        let projected = if needs_projection {
            Some(self.projection(config)?)
        } else if start_layout.is_some() {
            // The items do not need the projection, so they play without input
            // when it cannot be made.
            let projected = self.projection(config).ok();
            if projected.is_none() {
                start_layout = None;
            }
            projected
        } else {
            None
        };
        let projection = projected.map(|(projection, projection_content)| {
            for reference in projection_content {
                if !content.iter().any(|existing| existing.sha256 == reference.sha256) {
                    content.push(reference);
                }
            }
            projection
        });
        let timing = self.group_timing(&selection, &items, source_items);
        let mut document = serde_json::json!({
            "state": "playing",
            "items": items,
            "generation": self.native.version.max(0) as u64,
            "takeover": selection.source == Source::Takeover,
            "synchronized": timing.is_some(),
        });
        if let Some(start) = start_layout {
            document["interaction"] = serde_json::json!({ "startLayoutId": start });
        }
        let mut resolved = finish(document, content, projection, selection);
        resolved.timing = timing;
        Ok(resolved)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Windows host: every optional feature.
    const FULL: crate::host::RendererFeatures =
        crate::host::RendererFeatures { remote_web: true, external_frames: true };

    fn website_native() -> NativeManifest {
        NativeManifest {
            digest: player_types::Sha256Digest::from_bytes([7; 32]),
            document: serde_json::json!({
                "websites": [{
                    "assetId": "site-1",
                    "url": "https://example.com/board",
                    "allowedHosts": ["example.com"],
                    "zoomPercent": 125,
                    "backgroundColor": "#112233",
                }],
            }),
            version: 1,
            screen_id: player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(3)),
            assets: Vec::new(),
            required_downloads: Vec::new(),
            required_bundles: Vec::new(),
            required_frames: Vec::new(),
        }
    }

    #[test]
    fn website_playlist_requires_remote_web() {
        let mut native = website_native();
        native.document["playlists"] = serde_json::json!([{"items": [{"assetType": "website", "assetId": "site-1"}]}]);
        assert!(matches!(
            incompatibilities(&native.document, &native.assets, crate::host::RendererFeatures::BASE).as_slice(),
            [Incompatibility::ContentType(kind)] if kind == "website"
        ));
        let remote_web = crate::host::RendererFeatures { remote_web: true, external_frames: false };
        assert!(incompatibilities(&native.document, &native.assets, remote_web).is_empty());
    }

    #[test]
    fn retired_plugin_does_not_hide_supported_siblings() {
        assert!(!crate::renderer_adapter::profile::FEATURES.contains(&"plugin.brand_bug"));
        let screen = player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(3));
        let value = serde_json::json!({"schemaVersion": 13, "manifestVersion": 1, "screenId": screen.to_string(),
            "mode": "presentation", "assets": [], "playlists": [], "widgets": [], "plugins": [
            {"type": "brand_bug", "version": 1, "config": {}},
            {"type": "countdown_bar", "version": 1, "config": {}}
        ]});
        let native = NativeManifest::parse(value, screen, player_types::Sha256Digest::from_bytes([7; 32]))
            .expect("cached manifest");
        let (entries, aliases, content) = Projector::new(&native).plugins().expect("supported siblings");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["type"], "countdown_bar");
        assert!(aliases.is_empty() && content.is_empty());
    }

    #[test]
    fn external_surface_uses_verified_frames_instead_of_a_bundled_feature_id() {
        let entry: Value =
            serde_json::from_str(include_str!("../../../packages/manifest-schema/external-plugin-entry-fixture.json"))
                .expect("fixture");
        let screen = player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(3));
        let value = serde_json::json!({"schemaVersion":20,"manifestVersion":1,"screenId":screen.to_string(),"mode":"presentation",
            "assets":[],"playlists":[],"widgets":[],"plugins":[entry.clone()]});
        let native = NativeManifest::parse(value, screen, player_types::Sha256Digest::from_bytes([7; 32]))
            .expect("verified external member");
        let (forwarded, aliases, content) = Projector::new(&native).plugins().expect("external channel");
        assert_eq!(forwarded, vec![entry]);
        assert_eq!(native.required_frames.len(), 1);
        assert_eq!(native.required_frames[0].kind, player_types::frames::FrameKind::ExternalPlugin);
        assert!(aliases.is_empty() && content.is_empty());
        assert!(incompatibilities(&native.document, &native.assets, crate::host::RendererFeatures::BASE).is_empty());
    }

    #[test]
    fn plugin_state_is_runtime_data_routed_by_player_core() {
        let entry: Value =
            serde_json::from_str(include_str!("../../../packages/manifest-schema/plugin-state-entry-fixture.json"))
                .expect("fixture");
        let screen = player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(3));
        let value = serde_json::json!({"schemaVersion":21,"manifestVersion":1,"screenId":screen.to_string(),"mode":"presentation",
            "assets":[],"playlists":[],"widgets":[],"plugins":[entry.clone()]});
        let native = NativeManifest::parse(value, screen, player_types::Sha256Digest::from_bytes([7; 32]))
            .expect("v2 state member");
        let (forwarded, aliases, content) = Projector::new(&native).plugins().expect("state channel");
        assert_eq!(forwarded, vec![entry]);
        assert!(aliases.is_empty() && content.is_empty());
        assert!(incompatibilities(&native.document, &native.assets, crate::host::RendererFeatures::BASE).is_empty());
    }

    #[test]
    fn frame_claims_project_deduplicated_by_document() {
        use player_core::ManifestFrame;
        let mut native = website_native();
        let claim = ManifestFrame {
            kind: player_types::frames::FrameKind::Widget,
            package_id: "acme.athletics".to_owned(),
            package_digest: player_types::Sha256Digest::from_bytes([9; 32]),
            digest: player_types::Sha256Digest::from_bytes([11; 32]),
            size_bytes: 512,
            download_path: "/api/v1/player/packages/acme.athletics/frame".to_owned(),
        };
        native.required_frames = vec![claim.clone(), claim];
        let projector = Projector::new(&native);
        let frames = projector.frame_refs().expect("frames");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].package_id.as_str(), "acme.athletics");
        assert_eq!(frames[0].package_digest, player_types::Sha256Digest::from_bytes([9; 32]));
        assert_eq!(frames[0].sha256, player_types::Sha256Digest::from_bytes([11; 32]));
        assert_eq!(frames[0].size_bytes, 512);
    }

    #[test]
    fn website_items_project_with_config_overrides() {
        let native = website_native();
        let projector = Projector::new(&native);
        let mut config = PlayerConfig::default();
        config.runtime.website.timeout_seconds = Some(45);
        let mut built = serde_json::json!({"id": "item-1"});
        let mut content = BTreeMap::new();
        assert!(projector.website_item(&mut built, "site-1", &config, 1_000, &mut content).expect("projects"));
        assert_eq!(built["kind"].as_str(), Some("website"));
        assert_eq!(built["src"].as_str(), Some("https://example.com/board"));
        assert_eq!(built["website"]["loadTimeoutSeconds"].as_u64(), Some(45));
        assert_eq!(built["website"]["zoomPercent"].as_u64(), Some(125));
        assert_eq!(built["website"]["backgroundColor"].as_str(), Some("#112233"));
        assert_eq!(built["website"]["cookiePolicy"].as_str(), Some("first_party"));
        assert_eq!(built["website"]["reloadPolicy"].as_str(), Some("on_each_activation"));
        assert!(content.is_empty());
    }

    #[test]
    fn an_attract_loop_names_its_start_layout_and_carries_the_projection() {
        const PLAYLIST: &str = "11111111-1111-4111-8111-111111111111";
        const START: &str = "22222222-2222-4222-8222-222222222222";
        let mut native = website_native();
        native.document["playlist"] = serde_json::json!({"id": PLAYLIST, "revision": 1, "name": "Loop",
            "items": [{"id": "33333333-3333-4333-8333-333333333333", "assetId": "site-1", "assetType": "website",
                "durationMs": 5000}],
            "interaction": {"startLayoutId": START}});
        native.document["selection"] = serde_json::json!({"playlistId": PLAYLIST, "source": "direct_fallback"});
        native.document["directFallbackPlaylist"] = native.document["playlist"].clone();
        let project = |native: &NativeManifest| {
            Projector::new(native).resolve(1_000, &PlayerConfig::default()).expect("projects")
        };
        // The manifest does not carry the Layout: the Playlist still plays, and
        // the Runtime learns that its items are display-only.
        let unavailable = project(&native);
        assert_eq!(unavailable.document["state"], "playing", "{}", unavailable.document);
        assert_eq!(unavailable.document["interaction"]["startLayoutId"], START);
        native.document["layouts"] = serde_json::json!([{"id": START, "document": {"schemaVersion": 2,
            "canvas": {"width": 1920, "height": 1080}, "placements": []}}]);
        let attract = project(&native);
        assert_eq!(attract.document["interaction"]["startLayoutId"], START);
        assert!(attract.projection.is_some());
        // The items do not need the projection, so its bound stops only touch.
        native.document["dataSources"] = serde_json::json!([{"name": "x".repeat(MAX_PROJECTION_BYTES)}]);
        let bounded = project(&native);
        assert_eq!(bounded.document["state"], "playing");
        assert!(bounded.document.get("interaction").is_none());
        assert!(bounded.projection.is_none());
    }

    #[test]
    fn website_items_skip_without_a_usable_site() {
        let native = website_native();
        let projector = Projector::new(&native);
        let config = PlayerConfig::default();
        let mut built = serde_json::json!({"id": "item-1"});
        let mut content = BTreeMap::new();
        assert!(!projector.website_item(&mut built, "missing", &config, 1_000, &mut content).expect("answers"));
    }

    /// The shared native corpus: every native host accepts and rejects the
    /// same documents with its installed release profile.
    #[test]
    fn shared_native_compatibility_corpus_holds_on_the_host_layer() {
        let corpus: serde_json::Value =
            serde_json::from_str(include_str!("../../player-core/tests/fixtures/manifest-compatibility.json"))
                .expect("corpus");
        let conformance = &corpus["hostConformance"];
        for case in conformance["acceptedByEveryNativeHost"].as_array().expect("accepted") {
            assert_eq!(incompatibilities(&case["document"], &[], FULL), vec![], "{}", case["name"]);
        }
        for case in conformance["rejectedByEveryNativeHost"].as_array().expect("rejected") {
            let codes: Vec<&str> =
                incompatibilities(&case["document"], &[], FULL).iter().map(Incompatibility::code).collect();
            let expected: Vec<&str> =
                case["expect"].as_array().expect("expect").iter().filter_map(|pair| pair[0].as_str()).collect();
            assert_eq!(codes, expected, "{}", case["name"]);
        }
    }

    /// Bound and frame failures report the same reason codes as Edge and
    /// Android.
    #[test]
    fn projection_bound_and_frame_failures_use_the_shared_reason_codes() {
        let mut native = website_native();
        native.document["widgets"] = serde_json::json!([{"name": "x".repeat(MAX_PROJECTION_BYTES)}]);
        let bound = Projector::new(&native).projection(&PlayerConfig::default()).expect_err("over the bound");
        assert_eq!(bound.reason_code(), "manifest_bound_exceeded");

        let mut native = website_native();
        native.required_frames.push(player_core::ManifestFrame {
            kind: player_types::frames::FrameKind::Widget,
            package_id: "p".repeat(129),
            package_digest: player_types::Sha256Digest::from_bytes([1; 32]),
            digest: player_types::Sha256Digest::from_bytes([2; 32]),
            size_bytes: 1,
            download_path: "/frames/widget".to_owned(),
        });
        let frame = Projector::new(&native).frame_refs().expect_err("invalid package id");
        assert_eq!(frame.reason_code(), "manifest_frame_invalid");
    }
}
