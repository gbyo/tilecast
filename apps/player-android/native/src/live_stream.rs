//! Android services consumed by the shared Watch Live coordinator.
//!
//! The coordinator reconciles the Studio lease, captures the visible
//! output at the leased cadence through the shared capture broker,
//! and hands TCLS-encoded frames to the socket owner. This host owns
//! renderer transport only: the pre-checks match the preview host so
//! a protected screen refuses before any capture is queued.
//!
//! H.264: Kotlin owns MediaCodec and the paced window capture that feeds
//! its input surface. This module owns the decisions. It plans the probe,
//! judges each probed keyframe against the Constrained Baseline level 3.1
//! contract, and validates every access unit before it reaches Core's
//! sink. Kotlin cannot advertise a profile or send a unit Core did not
//! ask for: an access unit for an encoder Core no longer holds is refused.

use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine as _;
use player_client::live_stream::{WatchLiveCapabilities, WatchLiveProfile, is_valid_access_unit};
use player_core::{
    CaptureBroker, CaptureError, CapturedFrame, EncodedChunkSink, EncodedVideoChunk, EncoderConfig, EncoderSample,
    LiveEncoder, RendererPort, RendererPortError, ensure_parameter_sets, is_baseline_keyframe,
};
use player_types::Timestamp;
use player_types::time::SharedClock;
use tokio::sync::Mutex;

use crate::renderer::{AndroidRendererPort, PresentationEngine};

/// The H.264 profiles Android probes, best first. Capture reads the window
/// back from the GPU for every frame, so 720p is offered at 15 FPS at most,
/// and only by a hardware encoder; a software encoder may offer 540p.
const PROBED: [(WatchLiveProfile, bool); 3] = [
    (WatchLiveProfile::H264_720p15, true),
    (WatchLiveProfile::H264_540p15, false),
    (WatchLiveProfile::H264_540p10, false),
];
/// The most probe results Kotlin may report, and the largest keyframe.
const MAX_PROBE_RESULTS: usize = 32;
const MAX_PROBE_RESULT_BYTES: usize = 4 * 1024 * 1024;
const MAX_CODEC_NAME: usize = 128;

/// What an access unit report did. Shared with Kotlin.
pub mod unit_code {
    /// Core took the unit.
    pub const ACCEPTED: i32 = 0;
    /// The unit was dropped: produce a keyframe soon.
    pub const DROPPED: i32 = 1;
    /// Core no longer holds this encoder, or the unit broke the contract:
    /// stop encoding.
    pub const STOP: i32 = 2;
}

#[derive(Debug)]
struct ActiveEncoder {
    id: u64,
    config: EncoderConfig,
    sink: EncodedChunkSink,
}

/// The probe verdict and the one running encoder. Shared by the Core
/// host (which starts and stops encoders) and the JNI entry points
/// (which deliver Kotlin's output).
#[derive(Debug, Default)]
pub struct LiveEncoders {
    /// Profile and MediaCodec name, best profile first. Empty until the
    /// probe completes, which keeps the Player on MJPEG.
    probed: StdMutex<Vec<(WatchLiveProfile, String)>>,
    active: StdMutex<Option<ActiveEncoder>>,
    next_id: AtomicU64,
}

fn lock<T>(mutex: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

impl LiveEncoders {
    /// What Kotlin must try: each profile's exact size, rate and bitrate,
    /// and whether only a hardware encoder may serve it.
    pub fn probe_plan() -> serde_json::Value {
        serde_json::Value::Array(
            PROBED
                .iter()
                .map(|(profile, hardware_only)| {
                    let config = EncoderConfig::for_profile(*profile);
                    serde_json::json!({
                        "profile": profile.id(),
                        "width": config.max_width,
                        "height": config.max_height,
                        "fps": config.fps,
                        "bitrate": config.target_bitrate,
                        "hardwareOnly": hardware_only,
                    })
                })
                .collect(),
        )
    }

    /// Judges Kotlin's probe output: for each planned profile, the first
    /// candidate (in Kotlin's preference order) whose real keyframe is
    /// Constrained Baseline at level 3.1 or lower. Returns how many
    /// profiles passed. A second report replaces the first.
    pub fn record_probe(&self, json: &str) -> usize {
        let mut passed: Vec<(WatchLiveProfile, String)> = Vec::new();
        let results = match serde_json::from_str::<serde_json::Value>(json) {
            Ok(serde_json::Value::Array(results)) if json.len() <= MAX_PROBE_RESULT_BYTES => results,
            _ => {
                *lock(&self.probed) = passed;
                return 0;
            }
        };
        for result in results.iter().take(MAX_PROBE_RESULTS) {
            let profile = result.get("profile").and_then(serde_json::Value::as_str).and_then(WatchLiveProfile::from_id);
            let codec = result.get("codec").and_then(serde_json::Value::as_str).filter(|codec| {
                !codec.is_empty()
                    && codec.len() <= MAX_CODEC_NAME
                    && codec.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            });
            let hardware = result.get("hardware").and_then(serde_json::Value::as_bool).unwrap_or(false);
            let decode = |field: &str| {
                result
                    .get(field)
                    .and_then(serde_json::Value::as_str)
                    .and_then(|encoded| base64::engine::general_purpose::STANDARD.decode(encoded).ok())
            };
            let parameter_sets = decode("parameterSets");
            let keyframe = decode("keyframe").map(|unit| ensure_parameter_sets(unit, parameter_sets.as_deref()));
            let (Some(profile), Some(codec), Some(keyframe)) = (profile, codec, keyframe) else { continue };
            let Some((_, hardware_only)) = PROBED.iter().find(|(planned, _)| *planned == profile) else { continue };
            if passed.iter().any(|(done, _)| *done == profile) {
                continue;
            }
            if *hardware_only && !hardware {
                continue;
            }
            // Kotlin logs what it tried; the verdict is the profile count.
            if is_baseline_keyframe(&keyframe) {
                passed.push((profile, codec.to_owned()));
            }
        }
        passed.sort_by_key(|(profile, _)| *profile);
        let count = passed.len();
        *lock(&self.probed) = passed;
        count
    }

    pub fn capabilities(&self) -> WatchLiveCapabilities {
        WatchLiveCapabilities::new(lock(&self.probed).iter().map(|(profile, _)| *profile))
    }

    fn codec_for(&self, profile: WatchLiveProfile) -> Option<String> {
        lock(&self.probed).iter().find(|(probed, _)| *probed == profile).map(|(_, codec)| codec.clone())
    }

    /// Makes `sink` the one running encoder. A previous encoder's sink is
    /// dropped, which ends its stream in Core.
    fn begin(&self, config: EncoderConfig, sink: EncodedChunkSink) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::AcqRel) + 1;
        *lock(&self.active) = Some(ActiveEncoder { id, config, sink });
        id
    }

    fn end(&self, id: u64) {
        let mut active = lock(&self.active);
        if active.as_ref().is_some_and(|encoder| encoder.id == id) {
            *active = None;
        }
    }

    /// One access unit from Kotlin. Keyframes get the encoder's
    /// out-of-band parameter sets and must meet the codec contract; deltas
    /// must be well-formed slices. A unit that breaks the contract fails
    /// the encoder, so Core degrades the session.
    #[allow(clippy::too_many_arguments)]
    pub fn access_unit(
        &self,
        id: u64,
        data: Vec<u8>,
        parameter_sets: Option<&[u8]>,
        timestamp_micros: u64,
        keyframe: bool,
        width: u32,
        height: u32,
    ) -> i32 {
        let active = lock(&self.active);
        let Some(encoder) = active.as_ref().filter(|encoder| encoder.id == id) else { return unit_code::STOP };
        if encoder.sink.is_closed() {
            return unit_code::STOP;
        }
        let config = encoder.config;
        let valid_size = width >= 16
            && height >= 16
            && width.is_multiple_of(2)
            && height.is_multiple_of(2)
            && width <= config.max_width
            && height <= config.max_height;
        let data = if keyframe { ensure_parameter_sets(data, parameter_sets) } else { data };
        let valid_unit = if keyframe { is_baseline_keyframe(&data) } else { is_valid_access_unit(&data, false) };
        if !valid_size || !valid_unit {
            encoder.sink.failed("encoder_access_unit");
            return unit_code::STOP;
        }
        let pushed = encoder.sink.push(EncodedVideoChunk {
            timestamp_micros,
            duration_micros: Some(config.frame_interval().as_micros() as u32),
            width,
            height,
            keyframe,
            data,
        });
        if pushed { unit_code::ACCEPTED } else { unit_code::DROPPED }
    }

    /// Ephemeral timing for Core's downgrade policy.
    pub fn sample(&self, id: u64, sample: EncoderSample) {
        if let Some(encoder) = lock(&self.active).as_ref().filter(|encoder| encoder.id == id) {
            encoder.sink.report(sample);
        }
    }

    /// Kotlin's encoder failed for good. Core stops it and degrades.
    pub fn failed(&self, id: u64, reason: &str) {
        let reason = match reason {
            "encoder_start" => "encoder_start",
            "capture_failed" => "capture_failed",
            "encoder_unavailable" => "encoder_unavailable",
            _ => "encoder_failed",
        };
        if let Some(encoder) = lock(&self.active).as_ref().filter(|encoder| encoder.id == id) {
            encoder.sink.failed(reason);
        }
    }
}

/// Core's handle on the Kotlin encoder. Dropping it stops capture and
/// releases the MediaCodec.
#[derive(Debug)]
pub struct AndroidLiveEncoder {
    id: u64,
    encoders: Arc<LiveEncoders>,
    port: AndroidRendererPort,
}

impl LiveEncoder for AndroidLiveEncoder {
    fn request_keyframe(&self) {
        let _ = self.port.live_encoder_request(&serde_json::json!({"action": "keyframe", "encoderId": self.id}));
    }
}

impl Drop for AndroidLiveEncoder {
    fn drop(&mut self) {
        self.encoders.end(self.id);
        let _ = self.port.live_encoder_request(&serde_json::json!({"action": "stop", "encoderId": self.id}));
    }
}

pub struct AndroidLiveStreamHost {
    engine: Arc<Mutex<PresentationEngine>>,
    broker: Arc<CaptureBroker>,
    clock: SharedClock,
    live_outbox: Arc<player_core::LiveOutbox>,
    encoders: Arc<LiveEncoders>,
}

impl std::fmt::Debug for AndroidLiveStreamHost {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("AndroidLiveStreamHost").finish_non_exhaustive()
    }
}

impl AndroidLiveStreamHost {
    pub fn new(
        engine: Arc<Mutex<PresentationEngine>>,
        broker: Arc<CaptureBroker>,
        clock: SharedClock,
        live_outbox: Arc<player_core::LiveOutbox>,
        encoders: Arc<LiveEncoders>,
    ) -> Self {
        Self { engine, broker, clock, live_outbox, encoders }
    }

    /// The renderer port, once something capturable is shown.
    async fn capturable_port(&self) -> Result<AndroidRendererPort, CaptureError> {
        let engine = self.engine.lock().await;
        engine.capture_state().ok_or(CaptureError::NothingShown)?.check(false)?;
        if !engine.renderer_is_ready() {
            return Err(CaptureError::RendererNotReady);
        }
        Ok(engine.port().clone())
    }
}

#[async_trait::async_trait]
impl player_core::LiveStreamHost for AndroidLiveStreamHost {
    async fn capture_live_frame(
        &self,
        max_width: u32,
        max_height: u32,
        max_bytes: u32,
    ) -> Result<CapturedFrame, CaptureError> {
        let port = self.capturable_port().await?;
        self.broker
            .capture(uuid::Uuid::new_v4(), max_width, max_height, max_bytes, |request| async move {
                port.request_capture(request).map_err(|error| match error {
                    RendererPortError::NotReady => CaptureError::RendererNotReady,
                    RendererPortError::QueueUnavailable => CaptureError::RendererUnavailable,
                    _ => CaptureError::Invalid,
                })
            })
            .await
    }

    async fn presentation_protected(&self) -> bool {
        self.engine.lock().await.capture_state().is_some_and(|state| state.check(false).is_err())
    }

    fn watch_live_capabilities(&self) -> WatchLiveCapabilities {
        self.encoders.capabilities()
    }

    async fn start_live_encoder(
        &self,
        config: EncoderConfig,
        sink: EncodedChunkSink,
    ) -> Result<Box<dyn LiveEncoder>, CaptureError> {
        let codec = self.encoders.codec_for(config.profile).ok_or(CaptureError::RendererUnavailable)?;
        let port = self.capturable_port().await?;
        let id = self.encoders.begin(config, sink);
        let request = serde_json::json!({
            "action": "start",
            "encoderId": id,
            "codec": codec,
            "maxWidth": config.max_width,
            "maxHeight": config.max_height,
            "fps": config.fps,
            "bitrate": config.target_bitrate,
            "keyframeIntervalFrames": config.keyframe_interval_frames,
        });
        if let Err(error) = port.live_encoder_request(&request) {
            self.encoders.end(id);
            return Err(match error {
                RendererPortError::NotReady => CaptureError::RendererNotReady,
                _ => CaptureError::RendererUnavailable,
            });
        }
        Ok(Box::new(AndroidLiveEncoder { id, encoders: Arc::clone(&self.encoders), port }))
    }

    fn now(&self) -> Timestamp {
        self.clock.now()
    }

    fn live_outbox(&self) -> &player_core::LiveOutbox {
        &self.live_outbox
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use player_cas::{LruByDomain, StorePolicy};
    use player_core::LiveStreamHost as _;
    use player_state::{OpenOptions, StateDb};

    use crate::renderer::{AndroidRendererPort, MemRendererPlatform, RendererSnapshot};

    async fn host() -> (AndroidLiveStreamHost, Arc<Mutex<PresentationEngine>>) {
        let dir = tempfile::tempdir().expect("tempdir");
        // The store borrows nothing from the directory handle after open;
        // leaking keeps the paths alive for the engine's lifetime.
        let dir = Box::leak(Box::new(dir));
        let db = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).expect("state");
        let clock: SharedClock = Arc::new(crate::host::SystemClock);
        let store = player_cas::ContentStore::open(
            dir.path().join("cas"),
            dir.path().join("partial"),
            db,
            clock.clone(),
            Arc::new(crate::host::StatvfsProbe),
            Arc::new(player_cas::UnixSecureOpener),
            StorePolicy { limit_bytes: 8 * 1024 * 1024, reserved_free_bytes: 0 },
            Arc::new(LruByDomain),
        )
        .await
        .expect("store open");
        let platform = Arc::new(MemRendererPlatform::default());
        let snapshot = Arc::new(std::sync::Mutex::new(RendererSnapshot::default()));
        let engine = Arc::new(Mutex::new(PresentationEngine::new(
            AndroidRendererPort::new(platform, store),
            clock.clone(),
            snapshot,
            Arc::new(tokio::sync::Notify::new()),
            Arc::new(std::sync::atomic::AtomicBool::new(false)),
            Timestamp::from_unix_millis(1_700_000_000_000).expect("time"),
        )));
        let broker = Arc::new(CaptureBroker::default());
        let host = AndroidLiveStreamHost::new(engine.clone(), broker, clock, Arc::default(), Arc::default());
        (host, engine)
    }

    #[tokio::test]
    async fn live_capture_refuses_without_a_shown_presentation() {
        let (host, _) = host().await;
        // Nothing is shown yet, so there is nothing to photograph.
        assert_eq!(host.capture_live_frame(320, 180, 100_000).await.expect_err("refused"), CaptureError::NothingShown);
        assert!(!host.presentation_protected().await);
    }

    #[tokio::test]
    async fn live_capture_refuses_while_the_renderer_is_not_ready() {
        let (host, engine) = host().await;
        {
            let mut locked = engine.lock().await;
            locked.renderer_connected(1, Timestamp::from_unix_millis(1_700_000_000_000).expect("time"));
            // Connected but never ready: the page cannot take pictures.
            locked
                .activate_request(
                    crate::renderer::ActivateRequest {
                        envelope: serde_json::json!({
                            "presentation": {"state": "playing", "items": [{"id": "item-1", "kind": "image", "src": ""}]},
                        }),
                        content: Vec::new(),
                        frames: Vec::new(),
                        source: player_core::ActivationSource::ServerManifest,
                        identity: None,
                        clock_offset_ms: 0,
                    },
                    Timestamp::from_unix_millis(1_700_000_000_000).expect("time"),
                )
                .await
                .expect("stored");
        }
        assert_eq!(
            host.capture_live_frame(320, 180, 100_000).await.expect_err("refused"),
            CaptureError::RendererNotReady
        );
        // A playing presentation is photographable, just not yet.
        assert!(!host.presentation_protected().await);
    }

    const SPS_PPS: [u8; 16] = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80];
    const IDR: [u8; 7] = [0, 0, 0, 1, 0x65, 0x88, 0x84];
    const DELTA: [u8; 6] = [0, 0, 1, 0x41, 0x88, 0xa0];

    fn probe_entry(profile: &str, codec: &str, hardware: bool, keyframe: &[u8]) -> serde_json::Value {
        serde_json::json!({
            "profile": profile,
            "codec": codec,
            "hardware": hardware,
            "keyframe": base64::engine::general_purpose::STANDARD.encode(keyframe),
        })
    }

    #[test]
    fn the_probe_plan_names_each_profile_once_with_its_contract_values() {
        let plan = LiveEncoders::probe_plan();
        let plan = plan.as_array().expect("array");
        assert_eq!(plan.len(), 3);
        assert_eq!(plan[0]["profile"], "h264-720p15");
        assert_eq!(
            (plan[0]["width"].as_u64(), plan[0]["height"].as_u64(), plan[0]["fps"].as_u64()),
            (Some(1280), Some(720), Some(15))
        );
        assert_eq!(plan[0]["hardwareOnly"], true);
        assert_eq!(plan[2]["profile"], "h264-540p10");
        assert_eq!(plan[2]["hardwareOnly"], false);
        assert!(plan.iter().all(|entry| entry["profile"] != "h264-720p30"), "720p30 is not offered");
    }

    #[test]
    fn only_a_real_constrained_baseline_keyframe_earns_a_profile() {
        let encoders = LiveEncoders::default();
        assert_eq!(encoders.capabilities(), WatchLiveCapabilities::legacy(), "MJPEG until the probe completes");
        let good = [&SPS_PPS[..], &IDR[..]].concat();
        let high = [&[0, 0, 0, 1, 0x67, 100, 0, 0x1f][..], &SPS_PPS[8..], &IDR[..]].concat();
        // MediaCodec reports SPS and PPS out of band.
        let mut out_of_band = probe_entry("h264-540p10", "c2.vendor.avc.encoder", true, &IDR);
        out_of_band["parameterSets"] = base64::engine::general_purpose::STANDARD.encode(SPS_PPS).into();
        let report = serde_json::json!([
            // A software encoder cannot serve 720p.
            probe_entry("h264-720p15", "c2.android.avc.encoder", false, &good),
            // A High profile keyframe fails; the next candidate wins.
            probe_entry("h264-540p15", "c2.vendor.avc.encoder", true, &high),
            probe_entry("h264-540p15", "c2.android.avc.encoder", false, &good),
            probe_entry("h264-540p10", "bad name; drop", false, &good),
            out_of_band,
            probe_entry("h264-720p30", "c2.vendor.avc.encoder", true, &good),
            probe_entry("mjpeg-540p10", "c2.vendor.avc.encoder", true, &good),
        ]);
        assert_eq!(encoders.record_probe(&report.to_string()), 2);
        let capabilities = encoders.capabilities();
        assert!(capabilities.contains(WatchLiveProfile::H264_540p15));
        assert!(!capabilities.contains(WatchLiveProfile::H264_720p15));
        assert!(!capabilities.contains(WatchLiveProfile::H264_720p30));
        assert!(capabilities.contains(WatchLiveProfile::H264_540p10));
        assert_eq!(encoders.codec_for(WatchLiveProfile::H264_540p10).as_deref(), Some("c2.vendor.avc.encoder"));
        assert!(capabilities.contains(WatchLiveProfile::Mjpeg360p8));
        assert_eq!(encoders.codec_for(WatchLiveProfile::H264_540p15).as_deref(), Some("c2.android.avc.encoder"));
        // A malformed report withdraws H.264.
        assert_eq!(encoders.record_probe("{"), 0);
        assert_eq!(encoders.capabilities(), WatchLiveCapabilities::legacy());
    }

    #[test]
    fn access_units_reach_core_only_for_the_running_encoder_and_the_contract() {
        let encoders = LiveEncoders::default();
        let (sink, mut events) = EncodedChunkSink::new(Arc::default());
        let config = EncoderConfig::for_profile(WatchLiveProfile::H264_540p15);
        let id = encoders.begin(config, sink);
        assert_eq!(encoders.access_unit(id + 1, IDR.to_vec(), Some(&SPS_PPS), 0, true, 960, 540), unit_code::STOP);
        // The out-of-band parameter sets make the keyframe restartable.
        assert_eq!(encoders.access_unit(id, IDR.to_vec(), Some(&SPS_PPS), 0, true, 960, 540), unit_code::ACCEPTED);
        assert_eq!(encoders.access_unit(id, DELTA.to_vec(), None, 66_666, false, 960, 540), unit_code::ACCEPTED);
        match events.try_recv().expect("keyframe") {
            player_core::watch_live::SinkEvent::Chunk { chunk, .. } => {
                assert!(chunk.keyframe && is_baseline_keyframe(&chunk.data));
                assert_eq!((chunk.width, chunk.height), (960, 540));
            }
            other => panic!("unexpected {other:?}"),
        }
        assert!(matches!(events.try_recv(), Ok(player_core::watch_live::SinkEvent::Chunk { .. })));
        // Larger than the profile: the encoder fails and Core degrades.
        assert_eq!(encoders.access_unit(id, DELTA.to_vec(), None, 0, false, 1280, 720), unit_code::STOP);
        assert!(matches!(events.try_recv(), Ok(player_core::watch_live::SinkEvent::Failed("encoder_access_unit"))));
        encoders.failed(id, "anything else");
        assert!(matches!(events.try_recv(), Ok(player_core::watch_live::SinkEvent::Failed("encoder_failed"))));
        encoders.end(id);
        assert_eq!(encoders.access_unit(id, DELTA.to_vec(), None, 0, false, 960, 540), unit_code::STOP);
    }

    #[test]
    fn a_keyframe_without_parameter_sets_fails_the_encoder() {
        let encoders = LiveEncoders::default();
        let (sink, mut events) = EncodedChunkSink::new(Arc::default());
        let id = encoders.begin(EncoderConfig::for_profile(WatchLiveProfile::H264_540p10), sink);
        assert_eq!(encoders.access_unit(id, IDR.to_vec(), None, 0, true, 960, 540), unit_code::STOP);
        assert!(matches!(events.try_recv(), Ok(player_core::watch_live::SinkEvent::Failed("encoder_access_unit"))));
    }

    #[tokio::test]
    async fn an_encoder_needs_a_probed_profile_and_a_shown_presentation() {
        let (host, _) = host().await;
        let (sink, _events) = EncodedChunkSink::new(Arc::default());
        let config = EncoderConfig::for_profile(WatchLiveProfile::H264_540p15);
        assert_eq!(
            host.start_live_encoder(config, sink).await.err().expect("refused"),
            CaptureError::RendererUnavailable
        );
        let good = [&SPS_PPS[..], &IDR[..]].concat();
        host.encoders.record_probe(
            &serde_json::json!([probe_entry("h264-540p15", "c2.android.avc.encoder", false, &good)]).to_string(),
        );
        let (sink, _events) = EncodedChunkSink::new(Arc::default());
        assert_eq!(host.start_live_encoder(config, sink).await.err().expect("refused"), CaptureError::NothingShown);
        assert!(lock(&host.encoders.active).is_none(), "a refused start leaves no encoder");
    }

    #[test]
    fn encoder_controls_cross_as_live_encoder_envelopes() {
        let platform = Arc::new(MemRendererPlatform::default());
        let port = AndroidRendererPort::new(platform.clone(), {
            let runtime = tokio::runtime::Runtime::new().expect("runtime");
            let dir = Box::leak(Box::new(tempfile::tempdir().expect("tempdir")));
            let db = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).expect("state");
            runtime
                .block_on(player_cas::ContentStore::open(
                    dir.path().join("cas"),
                    dir.path().join("partial"),
                    db,
                    Arc::new(crate::host::SystemClock),
                    Arc::new(crate::host::StatvfsProbe),
                    Arc::new(player_cas::UnixSecureOpener),
                    StorePolicy { limit_bytes: 1024 * 1024, reserved_free_bytes: 0 },
                    Arc::new(LruByDomain),
                ))
                .expect("store")
        });
        let encoders = Arc::new(LiveEncoders::default());
        let (sink, _events) = EncodedChunkSink::new(Arc::default());
        let id = encoders.begin(EncoderConfig::for_profile(WatchLiveProfile::H264_540p15), sink);
        let encoder = AndroidLiveEncoder { id, encoders: Arc::clone(&encoders), port };
        encoder.request_keyframe();
        drop(encoder);
        let requests: Vec<serde_json::Value> =
            platform.requests().iter().map(|request| serde_json::from_str(request).expect("json")).collect();
        assert_eq!(requests[0], serde_json::json!({"op": "live_encoder", "action": "keyframe", "encoderId": id}));
        assert_eq!(requests[1], serde_json::json!({"op": "live_encoder", "action": "stop", "encoderId": id}));
        assert!(lock(&encoders.active).is_none(), "dropping the handle ends the encoder");
    }
}
