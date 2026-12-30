//! Offline activation ordering. Hosts project opaque Runtime documents.
use crate::{
    ActivationGate, ActiveInteraction, NativeConfiguration, NativeManifest, OfflineActivationCoordinator,
    RendererActivationRef, RendererRequirement, Source, TrialDecision, TrialEvidence, activation_gate,
    activation_grace_ms, interaction_holds_change, offline_activation::interaction_hold_remaining_ms,
    overrides_activation_gate, should_activate_pending,
};
use player_state::repo::cas::PinReason;
use player_types::Sha256Digest;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const MAX_SLEEP: Duration = Duration::from_secs(30);
const IDLE_SLEEP: Duration = Duration::from_secs(60);

/// Native activation origin; visual states remain Runtime-owned payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivationSource {
    StatusSurface,
    Fixture,
    ServerManifest,
    SafeMode,
    Policy,
}
impl ActivationSource {
    pub fn as_token(self) -> &'static str {
        match self {
            Self::StatusSurface => "status_surface",
            Self::Fixture => "fixture",
            Self::ServerManifest => "server_manifest",
            Self::SafeMode => "safe_mode",
            Self::Policy => "policy",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ActivationTime {
    pub local_ms: i64,
    pub offset_ms: i64,
}
impl ActivationTime {
    pub fn presentation_ms(self) -> i64 {
        self.local_ms.saturating_add(self.offset_ms)
    }
}

/// The key and projection are host-owned. Core compares keys but does not
/// inspect presentation fields or synchronized renderer wire data.
#[derive(Debug)]
pub struct OfflineProjection<P, K> {
    pub projection: P,
    pub key: K,
    pub source: Source,
    pub requirements: Vec<RendererRequirement>,
    pub next_transition_ms: Option<i64>,
}

#[derive(Debug)]
pub struct OfflineCurrent<K> {
    pub source: ActivationSource,
    pub manifest: Option<Sha256Digest>,
    pub key: K,
    pub accepted: bool,
    pub evidence: bool,
    pub playing: bool,
    /// The visitor session on this activation, if one is active.
    pub interaction: Option<ActiveInteraction>,
}

/// Which content the driver put on screen, and which visitor session a change
/// already waited for.
#[derive(Debug, Default)]
struct VisitorHold {
    shown: Option<Source>,
    waited_for: Option<u64>,
}

impl VisitorHold {
    /// A Takeover or Quick Present starts, or ends, without waiting.
    fn urgent(&self, next: Source) -> bool {
        overrides_activation_gate(next)
            || self.shown.is_some_and(|shown| shown != next && overrides_activation_gate(shown))
    }

    /// The change waited, and the session it waited for ended.
    fn released(&self, interaction: Option<ActiveInteraction>) -> bool {
        self.waited_for.is_some_and(|number| interaction.is_none_or(|interaction| interaction.number != number))
    }

    /// Returns how long the change can still wait, or `None` to apply it now.
    fn wait_ms(&mut self, interaction: Option<ActiveInteraction>, urgent: bool) -> Option<i64> {
        let active = interaction?;
        if !interaction_holds_change(Some(active.session), urgent, self.released(interaction)) {
            return None;
        }
        if self.waited_for.is_none() {
            tracing::info!(component = "activation", event = "change_waits_for_visitor");
        }
        self.waited_for = Some(active.number);
        Some(interaction_hold_remaining_ms(active.session))
    }

    fn applied(&mut self, source: Source) {
        self.shown = Some(source);
        self.waited_for = None;
    }
}

#[derive(Debug, Clone, Copy)]
pub struct OfflineRendererHealth {
    pub safe_mode: bool,
    /// The renderer refused the current activation as a whole. Item
    /// failures inside an accepted activation never set this.
    pub current_refused: bool,
}

#[async_trait::async_trait]
pub trait OfflineActivationHost: Send + Sync {
    type Configuration: Send + Sync;
    type Projection: Send + Sync;
    type Key: PartialEq + Send;
    fn configuration(&self) -> Self::Configuration;
    fn native_configuration<'a>(&self, configuration: &'a Self::Configuration) -> &'a NativeConfiguration;
    fn project(
        &self,
        candidate: &NativeManifest,
        configuration: &Self::Configuration,
        time: ActivationTime,
    ) -> Result<OfflineProjection<Self::Projection, Self::Key>, &'static str>;
    async fn current(&self) -> Option<OfflineCurrent<Self::Key>>;
    /// For the same manifest or a proven plugin-only change, retain the
    /// host's revision-derived presentation generation in the projection.
    /// No visual, content, timing, or selection field may be changed here.
    fn preserve_plugin_generation(
        &self,
        candidate: &NativeManifest,
        current: &Self::Key,
        projection: &mut OfflineProjection<Self::Projection, Self::Key>,
    );
    async fn health(&self) -> OfflineRendererHealth;
    async fn set_clock_offset(&self, offset_ms: i64);
    async fn supports(&self, requirements: &[RendererRequirement]) -> bool;
    /// Whether a connected renderer has announced its profile. Before that,
    /// `supports` answers false because support is not yet known.
    async fn renderer_announced(&self) -> bool;
    async fn show_gate(
        &self,
        gate: ActivationGate,
        candidate: Option<&NativeManifest>,
        configuration: &Self::Configuration,
        time: ActivationTime,
    );
    async fn show_waiting(&self, now_ms: i64);
    /// A device-local presentation, AirPlay Present on Edge, that outranks
    /// the activation gates and every selection except a takeover
    /// (docs/tilecast-edge-airplay.md §6). A pending manifest is not tried
    /// while it shows. Hosts without one keep the default.
    async fn external_presentation(&self) -> bool {
        false
    }
    /// Shows the external presentation instead of the selection.
    async fn show_external_presentation(&self, _time: ActivationTime) {}
    /// The target is a takeover while an external presentation is active.
    /// The host ends the external presentation; Core then shows the takeover.
    async fn yield_external_presentation(&self) {}
    async fn activate(
        &self,
        candidate: &NativeManifest,
        projection: Self::Projection,
        time: ActivationTime,
    ) -> Result<RendererActivationRef, &'static str>;
    /// The host must prove its complete projected presentation is unchanged
    /// under its engine lock, then deliver only plugin state. False means the
    /// projection changed; an error means retry delivery without activation.
    async fn refresh_plugins(
        &self,
        previous: Sha256Digest,
        candidate: &NativeManifest,
        projection: &Self::Projection,
        time: ActivationTime,
    ) -> Result<bool, &'static str>;
    fn promoted(&self);
}

#[derive(Debug)]
pub struct OfflineActivationSignals<'a> {
    pub wake: &'a Notify,
    pub item_boundary: &'a AtomicBool,
    pub shutdown: &'a CancellationToken,
}

pub async fn drive_offline_activation<H: OfflineActivationHost>(
    mut state: OfflineActivationCoordinator,
    host: &H,
    signals: OfflineActivationSignals<'_>,
) {
    let mut hold = VisitorHold::default();
    loop {
        let boundary = signals.item_boundary.swap(false, Ordering::Relaxed);
        let next_at = tick(&mut state, &mut hold, host, boundary).await;
        let now_ms = state.now_ms();
        let delay = next_at
            .map(|at| Duration::from_millis(at.saturating_sub(now_ms).max(50) as u64).min(MAX_SLEEP))
            .unwrap_or(IDLE_SLEEP);
        tokio::select! {
            () = signals.shutdown.cancelled() => {
                state.shutdown().await;
                return;
            }
            () = signals.wake.notified() => {},
            () = tokio::time::sleep(delay) => {},
        }
    }
}

fn earliest(a: Option<i64>, b: Option<i64>) -> Option<i64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

async fn show<H: OfflineActivationHost>(
    state: &OfflineActivationCoordinator,
    hold: &mut VisitorHold,
    host: &H,
    candidate: &NativeManifest,
    current: Option<&OfflineCurrent<H::Key>>,
    configuration: &H::Configuration,
    time: ActivationTime,
) -> Option<i64> {
    let mut resolved = match host.project(candidate, configuration, time) {
        Ok(resolved) => resolved,
        Err(reason) => {
            tracing::warn!(component = "activation", event = "selection_failed", reason);
            return None;
        }
    };
    if let Some(current) = current.filter(|current| {
        current.source == ActivationSource::ServerManifest && current.manifest == Some(candidate.digest)
    }) {
        host.preserve_plugin_generation(candidate, &current.key, &mut resolved);
    }
    let same = current.is_some_and(|current| {
        current.source == ActivationSource::ServerManifest
            && current.manifest == Some(candidate.digest)
            && current.key == resolved.key
    });
    let next = resolved.next_transition_ms.map(|at| at.saturating_sub(time.offset_ms));
    if same {
        hold.applied(resolved.source);
    } else {
        // A visitor can delay a schedule change of the manifest on screen.
        // Any other replacement, such as the end of a failed trial, cannot wait.
        let (interaction, replaces) =
            current.map_or((None, true), |current| (current.interaction, current.manifest != Some(candidate.digest)));
        if let Some(wait) = hold.wait_ms(interaction, replaces || hold.urgent(resolved.source)) {
            return earliest(Some(time.local_ms.saturating_add(wait)), next);
        }
        if state.pin(PinReason::ActivePresentation, candidate).await.is_err() {
            return next;
        }
        match host.activate(candidate, resolved.projection, time).await {
            Ok(_) => hold.applied(resolved.source),
            Err(reason) => tracing::warn!(component = "activation", event = "activation_rejected", reason),
        }
    }
    next
}

async fn tick<H: OfflineActivationHost>(
    state: &mut OfflineActivationCoordinator,
    hold: &mut VisitorHold,
    host: &H,
    item_boundary: bool,
) -> Option<i64> {
    let mut local = state.load().await?;
    let binding = local.binding.clone();
    let time = ActivationTime { local_ms: local.local_now_ms, offset_ms: local.offset_ms };
    host.set_clock_offset(time.offset_ms).await;
    let configuration = host.configuration();
    let (gate, hours_change_ms) =
        activation_gate(host.native_configuration(&configuration), local.playback_disabled, time.presentation_ms());
    let hours_wake = hours_change_ms.map(|ms| time.local_ms.saturating_add(ms));
    let current = host.current().await;
    state.retain_pending(&mut local, current.as_ref().and_then(|current| current.manifest)).await;
    let retry_at = Some(time.local_ms.saturating_add(MAX_SLEEP.as_millis() as i64));
    if host.health().await.safe_mode {
        state.suspend_trial(&binding).await;
        return retry_at;
    }
    let parse = |stored: &player_state::repo::manifests::StoredManifest| {
        NativeManifest::parse(stored.document.clone(), binding.screen_id, stored.digest)
    };
    let active_candidate = local.active.as_ref().and_then(|stored| parse(stored).ok());
    if host.external_presentation().await {
        // The target the selection would show: the pending manifest when it
        // parses, else the committed one. Only a takeover outranks.
        let target = local.pending.as_ref().and_then(|stored| parse(stored).ok()).or_else(|| active_candidate.clone());
        let resolved = target.as_ref().and_then(|candidate| host.project(candidate, &configuration, time).ok());
        if resolved.as_ref().is_some_and(|resolved| resolved.source == crate::Source::Takeover) {
            host.yield_external_presentation().await;
        } else {
            state.suspend_trial(&binding).await;
            host.show_external_presentation(time).await;
            let next =
                resolved.and_then(|resolved| resolved.next_transition_ms).map(|at| at.saturating_sub(time.offset_ms));
            return earliest(earliest(hours_wake, next), retry_at);
        }
    }
    // A pending manifest whose trial failed is held back until this local
    // time; the committed presentation shows meanwhile.
    let mut held_until = None;
    'pending: {
        if let Some(stored) = local.pending.as_ref() {
            if let Some(until) = local.pending_held_until() {
                held_until = Some(until);
                break 'pending;
            }
            let candidate = match parse(stored) {
                Ok(candidate) => candidate,
                Err(error) => {
                    if state.note_invalid(stored.digest) {
                        tracing::warn!(
                            component = "activation",
                            event = "pending_invalid",
                            reason = error.reason_code()
                        );
                    }
                    break 'pending;
                }
            };
            if let Some(gate) = gate
                && !host
                    .project(&candidate, &configuration, time)
                    .is_ok_and(|resolved| overrides_activation_gate(resolved.source))
            {
                state.suspend_trial(&binding).await;
                host.show_gate(gate, active_candidate.as_ref().or(Some(&candidate)), &configuration, time).await;
                return earliest(hours_wake, retry_at);
            }
            if let Some(current) = current.as_ref().filter(|current| current.manifest == Some(stored.digest)) {
                let evidence = TrialEvidence {
                    manifest: current.manifest,
                    accepted: current.accepted,
                    meaningful: current.evidence,
                    refused: host.health().await.current_refused,
                };
                let decision = state.trial_decision(stored.digest, time.local_ms, evidence);
                match decision {
                    TrialDecision::Failed(failure) => {
                        held_until = state.record_failure(&binding, stored.digest, failure, time.local_ms).await;
                        held_until = held_until.or(retry_at);
                        break 'pending;
                    }
                    TrialDecision::Promote => {
                        if state.promote(&binding, stored, &candidate, evidence).await {
                            host.promoted();
                            return Some(time.local_ms.saturating_add(50));
                        }
                        let deadline = state.trial_deadline_ms(stored.digest, time.local_ms).unwrap_or(time.local_ms);
                        if time.local_ms >= deadline {
                            held_until = state
                                .record_failure(
                                    &binding,
                                    stored.digest,
                                    crate::TrialFailure::PromotionFailed,
                                    time.local_ms,
                                )
                                .await
                                .or(retry_at);
                            break 'pending;
                        }
                        return earliest(Some(deadline), retry_at);
                    }
                    TrialDecision::AwaitEvidence { deadline_ms } => {
                        let next = show(state, hold, host, &candidate, Some(current), &configuration, time).await;
                        return earliest(Some(next.unwrap_or(deadline_ms).min(deadline_ms)), hours_wake);
                    }
                    TrialDecision::NotCurrent => return None,
                }
            }
            let mut resolved = match host.project(&candidate, &configuration, time) {
                Ok(resolved) => resolved,
                Err(reason) => {
                    if state.note_invalid(stored.digest) {
                        tracing::warn!(component = "activation", event = "pending_selection_failed", reason);
                    }
                    break 'pending;
                }
            };
            let plugin_only = active_candidate.as_ref().zip(current.as_ref()).is_some_and(|(active, current)| {
                current.source == ActivationSource::ServerManifest
                    && (current.manifest == Some(active.digest)
                        || state.plugin_refresh_matches(active.digest, current.manifest))
                    && crate::is_plugin_only_revision(&active.document, &candidate.document)
            });
            if plugin_only {
                host.preserve_plugin_generation(
                    &candidate,
                    &current.as_ref().expect("proven current").key,
                    &mut resolved,
                );
            }
            if !host.supports(&resolved.requirements).await {
                // A trial that was on screen before a restart waits for the
                // renderer to announce itself, which wakes this driver.
                // Falling back now would queue older content in front of it.
                if local.pending_trial_is_suspended() && !host.renderer_announced().await {
                    return earliest(hours_wake, retry_at);
                }
                held_until = retry_at;
                break 'pending;
            }
            if let Some(active) = active_candidate.as_ref()
                && let Some(current) = current.as_ref()
                && current.source == ActivationSource::ServerManifest
                && (current.manifest == Some(active.digest)
                    || state.plugin_refresh_matches(active.digest, current.manifest))
                && current.accepted
                && current.evidence
                && current.key == resolved.key
                && !host.health().await.current_refused
                && plugin_only
            {
                if state.pin(PinReason::ActivePresentation, &candidate).await.is_err() {
                    held_until = retry_at;
                    break 'pending;
                }
                // Recheck the durable target after resource verification.
                if !state
                    .load()
                    .await
                    .is_some_and(|latest| latest.binding == binding && latest.target == Some(candidate.digest))
                {
                    return Some(time.local_ms.saturating_add(50));
                }
                let previous = current.manifest.expect("proven current manifest");
                match host.refresh_plugins(previous, &candidate, &resolved.projection, time).await {
                    Ok(true) => {
                        // Reuse generation-bound evidence without resetting the
                        // renderer tracker. The next tick fences promotion to
                        // the still-current target through the ordinary commit.
                        state.start_trial(&binding, candidate.digest, time.local_ms).await;
                        state.note_plugin_refresh(active.digest, candidate.digest);
                        return Some(time.local_ms.saturating_add(50));
                    }
                    Err(reason) => {
                        tracing::warn!(component = "activation", event = "plugin_refresh_retry", reason);
                        return Some(time.local_ms.saturating_add(1_000));
                    }
                    Ok(false) => {}
                }
            }
            let takeover = overrides_activation_gate(resolved.source);
            let playing = current
                .as_ref()
                .is_some_and(|current| current.source == ActivationSource::ServerManifest && current.playing);
            // A durable timestamp in the future indicates a backward clock
            // correction. Do not keep the old content until that date.
            let stored_at = stored.stored_at.unix_millis();
            let grace_at = if stored_at > time.local_ms {
                time.local_ms
            } else {
                stored_at.saturating_add(activation_grace_ms(&stored.document))
            };
            let interaction = current.as_ref().and_then(|current| current.interaction);
            let urgent = hold.urgent(resolved.source);
            // The Runtime returned to the start page when the session ended,
            // which is a boundary for a change that waited. During a session
            // the item on screen does not complete, so the end of a Takeover
            // or Quick Present gets no other boundary.
            let boundary = item_boundary || hold.released(interaction) || (interaction.is_some() && urgent);
            if let Some(wait) = hold.wait_ms(interaction, !playing || urgent) {
                let next = resolved.next_transition_ms.map(|at| at.saturating_sub(time.offset_ms));
                return earliest(earliest(Some(time.local_ms.saturating_add(wait)), next), hours_wake);
            }
            if should_activate_pending(playing, takeover, boundary, time.local_ms, grace_at) {
                if state.pin(PinReason::PendingPresentation, &candidate).await.is_err() {
                    held_until = retry_at;
                    break 'pending;
                }
                // Durable before visible: a trial that takes the process down
                // is known as interrupted after the restart.
                if !state.start_trial(&binding, stored.digest, time.local_ms).await {
                    held_until = retry_at;
                    break 'pending;
                }
                match host.activate(&candidate, resolved.projection, time).await {
                    Ok(reference) => {
                        hold.applied(resolved.source);
                        tracing::info!(component = "activation", event = "activation_started", manifest = %stored.digest.short(),
                            version = stored.version, generation = reference.generation, boundary,
                            grace_expired = time.local_ms >= grace_at, takeover);
                    }
                    Err(reason) => {
                        tracing::warn!(component = "activation", event = "activation_rejected", reason);
                        state
                            .record_failure(
                                &binding,
                                stored.digest,
                                crate::TrialFailure::ActivationRejected,
                                time.local_ms,
                            )
                            .await;
                        return Some(time.local_ms.saturating_add(50));
                    }
                }
                return Some(time.local_ms.saturating_add(250));
            }
            return Some(grace_at);
        }
    }
    let hours_wake = earliest(hours_wake, held_until);
    let Some(stored) = local.active.as_ref() else {
        if let Some(gate) = gate {
            host.show_gate(gate, None, &configuration, time).await;
            return earliest(hours_wake, retry_at);
        }
        if current.as_ref().is_some_and(|current| {
            matches!(current.source, ActivationSource::ServerManifest | ActivationSource::Policy)
        }) {
            host.show_waiting(time.local_ms).await;
        }
        return hours_wake;
    };
    let candidate = match parse(stored) {
        Ok(candidate) => candidate,
        Err(error) => {
            tracing::warn!(component = "activation", event = "active_invalid", reason = error.reason_code());
            return None;
        }
    };
    if state.verify_content(&candidate).await.is_err() {
        tracing::warn!(component = "activation", event = "active_cache_unavailable", manifest = %stored.digest.short());
        return retry_at;
    }
    let resolved = host.project(&candidate, &configuration, time);
    if let Some(gate) = gate
        && !resolved.as_ref().is_ok_and(|resolved| overrides_activation_gate(resolved.source))
    {
        host.show_gate(gate, Some(&candidate), &configuration, time).await;
        let next =
            resolved.ok().and_then(|resolved| resolved.next_transition_ms).map(|at| at.saturating_sub(time.offset_ms));
        return earliest(hours_wake, next);
    }
    earliest(show(state, hold, host, &candidate, current.as_ref(), &configuration, time).await, hours_wake)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ACTIVATION_TRIAL_TIMEOUT_MS;
    use player_state::repo::{
        binding::{self, CredentialState, ServerBinding},
        manifests::{self, Binding, StoredManifest, Target},
    };
    use player_types::time::WallClock;
    use player_types::{InstallationId, ScreenId, Timestamp, time::ManualClock};
    use serde_json::{Value, json};
    use std::sync::{Arc, Mutex, atomic::AtomicUsize};

    #[derive(Debug)]
    struct Space;
    impl player_cas::space::SpaceProbe for Space {
        fn available_bytes(&self, _: &std::path::Path) -> std::io::Result<u64> {
            Ok(1 << 40)
        }
    }

    use player_cas::open::TestOpener;

    struct Host {
        current: Mutex<Option<(Sha256Digest, Value)>>,
        external: AtomicBool,
        external_shown: AtomicUsize,
        yielded: AtomicUsize,
        supported: AtomicBool,
        unannounced: AtomicBool,
        evidence: AtomicBool,
        activations: AtomicUsize,
        promotions: AtomicUsize,
        plugin_updates: AtomicUsize,
        fail_plugin_update: AtomicBool,
        refused: AtomicBool,
        interaction: Mutex<Option<ActiveInteraction>>,
    }
    impl Host {
        fn new() -> Self {
            Self {
                current: Mutex::new(None),
                external: AtomicBool::new(false),
                external_shown: AtomicUsize::new(0),
                yielded: AtomicUsize::new(0),
                supported: AtomicBool::new(false),
                unannounced: AtomicBool::new(false),
                evidence: AtomicBool::new(false),
                activations: AtomicUsize::new(0),
                promotions: AtomicUsize::new(0),
                plugin_updates: AtomicUsize::new(0),
                fail_plugin_update: AtomicBool::new(false),
                refused: AtomicBool::new(false),
                interaction: Mutex::new(None),
            }
        }
        fn showing(&self) -> Option<Sha256Digest> {
            self.current.lock().unwrap().as_ref().map(|(digest, _)| *digest)
        }
    }
    #[async_trait::async_trait]
    impl OfflineActivationHost for Host {
        type Configuration = NativeConfiguration;
        type Projection = Value;
        type Key = Value;
        fn configuration(&self) -> NativeConfiguration {
            NativeConfiguration::default()
        }
        fn native_configuration<'a>(&self, configuration: &'a NativeConfiguration) -> &'a NativeConfiguration {
            configuration
        }
        fn project(
            &self,
            candidate: &NativeManifest,
            _: &NativeConfiguration,
            _: ActivationTime,
        ) -> Result<OfflineProjection<Value, Value>, &'static str> {
            let payload = candidate.document["playlist"].clone();
            let source = if payload["label"] == "takeover" { Source::Takeover } else { Source::Direct };
            Ok(OfflineProjection {
                projection: payload.clone(),
                key: payload,
                source,
                requirements: vec![],
                next_transition_ms: None,
            })
        }
        async fn current(&self) -> Option<OfflineCurrent<Value>> {
            self.current.lock().unwrap().as_ref().map(|(digest, key)| OfflineCurrent {
                source: ActivationSource::ServerManifest,
                manifest: Some(*digest),
                key: key.clone(),
                accepted: true,
                evidence: self.evidence.load(Ordering::Relaxed),
                playing: true,
                interaction: *self.interaction.lock().unwrap(),
            })
        }
        fn preserve_plugin_generation(&self, _: &NativeManifest, _: &Value, _: &mut OfflineProjection<Value, Value>) {}
        async fn health(&self) -> OfflineRendererHealth {
            OfflineRendererHealth { safe_mode: false, current_refused: self.refused.load(Ordering::Relaxed) }
        }
        async fn set_clock_offset(&self, _: i64) {}
        async fn supports(&self, _: &[RendererRequirement]) -> bool {
            self.supported.load(Ordering::Relaxed) && !self.unannounced.load(Ordering::Relaxed)
        }
        async fn renderer_announced(&self) -> bool {
            !self.unannounced.load(Ordering::Relaxed)
        }
        async fn show_gate(
            &self,
            _: ActivationGate,
            _: Option<&NativeManifest>,
            _: &NativeConfiguration,
            _: ActivationTime,
        ) {
        }
        async fn show_waiting(&self, _: i64) {}
        async fn external_presentation(&self) -> bool {
            self.external.load(Ordering::Relaxed)
        }
        async fn show_external_presentation(&self, _: ActivationTime) {
            self.external_shown.fetch_add(1, Ordering::Relaxed);
            *self.current.lock().unwrap() = None;
        }
        async fn yield_external_presentation(&self) {
            self.yielded.fetch_add(1, Ordering::Relaxed);
            self.external.store(false, Ordering::Relaxed);
        }
        async fn activate(
            &self,
            candidate: &NativeManifest,
            payload: Value,
            _: ActivationTime,
        ) -> Result<RendererActivationRef, &'static str> {
            self.activations.fetch_add(1, Ordering::Relaxed);
            // A new activation starts without the previous one's refusal.
            self.refused.store(false, Ordering::Relaxed);
            *self.interaction.lock().unwrap() = None;
            *self.current.lock().unwrap() = Some((candidate.digest, payload));
            Ok(RendererActivationRef {
                activation_id: player_types::ActivationId::from_uuid(uuid::Uuid::from_u128(3)),
                generation: 1,
            })
        }
        async fn refresh_plugins(
            &self,
            previous: Sha256Digest,
            candidate: &NativeManifest,
            payload: &Value,
            _: ActivationTime,
        ) -> Result<bool, &'static str> {
            if self.fail_plugin_update.load(Ordering::Relaxed) {
                return Err("delivery_failed");
            }
            let mut current = self.current.lock().unwrap();
            let Some((digest, key)) = current.as_mut() else { return Ok(false) };
            if *digest != previous || key != payload {
                return Ok(false);
            }
            self.plugin_updates.fetch_add(1, Ordering::Relaxed);
            *digest = candidate.digest;
            Ok(true)
        }
        fn promoted(&self) {
            self.promotions.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// One tick with no visitor session to remember.
    async fn tick(state: &mut OfflineActivationCoordinator, host: &Host, item_boundary: bool) -> Option<i64> {
        super::tick(state, &mut VisitorHold::default(), host, item_boundary).await
    }

    #[tokio::test]
    async fn offline_driver_preserves_opaque_fields_and_waits_for_support_and_evidence() {
        let dir = tempfile::tempdir().unwrap();
        let db =
            player_state::StateDb::open(dir.path().join("state.db"), player_state::OpenOptions::default()).unwrap();
        let now = Timestamp::parse("2026-10-04T12:00:00Z").unwrap();
        let clock = ManualClock::new(now);
        let binding = Binding {
            installation_id: InstallationId::from_uuid(uuid::Uuid::from_u128(1)),
            screen_id: ScreenId::from_uuid(uuid::Uuid::from_u128(2)),
            server_url: "https://signs.example.org".into(),
        };
        let document = json!({"schemaVersion":11,"mode":"presentation","screenId":binding.screen_id,"manifestVersion":1,
            "assets":[],"playlists":[],"schedules":[],"widgets":[],"dataSources":[],"plugins":[],"layouts":[],
            "playlist":{"id":uuid::Uuid::from_u128(4),"items":[],"unknownRuntimeVisual":{"newTransition":"spiral"}}});
        let digest = crate::manifest_digest(&document);
        let write = binding.clone();
        let expected = document["playlist"].clone();
        db.run(move |connection| {
            binding::put(
                connection,
                &ServerBinding {
                    server_url: write.server_url.clone(),
                    installation_id: write.installation_id,
                    screen_id: Some(write.screen_id),
                    organization_name: None,
                    screen_name: None,
                    credential_state: CredentialState::Stored,
                    identity_verified_at: Some(now),
                    bound_at: now,
                },
                now,
            )?;
            assert!(manifests::put_target(
                connection,
                &Target {
                    binding: write.clone(),
                    digest,
                    version: 1,
                    document: document.clone(),
                    fetched_at: now,
                    etag: "1".into(),
                },
            )?);
            assert!(manifests::put_pending_for_target(
                connection,
                &StoredManifest { binding: write, digest, version: 1, document, stored_at: now }
            )?);
            Ok(())
        })
        .await
        .unwrap();
        let store = player_cas::ContentStore::open(
            dir.path().join("cas"),
            dir.path().join("partial"),
            db.clone(),
            clock.clone(),
            Arc::new(Space),
            Arc::new(TestOpener),
            player_cas::StorePolicy { limit_bytes: 1 << 30, reserved_free_bytes: 0 },
            Arc::new(player_cas::LruByDomain),
        )
        .await
        .unwrap();
        let mut state =
            OfflineActivationCoordinator::new(crate::Dependencies { state: db.clone(), clock }, Some(store));
        let host = Host::new();
        tick(&mut state, &host, false).await;
        assert_eq!(host.activations.load(Ordering::Relaxed), 0, "absent connected support blocks activation");
        host.supported.store(true, Ordering::Relaxed);
        tick(&mut state, &host, false).await;
        assert_eq!(host.current.lock().unwrap().as_ref().unwrap().1, expected);
        tick(&mut state, &host, false).await;
        assert_eq!(host.activations.load(Ordering::Relaxed), 1, "unchanged opaque key preserves activation");
        assert_eq!(host.promotions.load(Ordering::Relaxed), 0, "acceptance alone cannot promote");
        host.evidence.store(true, Ordering::Relaxed);
        tick(&mut state, &host, false).await;
        assert_eq!(host.promotions.load(Ordering::Relaxed), 1);
        assert!(state.load().await.unwrap().pending.is_none());
        let mut revised = state.load().await.unwrap().active.unwrap().document;
        revised["manifestVersion"] = json!(2);
        revised["plugins"] = json!([{"type": "countdown_bar", "version": 1, "config": {"count": 12}}]);
        let next_digest = crate::manifest_digest(&revised);
        let write_binding = binding.clone();
        let target = Target {
            binding: write_binding.clone(),
            digest: next_digest,
            version: 2,
            document: revised.clone(),
            fetched_at: now,
            etag: "2".into(),
        };
        let pending = StoredManifest {
            binding: write_binding,
            digest: next_digest,
            version: 2,
            document: revised,
            stored_at: now,
        };
        db.run(move |connection| {
            assert!(manifests::put_target(connection, &target)?);
            assert!(manifests::put_pending_for_target(connection, &pending)?);
            Ok(())
        })
        .await
        .unwrap();
        host.fail_plugin_update.store(true, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.activations.load(Ordering::Relaxed), 1, "delivery failure cannot reactivate playback");
        assert_eq!(state.load().await.unwrap().active.unwrap().version, 1, "failed delivery never promotes");
        host.fail_plugin_update.store(false, Ordering::Relaxed);
        tick(&mut state, &host, false).await;
        assert_eq!(host.plugin_updates.load(Ordering::Relaxed), 1);
        assert_eq!(
            host.activations.load(Ordering::Relaxed),
            1,
            "plugin revision dispatches no presentation activation"
        );
        // A newer plugin target can supersede delivered state before its
        // promotion. The proof remains bound to the committed base and the
        // exact digest on screen, so this must not activate playback either.
        let mut superseding = state.load().await.unwrap().pending.unwrap().document;
        superseding["manifestVersion"] = json!(3);
        superseding["plugins"][0]["config"]["count"] = json!(13);
        let superseding_digest = crate::manifest_digest(&superseding);
        let target = Target {
            binding: binding.clone(),
            digest: superseding_digest,
            version: 3,
            document: superseding.clone(),
            fetched_at: now,
            etag: "3".into(),
        };
        let pending = StoredManifest {
            binding: binding.clone(),
            digest: superseding_digest,
            version: 3,
            document: superseding,
            stored_at: now,
        };
        db.run(move |connection| {
            assert!(manifests::put_target(connection, &target)?);
            assert!(manifests::put_pending_for_target(connection, &pending)?);
            Ok(())
        })
        .await
        .unwrap();
        tick(&mut state, &host, false).await;
        assert_eq!(host.plugin_updates.load(Ordering::Relaxed), 2);
        assert_eq!(host.activations.load(Ordering::Relaxed), 1);
        tick(&mut state, &host, false).await;
        assert_eq!(state.load().await.unwrap().active.unwrap().version, 3);
        assert_eq!(host.promotions.load(Ordering::Relaxed), 2);
        // An unknown Runtime visual change still takes normal activation,
        // even though the intentionally incomplete host key is unchanged.
        let mut changed = state.load().await.unwrap().active.unwrap().document;
        changed["manifestVersion"] = json!(4);
        changed["plugins"] = json!([]);
        changed["futureRuntimeField"] = json!({"visual": "different"});
        let changed_digest = crate::manifest_digest(&changed);
        let write_binding = binding.clone();
        let target = Target {
            binding: write_binding.clone(),
            digest: changed_digest,
            version: 4,
            document: changed.clone(),
            fetched_at: now,
            etag: "4".into(),
        };
        let pending = StoredManifest {
            binding: write_binding,
            digest: changed_digest,
            version: 4,
            document: changed,
            stored_at: now,
        };
        db.run(move |connection| {
            assert!(manifests::put_target(connection, &target)?);
            assert!(manifests::put_pending_for_target(connection, &pending)?);
            Ok(())
        })
        .await
        .unwrap();
        tick(&mut state, &host, true).await;
        assert_eq!(host.activations.load(Ordering::Relaxed), 2, "unknown changed fields cannot use the fast path");
        let mut restarted =
            OfflineActivationCoordinator::new(crate::Dependencies { state: db, clock: ManualClock::new(now) }, None);
        assert_eq!(restarted.load().await.unwrap().active.unwrap().document["playlist"], expected);
    }

    fn manifest_document(binding: &Binding, version: i64, label: &str) -> Value {
        json!({"schemaVersion":11,"mode":"presentation","screenId":binding.screen_id,"manifestVersion":version,
            "assets":[],"playlists":[],"schedules":[],"widgets":[],"dataSources":[],"plugins":[],"layouts":[],
            "playlist":{"id":uuid::Uuid::from_u128(4),"items":[],"label":label}})
    }

    async fn stage_pending(
        db: &player_state::StateDb,
        binding: &Binding,
        document: Value,
        now: Timestamp,
    ) -> Sha256Digest {
        let digest = crate::manifest_digest(&document);
        let version = document["manifestVersion"].as_i64().unwrap();
        let binding = binding.clone();
        db.run(move |connection| {
            let target = Target {
                binding: binding.clone(),
                digest,
                version,
                document: document.clone(),
                fetched_at: now,
                etag: version.to_string(),
            };
            assert!(manifests::put_target(connection, &target)?);
            assert!(manifests::put_pending_for_target(
                connection,
                &StoredManifest { binding, digest, version, document, stored_at: now }
            )?);
            Ok(())
        })
        .await
        .unwrap();
        digest
    }

    struct Rig {
        _dir: tempfile::TempDir,
        db: player_state::StateDb,
        clock: Arc<ManualClock>,
        binding: Binding,
        store: player_cas::ContentStore,
    }

    async fn rig() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let db =
            player_state::StateDb::open(dir.path().join("state.db"), player_state::OpenOptions::default()).unwrap();
        let now = Timestamp::parse("2026-10-04T12:00:00Z").unwrap();
        let clock = ManualClock::new(now);
        let binding = Binding {
            installation_id: InstallationId::from_uuid(uuid::Uuid::from_u128(1)),
            screen_id: ScreenId::from_uuid(uuid::Uuid::from_u128(2)),
            server_url: "https://signs.example.org".into(),
        };
        let write = binding.clone();
        db.run(move |connection| {
            binding::put(
                connection,
                &ServerBinding {
                    server_url: write.server_url.clone(),
                    installation_id: write.installation_id,
                    screen_id: Some(write.screen_id),
                    organization_name: None,
                    screen_name: None,
                    credential_state: CredentialState::Stored,
                    identity_verified_at: Some(now),
                    bound_at: now,
                },
                now,
            )
        })
        .await
        .unwrap();
        let store = player_cas::ContentStore::open(
            dir.path().join("cas"),
            dir.path().join("partial"),
            db.clone(),
            clock.clone(),
            Arc::new(Space),
            Arc::new(TestOpener),
            player_cas::StorePolicy { limit_bytes: 1 << 30, reserved_free_bytes: 0 },
            Arc::new(player_cas::LruByDomain),
        )
        .await
        .unwrap();
        Rig { _dir: dir, db, clock, binding, store }
    }

    impl Rig {
        fn coordinator(&self) -> OfflineActivationCoordinator {
            OfflineActivationCoordinator::new(
                crate::Dependencies { state: self.db.clone(), clock: self.clock.clone() },
                Some(self.store.clone()),
            )
        }
        async fn committed(&self, host: &Host, state: &mut OfflineActivationCoordinator, version: i64) -> Sha256Digest {
            let digest = stage_pending(
                &self.db,
                &self.binding,
                manifest_document(&self.binding, version, "committed"),
                self.clock.now(),
            )
            .await;
            host.evidence.store(true, Ordering::Relaxed);
            tick(state, host, false).await;
            tick(state, host, false).await;
            assert_eq!(state.load().await.unwrap().active.unwrap().digest, digest);
            digest
        }
    }

    async fn stage_media_replacement(rig: &Rig) -> (Sha256Digest, Sha256Digest) {
        let bytes = b"pending video";
        let hash = Sha256Digest::of(bytes);
        let path = rig._dir.path().join("source");
        std::fs::write(&path, bytes).unwrap();
        rig.store
            .import_file(
                &path,
                hash,
                bytes.len() as u64,
                player_cas::IngestMeta {
                    domain: player_state::repo::cas::Domain::Media,
                    content_type: Some("video/mp4".into()),
                    source: player_state::repo::cas::SourceKind::Local,
                },
            )
            .await
            .unwrap();
        let mut next = manifest_document(&rig.binding, 2, "replacement");
        let asset = uuid::Uuid::from_u128(100);
        let variant = uuid::Uuid::from_u128(101);
        next["assets"] = json!([{"assetId":asset,"variantId":variant,"sha256":hash.to_hex(),"fileSize":bytes.len(),"mimeType":"video/mp4","downloadPath":format!("/api/v1/player/assets/{asset}/variants/{variant}")}]);
        next["playlist"]["items"] = json!([{"id":uuid::Uuid::from_u128(102),"assetId":asset,"variantId":variant,"assetType":"video","deliveryPolicy":"download"}]);
        let pending = stage_pending(&rig.db, &rig.binding, next, rig.clock.now()).await;
        (pending, hash)
    }

    #[tokio::test]
    async fn broken_pending_media_does_not_block_committed_playlist_on_restart() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let (pending, hash) = stage_media_replacement(&rig).await;
        std::fs::remove_file(rig.store.verified_path(&hash).await.unwrap().unwrap()).unwrap();
        drop(state);
        let mut restarted = rig.coordinator();
        let fresh = Host::new();
        fresh.supported.store(true, Ordering::Relaxed);
        assert!(tick(&mut restarted, &fresh, false).await.is_some());
        assert_eq!(fresh.showing(), Some(committed));
        assert_eq!(restarted.load().await.unwrap().pending.unwrap().digest, pending);
        // The same target can activate once repaired, without a new publish.
        let bytes = b"pending video";
        rig.store
            .import_file(
                &rig._dir.path().join("source"),
                hash,
                bytes.len() as u64,
                player_cas::IngestMeta {
                    domain: player_state::repo::cas::Domain::Media,
                    content_type: None,
                    source: player_state::repo::cas::SourceKind::Local,
                },
            )
            .await
            .unwrap();
        tick(&mut restarted, &fresh, true).await;
        assert_eq!(fresh.showing(), Some(pending));
    }

    #[tokio::test(start_paused = true)]
    async fn failed_promotion_rolls_back_at_trial_deadline() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let (pending, hash) = stage_media_replacement(&rig).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(pending));
        host.evidence.store(true, Ordering::Relaxed);
        std::fs::remove_file(rig.store.verified_path(&hash).await.unwrap().unwrap()).unwrap();
        tick(&mut state, &host, false).await;
        assert_eq!(host.showing(), Some(pending), "retry before deadline");
        rig.clock.set(Timestamp::from_unix_millis(rig.clock.now().unix_millis() - 86_400_000).unwrap());
        tokio::time::advance(Duration::from_millis(ACTIVATION_TRIAL_TIMEOUT_MS as u64)).await;
        tick(&mut state, &host, false).await;
        assert_eq!(host.showing(), Some(committed));
        let trial = state.load().await.unwrap().trial.unwrap();
        assert_eq!(trial.reason.as_deref(), Some("promotion_failed"));
    }

    /// AirPlay Present outranks the committed selection and holds a pending
    /// manifest's trial; only a takeover target outranks it, and the host is
    /// then asked to end it before the takeover shows.
    #[tokio::test]
    async fn an_external_presentation_outranks_everything_but_a_takeover() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        host.external.store(true, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.external_shown.load(Ordering::Relaxed), 1);
        assert_eq!(host.showing(), None, "the external presentation replaces the committed selection");

        // A new manifest syncs but is not tried while the session shows.
        let activations = host.activations.load(Ordering::Relaxed);
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "replacement"), rig.clock.now())
                .await;
        for boundary in [false, true] {
            tick(&mut state, &host, boundary).await;
        }
        assert_eq!(host.activations.load(Ordering::Relaxed), activations);
        assert!(state.load().await.unwrap().trial.is_none(), "no trial runs under the session");

        // The session ends: the pending manifest is tried, not a stale snapshot.
        host.external.store(false, Ordering::Relaxed);
        tick(&mut state, &host, false).await;
        assert_eq!(host.showing(), Some(replacement));
        assert_ne!(host.showing(), Some(committed));

        // A takeover target ends the session and shows.
        host.external.store(true, Ordering::Relaxed);
        let takeover =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 3, "takeover"), rig.clock.now()).await;
        tick(&mut state, &host, false).await;
        assert_eq!(host.yielded.load(Ordering::Relaxed), 1);
        assert_eq!(host.showing(), Some(takeover));
    }

    /// The old Core rejected a failed trial only in memory: the replacement
    /// (a takeover, say) was never tried again in that process, was tried at
    /// once after any restart, and the screen kept superseded content.
    #[tokio::test]
    async fn an_ordinary_change_waits_for_one_visitor_and_no_more() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        host.evidence.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let first = rig.committed(&host, &mut state, 1).await;
        let mut hold = VisitorHold::default();
        let visit = |number, elapsed_ms| {
            *host.interaction.lock().unwrap() = Some(ActiveInteraction {
                number,
                session: crate::InteractionSession { elapsed_ms, max_session_seconds: 300 },
            });
        };
        let stage = |version, label: &'static str| {
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, version, label), rig.clock.now())
        };
        super::tick(&mut state, &mut hold, &host, false).await;

        // An item boundary and a newer manifest do not interrupt the visitor.
        visit(1, 60_000);
        stage(2, "second").await;
        let wake = super::tick(&mut state, &mut hold, &host, true).await;
        assert_eq!(wake, Some(state.now_ms() + 240_000), "wakes when the longest session is over");
        let third = stage(3, "third").await;
        super::tick(&mut state, &mut hold, &host, true).await;
        assert_eq!(host.showing(), Some(first));

        // The next visitor in the line does not hold it again, and it does
        // not wait for an item boundary either.
        visit(2, 0);
        super::tick(&mut state, &mut hold, &host, false).await;
        assert_eq!(host.showing(), Some(third));
        super::tick(&mut state, &mut hold, &host, false).await;

        // A later change waits again, but never longer than the session limit.
        visit(3, 1_000);
        let fourth = stage(4, "fourth").await;
        super::tick(&mut state, &mut hold, &host, true).await;
        assert_eq!(host.showing(), Some(third));
        visit(3, 300_000);
        super::tick(&mut state, &mut hold, &host, true).await;
        assert_eq!(host.showing(), Some(fourth));
        super::tick(&mut state, &mut hold, &host, false).await;

        // A Takeover does not wait to start or to end.
        visit(4, 1_000);
        let takeover = stage(5, "takeover").await;
        super::tick(&mut state, &mut hold, &host, false).await;
        assert_eq!(host.showing(), Some(takeover));
        super::tick(&mut state, &mut hold, &host, false).await;
        visit(5, 1_000);
        let after = stage(6, "after").await;
        super::tick(&mut state, &mut hold, &host, false).await;
        assert_eq!(host.showing(), Some(after));
    }

    #[test]
    fn a_change_is_released_only_by_the_end_of_the_session_it_waited_for() {
        let visit = |number| {
            Some(ActiveInteraction {
                number,
                session: crate::InteractionSession { elapsed_ms: 0, max_session_seconds: 300 },
            })
        };
        let mut hold = VisitorHold::default();
        assert!(!hold.released(None), "nothing waited");
        assert_eq!(hold.wait_ms(None, false), None);
        assert_eq!(hold.wait_ms(visit(7), false), Some(300_000));
        assert!(!hold.released(visit(7)));
        assert!(hold.released(None) && hold.released(visit(8)));
        assert_eq!(hold.wait_ms(visit(8), false), None);
        hold.applied(Source::Schedule);
        assert_eq!(hold.wait_ms(visit(8), false), Some(300_000));
        hold.applied(Source::QuickPresent);
        assert!(hold.urgent(Source::Schedule), "the end of a Quick Present does not wait");
        hold.applied(Source::Schedule);
        assert!(!hold.urgent(Source::Direct) && hold.urgent(Source::Takeover));
    }

    #[tokio::test]
    async fn a_failed_trial_restores_the_committed_presentation_then_retries_on_backoff_and_promotes() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "takeover"), rig.clock.now()).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(replacement), "the replacement is tried at the boundary");
        // The renderer refuses the whole activation.
        host.refused.store(true, Ordering::Relaxed);
        let wake = tick(&mut state, &host, false).await;
        assert_eq!(host.showing(), Some(committed), "a failed trial restores the committed presentation");
        let local = state.load().await.unwrap();
        let held = local.pending_held_until().expect("held back, not forgotten");
        assert_eq!(wake, Some(held), "the driver wakes for the retry");
        // Boundaries and evidence before the retry time never re-try it.
        for _ in 0..3 {
            tick(&mut state, &host, true).await;
            assert_eq!(host.showing(), Some(committed));
        }
        rig.clock.set(Timestamp::from_unix_millis(held).unwrap());
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(replacement), "the held manifest is tried again without a server change");
        host.evidence.store(true, Ordering::Relaxed);
        tick(&mut state, &host, false).await;
        let local = state.load().await.unwrap();
        assert_eq!(local.active.unwrap().digest, replacement);
        assert!(local.pending.is_none() && local.trial.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_trial_that_never_proves_itself_fails_at_its_deadline_and_a_restart_does_not_retry_it_at_once() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "next"), rig.clock.now()).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(replacement));
        rig.clock.set(Timestamp::from_unix_millis(rig.clock.now().unix_millis() - 86_400_000).unwrap());
        tokio::time::advance(Duration::from_millis(ACTIVATION_TRIAL_TIMEOUT_MS as u64)).await;
        tick(&mut state, &host, false).await;
        assert_eq!(host.showing(), Some(committed));
        // A process restart keeps the hold: it neither forgets the failure
        // nor retries the manifest at once.
        let mut restarted = rig.coordinator();
        let restarted_host = Host::new();
        restarted_host.supported.store(true, Ordering::Relaxed);
        restarted_host.evidence.store(true, Ordering::Relaxed);
        tick(&mut restarted, &restarted_host, true).await;
        assert_eq!(restarted_host.showing(), Some(committed), "a restart shows the committed presentation");
        let trial = restarted.load().await.unwrap().trial.unwrap();
        assert_eq!((trial.failures, trial.reason.as_deref()), (1, Some("no_content_evidence")));
    }

    #[tokio::test]
    async fn a_restart_during_a_trial_counts_it_and_shows_the_committed_presentation() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "crashes"), rig.clock.now()).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(replacement));
        // The process ends during the trial; the next one starts cold.
        drop(state);
        let mut restarted = rig.coordinator();
        let fresh = Host::new();
        fresh.supported.store(true, Ordering::Relaxed);
        tick(&mut restarted, &fresh, false).await;
        assert_eq!(fresh.showing(), Some(committed), "an interrupted trial is not retried at once");
        let trial = restarted.load().await.unwrap().trial.unwrap();
        assert_eq!((trial.failures, trial.reason.as_deref()), (1, Some("trial_interrupted")));
        assert_eq!(fresh.activations.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn an_orderly_shutdown_during_a_trial_resumes_it_at_once_after_the_restart() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        rig.committed(&host, &mut state, 1).await;
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "update"), rig.clock.now()).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        assert_eq!(host.showing(), Some(replacement));
        // A service stop or a Player update: the driver ends through shutdown.
        let (wake, boundary, shutdown) = (Notify::new(), AtomicBool::new(false), CancellationToken::new());
        shutdown.cancel();
        drive_offline_activation(
            state,
            &host,
            OfflineActivationSignals { wake: &wake, item_boundary: &boundary, shutdown: &shutdown },
        )
        .await;
        let mut restarted = rig.coordinator();
        let fresh = Host::new();
        fresh.supported.store(true, Ordering::Relaxed);
        tick(&mut restarted, &fresh, false).await;
        assert_eq!(fresh.showing(), Some(replacement), "an orderly stop is not a failed trial");
        let trial = restarted.load().await.unwrap().trial.unwrap();
        assert_eq!((trial.state, trial.failures), (player_state::repo::manifests::TrialState::Running, 0));
    }

    #[tokio::test]
    async fn a_suspended_trial_waits_for_the_renderer_to_announce_itself() {
        let rig = rig().await;
        let host = Host::new();
        host.supported.store(true, Ordering::Relaxed);
        let mut state = rig.coordinator();
        let committed = rig.committed(&host, &mut state, 1).await;
        let replacement =
            stage_pending(&rig.db, &rig.binding, manifest_document(&rig.binding, 2, "update"), rig.clock.now()).await;
        host.evidence.store(false, Ordering::Relaxed);
        tick(&mut state, &host, true).await;
        state.shutdown().await;

        let mut restarted = rig.coordinator();
        let fresh = Host::new();
        fresh.supported.store(true, Ordering::Relaxed);
        fresh.unannounced.store(true, Ordering::Relaxed);
        assert!(tick(&mut restarted, &fresh, false).await.is_some(), "the driver still wakes by itself");
        assert_eq!(fresh.showing(), None, "nothing is queued before the profile is known");
        fresh.unannounced.store(false, Ordering::Relaxed);
        tick(&mut restarted, &fresh, false).await;
        assert_eq!(fresh.showing(), Some(replacement));
        assert_eq!(fresh.activations.load(Ordering::Relaxed), 1);

        // A renderer that announced itself and lacks the support falls back.
        restarted.shutdown().await;
        let mut again = rig.coordinator();
        let incapable = Host::new();
        tick(&mut again, &incapable, false).await;
        assert_eq!(incapable.showing(), Some(committed));
    }

    #[test]
    fn pending_activation_waits_for_a_boundary_unless_grace_or_takeover_applies() {
        assert!(!should_activate_pending(true, false, false, 999, 1_000));
        assert!(should_activate_pending(true, false, true, 999, 1_000));
        assert!(should_activate_pending(true, false, false, 1_000, 1_000));
        assert!(should_activate_pending(true, true, false, 999, 1_000));
        assert!(should_activate_pending(false, false, false, 999, 1_000));
    }
}
