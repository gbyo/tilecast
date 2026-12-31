//! What a platform supplies to the shared WebView host.
//!
//! Each seam is narrow and owned here, at its consumer. A platform crate
//! (`apps/player-windows`, `apps/player-macos`) implements them over its OS
//! APIs and passes them to [`crate::daemon::build`]. Nothing in this crate
//! calls an OS API or branches on a platform name: the platform's answers
//! arrive through these values.

use player_client::pairing::DeviceMetadata;
use player_client::player_api::ServerCommand;
use player_state::repo::commands::CommandResult;
use player_types::PlayerId;
use std::sync::Arc;
use std::time::Duration;

use crate::capture::CapturedBgra;
use crate::daemon::DaemonContext;
use crate::paths::HostPaths;
use crate::ui::{UiError, UiEvent, UiHandle, UiServices};

/// Stable build identity: what this build is, never a measurement.
#[derive(Debug, Clone, Copy)]
pub struct HostIdentity {
    /// The Player release family the server reaches with updates
    /// (`docs/player-updates.md`): `windows`, `macos`.
    pub family: &'static str,
    /// The product name in the user agent and host diagnostics.
    pub product: &'static str,
    /// The renderer engine name in host diagnostics.
    pub engine: &'static str,
    /// This build's Tilecast release version.
    pub release_version: &'static str,
    /// The operator configuration file name, beside the state it configures.
    pub config_file_name: &'static str,
    /// The text for a command type this platform does not support.
    pub unsupported_command: &'static str,
    /// Why a known command type is not available on this platform, if it is
    /// one the platform answers with a specific reason.
    pub unsupported_reason: fn(&str) -> Option<&'static str>,
}

impl HostIdentity {
    /// The HTTP user agent for Tilecast Server requests.
    pub fn user_agent(&self) -> String {
        format!("{}/{}", self.product, self.release_version)
    }

    /// The failure text for an unsupported command type.
    pub fn unsupported_text(&self, command_type: &str) -> &'static str {
        (self.unsupported_reason)(command_type).unwrap_or(self.unsupported_command)
    }
}

/// Dynamic device facts. Every fact degrades to a documented fallback:
/// pairing must work on a machine with incomplete platform answers.
pub trait DeviceFacts: Send + Sync + std::fmt::Debug {
    /// Pairing metadata for `player`, with an explicit display size when the
    /// caller knows better than the platform.
    fn metadata(&self, identity: &HostIdentity, player: PlayerId, display: Option<(u32, u32)>) -> DeviceMetadata;
    /// The display size the production window covers, or the fallback.
    fn display_size(&self) -> (u32, u32);
    /// Seconds since the device booted, when the platform can measure it.
    fn device_uptime_seconds(&self) -> Option<i64>;
}

/// The display size reported when the platform reports none (a session
/// without a display). Pairing metadata requires a size.
pub const HEADLESS_DISPLAY: (u32, u32) = (1920, 1080);

/// The system IANA time zone, as the reference players report it.
pub fn timezone() -> String {
    jiff::tz::TimeZone::system()
        .iana_name()
        .map(|name| name.chars().filter(|c| !c.is_control()).take(80).collect())
        .unwrap_or_else(|| "UTC".into())
}

/// The optional renderer features a platform's WebView host actually
/// implements. The shared host capabilities, the packaged renderer
/// profile, and the heartbeat follow these answers, so a platform never
/// claims a feature because its engine could render it in theory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RendererFeatures {
    /// Remote websites and YouTube in isolated host-layer views
    /// (`remoteWeb: "host-view"`, `web.remote`).
    pub remote_web: bool,
    /// Verified external Widget frames served from `tcwidget://`, behind a
    /// subframe navigation guard (`externalFrames`,
    /// `widget.external-runtime`).
    pub external_frames: bool,
}

impl RendererFeatures {
    /// Only the trusted Runtime document and its granted media.
    pub const BASE: Self = Self { remote_web: false, external_frames: false };
}

/// The renderer host: the platform's WebView on its UI thread.
#[async_trait::async_trait]
pub trait RendererHost: Send + Sync + std::fmt::Debug {
    /// Starts the UI thread and its WebView. A platform without a renderer
    /// answers [`UiError::Unsupported`]; the engine then runs renderer-less.
    async fn spawn(&self, services: UiServices) -> Result<(UiHandle, tokio::sync::mpsc::Receiver<UiEvent>), UiError>;
    /// The engine version for host diagnostics, or `unavailable`.
    fn engine_version(&self) -> String;
    /// Whether this build ships a renderer that presents the Runtime. A
    /// build without one reports no presentation support to the server,
    /// because it cannot show the content that support would select.
    fn presents(&self) -> bool;
    /// The optional features this renderer implements.
    fn features(&self) -> RendererFeatures;
}

/// Final-output capture of the Player's own window.
pub trait WindowCapture: Send + Sync + std::fmt::Debug {
    /// Captures one frame of `window` (the address the UI thread published)
    /// as BGRA pixels, waiting at most `wait` for the compositor. Blocking:
    /// the caller runs it off the async runtime. The error is a bounded
    /// reason code: `no_frame`, `readback`, or another unavailable cause.
    fn capture_bgra(&self, window: usize, wait: Duration) -> Result<CapturedBgra, &'static str>;

    /// Optional platform encoder probe. The caller runs this off the async
    /// runtime. It must not capture the Player's window.
    fn probe_live_encoder(&self) {}

    /// Read the completed encoder probe without blocking. Unsupported
    /// platforms and an incomplete probe keep the legacy MJPEG profile.
    fn watch_live_capabilities(&self) -> player_core::WatchLiveCapabilities {
        player_core::WatchLiveCapabilities::legacy()
    }

    /// Start a persistent final-output encoder for the negotiated lease.
    /// Stop when the handle drops or the protection check becomes true.
    fn start_live_encoder(
        &self,
        _window: usize,
        _config: player_core::EncoderConfig,
        _sink: player_core::EncodedChunkSink,
        _protected: Box<dyn Fn() -> bool + Send>,
    ) -> Result<Box<dyn player_core::LiveEncoder>, player_core::CaptureError> {
        Err(player_core::CaptureError::RendererUnavailable)
    }
}

/// Platform update delivery. Core dispatches `install_player_update`; the
/// platform owns the state machine that verifies and installs it.
#[async_trait::async_trait]
pub trait UpdateHost: Send + Sync + std::fmt::Debug {
    /// This build's update version code (`docs/release-process.md`).
    fn own_version_code(&self) -> u64;
    /// Validates and records an `install_player_update` command. The
    /// coordinator ([`UpdateHost::run`]) does the work.
    fn accept(&self, paths: &HostPaths, command: &ServerCommand) -> CommandResult;
    /// Runs the update coordinator until shutdown.
    async fn run(&self, context: Arc<DaemonContext>);
}

/// Everything a platform supplies, constructed once by its composition root.
#[derive(Clone)]
pub struct HostServices {
    pub identity: HostIdentity,
    pub device: Arc<dyn DeviceFacts>,
    pub renderer: Arc<dyn RendererHost>,
    pub capture: Arc<dyn WindowCapture>,
    pub updates: Arc<dyn UpdateHost>,
    /// At-rest protection for the private credential and pairing stores.
    pub sealer: Arc<dyn crate::seal::Sealer>,
    /// Free space on the state volume.
    pub space: Arc<dyn player_cas::space::SpaceProbe>,
    /// Secure no-follow opening of verified content.
    pub opener: Arc<dyn player_cas::SecureOpener>,
}

impl std::fmt::Debug for HostServices {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostServices").field("identity", &self.identity).finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use player_core::{CaptureError, EncodedChunkSink, EncoderConfig, WatchLiveCapabilities, WatchLiveProfile};

    #[derive(Debug)]
    struct StillCapture;

    impl WindowCapture for StillCapture {
        fn capture_bgra(&self, _: usize, _: Duration) -> Result<CapturedBgra, &'static str> {
            Err("unsupported")
        }
    }

    #[test]
    fn a_still_only_host_keeps_legacy_watch_live() {
        let host = StillCapture;
        host.probe_live_encoder();
        assert_eq!(host.watch_live_capabilities(), WatchLiveCapabilities::legacy());
        let (sink, _events) = EncodedChunkSink::new(Arc::new(std::sync::atomic::AtomicU64::new(1)));
        let result = host.start_live_encoder(
            1,
            EncoderConfig::for_profile(WatchLiveProfile::H264_540p15),
            sink,
            Box::new(|| false),
        );
        assert!(matches!(result, Err(CaptureError::RendererUnavailable)));
    }
}
