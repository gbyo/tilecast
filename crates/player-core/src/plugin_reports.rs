//! `player.report@1`: bounded reports from a plugin's Player part to its
//! Server part (`docs/plugin-player-reports.md`).
//!
//! A report is one small JSON object of one plugin. The Shared Runtime part
//! of the plugin sends it through its host, and a native contribution sends
//! it through [`NativeReports`]. Both reach one [`PluginReports`] queue, and
//! one Core task sends each report on the device credential.
//!
//! Properties:
//!
//! - a report is a JSON object of at most [`MAX_REPORT_BYTES`] once encoded;
//! - the queue holds at most [`MAX_UNSENT_REPORTS`] reports. A full queue
//!   refuses a new report; it never drops an older one;
//! - delivery is at most once. A report the Server refuses, or that cannot
//!   reach it after a few attempts, is dropped and counted. Reports never
//!   touch storage, so a report is never the only copy of state.
use crate::plugin_events::valid_plugin;
use player_client::{AuthenticatedServer, client::ServerError};
use serde_json::Value;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;

/// The `type` of the message that carries one report from the Shared
/// Runtime to its host: `{"type": "plugin-report", "plugin", "report"}`.
pub const PLUGIN_REPORT_MESSAGE_TYPE: &str = "plugin-report";
pub const PLAYER_REPORT_SERVICE: &str = "player.report";
pub const PLAYER_REPORT_VERSION: u32 = 1;
pub const MAX_REPORT_BYTES: usize = 2 * 1024;
pub const MAX_UNSENT_REPORTS: usize = 32;
/// Attempts for one report while the Server cannot be reached.
const SEND_ATTEMPTS: u32 = 3;
const FIRST_RETRY: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PluginReportError {
    #[error("the report message is malformed")]
    Malformed,
    #[error("the report is not a JSON object within its size limit")]
    Payload,
    #[error("the contribution is no longer active")]
    Inactive,
    #[error("too many unsent reports")]
    Full,
}

/// One validated report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginReport {
    plugin: String,
    body: Vec<u8>,
}

impl PluginReport {
    pub fn new(plugin: &str, report: &Value) -> Result<Self, PluginReportError> {
        if !valid_plugin(plugin) {
            return Err(PluginReportError::Malformed);
        }
        if !report.is_object() {
            return Err(PluginReportError::Payload);
        }
        let body = serde_json::to_vec(report).map_err(|_| PluginReportError::Payload)?;
        if body.len() > MAX_REPORT_BYTES {
            return Err(PluginReportError::Payload);
        }
        Ok(Self { plugin: plugin.to_owned(), body })
    }

    pub fn plugin(&self) -> &str {
        &self.plugin
    }

    pub fn body(&self) -> &[u8] {
        &self.body
    }
}

/// The sending side of the report queue. It is cheap to clone. A platform
/// creates one, gives it to `NativeServices::with_reports`, routes the
/// Runtime's `plugin-report` messages to [`PluginReports::send_message`], and
/// runs [`run_plugin_reports`].
#[derive(Debug, Clone)]
pub struct PluginReports {
    tx: mpsc::Sender<PluginReport>,
    dropped: Arc<AtomicU64>,
}

impl PluginReports {
    pub fn channel() -> (Self, mpsc::Receiver<PluginReport>) {
        let (tx, rx) = mpsc::channel(MAX_UNSENT_REPORTS);
        (Self { tx, dropped: Arc::new(AtomicU64::new(0)) }, rx)
    }

    /// Queue one report of `plugin`. The caller has established which plugin
    /// it speaks for.
    pub fn send(&self, plugin: &str, report: &Value) -> Result<(), PluginReportError> {
        let report = PluginReport::new(plugin, report)?;
        self.tx.try_send(report).map_err(|_| PluginReportError::Full)
    }

    /// Queue the report of one Runtime `plugin-report` message.
    pub fn send_message(&self, message: &Value) -> Result<(), PluginReportError> {
        if message.get("type").and_then(Value::as_str) != Some(PLUGIN_REPORT_MESSAGE_TYPE) {
            return Err(PluginReportError::Malformed);
        }
        let plugin = message.get("plugin").and_then(Value::as_str).ok_or(PluginReportError::Malformed)?;
        self.send(plugin, message.get("report").ok_or(PluginReportError::Malformed)?)
    }

    /// Reports dropped after they were queued: refused by the Server or
    /// not sent after every attempt.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }
}

/// The report handle of one native contribution. It speaks only for the
/// contribution's own plugin, and only while the contribution is active.
#[derive(Debug, Clone)]
pub struct NativeReports {
    pub(crate) plugin: &'static str,
    pub(crate) live: Arc<AtomicBool>,
    pub(crate) reports: PluginReports,
}

impl NativeReports {
    pub fn send(&self, report: &Value) -> Result<(), PluginReportError> {
        if !self.live.load(Ordering::Acquire) {
            return Err(PluginReportError::Inactive);
        }
        self.reports.send(self.plugin, report)
    }
}

async fn connected(
    server: &mut watch::Receiver<Option<AuthenticatedServer>>,
    cancel: &CancellationToken,
) -> Option<AuthenticatedServer> {
    loop {
        if let Some(current) = server.borrow_and_update().clone() {
            return Some(current);
        }
        tokio::select! {
            () = cancel.cancelled() => return None,
            changed = server.changed() => if changed.is_err() { return None },
        }
    }
}

/// Sends queued reports, in order, until `cancel`. A report waits for an
/// authenticated Server; a transport failure retries it with a short
/// backoff, and any answer from the Server ends it.
pub async fn run_plugin_reports(
    reports: PluginReports,
    mut rx: mpsc::Receiver<PluginReport>,
    mut server: watch::Receiver<Option<AuthenticatedServer>>,
    cancel: CancellationToken,
) {
    loop {
        let report = tokio::select! {
            () = cancel.cancelled() => return,
            report = rx.recv() => match report { Some(report) => report, None => return },
        };
        let mut delay = FIRST_RETRY;
        let mut sent = false;
        for attempt in 1..=SEND_ATTEMPTS {
            let Some(current) = connected(&mut server, &cancel).await else { return };
            match current.post_plugin_report(&report.plugin, report.body.clone()).await {
                Ok(()) => {
                    sent = true;
                    break;
                }
                Err(ServerError::Network) if attempt < SEND_ATTEMPTS => {
                    tokio::select! {
                        () = cancel.cancelled() => return,
                        () = tokio::time::sleep(delay) => {}
                    }
                    delay *= 2;
                }
                Err(error) => {
                    tracing::debug!(component = "plugins", event = "report_dropped", reason = error.reason_code());
                    break;
                }
            }
        }
        if !sent {
            reports.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_report_is_one_bounded_object_of_a_valid_plugin() {
        assert!(PluginReport::new("scoreboard", &json!({"home": 3})).is_ok());
        assert_eq!(PluginReport::new("Scoreboard", &json!({})), Err(PluginReportError::Malformed));
        assert_eq!(PluginReport::new("scoreboard", &json!([1])), Err(PluginReportError::Payload));
        let large = json!({"text": "x".repeat(MAX_REPORT_BYTES)});
        assert_eq!(PluginReport::new("scoreboard", &large), Err(PluginReportError::Payload));
    }

    #[test]
    fn a_full_queue_refuses_and_keeps_what_it_holds() {
        let (reports, mut rx) = PluginReports::channel();
        for n in 0..MAX_UNSENT_REPORTS {
            reports.send("scoreboard", &json!({"n": n})).unwrap();
        }
        assert_eq!(reports.send("scoreboard", &json!({"n": "late"})), Err(PluginReportError::Full));
        assert_eq!(rx.try_recv().unwrap().body(), br#"{"n":0}"#);
    }

    #[test]
    fn a_runtime_message_names_its_plugin_and_report() {
        let (reports, mut rx) = PluginReports::channel();
        reports.send_message(&json!({"type": "plugin-report", "plugin": "scoreboard", "report": {"a": 1}})).unwrap();
        let report = rx.try_recv().unwrap();
        assert_eq!((report.plugin(), report.body()), ("scoreboard", &br#"{"a":1}"#[..]));
        for bad in [
            json!({"type": "plugin-event", "plugin": "scoreboard", "report": {}}),
            json!({"type": "plugin-report", "report": {}}),
            json!({"type": "plugin-report", "plugin": "scoreboard"}),
        ] {
            assert_eq!(reports.send_message(&bad), Err(PluginReportError::Malformed));
        }
    }

    #[test]
    fn a_native_handle_ends_with_its_contribution() {
        let (reports, mut rx) = PluginReports::channel();
        let live = Arc::new(AtomicBool::new(true));
        let native = NativeReports { plugin: "scoreboard", live: Arc::clone(&live), reports };
        native.send(&json!({"home": 1})).unwrap();
        assert_eq!(rx.try_recv().unwrap().plugin(), "scoreboard");
        live.store(false, Ordering::Release);
        assert_eq!(native.send(&json!({"home": 2})), Err(PluginReportError::Inactive));
    }
}
