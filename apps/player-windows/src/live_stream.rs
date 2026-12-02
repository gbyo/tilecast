//! Windows services consumed by the shared Watch Live coordinator: live
//! frames are final-output captures through the shared broker, so Watch
//! Live sees exactly what the compositor shows. A failed capture drops
//! its frame and never suspends anything; only preview engages the
//! suspension policy.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use player_types::Timestamp;

use crate::daemon::DaemonContext;

#[async_trait::async_trait]
impl player_core::LiveStreamHost for DaemonContext {
    async fn capture_live_frame(
        &self,
        max_width: u32,
        max_height: u32,
        max_bytes: u32,
    ) -> Result<player_core::CapturedFrame, player_core::CaptureError> {
        self.capture.capture_frame(self, max_width, max_height, max_bytes).await
    }
    async fn presentation_protected(&self) -> bool {
        crate::capture::presentation_protected(self)
    }
    fn watch_live_capabilities(&self) -> player_core::WatchLiveCapabilities {
        if self.headless.load(Ordering::Acquire) {
            return player_core::WatchLiveCapabilities::legacy();
        }
        crate::live_encoder::capabilities()
    }
    async fn start_live_encoder(
        &self,
        config: player_core::EncoderConfig,
        sink: player_core::EncodedChunkSink,
    ) -> Result<Box<dyn player_core::LiveEncoder>, player_core::CaptureError> {
        crate::capture::capture_check(&self.presentation)?;
        let window = self.main_window.load(Ordering::Acquire);
        let presentation = Arc::clone(&self.presentation);
        let main_window = Arc::clone(&self.main_window);
        let protected = Box::new(move || {
            main_window.load(Ordering::Acquire) != window || crate::capture::capture_check(&presentation).is_err()
        });
        Ok(Box::new(crate::live_encoder::start(window, config, sink, protected)?))
    }
    fn now(&self) -> Timestamp {
        DaemonContext::now(self)
    }
    fn live_outbox(&self) -> &player_core::LiveOutbox {
        &self.live_outbox
    }
}

pub async fn run(context: Arc<DaemonContext>) {
    // Probe Media Foundation off the Tokio and UI threads. Until it
    // completes (or when headless), only MJPEG is advertised.
    if !context.headless.load(Ordering::Acquire) {
        // Detach the blocking probe; reconciliation keeps working while
        // Media Foundation is being initialized.
        drop(tokio::task::spawn_blocking(crate::live_encoder::probe));
    }
    player_core::drive_live_stream(
        Arc::clone(&context),
        context.command_server.subscribe(),
        &context.live_stream_wake,
        &context.shutdown,
    )
    .await;
}
