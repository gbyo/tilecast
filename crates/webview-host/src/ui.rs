//! The UI thread boundary. All WebView objects live on the platform's UI
//! thread with its native event loop ([`crate::host::RendererHost`]); Tokio
//! tasks talk to it through bounded channels, never through synchronous
//! waits.
//!
//! Tokio→UI: a bounded command channel, woken by the platform's loop wake.
//! UI→Tokio: a bounded event channel, fed by WebView callbacks. The renderer session
//! is the host's opaque connection id for Core's renderer tracking.

use serde_json::Value;
use std::sync::Arc;
use tokio::sync::mpsc;

/// Commands the presentation engine posts to the UI thread.
#[derive(Debug)]
pub enum UiCommand {
    /// Posts a `HostMessageV1` JSON message to the Runtime.
    Post { message: Value },
    /// Captures the current page as PNG bytes. The conformance runner
    /// takes deterministic screenshots through this; Watch Live previews
    /// use the same path.
    CapturePreview { reply: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>> },
    /// Restarts the WebView (recovery ladder): the session
    /// ends and a fresh one begins.
    Restart { reason: String, deadline_ms: u32 },
    /// Reloads the Runtime document in place.
    Reload,
    /// Ends the message loop and joins the thread.
    Shutdown,
    /// Creates a host-layer remote web surface: the spec is already
    /// validated and tracked; the UI thread builds the child view.
    RemoteCreate { spec: crate::remote_web::SurfaceSpec },
    /// Moves or resizes a remote surface's child view.
    RemoteViewport { surface_id: String, viewport: crate::remote_web::ViewportPx },
    /// Shows or hides a remote surface's child view.
    RemoteVisible { surface_id: String, visible: bool },
    /// Mutes or unmutes a remote surface's child view.
    RemoteMuted { surface_id: String, muted: bool },
    /// Reloads a remote surface's child view.
    RemoteReload { surface_id: String },
    /// Destroys a remote surface's child view and releases its data.
    RemoteDestroy { surface_id: String },
    /// The Runtime proved content after the remote process ended.
    RemoteRecovered,
    /// Clears remote browsing data across remote profiles and answers
    /// whether the clear completed. `None` never answers (unobserved
    /// clears from the renderer command path).
    RemoteClearData { reply: Option<tokio::sync::oneshot::Sender<bool>> },
}

/// Events the UI thread reports to the presentation engine.
#[derive(Debug)]
pub enum UiEvent {
    /// A validated Runtime→host bridge message.
    Runtime(crate::bridge::RuntimeMessage),
    /// A trusted document starts after startup, restart or reload. The UI
    /// has already bound its session and retired the old document's grants.
    Session { session: uuid::Uuid },
    /// A WebView process failed. The Runtime document may still be active.
    ProcessFailed { kind: String },
    /// The process hosting the Runtime document exited.
    RuntimeProcessTerminated,
    /// The controller or environment failed; the session is dead.
    Fatal { reason: String },
    /// A conformance-harness message from the trusted Runtime origin.
    /// Only emitted in conformance mode; the product bridge never
    /// produces it.
    ConformanceMessage { body: String },
    /// A remote web event from a host-layer child view.
    Remote { event: crate::bridge::RemoteWebEvent },
}

/// The largest conformance-harness message the UI thread accepts.
/// Finish results carry whole checkpoint states; snapshots stay small.
pub const MAX_CONFORMANCE_MESSAGE_BYTES: usize = 4 * 1024 * 1024;

/// Conformance mode: the UI thread shows a fixed-size window, injects the
/// harness bootstrap instead of the product bridge, and reports page
/// messages as [`UiEvent::ConformanceMessage`]. Test-only; the resource
/// path (trusted origin, scheme handlers, verified CAS serving) is the
/// exact production one.
#[derive(Debug, Clone)]
pub struct ConformanceUi {
    /// Injected before Runtime scripts execute: defines
    /// `__tilecastConformanceRunner`, then the shared fixture host.
    pub bootstrap: String,
    /// The fixture viewport: the window's exact client size.
    pub width: i32,
    pub height: i32,
    /// Positive-control frames for the extension security corpus: frame
    /// capability → the weakened response policy served for it instead of
    /// the production policy. Every other frame keeps the production
    /// policy. A product window never has a `ConformanceUi`.
    pub control_frame_policies: std::collections::HashMap<String, String>,
    /// Only the security corpus supplies a loopback observation port.
    pub canary_port: Option<u16>,
}

impl ConformanceUi {
    pub fn is_control_canary(port: u16, uri: &str) -> bool {
        port != 0
            && ["widget-control", "plugin-control"]
                .iter()
                .any(|phase| uri.starts_with(&format!("http://127.0.0.1:{port}/phase/{phase}/tc-canary/")))
    }
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum UiError {
    #[error("the renderer host is not available on this platform")]
    Unsupported,
    #[error("the UI thread is gone")]
    Gone,
    #[error("the UI command queue is full")]
    Full,
    #[error("UI startup failed: {0}")]
    Startup(String),
}

/// What the UI thread needs: the verified runtime artifact, the media
/// registry shared with the port, the content store, and the renderer
/// session to bind grants to.
pub struct UiServices {
    pub runtime: crate::runtime_files::RuntimeFiles,
    pub media: Arc<std::sync::Mutex<crate::media::MediaRegistry>>,
    pub cas: player_cas::ContentStore,
    pub session: uuid::Uuid,
    pub user_data_dir: std::path::PathBuf,
    pub capabilities: Value,
    pub info: Value,
    /// `Some` runs the conformance harness instead of the product bridge.
    pub conformance: Option<ConformanceUi>,
    /// The UI thread publishes the main window address here when the
    /// window opens and clears it when the loop ends, for final-output
    /// capture. 0 means no window.
    pub main_window: Arc<std::sync::atomic::AtomicUsize>,
}

impl std::fmt::Debug for UiServices {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UiServices")
            .field("runtime", &self.runtime.directory)
            .field("session", &self.session)
            .finish_non_exhaustive()
    }
}

/// The Tokio-side handle to the UI thread.
#[derive(Clone)]
pub struct UiHandle {
    commands: mpsc::Sender<UiCommand>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl std::fmt::Debug for UiHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UiHandle").finish_non_exhaustive()
    }
}

impl UiHandle {
    /// Wraps the UI thread's command queue; `wake` nudges its event loop.
    pub fn new(commands: mpsc::Sender<UiCommand>, wake: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self { commands, wake }
    }

    /// Posts a host message to the Runtime. Fails when the UI thread is
    /// gone or its queue is full; the caller maps that to the port error.
    pub fn post(&self, message: Value) -> Result<(), UiError> {
        self.send(UiCommand::Post { message })
    }

    /// Posts several host messages as one unit: either every message is
    /// queued, in order, or none is. A caller that needs the Runtime to see
    /// related messages together (a presentation and its plugin state) must
    /// not let a nearly full queue accept only the first.
    pub fn post_all(&self, messages: Vec<Value>) -> Result<(), UiError> {
        if messages.is_empty() {
            return Ok(());
        }
        match self.commands.try_reserve_many(messages.len()) {
            Ok(permits) => {
                for (permit, message) in permits.zip(messages) {
                    permit.send(UiCommand::Post { message });
                }
                (self.wake)();
                Ok(())
            }
            Err(mpsc::error::TrySendError::Full(())) => Err(UiError::Full),
            Err(mpsc::error::TrySendError::Closed(())) => Err(UiError::Gone),
        }
    }

    pub fn restart(&self, reason: &str, deadline_ms: u32) -> Result<(), UiError> {
        self.send(UiCommand::Restart { reason: reason.to_owned(), deadline_ms })
    }

    pub fn reload(&self) -> Result<(), UiError> {
        self.send(UiCommand::Reload)
    }

    /// Sends a remote web command to the UI thread. Fails when the UI
    /// thread is gone or its queue is full.
    pub fn remote(&self, command: UiCommand) -> Result<(), UiError> {
        self.send(command)
    }

    /// Captures the current page as PNG bytes on the UI thread.
    pub fn capture_preview(&self) -> Result<tokio::sync::oneshot::Receiver<Result<Vec<u8>, String>>, UiError> {
        let (reply, pending) = tokio::sync::oneshot::channel();
        self.send(UiCommand::CapturePreview { reply })?;
        Ok(pending)
    }

    fn send(&self, command: UiCommand) -> Result<(), UiError> {
        match self.commands.try_send(command) {
            Ok(()) => {
                (self.wake)();
                Ok(())
            }
            Err(mpsc::error::TrySendError::Full(_)) => Err(UiError::Full),
            Err(mpsc::error::TrySendError::Closed(_)) => Err(UiError::Gone),
        }
    }

    pub fn shutdown(&self) {
        let _ = self.commands.try_send(UiCommand::Shutdown);
        (self.wake)();
    }

    pub fn now_ms(&self) -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0)
    }
}

/// The shared `TilecastRuntimeHostV1` contract script. It owns the single
/// `globalThis.tilecastRuntimeHost` object; a transport fills its native
/// channel ([`bootstrap_script`]).
pub const BOOTSTRAP_JS: &str = include_str!("runtime_host.js");

/// The native channel the bootstrap speaks. The contract and its semantics
/// are identical; only the message transport differs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeTransport {
    /// WebView2 JSON web messaging (`window.chrome.webview`).
    WebView2,
    /// WebKit script message handlers with reply
    /// (`window.webkit.messageHandlers`): see [`WEBKIT_RUNTIME_CHANNEL`].
    WebKit,
}

/// The WebKit Runtime→host channel: one JSON message per call, validated
/// by [`crate::bridge::parse_runtime_message`].
pub const WEBKIT_RUNTIME_CHANNEL: &str = "tilecastRuntime";
/// The WebKit host→Runtime pull channel: the body is the document id, the
/// reply a JSON array of host messages in order.
pub const WEBKIT_HOST_MESSAGES_CHANNEL: &str = "tilecastHostMessages";

impl BridgeTransport {
    fn source(self) -> &'static str {
        match self {
            Self::WebView2 => include_str!("runtime_host_webview2.js"),
            Self::WebKit => include_str!("runtime_host_webkit.js"),
        }
    }
}

/// The document-start bootstrap for `transport`, with the host `info` and
/// `capabilities` the Runtime reads before its first frame.
pub fn bootstrap_script(transport: BridgeTransport, info: &Value, capabilities: &Value) -> String {
    let json = |value: &Value| serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    // The transport source is Tilecast's own file; it is substituted first
    // so no JSON value can introduce a placeholder.
    BOOTSTRAP_JS
        .replace("__TILECAST_HOST_TRANSPORT__", transport.source().trim().trim_end_matches(';'))
        .replace("__TILECAST_HOST_INFO__", &json(info))
        .replace("__TILECAST_HOST_CAPABILITIES__", &json(capabilities))
}

/// The [`UiEvent::Fatal`] reason the UI thread reports when its message
/// loop ends because the window closed (as opposed to a failed renderer,
/// which is worth restarting).
pub const WINDOW_CLOSED: &str = "the window closed";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_weakened_controls_bypass_the_production_request_filter() {
        for phase in ["widget-control", "plugin-control"] {
            let url = format!("http://127.0.0.1:4123/phase/{phase}/tc-canary/img");
            assert!(ConformanceUi::is_control_canary(4123, &url));
            assert!(!ConformanceUi::is_control_canary(4124, &url));
        }
        for rejected in [
            "http://127.0.0.1:4123/phase/widget/tc-canary/self-navigation",
            "http://127.0.0.1:4123/phase/plugin/tc-canary/meta-refresh",
            "http://127.0.0.1:41230/phase/widget-control/tc-canary/font",
            "http://127.0.0.1:4123@example.org/phase/widget/",
            "http://127.0.0.1:4123/api/v1/player/",
            "https://example.org/phase/widget/",
        ] {
            assert!(!ConformanceUi::is_control_canary(4123, rejected));
        }
    }

    #[test]
    fn bootstrap_exposes_exactly_the_contract_global() {
        assert!(BOOTSTRAP_JS.contains("tilecastRuntimeHost"));
        assert!(!BOOTSTRAP_JS.contains("AddHostObjectToScript"));
    }

    #[test]
    fn each_transport_fills_the_one_contract() {
        let info = serde_json::json!({"host": "tilecast-test"});
        let capabilities = serde_json::json!({"remoteWeb": null});
        for (transport, channel, other) in [
            (BridgeTransport::WebView2, "window.chrome.webview", "messageHandlers"),
            (BridgeTransport::WebKit, "window.webkit.messageHandlers", "chrome.webview"),
        ] {
            let script = bootstrap_script(transport, &info, &capabilities);
            assert!(!script.contains("__TILECAST_"), "{transport:?}: every placeholder is filled");
            assert!(script.contains(channel), "{transport:?}");
            assert!(!script.contains(other), "{transport:?} carries only its own channel");
            assert!(script.contains(r#"info: {"host":"tilecast-test"}"#), "{transport:?}");
            assert!(script.contains(r#"capabilities = {"remoteWeb":null};"#), "{transport:?}");
            // The contract itself is the shared one, not a copy.
            assert!(script.contains("lastPlugins") && script.contains("reportPlaybackError"));
            assert!(script.contains(r#"window.location.href !== "tilecast://runtime/index.html""#));
        }
        let webkit = bootstrap_script(BridgeTransport::WebKit, &info, &capabilities);
        assert!(webkit.contains(WEBKIT_RUNTIME_CHANNEL) && webkit.contains(WEBKIT_HOST_MESSAGES_CHANNEL));
    }

    #[test]
    fn a_full_queue_fails_instead_of_blocking() {
        let (tx, _rx) = mpsc::channel(1);
        let handle = UiHandle::new(tx, Arc::new(|| {}));
        handle.post(Value::Null).expect("first");
        assert_eq!(handle.post(Value::Null), Err(UiError::Full));
    }

    #[test]
    fn post_all_queues_every_message_in_order_or_none() {
        let (tx, mut rx) = mpsc::channel(3);
        let handle = UiHandle::new(tx, Arc::new(|| {}));
        handle.post(Value::Null).expect("one slot used");
        handle.post_all(vec![Value::from(1), Value::from(2)]).expect("two slots free");
        assert_eq!(handle.post_all(vec![Value::from(3), Value::from(4)]), Err(UiError::Full));
        let mut posted = Vec::new();
        while let Ok(UiCommand::Post { message }) = rx.try_recv() {
            posted.push(message);
        }
        assert_eq!(posted, vec![Value::Null, Value::from(1), Value::from(2)]);

        let (tx, mut rx) = mpsc::channel(2);
        let handle = UiHandle::new(tx, Arc::new(|| {}));
        handle.post(Value::Null).expect("one slot used");
        assert_eq!(handle.post_all(vec![Value::from(1), Value::from(2)]), Err(UiError::Full));
        assert!(matches!(rx.try_recv(), Ok(UiCommand::Post { message: Value::Null })));
        assert!(rx.try_recv().is_err(), "a rejected batch leaves no partial post");
    }
}
