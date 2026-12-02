//! Host services consumed by the shared Watch Live coordinator: live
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
        self.host.capture.watch_live_capabilities()
    }
    async fn start_live_encoder(
        &self,
        config: player_core::EncoderConfig,
        sink: player_core::EncodedChunkSink,
    ) -> Result<Box<dyn player_core::LiveEncoder>, player_core::CaptureError> {
        crate::capture::capture_check(&self.presentation)?;
        let window = self.main_window.load(Ordering::Acquire);
        if window == 0 {
            return Err(player_core::CaptureError::RendererNotReady);
        }
        let presentation = Arc::clone(&self.presentation);
        let main_window = Arc::clone(&self.main_window);
        let protected = Box::new(move || {
            main_window.load(Ordering::Acquire) != window || crate::capture::capture_check(&presentation).is_err()
        });
        self.host.capture.start_live_encoder(window, config, sink, protected)
    }
    fn now(&self) -> Timestamp {
        DaemonContext::now(self)
    }
    fn live_outbox(&self) -> &player_core::LiveOutbox {
        &self.live_outbox
    }
}

pub async fn run(context: Arc<DaemonContext>) {
    if !context.headless.load(Ordering::Acquire) {
        let context = Arc::clone(&context);
        // The capability query never waits for platform initialization.
        // Reconcile again as soon as the probe finishes.
        drop(tokio::task::spawn_blocking(move || {
            context.host.capture.probe_live_encoder();
            context.live_stream_wake.notify_one();
        }));
    }
    player_core::drive_live_stream(
        Arc::clone(&context),
        context.command_server.subscribe(),
        &context.live_stream_wake,
        &context.shutdown,
    )
    .await;
}
