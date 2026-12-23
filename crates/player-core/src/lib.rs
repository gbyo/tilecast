//! Shared native Player behavior. Hosts supply services and platform handlers.
mod activation_requirements;
mod activity;
mod activity_driver;
mod capture;
mod commands;
mod configuration;
mod display;
mod live_outbox;
mod live_stream;
mod manifest_compatibility;
mod manifest_content;
mod manifest_report;
mod manifest_resources;
mod manifest_timing;
mod manifest_worker;
mod manifests;
mod native_configuration;
mod native_host;
mod native_services;
mod network_assignment;
mod offline_activation;
mod offline_driver;
mod origin;
mod pairing;
mod playback_health;
mod plugin_events;
mod plugin_host;
mod plugin_refresh;
mod preview;
mod renderer_commands;
mod renderer_coordinator;
mod renderer_document;
mod renderer_port;
mod renderer_profile;
mod renderer_resources;
mod renderer_tracking;
mod schedule;
mod server_driver;
mod server_link;
mod supervisor;
mod telemetry;
pub mod watch_live;

pub use activation_requirements::{InvalidRendererRequirements, presentation_requirements};
pub use activity::{
    Clocks as ActivityClocks, Event as ActivityEvent, ItemInfo as ActivityItem, Persisted as PersistedActivity,
    PresentationContext as ActivityPresentationContext, Presented as ActivityPresented,
    RendererSignal as ActivityRendererSignal, Signal as ActivitySignal, Tracker as ActivityTracker,
    reason as activity_reason,
};
pub use activity_driver::{ActivityServices, FLUSH_INTERVAL as ACTIVITY_FLUSH_INTERVAL, Handle as ActivityHandle};
pub use capture::{CaptureBroker, CaptureError, CaptureState, RENDERER_CAPTURE_TIMEOUT};
pub use commands::{
    CommandApi, Coordinator, Handlers, POLL_INTERVAL, PassOutcome, Plan, REPORT_BEFORE_DISRUPTION_TIMEOUT,
    drive_commands,
};
pub use configuration::{ConfigurationCoordinator, ConfigurationHost, ConfigurationOutcome};
pub use display::{
    Action as DisplayAction, COMMANDS as DISPLAY_COMMANDS, DisplayControlProvider, DisplayPolicyCoordinator,
    Invalid as InvalidDisplayAction, PolicyPass as DisplayPolicyPass, PolicyRequest as DisplayPolicyRequest,
    PowerOutcome as DisplayPowerOutcome, PowerReport as DisplayPowerReport, parse as parse_display_action,
    parse_policy as parse_display_policy, power_outcome as display_power_outcome,
};
pub use live_outbox::{LiveOutbox, MAX_QUEUED_BYTES, MAX_QUEUED_CHUNKS, Offer, OutboxItem};
pub use live_stream::{Degradation, LiveFrame, LiveStreamApi, LiveStreamHost, drive_live_stream};
pub use manifest_compatibility::{
    CompatibilityProfiles, MAX_SPAN_EDGE, ManifestIncompatibility, attract_start_layout, is_retired_plugin,
    manifest_incompatibilities, manifest_playlists, span_viewport, widget_capability_requirement,
};
pub use manifest_content::{
    MANIFEST_PIN_PREFIX, ManifestOriginSources, ManifestPreparationError, ManifestSourcePlan, PreparedContent,
    manifest_pin_holder, stream_claims,
};
pub use manifest_report::ManifestReport;
pub use manifest_resources::{
    AssetPolicy, ManifestAsset, ManifestBundle, ManifestFrame, NATIVE_MANIFEST_SCHEMAS, NativeManifest,
    NativeManifestError, StreamClaim, StreamReason, is_external_runtime_plugin,
};
pub use manifest_timing::{
    DEFAULT_MEDIA_ITEM_MS, DEFAULT_REFERENCE_ITEM_MS, GroupTiming, InvalidAvailability, ProjectedItemTiming, SyncGroup,
    availability_window, available_at, effective_duration_ms, group_timing, next_availability_transition, sync_group,
};
pub use manifest_worker::{
    ManifestFailureKind, ManifestPreparationCoordinator, ManifestPreparationStatus, ManifestWorkerFailure,
    ManifestWorkerHost, SharedManifestPreparationStatus,
};
pub use manifests::{ManifestCoordinator, ManifestPrepared, ManifestSyncError, manifest_digest};
pub use native_configuration::{
    ActiveHours, ActiveHoursResult, Cache, ConfigError as ConfigurationError, NativeConfiguration, Reliability, Sync,
    evaluate_active_hours,
};
pub use native_host::{
    NativeContext, NativeContributionDescriptor, NativeEventDeclaration, NativeEvents, NativePluginContribution,
    NativePluginError, NativePluginFeed, NativePluginHost, NativePluginState, NativePluginStatus,
    NativeRegistrationError, ServiceRef,
};
pub use native_services::{
    NativeServiceKind, NativeServiceSet, NativeServices, ReferenceSignal, ReferenceSignalService,
};
pub use network_assignment::{
    Assignment as NetworkAssignment, ProvisioningDecision as NetworkProvisioningDecision,
    obsolete_profiles as obsolete_network_profiles, parse_assignment as parse_network_assignment,
};
pub use offline_activation::{
    ACTIVATION_TRIAL_TIMEOUT_MS, ActivationGate, ActiveInteraction, INTERACTION_SESSION_CAPABILITY,
    INTERACTION_SESSION_VERSION, InteractionSession, OfflineActivationCoordinator, OfflineManifestState, TrialDecision,
    TrialEvidence, TrialFailure, activation_gate, activation_grace_ms, interaction_holds_change,
    overrides_activation_gate, should_activate_pending, trial_retry_delay_ms,
};
pub use offline_driver::{
    ActivationSource, ActivationTime, OfflineActivationHost, OfflineActivationSignals, OfflineCurrent,
    OfflineProjection, OfflineRendererHealth, drive_offline_activation,
};
pub use origin::{InvalidDownloadPath, OriginBlobSource, StreamReadError};
pub use pairing::{
    PAIRING_RETRY, PHONE_SETUP_SESSION_LIMIT, PairingCoordinator, PairingError, PairingHost, PairingMetadataProvider,
    PairingOutcome, PairingStatus, PhoneRelay, PhoneSetupView, SetupRelay,
};
pub use playback_health::{HealthTolerances, PlaybackHealth, Stall, StallReason};
pub use player_client::live_stream::{WatchLiveCapabilities, WatchLiveProfile, WatchLiveTransport};
pub use plugin_events::{
    EventSource, MAX_EVENT_PAYLOAD_BYTES, MAX_EVENT_PAYLOAD_DEPTH, MAX_EVENT_PAYLOAD_VALUES,
    MAX_PENDING_EVENTS_PER_PLUGIN, PLUGIN_EVENT_MESSAGE_TYPE, PluginEvent, PluginEventError, validate_event_payload,
};
pub use plugin_host::{
    PLAYER_PLUGIN_HOST_CAPABILITY, PLAYER_PLUGIN_HOST_VERSION, PLUGIN_STATE_TYPE, SHARED_RUNTIME_PLAYER_SERVICES,
    is_plugin_state_entry, is_runtime_plugin_data, plugin_state_media, shared_runtime_plugin_capabilities,
};
pub use plugin_refresh::{is_plugin_only_revision, manifest_without_plugin_revision};
pub use preview::{
    PREVIEW_FIRST_SUSPENSION, PREVIEW_MAX_HEIGHT, PREVIEW_MAX_SUSPENSION, PREVIEW_MAX_WIDTH, PreviewApi, PreviewHealth,
    PreviewHost, drive_preview,
};
pub use renderer_commands::{
    RendererCommandBroker, RendererCommandError, SemanticRendererCommandResult, StartupWebsiteClear,
    WEBSITE_DATA_CLEAR_TIMEOUT,
};
pub use renderer_coordinator::{RecoveryCause, RecoverySnapshot, RendererCoordinator, RendererDispatch};
pub use renderer_document::{
    ContentRef as VerifiedContentRef, FrameRef as VerifiedFrameRef, MAX_RENDERER_REQUIREMENTS, PreparedActivationError,
    RendererMetadata, StreamSource,
};
pub use renderer_port::{
    CapturedFrame, RendererActivation, RendererActivationRef, RendererCaptureRequest, RendererPort, RendererPortError,
    SemanticRendererCommand,
};
pub use renderer_profile::{
    ConnectedRendererProfile, PackagedRendererProfile, RendererProfileError, RendererProfileMismatch,
    RendererRequirement, RendererSupport, WEB_REMOTE_CAPABILITY,
};
pub use renderer_resources::{ObjectBinding, ResourceError, RuntimePayload};
pub use renderer_tracking::{
    InteractionDecision, InteractionEndReason, InteractionReport, InteractionState, MAX_VISIT_ACTIONS,
    RendererProgressDecision, RendererTracker, SemanticRendererProgress, Visit, VisitAction,
};
pub use schedule::{
    DisplayPolicy, ScheduleError, Selection, Source, resolve, resolve_display_policy, validate_schedules,
};
pub use server_driver::{
    SERVER_CONTACT_INTERVAL, SERVER_IDLE_INTERVAL, SERVER_MANIFEST_INTERVAL, SERVER_SOCKET_LIVENESS_TIMEOUT,
    ServerLinkHost, ServerLinkServices, ServerLinkSignals,
};
use server_link::ServerBackoff;
pub use server_link::{
    SERVER_HEALTHY_RESET, SERVER_MAX_RETRY, SERVER_RETRY_BASE, ServerLinkState, ServerRelationship,
    ServerRelationshipError, refined_server_offset, server_retry_delay,
};
pub use supervisor::{Expectation, HealAction, ProgressEvidence, SupervisorConfig, is_content_evidence};
use supervisor::{SupervisorState, is_meaningful};
pub use telemetry::{TELEMETRY_INTERVAL, TelemetryGauges, TelemetryHost, TelemetryTick};
pub use watch_live::{
    DowngradeMonitor, EncodedChunkSink, EncodedVideoChunk, EncoderConfig, EncoderSample, LiveEncoder,
    ensure_parameter_sets, fit_encoder_dimensions, is_baseline_keyframe,
};

use player_state::StateDb;
use player_types::time::SharedClock;

/// Durable services shared by native Player behavior. The host chooses storage.
#[derive(Debug, Clone)]
pub struct Dependencies {
    pub state: StateDb,
    pub clock: SharedClock,
}

/// Composition entry point for shared native Player behavior.
#[derive(Debug, Clone)]
pub struct PlayerCore {
    dependencies: Dependencies,
}

impl PlayerCore {
    pub fn new(dependencies: Dependencies) -> Self {
        Self { dependencies }
    }

    pub fn configuration(&self) -> ConfigurationCoordinator {
        ConfigurationCoordinator::new(self.dependencies.clone())
    }

    pub fn manifests(&self) -> ManifestCoordinator {
        ManifestCoordinator::new(self.dependencies.clone())
    }

    pub fn offline_activation(&self, store: Option<player_cas::ContentStore>) -> OfflineActivationCoordinator {
        OfflineActivationCoordinator::new(self.dependencies.clone(), store)
    }

    pub fn display_policy(&self) -> DisplayPolicyCoordinator {
        DisplayPolicyCoordinator::new(self.dependencies.clone())
    }

    pub async fn run_server_link<H: ServerLinkHost>(&self, services: ServerLinkServices<'_, H>) {
        server_driver::drive_server_link(self.dependencies.clone(), services).await;
    }

    pub async fn run_activity(&self, services: ActivityServices<'_>) {
        activity_driver::drive_activity(self.dependencies.clone(), services).await;
    }

    pub async fn run_telemetry(&self, host: &impl TelemetryHost, shutdown: &tokio_util::sync::CancellationToken) {
        telemetry::drive_telemetry(self.dependencies.clone(), host, shutdown).await;
    }

    /// Construct the durable coordinator with the host's fixed command handlers.
    pub fn commands<H: Handlers>(&self, handlers: H) -> Coordinator<H> {
        Coordinator::new(self.dependencies.state.clone(), self.dependencies.clock.clone(), handlers)
    }

    /// Construct pairing policy with the host's private credential/session stores.
    pub fn pairing(
        &self,
        credentials: std::sync::Arc<dyn player_client::CredentialStore>,
        sessions: std::sync::Arc<dyn player_client::PairingStore>,
    ) -> PairingCoordinator {
        PairingCoordinator::new(self.dependencies.clone(), credentials, sessions)
    }

    pub fn server_relationship(
        &self,
        credentials: std::sync::Arc<dyn player_client::CredentialStore>,
    ) -> ServerRelationship {
        ServerRelationship::new(self.dependencies.clone(), credentials)
    }

    /// Resolve native selection at the host's current wall-clock instant.
    pub fn select(&self, document: &serde_json::Value) -> Result<Selection, ScheduleError> {
        resolve(document, self.dependencies.clock.now().unix_millis())
    }

    /// Drive command delivery for the current verified server relationship.
    pub async fn run_commands<H, A>(
        &self,
        coordinator: &Coordinator<H>,
        server: tokio::sync::watch::Receiver<Option<A>>,
        wake: &tokio::sync::Notify,
        shutdown: &tokio_util::sync::CancellationToken,
        on_outcome: impl FnMut(PassOutcome),
    ) where
        H: Handlers,
        A: CommandApi + Clone,
    {
        drive_commands(coordinator, server, wake, shutdown, on_outcome).await;
    }
}
