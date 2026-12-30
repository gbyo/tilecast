//! Activates prepared manifests from the local cache.
//!
//! Preparation (`manifest_sync`) stores a manifest as pending only after every
//! object it needs is verified and only while it is the target: the server's
//! latest valid manifest answer. This task decides what the renderer shows:
//!
//! * the committed (active) presentation, re-resolved at every schedule and
//!   availability boundary at the corrected clock, with or without a server;
//! * a pending presentation, activated at an item boundary, after its bounded
//!   grace period, immediately for a takeover or Quick Present, or when
//!   nothing is playing;
//! * promotion of that pending presentation to active only after the current
//!   renderer accepted exactly its activation and reported meaningful content
//!   evidence for it, and only while it is still the target.
//!
//! A pending manifest superseded by a newer target is discarded and never
//! promoted; if it was being tried on screen, the committed presentation
//! returns until the newer one is ready. Pins follow the same rule: only the
//! active, pending and on-screen manifests keep theirs.
//!
//! What may reach the screen follows the reference player's precedence
//! (`player.ts#buildPresentation`): safe mode first, then the rest surface
//! outside configured active hours, then the disabled surface while an
//! administrator has disabled playback, then content. A takeover or Quick
//! Present outranks both the rest and the disabled surfaces. A pending
//! manifest is never promoted while a policy surface is shown, because it
//! has not produced evidence on screen; it is tried when content returns.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use edge_protocol::ipc::presentation::PresentationDocument;

use crate::daemon::DaemonContext;
use crate::manifest::{Candidate, ResolvedPresentation};
use crate::player_config::PlayerConfig;
use crate::presentation::{ActivationSource, PlaybackIdentity, ServerExtras};
use player_core::Source;

pub use player_core::{ActivationGate as Gate, should_activate_pending};

pub fn gate(config: &PlayerConfig, playback_disabled: bool, now_ms: i64) -> (Option<Gate>, Option<i64>) {
    player_core::activation_gate(&config.native, playback_disabled, now_ms)
}

/// A takeover or Quick Present outranks the policy surfaces.
pub use player_core::overrides_activation_gate as overrides_gate;

/// The surface for `gate`. The disabled surface carries the manifest's
/// branding logo when a verified candidate is available.
pub fn gate_document(
    gate: Gate,
    config: &PlayerConfig,
    candidate: Option<&Candidate>,
    now_ms: i64,
) -> (PresentationDocument, Vec<edge_protocol::ipc::presentation::ContentRef>) {
    use edge_protocol::bounded::{SafeText, ShortToken};
    match gate {
        Gate::Rest => (
            PresentationDocument::Sleep {
                display: ShortToken::new(config.runtime.power.outside_display.as_str()).ok(),
                text: Some(SafeText::lossy(&config.runtime.power.outside_text)),
                text_color: Some(SafeText::lossy(config.runtime.branding.text())),
                wake_animation: Some(config.runtime.power.wake_animation),
            },
            Vec::new(),
        ),
        Gate::Disabled => {
            if let Some(Ok(surface)) = candidate.map(|candidate| candidate.disabled_surface(now_ms, config)) {
                return surface;
            }
            let branding = &config.runtime.branding;
            (
                PresentationDocument::Disabled(edge_protocol::ipc::presentation::StatusSurface {
                    title: SafeText::lossy(branding.disabled_title.as_deref().unwrap_or("Screen disabled")),
                    message: SafeText::lossy(branding.disabled_message.as_deref().unwrap_or("")),
                    background_color: Some(SafeText::lossy(branding.background())),
                    text_color: Some(SafeText::lossy(branding.text())),
                    logo_src: None,
                    footer_text: branding.footer_text.as_deref().map(SafeText::lossy),
                    status: Some(SafeText::lossy("disabled")),
                }),
                Vec::new(),
            )
        }
    }
}

/// Shows a policy surface unless it is already on screen.
async fn show_policy(
    context: &DaemonContext,
    document: PresentationDocument,
    content: Vec<edge_protocol::ipc::presentation::ContentRef>,
    local_now_ms: i64,
) {
    let mut engine = context.presentation.lock().await;
    let showing = engine.current().is_some_and(|current| {
        current.source == ActivationSource::Policy && current.document == document && current.content == content
    });
    if !showing {
        tracing::info!(component = "activation", event = "policy_surface", state = document.state_name());
        if let Err(error) = engine.activate(document, content, None, ActivationSource::Policy, local_now_ms) {
            tracing::warn!(component = "activation", event = "policy_surface_rejected", error = %error);
        }
    }
}

fn identity(candidate: &Candidate, resolved: &ResolvedPresentation) -> PlaybackIdentity {
    let selection = &resolved.selection;
    PlaybackIdentity {
        manifest: candidate.digest,
        manifest_version: candidate.version,
        selection_source: match selection.source {
            Source::Takeover => "takeover",
            Source::QuickPresent => "quick_present",
            Source::Schedule => "schedule",
            Source::Direct => "direct",
            Source::None => "none",
        },
        playlist_id: selection.playlist_id,
        layout_id: selection.layout_id,
        schedule_id: selection.schedule_id,
        takeover_id: selection.takeover_id,
        next_transition_ms: resolved.next_transition_ms,
    }
}

fn extras(
    resolved: &ResolvedPresentation,
    offset_ms: i64,
    streams: HashMap<edge_protocol::Sha256Digest, player_core::StreamSource>,
) -> ServerExtras {
    ServerExtras {
        timing: resolved.timing.as_ref().map(|timing| edge_protocol::ipc::event::SyncTiming {
            group_id: edge_protocol::bounded::SafeText::lossy(&timing.group_id),
            anchor_unix_ms: timing.anchor_ms,
            durations_ms: timing.durations_ms.clone(),
            clock_offset_ms: offset_ms,
        }),
        projection: resolved.projection.clone(),
        plugins: resolved.plugins.clone(),
        plugin_aliases: resolved.plugin_aliases.clone(),
        streams,
    }
}

/// Stream backends for this activation: the manifest's stream claims
/// intersected with the projected content, so gated content (mismatch,
/// policy surfaces) never gains a network backend.
fn stream_sources(
    context: &DaemonContext,
    candidate: &Candidate,
    content: &[edge_protocol::ipc::presentation::ContentRef],
) -> HashMap<edge_protocol::Sha256Digest, player_core::StreamSource> {
    let Some(cas) = context.cas.as_ref() else { return HashMap::new() };
    let in_content: BTreeSet<edge_protocol::Sha256Digest> = content.iter().map(|reference| reference.sha256).collect();
    player_core::stream_claims(candidate, cas.download_threshold_bytes())
        .into_iter()
        .filter(|claim| in_content.contains(&claim.digest))
        .filter_map(|claim| {
            player_core::StreamSource::new(claim.download_path).map(|source| (claim.digest, source)).ok()
        })
        .collect()
}

#[derive(Debug, PartialEq)]
struct SelectionKey {
    source: &'static str,
    playlist: Option<uuid::Uuid>,
    layout: Option<uuid::Uuid>,
    schedule: Option<uuid::Uuid>,
    takeover: Option<uuid::Uuid>,
}

impl From<&PlaybackIdentity> for SelectionKey {
    fn from(identity: &PlaybackIdentity) -> Self {
        Self {
            source: identity.selection_source,
            playlist: identity.playlist_id,
            layout: identity.layout_id,
            schedule: identity.schedule_id,
            takeover: identity.takeover_id,
        }
    }
}

#[derive(Debug, PartialEq)]
struct PresentationKey {
    document: PresentationDocument,
    content: Vec<edge_protocol::ipc::presentation::ContentRef>,
    timing: Option<(String, i64, Vec<u64>)>,
    identity: Option<SelectionKey>,
}

struct Host(Arc<DaemonContext>);

#[async_trait::async_trait]
impl player_core::OfflineActivationHost for Host {
    type Configuration = Arc<PlayerConfig>;
    type Projection = ResolvedPresentation;
    type Key = PresentationKey;

    fn configuration(&self) -> Self::Configuration {
        crate::config_sync::effective(&self.0)
    }
    fn native_configuration<'a>(&self, configuration: &'a Self::Configuration) -> &'a player_core::NativeConfiguration {
        &configuration.native
    }
    fn project(
        &self,
        native: &player_core::NativeManifest,
        configuration: &Self::Configuration,
        time: player_core::ActivationTime,
    ) -> Result<player_core::OfflineProjection<Self::Projection, Self::Key>, &'static str> {
        let candidate = Candidate::from_native(native.clone());
        let mut resolved =
            candidate.presentation_with(time.presentation_ms(), configuration).map_err(|error| error.reason_code())?;
        // A recorded installation mismatch stops server content: the screen
        // shows the mismatch surface instead of anything the old server sent.
        if let Some(record) = crate::mismatch::content_blocked(&self.0) {
            resolved.document = crate::mismatch::mismatch_surface(&record);
            resolved.timing = None;
            resolved.content = Vec::new();
            resolved.projection = None;
            resolved.plugins = Vec::new();
            resolved.plugin_aliases = Vec::new();
        }
        // Durable playlist resume, before the activation key is computed: the
        // resumed order is the projection, so it never reads as a change.
        // After a mismatch gate the content is empty and this is a no-op.
        {
            let mut resume = self.0.resume.lock().unwrap_or_else(|poison| poison.into_inner());
            resume.observe_manifest(&candidate.document, &candidate.digest.to_hex(), candidate.version);
            crate::resume::maybe_rotate(
                &mut resume,
                &mut resolved,
                &candidate.digest.to_hex(),
                candidate.version,
                configuration.runtime.playback.resume_after_restart(),
                time.presentation_ms(),
            );
        }
        let metadata = crate::renderer_adapter::metadata(
            &resolved.document,
            ActivationSource::ServerManifest,
            resolved.projection.as_ref(),
        )
        .map_err(|_| "presentation_requirements_invalid")?;
        let identity = identity(&candidate, &resolved);
        let key = PresentationKey {
            document: resolved.document.clone(),
            content: resolved.content.clone(),
            // Clock correction must not restart an existing synchronized timeline.
            timing: resolved.timing.as_ref().map(|t| (t.group_id.clone(), t.anchor_ms, t.durations_ms.clone())),
            identity: Some(SelectionKey::from(&identity)),
        };
        Ok(player_core::OfflineProjection {
            key,
            source: resolved.selection.source,
            requirements: metadata.requirements,
            next_transition_ms: resolved.next_transition_ms,
            projection: resolved,
        })
    }
    async fn current(&self) -> Option<player_core::OfflineCurrent<Self::Key>> {
        let engine = self.0.presentation.lock().await;
        engine.current().map(|activation| player_core::OfflineCurrent {
            source: activation.source,
            manifest: activation.manifest(),
            key: PresentationKey {
                document: activation.document.clone(),
                content: activation.content.clone(),
                timing: activation
                    .timing
                    .as_ref()
                    .map(|t| (t.group_id.as_str().to_owned(), t.anchor_unix_ms, t.durations_ms.clone())),
                identity: activation.identity.as_ref().map(SelectionKey::from),
            },
            accepted: engine.current_is_accepted(),
            evidence: engine.current_has_activation_evidence(),
            // Content that this installation may no longer show never waits.
            interaction: if crate::mismatch::content_blocked(&self.0).is_some() { None } else { engine.interaction() },
            playing: matches!(&activation.document, PresentationDocument::Playing { items, .. } if !items.is_empty()),
        })
    }
    fn preserve_plugin_generation(
        &self,
        candidate: &player_core::NativeManifest,
        current: &Self::Key,
        projection: &mut player_core::OfflineProjection<Self::Projection, Self::Key>,
    ) {
        if let PresentationDocument::Playing { generation: active, .. } = &current.document
            && let PresentationDocument::Playing { generation: pending, .. } = &mut projection.projection.document
            && *pending == candidate.version.max(0) as u64
        {
            *pending = *active;
            projection.key.document = projection.projection.document.clone();
        }
    }
    async fn health(&self) -> player_core::OfflineRendererHealth {
        let engine = self.0.presentation.lock().await;
        player_core::OfflineRendererHealth {
            safe_mode: engine.is_safe_mode(),
            current_refused: engine.current_refused(),
        }
    }
    async fn set_clock_offset(&self, offset_ms: i64) {
        self.0.presentation.lock().await.set_clock_offset(offset_ms);
    }
    async fn supports(&self, requirements: &[player_core::RendererRequirement]) -> bool {
        self.0.presentation.lock().await.renderer_supports(requirements)
    }
    async fn renderer_announced(&self) -> bool {
        self.0.presentation.lock().await.renderer_announced()
    }
    async fn show_gate(
        &self,
        gate: Gate,
        native: Option<&player_core::NativeManifest>,
        configuration: &Self::Configuration,
        time: player_core::ActivationTime,
    ) {
        let candidate = native.cloned().map(Candidate::from_native);
        let (document, content) = gate_document(gate, configuration, candidate.as_ref(), time.presentation_ms());
        show_policy(&self.0, document, content, time.local_ms).await;
    }
    async fn show_waiting(&self, now_ms: i64) {
        let surface = crate::daemon::status_surface_for(&self.0, true);
        let _ = self.0.presentation.lock().await.activate(
            surface,
            Vec::new(),
            None,
            ActivationSource::StatusSurface,
            now_ms,
        );
    }
    async fn external_presentation(&self) -> bool {
        self.0.airplay.active()
    }
    async fn show_external_presentation(&self, time: player_core::ActivationTime) {
        if let Some(document) = crate::airplay::document(&self.0).await {
            show_policy(&self.0, document, Vec::new(), time.local_ms).await;
        }
    }
    async fn yield_external_presentation(&self) {
        self.0.airplay.yield_to_takeover();
    }
    async fn activate(
        &self,
        native: &player_core::NativeManifest,
        resolved: Self::Projection,
        time: player_core::ActivationTime,
    ) -> Result<player_core::RendererActivationRef, &'static str> {
        let candidate = Candidate::from_native(native.clone());
        let identity = identity(&candidate, &resolved);
        let streams = stream_sources(&self.0, &candidate, &resolved.content);
        let extras = extras(&resolved, time.offset_ms, streams);
        self.0
            .presentation
            .lock()
            .await
            .activate_server_presentation(
                identity,
                resolved.document,
                resolved.content,
                resolved.frames,
                extras,
                time.local_ms,
            )
            .map(|reference| player_core::RendererActivationRef {
                activation_id: reference.activation_id,
                generation: reference.generation,
            })
            .map_err(|error| {
                tracing::warn!(component = "activation", event = "activation_rejected", error = %error);
                "activation_rejected"
            })
    }
    async fn refresh_plugins(
        &self,
        previous: player_types::Sha256Digest,
        native: &player_core::NativeManifest,
        resolved: &Self::Projection,
        time: player_core::ActivationTime,
    ) -> Result<bool, &'static str> {
        let candidate = Candidate::from_native(native.clone());
        let identity = identity(&candidate, resolved);
        let streams = stream_sources(&self.0, &candidate, &resolved.content);
        self.0.presentation.lock().await.refresh_plugins(
            previous,
            identity,
            resolved,
            extras(resolved, time.offset_ms, streams),
        )
    }
    fn promoted(&self) {
        self.0.manifest_wake.notify_one();
        self.0.display_wake.notify_one();
    }
}

pub async fn run(context: Arc<DaemonContext>) {
    if context.config.dev.fixture.is_some() {
        return;
    }
    let Some(core) = context.core.as_ref() else {
        context.shutdown.cancelled().await;
        return;
    };
    let state = core.offline_activation(context.cas.clone());
    player_core::drive_offline_activation(
        state,
        &Host(context.clone()),
        player_core::OfflineActivationSignals {
            wake: &context.manifest_wake,
            item_boundary: &context.manifest_item_boundary,
            shutdown: &context.shutdown,
        },
    )
    .await;
}
