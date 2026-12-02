//! Everything the migrator does to the machine goes through [`Host`].
//!
//! The production implementation (`linux.rs`) talks to the system manager
//! over D-Bus, to the kiosk account's user manager through `systemctl` with a
//! fixed argument list, and to the filesystem through descriptor-relative
//! opens that never follow a link. The crash-point tests use an in-memory
//! implementation with the same contract.
//!
//! Every unit name the migrator passes is a constant in this crate; nothing
//! read from the machine or the server becomes a unit name, a path to
//! execute or an argument.

use std::time::Duration;

use async_trait::async_trait;
use edge_protocol::ipc::status::DaemonStatus;
use serde_json::Value;

use crate::state::{Backend, FileDigest, KioskRecord, ReleaseRef};

pub const EDGE_DAEMON: &str = "tilecast-edge.service";
pub const EDGE_RENDERER: &str = "tilecast-renderer.service";
/// The isolated remote web helper (M11). It is enabled with Edge and starts
/// between the daemon and the trusted renderer
/// (docs/tilecast-edge-remote-web-threat-review.md §17).
pub const EDGE_WEB: &str = "tilecast-web-renderer.service";
pub const EDGE_UNITS: [&str; 3] = [EDGE_DAEMON, EDGE_WEB, EDGE_RENDERER];
/// The update helper's socket (M10). It is enabled with Edge and disabled
/// with it, so a rolled-back migration leaves no Edge unit enabled.
pub const UPDATE_SOCKET: &str = "tilecast-edge-update.socket";
/// Everything the cutover enables.
pub const EDGE_ENABLED_UNITS: [&str; 4] = [EDGE_DAEMON, EDGE_WEB, EDGE_RENDERER, UPDATE_SOCKET];
pub const DESKTOP_SOCKET: &str = edge_release::desktop::SOCKET_UNIT;
pub const DESKTOP_ENABLED_UNITS: [&str; 4] = [EDGE_DAEMON, EDGE_WEB, DESKTOP_SOCKET, UPDATE_SOCKET];

pub fn enabled_units(backend: Backend) -> &'static [&'static str] {
    if backend == Backend::Wayland { &DESKTOP_ENABLED_UNITS } else { &EDGE_ENABLED_UNITS }
}
pub const RECOVER_UNIT: &str = "tilecast-edge-migrate-recover.service";
pub const MIGRATE_UNIT: &str = "tilecast-edge-migrate.service";
pub const SELFTEST_HOST_UNIT: &str = "tilecast-edge-selftest.service";
pub const SELFTEST_RENDERER_UNIT: &str = "tilecast-renderer-selftest.service";
pub const DRM_PROBE_UNIT: &str = "tilecast-renderer-probe.service";
pub const COMPAT_UNIT: &str = "tilecast-edge-compat.service";
pub const IMPORT_UNIT: &str = "tilecast-edge-import.service";
/// The legacy Electron player's user unit (`apps/player-linux/src/core/autostart.ts`).
pub const LEGACY_UNIT: &str = "tilecast-player.service";
/// Units that can hold the display on a DRM host.
pub const DISPLAY_MANAGER_UNIT: &str = "display-manager.service";
pub const CONSOLE_UNIT: &str = "getty@tty1.service";

/// Output files the task units write, under the run directory.
pub const DRM_PROBE_OUTPUT: &str = "drm-probe.json";
pub const SELFTEST_OUTPUT: &str = "selftest.json";
/// Standard error files of the units whose failure the migrator explains.
pub const DRM_PROBE_STDERR: &str = "drm-probe.err";
pub const WAYLAND_PROBE_OUTPUT: &str = "wayland-probe.json";
pub const WAYLAND_PROBE_STDERR: &str = "wayland-probe.err";
pub const SELFTEST_STDERR: &str = "selftest.err";
pub const SELFTEST_RENDERER_STDERR: &str = "selftest-renderer.err";
pub const COMPAT_OUTPUT: &str = "compat.json";
pub const IMPORT_OUTPUT: &str = "import.json";

#[derive(Debug, thiserror::Error)]
pub enum HostError {
    #[error("{0}")]
    Failed(String),
    #[error("timed out: {0}")]
    Timeout(&'static str),
}

impl HostError {
    pub fn failed(message: impl std::fmt::Display) -> Self {
        Self::Failed(message.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UnitState {
    /// `LoadState` is `loaded`.
    pub loaded: bool,
    /// The unit's own name; an alias such as `display-manager.service`
    /// resolves to the real unit.
    pub id: String,
    /// `UnitFileState` is `enabled` (or `enabled-runtime`, `alias`).
    pub enabled: bool,
    /// Persistently masked on disk (not a runtime-only mask).
    pub masked: bool,
    /// Masked only until the next boot (`UnitFileState=masked-runtime`).
    pub runtime_masked: bool,
    /// `ActiveState` can still own resources (including while deactivating).
    pub active: bool,
}

/// The longest diagnostic the migrator keeps from a unit's standard error.
pub const DIAGNOSTIC_LIMIT: usize = 240;

/// A finished task unit: its main process exit status, its bounded output
/// file and the end of its standard error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskResult {
    pub exit_status: i32,
    /// The main process was killed by a signal; `exit_status` is its number.
    pub signaled: bool,
    pub output: Option<Value>,
    /// The tail of the unit's standard error: one printable line of at most
    /// [`DIAGNOSTIC_LIMIT`] characters. `None` when it wrote nothing or the
    /// host cannot read it.
    pub diagnostic: Option<String>,
}

impl TaskResult {
    /// A process that exited with `exit_status`.
    pub fn exited(exit_status: i32, output: Option<Value>) -> Self {
        Self { exit_status, signaled: false, output, diagnostic: None }
    }

    /// `exit status 127` or `signal 5`, then the diagnostic if there is one.
    pub fn describe(&self) -> String {
        describe_exit(self.exit_status, self.signaled, self.diagnostic.as_deref())
    }
}

/// How a unit's main process ended, for a unit that is not a task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnitExit {
    pub exit_status: i32,
    pub signaled: bool,
    pub diagnostic: Option<String>,
}

impl UnitExit {
    pub fn describe(&self) -> String {
        describe_exit(self.exit_status, self.signaled, self.diagnostic.as_deref())
    }
}

/// A task unit run beside a companion service that it depends on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Watched {
    Finished(TaskResult),
    /// The companion stopped or failed before the task finished. The task was
    /// stopped.
    CompanionStopped(UnitExit),
}

fn describe_exit(status: i32, signaled: bool, diagnostic: Option<&str>) -> String {
    let how = if signaled { format!("signal {status}") } else { format!("exit status {status}") };
    match diagnostic {
        Some(text) if !text.is_empty() => format!("{how}: {text}"),
        _ => how,
    }
}

/// One printable line of at most [`DIAGNOSTIC_LIMIT`] characters, taken from
/// the end of `text` (the last lines of a unit's standard error say why it
/// ended). Control characters become spaces, so a diagnostic cannot carry a
/// terminal escape or a second record into the attempt record.
pub fn diagnostic_tail(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let tail = lines.iter().rev().take(3).rev().copied().collect::<Vec<_>>().join(" | ");
    let line: String = tail.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let chars: Vec<char> = line.trim().chars().collect();
    if chars.is_empty() {
        return None;
    }
    let start = chars.len().saturating_sub(DIAGNOSTIC_LIMIT);
    Some(chars[start..].iter().collect())
}

/// What the migrator copied for the import unit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StageSummary {
    pub state_files: usize,
    pub media_files: usize,
    pub media_bytes: u64,
    pub media_copied: bool,
}

#[async_trait]
pub trait Host: Send + Sync {
    // System manager. Names are constants from this module.
    async fn unit(&self, name: &str) -> Result<UnitState, HostError>;
    async fn enable(&self, units: &[&str]) -> Result<(), HostError>;
    async fn disable(&self, units: &[&str]) -> Result<(), HostError>;
    /// Masks the display manager ID recorded before a DRM cutover.
    async fn mask_display_manager(&self, unit: &str) -> Result<(), HostError>;
    /// Restores a previously unmasked display manager on rollback.
    async fn unmask_display_manager(&self, unit: &str) -> Result<(), HostError>;
    /// Starts a unit and waits for its start job to finish.
    async fn start(&self, unit: &str) -> Result<(), HostError>;
    /// Enables the boot recovery and makes the Edge units require it, so an
    /// unaccepted Edge never starts at boot without the recovery.
    async fn arm_recovery(&self, backend: Backend) -> Result<(), HostError>;
    /// Disables the boot recovery, which also removes the Edge units'
    /// dependency on it.
    async fn disarm_recovery(&self) -> Result<(), HostError>;
    /// Queues a start job and returns.
    async fn start_detached(&self, unit: &str) -> Result<(), HostError>;
    /// Stops a unit and waits for its stop job to finish.
    async fn stop(&self, unit: &str) -> Result<(), HostError>;
    /// Starts a task unit, waits at most `timeout` for it to finish, and
    /// reads its output file.
    async fn run_task(&self, unit: &str, output: &str, timeout: Duration) -> Result<TaskResult, HostError>;
    /// [`Host::run_task`] while `companion` (already started) runs beside it.
    /// Returns as soon as the companion stops or fails, without waiting for
    /// `timeout`.
    async fn run_task_watched(
        &self,
        unit: &str,
        output: &str,
        timeout: Duration,
        companion: &str,
    ) -> Result<Watched, HostError>;
    /// How a service's main process last ended, or `None` if it has not run.
    async fn unit_exit(&self, unit: &str) -> Result<Option<UnitExit>, HostError>;

    // The kiosk account's legacy player.
    async fn resolve_kiosk(&self, user: &str) -> Result<KioskRecord, HostError>;
    async fn legacy_unit(&self, kiosk: &KioskRecord) -> Result<UnitState, HostError>;
    async fn legacy_enable(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    async fn legacy_disable(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    async fn legacy_start(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    async fn legacy_stop(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    /// Clears the legacy unit's `failed` state, which stopping a player that
    /// does not exit cleanly can leave behind.
    async fn legacy_reset_failed(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    /// Running processes of the legacy player (read-only `/proc` scan).
    fn legacy_processes(&self, kiosk: Option<&KioskRecord>) -> Result<usize, HostError>;
    /// Size and SHA-256 of the legacy state files, to prove they never change.
    fn snapshot_legacy(&self, kiosk: &KioskRecord) -> Result<Vec<FileDigest>, HostError>;
    /// Copies the legacy cached manifest for the compatibility unit.
    fn stage_compat(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    /// Copies the legacy state for the import unit, and the cached media if
    /// `media_budget_bytes` covers it.
    fn stage_import(&self, kiosk: &KioskRecord, media_budget_bytes: u64) -> Result<StageSummary, HostError>;
    /// Removes the import copy (it holds a copy of the credential file).
    fn clear_import_stage(&self) -> Result<(), HostError>;
    /// Free bytes on the Edge state filesystem.
    fn free_state_bytes(&self) -> Result<u64, HostError>;

    // Edge.
    fn set_probation(&self, on: bool) -> Result<(), HostError>;
    fn verify_release(&self) -> Result<ReleaseRef, HostError>;
    fn desktop_profile_selected(&self) -> Result<bool, HostError>;
    /// Recheck the signed profile, live session and compositor without displaying content.
    async fn check_desktop(&self) -> Result<Value, HostError>;
    /// A desktop migration must be able to restore Legacy even when its
    /// selected login session has gone away.
    fn validate_desktop_rollback_account(&self, kiosk: &KioskRecord) -> Result<(), HostError>;
    /// Ask the explicitly selected user's manager to start its signed connector.
    async fn start_desktop_connector(&self) -> Result<(), HostError>;
    /// Stop the connector where possible. An absent user manager is harmless:
    /// disabled playback/probe sockets cannot activate Edge.
    async fn stop_desktop_connector(&self) -> Result<(), HostError>;
    /// The daemon's status over its socket, or `None` if it is unreachable.
    async fn edge_status(&self) -> Option<DaemonStatus>;

    fn now_ms(&self) -> i64;
    async fn sleep(&self, duration: Duration);
}
