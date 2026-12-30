//! The presentation engine: what the renderer should show, and whether it is.
//!
//! Ownership (docs/tilecast-edge.md §4): selection, scheduling, preparation and
//! health are daemon concerns. The renderer receives a complete, validated,
//! prepared [`PresentationActivate`] and reports evidence. This module:
//!
//! * holds the current activation and issues new ones
//!   ([`PresentationEngine::activate`]);
//! * validates every activation's content references before it can be sent
//!   (all referenced objects must be listed, and the caller guarantees they
//!   are verified and pinned in the CAS);
//! * sends `renderer.configure` when a renderer connects and the current
//!   activation once it reports `renderer.ready`, only if the renderer
//!   advertises every feature the presentation requires. Otherwise the screen
//!   shows an explicit "unavailable" surface and status reports the reason,
//!   rather than silently dropping content;
//! * feeds meaningful evidence into the recovery ladder
//!   in Player Core and performs its actions through the Edge port.
//!
//! Where activations come from is the caller's concern: today daemon status
//! surfaces ([`crate::daemon::status_surface`]) and the development fixture
//! source ([`crate::fixture`]). The server manifest source (the port of
//! `apps/player-linux/src/core/manifest.ts`, `schedule.ts` and
//! `player.ts#buildPresentation`) calls [`PresentationEngine::activate`] the
//! same way, after its content is verified and pinned in the CAS.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use edge_ipc::SessionHandle;
use edge_protocol::Timestamp;
use edge_protocol::bounded::{SafeText, ShortText, ShortToken};
use edge_protocol::ids::{ActivationId, SessionId};
use edge_protocol::ipc::event::{
    ActivationRef, Event, EvidenceKind, InteractionActionCount, InteractionEndReason, InteractionSession, KioskPolicy,
    MediaAlias, MediaChannelDescriptor, PresentationActivate, ProjectionContext, RendererCommandKind,
    RendererConfigure, RendererMediaRef, RendererOutput, RendererOutputState, RendererPlatform, RendererProgress,
    RendererReady, SyncTiming,
};
use edge_protocol::ipc::presentation::{
    ContentRef, FrameRef, PresentationDocument, PresentationError, StatusSurface, validate_content_references,
};
use edge_protocol::ipc::status::RendererStatus;
use player_core::RendererPort;

use crate::media::MediaRegistry;
#[cfg(test)]
use player_core::Expectation;
use player_core::{HealAction, SupervisorConfig};

// The renderer samples every ten seconds. Allow one missed sample while
// still expiring a frozen or hidden surface with no new compositor events.
const WAYLAND_OUTPUT_MAX_AGE: Duration = Duration::from_secs(25);

fn policy_time(now_ms: i64) -> Timestamp {
    Timestamp::from_unix_millis(now_ms).expect("native clock is in range")
}

fn semantic_ref(reference: ActivationRef) -> player_core::RendererActivationRef {
    player_core::RendererActivationRef { activation_id: reference.activation_id, generation: reference.generation }
}

/// Names a Widget mount failure for the last-error status. The runtime
/// reports every mount outcome as `widget <code>`; the daemon records
/// the bounded category, never the raw mount detail.
fn widget_failure_code<'a>(code: &'a str, message: &str) -> &'a str {
    if !message.starts_with("widget ") {
        return code;
    }
    if message.starts_with("widget widget_ready_timeout") {
        return "widget_sandbox_timeout";
    }
    "widget_execution_failed"
}

pub use player_core::ActivationSource;

/// Which verified presentation an activation shows and what selected it:
/// the same identifiers the reference player reports in its heartbeat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaybackIdentity {
    /// The prepared manifest this activation shows.
    pub manifest: edge_protocol::Sha256Digest,
    pub manifest_version: i64,
    pub selection_source: &'static str,
    pub playlist_id: Option<uuid::Uuid>,
    pub layout_id: Option<uuid::Uuid>,
    pub schedule_id: Option<uuid::Uuid>,
    pub takeover_id: Option<uuid::Uuid>,
    pub next_transition_ms: Option<i64>,
}

/// Everything a server presentation activation carries besides its document.
#[derive(Debug, Clone, Default)]
pub struct ServerExtras {
    /// The synchronized group's timeline, anchored at activation.
    pub timing: Option<SyncTiming>,
    pub projection: Option<ProjectionContext>,
    pub plugins: Vec<serde_json::Value>,
    pub plugin_aliases: Vec<MediaAlias>,
    /// Network backends for this activation's stream-backed videos, by
    /// content digest. Only digests also in the activation content gain
    /// grants; anything else here is never attached.
    pub streams: HashMap<edge_protocol::Sha256Digest, player_core::StreamSource>,
}

#[derive(Debug, Clone)]
pub struct Activation {
    pub id: ActivationId,
    pub generation: u64,
    /// The prepared manifest and selection for server-presentation
    /// activations.
    pub identity: Option<PlaybackIdentity>,
    pub document: PresentationDocument,
    pub renderer_metadata: player_core::RendererMetadata,
    pub content: Vec<ContentRef>,
    pub frames: Vec<FrameRef>,
    pub timing: Option<SyncTiming>,
    pub source: ActivationSource,
    pub extras: ServerExtras,
}

impl Activation {
    fn reference(&self) -> ActivationRef {
        ActivationRef { activation_id: self.id, generation: self.generation }
    }

    fn event(
        &self,
        document: PresentationDocument,
        content: Vec<RendererMediaRef>,
        timing: Option<SyncTiming>,
        projection: Option<ProjectionContext>,
    ) -> Event {
        Event::PresentationActivate(Box::new(PresentationActivate {
            activation_id: self.id,
            generation: self.generation,
            presentation: document,
            content,
            // Fallback activations carry no media and no frames.
            frames: Vec::new(),
            timing,
            projection,
        }))
    }

    pub fn manifest(&self) -> Option<edge_protocol::Sha256Digest> {
        self.identity.as_ref().map(|identity| identity.manifest)
    }
}

#[cfg(test)]
fn is_content_evidence(kind: EvidenceKind, expectation: Expectation) -> bool {
    player_core::is_content_evidence(crate::renderer_adapter::evidence(kind), expectation)
}

fn validate_media_aliases(aliases: &[MediaAlias], content: &[ContentRef]) -> Result<(), PresentationError> {
    for alias in aliases {
        let digest = edge_protocol::ipc::presentation::parse_content_uri(alias.uri.as_str())
            .ok_or_else(|| PresentationError::MalformedContentUri(alias.uri.as_str().chars().take(48).collect()))?;
        if !content.iter().any(|reference| reference.sha256 == digest) {
            return Err(PresentationError::UnlistedContent(digest.short()));
        }
    }
    Ok(())
}

#[derive(Debug)]
struct RendererLink {
    session: SessionHandle,
    ready: Option<RendererReady>,
    port: crate::renderer_adapter::EdgeRendererPort,
    /// The renderer's remote web helper is restarting (its health reason).
    remote_web_restarting: bool,
}

impl RendererLink {
    fn port(&self) -> &crate::renderer_adapter::EdgeRendererPort {
        &self.port
    }
}

#[derive(Debug)]
pub struct PresentationEngine {
    configure: RendererConfigure,
    media_registry: Arc<Mutex<MediaRegistry>>,
    clock: edge_protocol::time::SharedClock,
    current: Option<Activation>,
    renderer: Option<RendererLink>,
    incompatible_reason: Option<String>,
    native: player_core::RendererCoordinator,
    restart_count: u64,
    /// Last renderer restart (recovery rung or explicit command), restored
    /// from the supervision record so it survives daemon restarts.
    last_restart: Option<(ShortToken, Timestamp)>,
    /// Proof-of-play signals for the activity task.
    activity: Option<crate::activity::Handle>,
    /// A desktop session can render while the compositor hides its surface.
    requires_compositor_evidence: bool,
    desktop_output_at: Option<Instant>,
    /// Corrected-minus-local wall offset handed to the runtime for
    /// time-dependent projection (countdowns, date-selected records).
    clock_offset_ms: i64,
    /// Ephemeral loopback media port, set once the daemon binds it. The
    /// renderer port mirrors capability aliases onto loopback URLs for
    /// opaque frames only while this port is known.
    loopback_port: Option<u16>,
    /// First-party native plugin contributions this build compiles in. It
    /// reads what the renderer receives, so a native part and its Shared
    /// Runtime part see one plugin state.
    native_plugins: player_core::NativePluginFeed,
    /// The stall last written to the log, so a stall is reported when it
    /// starts and when it ends rather than on every supervision tick.
    reported_stall: Option<(player_core::StallReason, Option<String>, Option<String>)>,
    /// When the stall in `reported_stall` was first reported.
    reported_stall_at_ms: i64,
    /// What the last ready renderer proved: its support and whether its
    /// remote web helper was available. A restarted or reconnecting
    /// renderer keeps it until a new ready report replaces it, so routine
    /// recovery never withdraws and then announces capabilities again.
    /// Renderer health is reported on its own.
    proven: Option<(player_core::ConnectedRendererProfile, bool)>,
}

/// Recovery facts for heartbeat diagnostics. Core owns the ladder; Edge
/// projects the snapshot plus the restarts it executed.
#[derive(Debug, Clone)]
pub struct RecoveryReport {
    pub snapshot: player_core::RecoverySnapshot,
    pub restart_count: u64,
    pub last_restart: Option<(ShortToken, Timestamp)>,
    pub safe_mode_reason: Option<SafeText<240>>,
}

impl PresentationEngine {
    pub fn new(
        media_socket: &Path,
        media_registry: Arc<Mutex<MediaRegistry>>,
        kiosk: KioskPolicy,
        supervisor_config: SupervisorConfig,
        clock: edge_protocol::time::SharedClock,
        now_ms: i64,
    ) -> Self {
        let configure = RendererConfigure {
            media_channel: MediaChannelDescriptor {
                protocol: ShortToken::new("daemon-cap-v1").expect("literal token"),
                socket: SafeText::lossy(&media_socket.to_string_lossy()),
            },
            kiosk,
        };
        Self {
            configure,
            media_registry,
            clock,
            current: None,
            renderer: None,
            incompatible_reason: None,
            native: player_core::RendererCoordinator::new(
                crate::renderer_adapter::packaged_profile(),
                supervisor_config,
                policy_time(now_ms),
            ),
            restart_count: 0,
            last_restart: None,
            activity: None,
            requires_compositor_evidence: false,
            desktop_output_at: None,
            clock_offset_ms: 0,
            loopback_port: None,
            proven: None,
            // Edge provides no native plugin services yet, so a contribution
            // that requires one stays unsupported.
            native_plugins: player_core::NativePluginFeed::registered(
                player_core::NativeServices::new(),
                plugin_native_registry::contributions(),
            ),
            reported_stall: None,
            reported_stall_at_ms: 0,
        }
    }

    /// Native plugin service capabilities this build provides, for the heartbeat.
    pub fn native_plugin_capabilities(&self) -> Vec<(String, u32)> {
        self.native_plugins.capabilities()
    }

    fn corrected_now_ms(&self) -> i64 {
        self.clock.now().unix_millis().saturating_add(self.clock_offset_ms)
    }

    pub fn set_clock_offset(&mut self, offset_ms: i64) {
        self.clock_offset_ms = offset_ms;
    }

    /// Set from the local installation profile before the daemon runs any
    /// activation. Runtime progress still drives local playback and recovery.
    pub(crate) fn require_compositor_evidence(&mut self) {
        self.requires_compositor_evidence = true;
    }

    pub(crate) fn can_report_playback(&self) -> bool {
        !self.requires_compositor_evidence
    }

    pub fn set_loopback_port(&mut self, port: u16) {
        self.loopback_port = Some(port);
    }

    /// Issues a new activation and sends it if a ready renderer is connected.
    pub fn activate(
        &mut self,
        document: PresentationDocument,
        content: Vec<ContentRef>,
        timing: Option<SyncTiming>,
        source: ActivationSource,
        now_ms: i64,
    ) -> Result<ActivationRef, PresentationError> {
        self.activate_revision(document, content, Vec::new(), timing, source, None, ServerExtras::default(), now_ms)
    }

    /// Activates a prepared server presentation. The identity binds renderer
    /// acceptance and evidence to exactly this manifest.
    pub fn activate_server_presentation(
        &mut self,
        identity: PlaybackIdentity,
        document: PresentationDocument,
        content: Vec<ContentRef>,
        frames: Vec<FrameRef>,
        extras: ServerExtras,
        now_ms: i64,
    ) -> Result<ActivationRef, PresentationError> {
        if let Some(projection) = &extras.projection {
            validate_media_aliases(&projection.media, &content)?;
            edge_protocol::ipc::presentation::validate_value(&projection.manifest, &content)?;
        }
        validate_media_aliases(&extras.plugin_aliases, &content)?;
        for plugin in &extras.plugins {
            edge_protocol::ipc::presentation::validate_value(plugin, &content)?;
        }
        let timing = extras.timing.clone();
        self.activate_revision(
            document,
            content,
            frames,
            timing,
            ActivationSource::ServerManifest,
            Some(identity),
            extras,
            now_ms,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn activate_revision(
        &mut self,
        document: PresentationDocument,
        content: Vec<ContentRef>,
        frames: Vec<FrameRef>,
        timing: Option<SyncTiming>,
        source: ActivationSource,
        identity: Option<PlaybackIdentity>,
        extras: ServerExtras,
        now_ms: i64,
    ) -> Result<ActivationRef, PresentationError> {
        validate_content_references(&document, &content)?;
        let renderer_metadata = crate::renderer_adapter::metadata(&document, source, extras.projection.as_ref())?;
        let reference = self
            .native
            .begin_activation(
                ActivationId::from_uuid(uuid::Uuid::new_v4()),
                renderer_metadata.clone(),
                policy_time(now_ms),
            )
            .map_err(|_| PresentationError::InvalidRequirements)?;
        let activation = Activation {
            id: reference.activation_id,
            generation: reference.generation,
            identity,
            document,
            renderer_metadata,
            content,
            frames,
            timing,
            source,
            extras,
        };
        let reference = activation.reference();
        self.desktop_output_at = None;
        tracing::info!(
            component = "presentation",
            event = "activation_issued",
            generation = activation.generation,
            state = activation.document.state_name(),
            content = activation.content.len()
        );
        if self.can_report_playback()
            && let Some(presented) =
                crate::activity::presented(activation.source, activation.identity.as_ref(), &activation.document)
        {
            self.signal(crate::activity::Signal::Presented(presented));
        }
        self.current = Some(activation);
        self.push_current();
        Ok(reference)
    }

    pub fn refresh_plugins(
        &mut self,
        previous: edge_protocol::Sha256Digest,
        identity: PlaybackIdentity,
        resolved: &crate::manifest::ResolvedPresentation,
        extras: ServerExtras,
    ) -> Result<bool, &'static str> {
        let Some(current) = self.current.as_ref() else { return Ok(false) };
        let projection = |value: &Option<ProjectionContext>| {
            value.clone().map(|mut value| {
                value.clock_offset_ms = 0;
                value.manifest = player_core::manifest_without_plugin_revision(&value.manifest);
                value
            })
        };
        let timing = |value: &Option<SyncTiming>| {
            value.clone().map(|mut value| {
                value.clock_offset_ms = 0;
                value
            })
        };
        if current.source != ActivationSource::ServerManifest
            || current.manifest() != Some(previous)
            || current.document != resolved.document
            || current.content != resolved.content
            || current
                .frames
                .iter()
                .filter(|frame| frame.kind.is_widget())
                .ne(resolved.frames.iter().filter(|frame| frame.kind.is_widget()))
            || timing(&current.timing) != timing(&extras.timing)
            || projection(&current.extras.projection) != projection(&extras.projection)
        {
            return Ok(false);
        }
        if !self.current_is_accepted() || !self.current_has_activation_evidence() || self.current_refused() {
            return Err("plugin_refresh_renderer_unready");
        }
        validate_media_aliases(&extras.plugin_aliases, &current.content).map_err(|_| "plugin_refresh_invalid")?;
        for plugin in &extras.plugins {
            edge_protocol::ipc::presentation::validate_value(plugin, &current.content)
                .map_err(|_| "plugin_refresh_invalid")?;
        }
        let mut next = current.clone();
        next.frames = resolved.frames.clone();
        next.identity = Some(identity);
        next.extras = extras;
        let prepared =
            crate::renderer_adapter::prepare(&next, self.clock_offset_ms).map_err(|_| "plugin_refresh_invalid")?;
        let Some(link) = self.renderer.as_ref().filter(|link| link.ready.is_some()) else {
            return Err("plugin_refresh_renderer_unready");
        };
        link.port()
            .update_plugin_frames(
                prepared.reference(),
                prepared.runtime_context().ok_or("plugin_refresh_invalid")?,
                &prepared.frames().iter().filter(|frame| !frame.kind.is_widget()).cloned().collect::<Vec<_>>(),
            )
            .map_err(|_| "plugin_refresh_delivery_failed")?;
        let now_ms = self.corrected_now_ms();
        if let Some(context) = prepared.runtime_context() {
            self.native_plugins.plugins_updated(context.value(), now_ms);
        }
        self.current = Some(next);
        Ok(true)
    }

    pub fn current(&self) -> Option<&Activation> {
        self.current.as_ref()
    }

    pub fn current_manifest(&self) -> Option<edge_protocol::Sha256Digest> {
        self.current.as_ref().and_then(Activation::manifest)
    }

    /// The item the renderer last reported starting for the current
    /// activation, with when it started.
    pub fn current_item(&self) -> Option<(String, Timestamp)> {
        self.native.tracker().current_item()
    }

    pub fn current_is_server_manifest(&self) -> bool {
        self.current.as_ref().is_some_and(|activation| activation.source == ActivationSource::ServerManifest)
    }

    pub fn current_has_meaningful_progress(&self) -> bool {
        self.native.tracker().meaningful()
    }

    pub fn current_has_activation_evidence(&self) -> bool {
        self.native.has_activation_evidence()
    }

    /// Items of the current activation that the renderer proved with
    /// content evidence (an image shown, video progress, a layout rendered).
    pub fn content_evidence_items(&self) -> &BTreeSet<String> {
        self.native.tracker().content_items()
    }

    pub fn current_is_accepted(&self) -> bool {
        self.native.tracker().accepted_current()
    }

    /// The renderer refused the current activation as a whole.
    pub fn current_refused(&self) -> bool {
        self.native.tracker().refused()
    }

    /// Digests the current activation needs pinned.
    pub fn pinned_content(&self) -> BTreeSet<edge_protocol::Sha256Digest> {
        self.current.iter().flat_map(|a| a.content.iter().map(|c| c.sha256)).collect()
    }

    /// The connected renderer's connection identity.
    pub fn renderer_connection(&self) -> Option<uuid::Uuid> {
        self.renderer.as_ref().map(|link| *link.session.id().as_uuid())
    }

    pub fn renderer_connected(&mut self, session: SessionHandle, now_ms: i64) {
        let connection = *session.id().as_uuid();
        self.desktop_output_at = None;
        let port = crate::renderer_adapter::EdgeRendererPort::new(
            session.clone(),
            self.configure.media_channel.clone(),
            self.media_registry.clone(),
            self.clock.clone(),
        );
        if let Some(loopback) = self.loopback_port {
            port.set_loopback_port(loopback);
        }
        let _ = port.configure(&self.configure.kiosk);
        self.renderer = Some(RendererLink { session, ready: None, port, remote_web_restarting: false });
        self.visitor_lost();
        self.native.connected(connection, policy_time(now_ms));
    }

    /// A renderer that goes away takes its visitor session with it.
    fn visitor_lost(&self) {
        if self.interaction().is_some() {
            self.signal(crate::activity::Signal::RendererLost);
        }
    }

    pub fn renderer_disconnected(&mut self, session: SessionId) {
        if self.renderer.as_ref().is_some_and(|link| link.session.id() == session) {
            self.visitor_lost();
        }
        self.native.disconnected(*session.as_uuid());
        if self.renderer.as_ref().is_some_and(|link| link.session.id() == session) {
            self.renderer = None;
            self.desktop_output_at = None;
        }
    }

    fn link_for(&mut self, session: &SessionHandle) -> Option<&mut RendererLink> {
        self.renderer.as_mut().filter(|link| link.session.id() == session.id())
    }

    pub fn renderer_ready(&mut self, session: &SessionHandle, ready: RendererReady, _now_ms: i64) {
        let Some(link) = self.link_for(session) else {
            return;
        };
        tracing::info!(
            component = "presentation",
            event = "renderer_ready",
            engine = ready.renderer.engine_version.as_str(),
            features = ready.features.len()
        );
        let profile = crate::renderer_adapter::connected_profile(&ready);
        let remote_web = ready.remote_web.as_ref().is_some_and(|status| status.available);
        link.ready = Some(ready);
        self.proven = Some((profile.clone(), remote_web));
        self.desktop_output_at = None;
        self.native.ready(*session.id().as_uuid(), profile);
        self.push_current();
    }

    pub fn accepted(&mut self, session: &SessionHandle, activation: ActivationRef) {
        self.native.accepted(*session.id().as_uuid(), semantic_ref(activation));
    }

    pub fn rejected(&mut self, session: &SessionHandle, activation: ActivationRef, code: &str) {
        if self.native.rejected(*session.id().as_uuid(), semantic_ref(activation), ShortToken::new(code).ok()) {
            self.desktop_output_at = None;
            tracing::warn!(component = "presentation", event = "activation_rejected", code);
        }
    }

    /// The visitor session on the screen, if there is one.
    pub fn interaction(&self) -> Option<player_core::ActiveInteraction> {
        self.native.tracker().interaction()
    }

    /// Whether the screen can be captured now. `None` when nothing shows.
    pub fn capture_state(&self) -> Option<player_core::CaptureState> {
        let state = self.current()?.renderer_metadata.capture_state;
        Some(self.native.tracker().capture_state(state))
    }

    /// Gives a visitor session of the current activation to Activity. Returns
    /// true when it ended.
    pub fn interaction_reported(&mut self, session: &SessionHandle, report: InteractionSession) -> bool {
        let (activation, report) = match report {
            InteractionSession::Active {
                activation,
                session_id,
                max_session_seconds,
                private_input,
                away,
                pages,
                actions,
            } => {
                let state = player_core::InteractionState::Active {
                    max_session_seconds: max_session_seconds.into(),
                    private_input,
                };
                (activation, interaction_report(session_id, away, pages, actions, state))
            }
            InteractionSession::Ended { activation, session_id, reason, away, pages, actions } => {
                let state = player_core::InteractionState::Ended { reason: interaction_end(reason) };
                (activation, interaction_report(session_id, away, pages, actions, state))
            }
        };
        let decision = self.native.interaction_reported(*session.id().as_uuid(), semantic_ref(activation), &report);
        if decision.current {
            self.signal(crate::activity::Signal::Visitor(report));
        }
        decision.ended
    }

    pub fn progress(&mut self, session: &SessionHandle, report: &RendererProgress, now: Timestamp) -> bool {
        self.progress_for(*session.id().as_uuid(), report, now)
    }

    /// The report of an identified renderer connection. Core accepts it only
    /// for the current connection and activation.
    pub fn progress_for(&mut self, connection: uuid::Uuid, report: &RendererProgress, now: Timestamp) -> bool {
        let semantic = player_core::SemanticRendererProgress {
            activation: semantic_ref(report.activation),
            kind: crate::renderer_adapter::evidence(report.kind),
            item_id: report.item_id.clone(),
            zone_id: report.zone_id.clone(),
        };
        let decision = self.native.progress(connection, &semantic, now);
        if decision.current && matches!(report.kind, EvidenceKind::ItemStarted | EvidenceKind::ItemTransition) {
            self.desktop_output_at = None;
        }
        if self.can_report_playback()
            && let Some(kind) = decision.activity_signal
        {
            self.signal(crate::activity::Signal::Renderer {
                kind,
                item_id: report.item_id.as_ref().map(|id| id.as_str().to_owned()),
            });
        }
        if !decision.meaningful {
            return false;
        }
        if decision.log_evidence {
            tracing::info!(
                component = "presentation",
                event = "evidence_accepted",
                generation = report.activation.generation,
                item = report.item_id.as_ref().map(SafeText::as_str).unwrap_or(""),
                zone = report.zone_id.as_ref().map(SafeText::as_str).unwrap_or(""),
                kind = report.kind.as_str()
            );
        }
        true
    }

    pub(crate) fn renderer_output(&mut self, session: &SessionHandle, output: &RendererOutput) -> bool {
        if !session.features().iter().any(|f| f.as_str() == edge_protocol::ipc::RENDERER_FEATURE_WAYLAND_OUTPUT)
            || !self
                .link_for(session)
                .and_then(|link| link.ready.as_ref())
                .is_some_and(|ready| ready.renderer.platform == RendererPlatform::Wayland)
        {
            return false;
        }
        self.record_output(output, Instant::now())
    }

    fn record_output(&mut self, output: &RendererOutput, now: Instant) -> bool {
        if !self.requires_compositor_evidence
            || self.current.as_ref().map(Activation::reference) != Some(output.activation)
        {
            return false;
        }
        match output.state {
            RendererOutputState::Presented
                if self.current_is_accepted() && !self.current_refused() && self.current_has_activation_evidence() =>
            {
                self.desktop_output_at = Some(now);
                true
            }
            RendererOutputState::Unavailable => self.desktop_output_at.take().is_some(),
            RendererOutputState::Presented => false,
        }
    }

    fn has_output_evidence(&self, now: Instant) -> bool {
        !self.requires_compositor_evidence
            || self
                .desktop_output_at
                .is_some_and(|reported| now.saturating_duration_since(reported) < WAYLAND_OUTPUT_MAX_AGE)
    }

    pub fn item_error(
        &mut self,
        session: &SessionHandle,
        activation: ActivationRef,
        code: &str,
        item_id: Option<&str>,
        message: &str,
    ) {
        if self.native.item_failed(
            *session.id().as_uuid(),
            semantic_ref(activation),
            ShortToken::new(widget_failure_code(code, message)).ok(),
        ) {
            self.signal(crate::activity::Signal::PlaybackError {
                item_id: item_id.map(str::to_owned),
                message: message.to_owned(),
            });
        }
    }

    /// Periodic supervision. Returns the action taken, for logging/tests.
    pub fn tick(&mut self, now_ms: i64) -> HealAction {
        let action = self.native.evaluate_recovery(policy_time(now_ms));
        self.report_stall_transition(now_ms);
        self.execute_recovery(action, now_ms)
    }

    /// What the content on screen owes and whether it is paying, for
    /// telemetry and diagnostics.
    pub fn playback_health(&self, now_ms: i64) -> player_core::PlaybackHealth {
        self.native.playback_health(policy_time(now_ms))
    }

    /// Whether the item on screen is expected to be moving, once it started.
    pub fn expected_motion(&self) -> Option<bool> {
        self.native.current_expectation().map(|expectation| expectation == player_core::Expectation::Video)
    }

    /// Writes one line when playback becomes stalled and one when the stall
    /// ends. Only content evidence after the stall is `playback_recovered`; a
    /// stall that ends in safe mode or because the evidence was cleared (a
    /// renderer reconnect, a new activation) is `playback_stall_ended` with
    /// that outcome. The detail names the content kind, reason, item and zone,
    /// never a location, so it is safe for any log.
    fn report_stall_transition(&mut self, now_ms: i64) {
        let health = self.playback_health(now_ms);
        let key = health.stall().map(|stall| (stall.reason, stall.item_id.clone(), stall.zone_id.clone()));
        if key == self.reported_stall {
            return;
        }
        if key.is_some() {
            self.reported_stall_at_ms = now_ms;
        }
        match health.stall() {
            Some(stall) => tracing::warn!(
                component = "presentation",
                event = "playback_stalled",
                reason = stall.reason.as_str(),
                expectation = stall.expectation.as_str(),
                item = stall.item_id.as_deref().unwrap_or(""),
                zone = stall.zone_id.as_deref().unwrap_or(""),
                since_unix_ms = stall.since_ms,
                stalled_for_ms = stall.duration_ms(now_ms)
            ),
            None => match self.native.stall_end(policy_time(self.reported_stall_at_ms)) {
                player_core::StallEnd::Recovered => {
                    tracing::info!(component = "presentation", event = "playback_recovered")
                }
                outcome => tracing::warn!(
                    component = "presentation",
                    event = "playback_stall_ended",
                    outcome = outcome.as_str(),
                    reason = self.reported_stall.as_ref().map_or("", |(reason, _, _)| reason.as_str()),
                    item = self.reported_stall.as_ref().and_then(|(_, item, _)| item.as_deref()).unwrap_or("")
                ),
            },
        }
        self.reported_stall = key;
    }

    fn execute_recovery(&mut self, action: HealAction, now_ms: i64) -> HealAction {
        match action {
            HealAction::None => {}
            HealAction::Reactivate => {
                // A clone: a failed reactivation keeps the presentation, so
                // supervision keeps measuring the stall and retries later.
                if let Some(current) = self.current.clone()
                    && let Err(error) = self.activate_revision(
                        current.document,
                        current.content,
                        current.frames,
                        current.timing,
                        current.source,
                        current.identity,
                        current.extras,
                        now_ms,
                    )
                {
                    tracing::warn!(component = "presentation", event = "recovery_reactivation_failed", error = %error);
                }
            }
            HealAction::ReloadRenderer => {
                if let Some(link) = &self.renderer {
                    let _ = self.native.dispatch_recovery(link.port(), action, uuid::Uuid::new_v4());
                }
            }
            HealAction::RestartRenderer => {
                self.restart_count += 1;
                self.note_restart("recovery", now_ms);
                if let Some(link) = &self.renderer {
                    let _ = self.native.dispatch_recovery(link.port(), action, uuid::Uuid::new_v4());
                }
            }
            HealAction::EnterSafeMode => {
                let reason = self.native.safe_mode_reason();
                let _ = self.activate(
                    PresentationDocument::SafeMode { reason },
                    Vec::new(),
                    None,
                    ActivationSource::SafeMode,
                    now_ms,
                );
            }
        }
        if action != HealAction::None {
            let cause = self.native.last_recovery().filter(|cause| cause.action == action);
            let recovery = self.native.recovery_snapshot();
            tracing::warn!(
                component = "presentation",
                event = "heal_action",
                action = ?action,
                reason = cause.map_or("", |cause| cause.stall.reason.as_str()),
                expectation = cause.map_or("", |cause| cause.stall.expectation.as_str()),
                item = cause.and_then(|cause| cause.stall.item_id.as_deref()).unwrap_or(""),
                zone = cause.and_then(|cause| cause.stall.zone_id.as_deref()).unwrap_or(""),
                since_unix_ms = cause.map_or(0, |cause| cause.stall.since_ms),
                stalled_for_ms = cause.map_or(0, |cause| cause.stalled_for_ms()),
                escalation_step = recovery.escalation_step,
                ladder_runs = recovery.ladder_runs
            );
            if let Some(event) = self.native.recovery_event(action) {
                self.signal(crate::activity::Signal::Event(Box::new(event)));
            }
        }
        action
    }

    pub fn clear(&mut self, reason: &str) {
        self.current = None;
        self.desktop_output_at = None;
        self.native.clear();
        self.native_plugins.cleared();
        if let Some(link) = &self.renderer {
            let reason = ShortToken::new(reason).unwrap_or_else(|_| ShortToken::new("cleared").expect("literal"));
            let _ = link.port().clear(&reason);
        }
    }

    fn push_current(&mut self) {
        let Some(session) = self.renderer.as_ref().filter(|link| link.ready.is_some()).map(|link| link.session.clone())
        else {
            return;
        };
        let Some(current) = self.current.clone() else { return };
        let semantic = match crate::renderer_adapter::prepare(&current, self.clock_offset_ms) {
            Ok(semantic) => semantic,
            Err(error) => {
                tracing::error!(component = "media", event = "invalid_prepared_activation", error = %error);
                return;
            }
        };
        let Some(link) = self.renderer.as_ref().filter(|link| link.session.id() == session.id()) else { return };
        let incompatible = match self.native.dispatch(*session.id().as_uuid(), &semantic, link.port()) {
            Ok(player_core::RendererDispatch::Queued) => {
                self.incompatible_reason = None;
                let now_ms = self.corrected_now_ms();
                self.native_plugins.activated(
                    semantic.document().value(),
                    semantic.runtime_context().map(player_core::RuntimePayload::value),
                    now_ms,
                );
                return;
            }
            Ok(player_core::RendererDispatch::Incompatible(missing)) => missing,
            Err(error) => {
                self.incompatible_reason = None;
                tracing::error!(component = "media", event = "renderer_activation_failed", error = %error);
                return;
            }
        };
        let missing: Vec<String> = incompatible
            .iter()
            .map(|(requirement, _)| match requirement {
                player_core::RendererRequirement::Feature(name) => name.as_str().to_owned(),
                player_core::RendererRequirement::PresentationSchema(version) => {
                    format!("presentation schema {version}")
                }
                player_core::RendererRequirement::Declarative { name, version }
                | player_core::RendererRequirement::WidgetComponent { name, version } => {
                    format!("{name} version {version}")
                }
            })
            .collect();
        if !missing.is_empty() {
            let reason =
                if incompatible.iter().any(|(_, source)| *source == player_core::RendererProfileMismatch::Packaged) {
                    format!("This Player release does not support: {}.", missing.join(", "))
                } else {
                    format!("This display engine does not support: {}.", missing.join(", "))
                };
            tracing::warn!(component = "presentation", event = "presentation_incompatible", missing = %missing.join(","));
            self.incompatible_reason = Some(reason);
            let fallback = PresentationDocument::Unavailable(StatusSurface {
                title: SafeText::lossy("Presentation unavailable"),
                message: SafeText::lossy("This screen's display engine cannot show the assigned presentation yet."),
                background_color: None,
                text_color: None,
                logo_src: None,
                footer_text: None,
                status: None,
            });
            let event = current.event(fallback, Vec::new(), None, None);
            let _ = session.send_event(event);
        }
    }

    pub fn status(&self) -> RendererStatus {
        let link = self.renderer.as_ref();
        let ready = link.and_then(|l| l.ready.as_ref());
        let current_item = self.native.tracker().current_item();
        let state = match (link, ready, self.native.is_safe_mode()) {
            (_, _, true) => "safe_mode",
            (None, _, _) => "disconnected",
            (Some(_), None, _) => "starting",
            (Some(_), Some(_), _) if self.incompatible_reason.is_some() => "incompatible",
            (Some(_), Some(_), _) if self.native.tracker().last_progress().is_some() => "healthy",
            _ => "waiting_for_progress",
        };
        RendererStatus {
            connected: link.is_some(),
            state: ShortToken::new(state).expect("literal token"),
            kind: ready.and_then(|_| ShortToken::new("wpe").ok()),
            version: ready.map(|r| r.renderer.version.clone()),
            platform: ready.and_then(|r| {
                ShortToken::new(match r.renderer.platform {
                    edge_protocol::ipc::event::RendererPlatform::Drm => "drm",
                    edge_protocol::ipc::event::RendererPlatform::Wayland => "wayland",
                    edge_protocol::ipc::event::RendererPlatform::Headless => "headless",
                })
                .ok()
            }),
            current_activation_generation: self.current.as_ref().map(|a| a.generation),
            last_progress_at: self.native.tracker().last_progress(),
            last_error_code: self.native.tracker().last_error().cloned(),
            incompatible_reason: self.incompatible_reason.as_deref().map(SafeText::lossy),
            current_item_id: current_item.as_ref().map(|(id, _)| ShortText::lossy(id)),
            current_item_started_at: current_item.as_ref().map(|(_, at)| *at),
            engine_version: ready.map(|r| r.renderer.engine_version.clone()),
            gstreamer_version: ready.and_then(|r| r.renderer.gstreamer_version.clone()),
        }
    }

    /// The current activation for status, without the server target, which
    /// the caller reads from state.
    pub fn presentation_status(&self) -> Option<edge_protocol::ipc::status::PresentationStatus> {
        let current = self.current.as_ref()?;
        Some(edge_protocol::ipc::status::PresentationStatus {
            source: ShortToken::new(current.source.as_token()).expect("literal token"),
            generation: current.generation,
            manifest_sha256: current.manifest(),
            target_manifest_sha256: None,
            accepted: self.current_is_accepted(),
            evidence: self.has_output_evidence(Instant::now()) && self.current_has_activation_evidence(),
        })
    }

    pub fn set_activity(&mut self, activity: crate::activity::Handle) {
        self.activity = Some(activity);
    }

    fn signal(&self, signal: crate::activity::Signal) {
        if let Some(activity) = &self.activity {
            activity.send(signal);
        }
    }

    /// Asks the connected renderer for a preview. False without a renderer.
    pub fn request_preview(&self, request_id: uuid::Uuid, max_width: u32, max_height: u32, max_bytes: u32) -> bool {
        let Some(link) = self.renderer.as_ref().filter(|link| link.ready.is_some()) else { return false };
        link.port()
            .request_capture(player_core::RendererCaptureRequest { request_id, max_width, max_height, max_bytes })
            .is_ok()
    }

    /// The ready renderer's IPC session, for the Watch Live encoder.
    pub fn ready_session(&self) -> Option<SessionHandle> {
        self.renderer.as_ref().filter(|link| link.ready.is_some()).map(|link| link.session.clone())
    }

    /// The support the heartbeat advertises: what the last ready renderer
    /// proved, inside the installed release, and whether its remote web
    /// helper was available. Before any renderer proves itself, the
    /// installed release, with no remote web.
    pub fn advertised_support(&self) -> (player_core::ConnectedRendererProfile, bool) {
        let packaged = crate::renderer_adapter::packaged_profile();
        match &self.proven {
            Some((proven, remote_web)) => (proven.within(&packaged), *remote_web),
            None => (player_core::ConnectedRendererProfile(packaged.0), false),
        }
    }

    pub fn ready_info(&self) -> Option<&RendererReady> {
        self.renderer.as_ref().and_then(|link| link.ready.as_ref())
    }

    pub fn renderer_version(&self) -> Option<ShortText> {
        self.renderer.as_ref().and_then(|l| l.ready.as_ref()).map(|r| r.renderer.version.clone())
    }

    /// The connected renderer's remote web status: its `renderer.ready`
    /// report, whether a renderer is connected, and whether its helper is
    /// restarting.
    pub fn remote_web(&self) -> (Option<edge_protocol::ipc::event::RemoteWebStatus>, bool, bool) {
        match &self.renderer {
            Some(link) => (
                link.ready.as_ref().and_then(|ready| ready.remote_web.clone()),
                link.ready.is_some(),
                link.remote_web_restarting,
            ),
            None => (None, false, false),
        }
    }

    /// Records the renderer's health reason that concerns remote web.
    pub fn renderer_health(
        &mut self,
        session: &SessionHandle,
        health: &edge_protocol::ipc::event::RendererHealth,
    ) -> bool {
        if let Some(link) = self.link_for(session) {
            let before = link.remote_web_restarting;
            match health.reason_code.as_ref().map(ShortToken::as_str) {
                Some("remote_web_helper_restarting") => link.remote_web_restarting = true,
                _ if health.state == edge_protocol::ipc::event::HealthState::Healthy => {
                    link.remote_web_restarting = false
                }
                _ => {}
            }
            let changed = before != link.remote_web_restarting;
            if let Some(code) = health.reason_code.as_ref().map(ShortToken::as_str) {
                let failure_code = match code {
                    "web_process_terminated" => Some("renderer_process_unknown"),
                    "renderer_process_crashed"
                    | "renderer_process_oom"
                    | "renderer_process_terminated"
                    | "renderer_process_unknown" => Some(code),
                    _ => None,
                };
                if let Some(failure_code) = failure_code {
                    let event = crate::activity::Event::new("renderer.process_failed", "reliability").with(|event| {
                        event.severity = Some("error".into());
                        event.result = Some("failed".into());
                        event.failure_code = Some(failure_code.into());
                    });
                    self.signal(crate::activity::Signal::Event(Box::new(event)));
                }
            }
            return changed;
        }
        false
    }

    pub fn renderer_supports(&self, requirements: &[player_core::RendererRequirement]) -> bool {
        self.native.supports(requirements)
    }

    pub fn renderer_announced(&self) -> bool {
        self.native.announced()
    }

    pub fn restart_count(&self) -> u64 {
        self.restart_count
    }

    /// Last renderer restart reason and time, for heartbeat diagnostics.
    pub fn last_restart(&self) -> Option<(&ShortToken, Timestamp)> {
        self.last_restart.as_ref().map(|(reason, at)| (reason, *at))
    }

    /// Recovery facts for heartbeat diagnostics, projected from Player Core.
    /// Unknown stays unknown: a missing restart or failure is omitted
    /// downstream, never reported as zero or empty.
    pub fn recovery_report(&self) -> RecoveryReport {
        RecoveryReport {
            snapshot: self.native.recovery_snapshot(),
            restart_count: self.restart_count,
            last_restart: self.last_restart.clone(),
            safe_mode_reason: self.native.is_safe_mode().then(|| self.native.safe_mode_reason()),
        }
    }

    pub fn safe_mode_reason(&self) -> SafeText<240> {
        self.native.safe_mode_reason()
    }

    pub fn is_safe_mode(&self) -> bool {
        self.native.is_safe_mode()
    }

    /// Applies the accepted player configuration: the recovery ladder from
    /// its `reliability` section (the operator's stall threshold when the
    /// section is absent) and the renderer kiosk policy, which prevents
    /// display sleep only while both the operator and the server want it.
    /// The kiosk policy reaches a renderer in its next `renderer.configure`.
    pub fn apply_player_config(
        &mut self,
        operator: &crate::config::EdgeConfig,
        config: &crate::player_config::PlayerConfig,
    ) {
        let mut supervisor = SupervisorConfig {
            stall_threshold_ms: operator.renderer.stall_threshold_seconds as i64 * 1_000,
            ..SupervisorConfig::default()
        };
        if let Some(reliability) = config.native.reliability {
            supervisor.stall_threshold_ms = reliability.stall_threshold_ms;
            supervisor.ladder_run_window_ms = reliability.ladder_run_window_ms;
            supervisor.max_ladder_runs_before_safe_mode = reliability.max_ladder_runs_before_safe_mode;
            supervisor.safe_mode_enabled = reliability.safe_mode_enabled;
            supervisor.website_first_render_ms = reliability.website_first_render_ms;
        }
        self.native.set_config(supervisor);
        self.configure.kiosk.prevent_display_sleep =
            operator.renderer.prevent_display_sleep && config.platform.linux_kiosk.prevent_display_sleep;
    }

    pub fn supervisor_config(&self) -> SupervisorConfig {
        self.native.config()
    }

    pub fn kiosk_policy(&self) -> KioskPolicy {
        self.configure.kiosk.clone()
    }

    /// The display the ready renderer reported, if any.
    pub fn renderer_display(&self) -> Option<edge_protocol::ipc::event::DisplayInfo> {
        self.renderer.as_ref().and_then(|link| link.ready.as_ref()).and_then(|ready| ready.display.clone())
    }

    /// Whether a renderer is connected and has reported ready.
    pub fn renderer_is_ready(&self) -> bool {
        self.renderer.as_ref().is_some_and(|link| link.ready.is_some())
    }

    /// Issues the current activation again under a new generation: the
    /// runtime starts the presentation from the beginning (the reference
    /// player's `reload_playback`).
    pub fn reload_current(&mut self, now_ms: i64) -> bool {
        let Some(current) = self.current.clone() else { return false };
        self.activate_revision(
            current.document,
            current.content,
            current.frames,
            current.timing,
            current.source,
            current.identity,
            current.extras,
            now_ms,
        )
        .is_ok()
    }

    /// Shows the screen's name over the presentation. Returns whether a ready
    /// renderer received the request.
    pub fn identify(&self, name: &str, duration_seconds: u32) -> bool {
        let Some(link) = self.renderer.as_ref().filter(|link| link.ready.is_some()) else { return false };
        link.port()
            .send_command(
                uuid::Uuid::new_v4(),
                &player_core::SemanticRendererCommand::Identify { name: SafeText::lossy(name), duration_seconds },
            )
            .is_ok()
    }

    /// Sends a playback command to a ready renderer. Returns whether it was
    /// delivered; the renderer's evidence, not this, shows its effect.
    pub fn renderer_command(&self, command: RendererCommandKind) -> bool {
        self.renderer_command_with_id(uuid::Uuid::new_v4(), command)
    }

    /// As [`Self::renderer_command`], with the identifier the renderer's
    /// `renderer.command_result` will carry.
    pub fn renderer_command_with_id(&self, command_id: uuid::Uuid, command: RendererCommandKind) -> bool {
        let Some(link) = self.renderer.as_ref().filter(|link| link.ready.is_some()) else { return false };
        link.port().send_command(command_id, &crate::renderer_adapter::command(command)).is_ok()
    }

    /// Asks the connected renderer to exit so systemd starts a fresh one; the
    /// current activation is restored when it reconnects.
    pub fn restart_renderer(&mut self, reason: &str, now_ms: i64) -> bool {
        let Some(link) = self.renderer.as_ref() else { return false };
        let reason = ShortToken::new(reason).unwrap_or_else(|_| ShortToken::new("command").expect("literal token"));
        let sent = link.port().request_restart(&reason, 5_000).is_ok();
        if sent {
            self.restart_count += 1;
            self.note_restart(reason.as_str(), now_ms);
        }
        sent
    }

    fn note_restart(&mut self, reason: &str, now_ms: i64) {
        let reason = ShortToken::new(reason).unwrap_or_else(|_| ShortToken::new("recovery").expect("literal token"));
        self.last_restart = Some((reason, policy_time(now_ms)));
    }

    /// Leaves safe mode and restarts the ladder. Returns whether safe mode
    /// was active. Activation shows the right presentation again.
    pub fn clear_safe_mode(&mut self, now_ms: i64) -> bool {
        self.native.clear_safe_mode(policy_time(now_ms))
    }

    /// Restores supervision state persisted by a previous process: the
    /// renderer restart count and safe mode. A restored safe mode holds
    /// its surface until `exit_safe_mode`, like the legacy player's
    /// persisted supervisor state.
    pub fn restore_supervision(&mut self, record: &edge_state::repo::renderer::RendererRecord, now_ms: i64) {
        self.restart_count = record.restart_count;
        self.last_restart = match (&record.last_restart_reason, record.last_restart_at) {
            (Some(reason), Some(at)) => ShortToken::new(reason).ok().map(|token| (token, at)),
            _ => None,
        };
        if record.safe_mode {
            let reason = record.safe_mode_reason.as_deref().unwrap_or("recovery");
            self.native.restore_safe_mode(reason, policy_time(now_ms));
            let _ = self.activate(
                PresentationDocument::SafeMode { reason: self.native.safe_mode_reason() },
                Vec::new(),
                None,
                ActivationSource::SafeMode,
                now_ms,
            );
        }
    }

    /// Builds the supervision record to persist: this process updates safe
    /// mode and the restart count and keeps the other persisted fields.
    pub fn supervision_snapshot(
        &self,
        previous: &edge_state::repo::renderer::RendererRecord,
    ) -> edge_state::repo::renderer::RendererRecord {
        let mut next = previous.clone();
        next.restart_count = self.restart_count;
        next.last_restart_at = self.last_restart.as_ref().map(|(_, at)| *at);
        next.last_restart_reason = self.last_restart.as_ref().map(|(reason, _)| reason.as_str().to_owned());
        next.safe_mode = self.native.is_safe_mode();
        next.safe_mode_reason = self.native.is_safe_mode().then(|| self.native.safe_mode_reason().to_string());
        next
    }

    /// Allows the next recovery rung at once and evaluates it (the reference
    /// player's `retry_player_recovery`).
    pub fn retry_recovery(&mut self, now_ms: i64) -> HealAction {
        let action = self.native.retry_recovery(policy_time(now_ms));
        self.execute_recovery(action, now_ms)
    }
}

/// Persists the current supervision record (safe mode, restart count).
/// Callers invoke this after a recovery action or command that changes
/// supervision state. A failed write is logged, never fatal: the next
/// supervision change persists again.
///
/// The whole read, snapshot, and write runs under one lock, and the engine is
/// snapshotted after taking it. A caller that waits therefore persists the
/// state as of its own turn, so a stale snapshot from the supervisor loop can
/// neither overwrite a newer transition nor make that transition's write look
/// like a no-op.
pub async fn persist_supervision(context: &crate::daemon::DaemonContext) {
    let Some(db) = context.db() else { return };
    let _serialized = context.supervision_persist.lock().await;
    let now = context.now();
    let previous = match db.run(|conn| edge_state::repo::renderer::get(conn)).await {
        Ok(record) => record,
        Err(error) => {
            tracing::warn!(component = "presentation", event = "supervision_load_failed", error = %error);
            return;
        }
    };
    let next = context.presentation.lock().await.supervision_snapshot(&previous);
    if next == previous {
        return;
    }
    if let Err(error) = db.run(move |conn| edge_state::repo::renderer::put(conn, &next, now)).await {
        tracing::warn!(component = "presentation", event = "supervision_store_failed", error = %error);
    }
}

fn interaction_report(
    session_id: ShortToken,
    away: bool,
    pages: u32,
    actions: Vec<InteractionActionCount>,
    state: player_core::InteractionState,
) -> player_core::InteractionReport {
    let actions = actions
        .into_iter()
        .map(|InteractionActionCount { layout_id, placement_id, count }| player_core::VisitAction {
            layout_id,
            placement_id,
            count,
        })
        .collect();
    player_core::InteractionReport { session_id, visit: player_core::Visit { away, pages, actions }, state }
}

fn interaction_end(reason: InteractionEndReason) -> player_core::InteractionEndReason {
    match reason {
        InteractionEndReason::IdleTimeout => player_core::InteractionEndReason::IdleTimeout,
        InteractionEndReason::SessionLimit => player_core::InteractionEndReason::SessionLimit,
        InteractionEndReason::ContentEnded => player_core::InteractionEndReason::ContentEnded,
        InteractionEndReason::Command => player_core::InteractionEndReason::Command,
        InteractionEndReason::Replaced => player_core::InteractionEndReason::Replaced,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use edge_protocol::time::ManualClock;

    fn engine() -> PresentationEngine {
        PresentationEngine::new(
            Path::new("/run/tilecast-edge/media.sock"),
            Arc::new(Mutex::new(MediaRegistry::new())),
            KioskPolicy { prevent_display_sleep: false, hide_cursor: true },
            SupervisorConfig::default(),
            ManualClock::new(Timestamp::from_unix_millis(1_000).expect("test clock")),
            1_000,
        )
    }

    #[test]
    fn desktop_runtime_progress_keeps_health_without_claiming_output_playback() {
        let manifest = edge_protocol::Sha256Digest::parse(&"a".repeat(64)).unwrap();
        let item_id = SafeText::new("image-1").unwrap();
        for desktop in [false, true] {
            let mut engine = engine();
            if desktop {
                engine.require_compositor_evidence();
            }
            let (activity, mut signals) = crate::activity::Handle::channel();
            engine.set_activity(activity);
            let connection = uuid::Uuid::new_v4();
            engine.native.connected(connection, policy_time(1_000));
            let document = serde_json::from_value(serde_json::json!({
                "state": "playing",
                "generation": 1,
                "takeover": false,
                "items": [{
                    "id": "image-1", "kind": "image", "src": format!("tcmedia://sha256/{manifest}"),
                    "durationMs": 10000, "fitMode": "contain", "audioEnabled": false, "volume": 1.0
                }]
            }))
            .unwrap();
            let reference = engine
                .activate_server_presentation(
                    PlaybackIdentity {
                        manifest,
                        manifest_version: 1,
                        selection_source: "direct",
                        playlist_id: None,
                        layout_id: None,
                        schedule_id: None,
                        takeover_id: None,
                        next_transition_ms: None,
                    },
                    document,
                    vec![ContentRef {
                        sha256: manifest,
                        size_bytes: 100,
                        mime_type: SafeText::new("image/png").unwrap(),
                    }],
                    vec![],
                    ServerExtras::default(),
                    1_000,
                )
                .unwrap();
            engine.native.accepted(connection, semantic_ref(reference));
            for kind in [EvidenceKind::ItemStarted, EvidenceKind::ImageShown] {
                engine.progress_for(
                    connection,
                    &RendererProgress { activation: reference, kind, item_id: Some(item_id.clone()), zone_id: None },
                    policy_time(1_010),
                );
            }

            assert!(engine.current_has_meaningful_progress());
            assert!(engine.current_has_activation_evidence());
            let status = engine.presentation_status().unwrap();
            assert!(status.accepted);
            assert_eq!(status.evidence, !desktop);
            if !desktop {
                assert!(matches!(
                    signals.try_recv().unwrap(),
                    crate::activity::Signal::Presented(crate::activity::Presented::Playing { .. })
                ));
                assert!(matches!(
                    signals.try_recv().unwrap(),
                    crate::activity::Signal::Renderer { kind: crate::activity::RendererSignal::ItemStarted, .. }
                ));
            }
            assert!(matches!(signals.try_recv(), Err(tokio::sync::mpsc::error::TryRecvError::Empty)));
        }
    }

    #[test]
    fn desktop_output_requires_current_accepted_progress_and_expires_or_is_withdrawn() {
        let mut engine = engine();
        engine.require_compositor_evidence();
        let connection = uuid::Uuid::new_v4();
        engine.native.connected(connection, policy_time(1_000));
        let activate = |engine: &mut PresentationEngine| {
            engine
                .activate(
                    PresentationDocument::Setup { phone_setup: None },
                    vec![],
                    None,
                    ActivationSource::StatusSurface,
                    1_000,
                )
                .unwrap()
        };
        let first = activate(&mut engine);
        let receipt = RendererOutput { activation: first, state: RendererOutputState::Presented };
        let now = Instant::now();
        assert!(!engine.record_output(&receipt, now));
        let progress =
            RendererProgress { activation: first, kind: EvidenceKind::SurfaceShown, item_id: None, zone_id: None };
        assert!(engine.progress_for(connection, &progress, policy_time(1_100)));
        assert!(!engine.record_output(&receipt, now));
        engine.native.accepted(connection, semantic_ref(first));
        assert!(engine.record_output(&receipt, now));
        assert!(engine.presentation_status().unwrap().evidence);
        assert!(!engine.has_output_evidence(now + WAYLAND_OUTPUT_MAX_AGE));
        assert!(!engine.can_report_playback());

        let unavailable = RendererOutput { state: RendererOutputState::Unavailable, ..receipt.clone() };
        assert!(engine.record_output(&unavailable, now));
        assert!(!engine.presentation_status().unwrap().evidence);

        assert!(engine.record_output(&receipt, now));
        let next = activate(&mut engine);
        assert_ne!(next, first);
        assert!(!engine.record_output(&receipt, now));
        assert!(!engine.presentation_status().unwrap().evidence);
    }

    #[test]
    fn widget_failures_record_bounded_categories_not_mount_detail() {
        assert_eq!(widget_failure_code("playback_error", "widget widget_ready_timeout"), "widget_sandbox_timeout");
        assert_eq!(widget_failure_code("playback_error", "widget widget_resolve_failed"), "widget_execution_failed");
        assert_eq!(widget_failure_code("playback_error", "widget frame_error"), "widget_execution_failed");
        assert_eq!(widget_failure_code("playback_error", "a video stalled"), "playback_error");
        assert_eq!(widget_failure_code("decode_error", "widget widget_ready_timeout"), "widget_sandbox_timeout");
    }

    #[test]
    fn supervision_restore_holds_safe_mode_and_seed_restarts() {
        let mut engine = engine();
        let record = edge_state::repo::renderer::RendererRecord {
            safe_mode: true,
            safe_mode_reason: Some("renderer recovery exhausted repeatedly".into()),
            restart_count: 7,
            ..Default::default()
        };
        engine.restore_supervision(&record, 2_000);
        assert!(engine.is_safe_mode());
        assert_eq!(engine.restart_count(), 7);
        assert_eq!(engine.tick(3_000), HealAction::None);
        assert!(engine.clear_safe_mode(3_001));
        let snapshot = engine.supervision_snapshot(&record);
        assert!(!snapshot.safe_mode);
        assert_eq!(snapshot.safe_mode_reason, None);
        assert_eq!(snapshot.restart_count, 7);
    }

    #[test]
    fn last_restart_survives_a_daemon_restart_and_reports_invalid_tokens_as_unknown() {
        let mut engine = engine();
        let record = edge_state::repo::renderer::RendererRecord {
            restart_count: 3,
            last_restart_at: Some(Timestamp::from_unix_millis(1_700_000_000_000).expect("restart time")),
            last_restart_reason: Some("recovery".into()),
            ..Default::default()
        };
        engine.restore_supervision(&record, 2_000);
        let (reason, at) = engine.last_restart().expect("restored restart");
        assert_eq!(reason.as_str(), "recovery");
        assert_eq!(at.unix_millis(), 1_700_000_000_000);
        let snapshot = engine.supervision_snapshot(&record);
        assert_eq!(snapshot.last_restart_at, record.last_restart_at);
        assert_eq!(snapshot.last_restart_reason.as_deref(), Some("recovery"));
        // A reason that is no longer a valid token reports no last restart
        // rather than a misleading one.
        let invalid = edge_state::repo::renderer::RendererRecord {
            last_restart_at: Some(Timestamp::from_unix_millis(1_700_000_000_000).expect("restart time")),
            last_restart_reason: Some("not a token!".into()),
            ..Default::default()
        };
        engine.restore_supervision(&invalid, 2_000);
        assert_eq!(engine.last_restart(), None);
    }

    #[test]
    fn explicit_restart_without_a_renderer_records_nothing() {
        let mut engine = engine();
        assert!(!engine.restart_renderer("command", 2_000));
        assert_eq!(engine.restart_count(), 0);
        assert_eq!(engine.last_restart(), None);
    }

    #[test]
    fn website_content_evidence_is_a_rendered_page() {
        assert!(is_content_evidence(EvidenceKind::WebsiteLoaded, Expectation::Website));
        assert!(is_content_evidence(EvidenceKind::WidgetShown, Expectation::Website));
        assert!(!is_content_evidence(EvidenceKind::WebsiteAlive, Expectation::Website));
        assert!(!is_content_evidence(EvidenceKind::ItemStarted, Expectation::Website));
        // A Layout zone that shows a remote page reports its zone render.
        assert!(is_content_evidence(EvidenceKind::LayoutZoneRendered, Expectation::Layout));
        assert!(!is_content_evidence(EvidenceKind::WebsiteLoaded, Expectation::Still));
    }
}
