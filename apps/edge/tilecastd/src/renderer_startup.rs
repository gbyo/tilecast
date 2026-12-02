//! Read the renderer unit's exit status when it fails before establishing IPC.
//! No log text, process names, device paths or privileged operations are needed.

use std::time::Duration;

use edge_protocol::ipc::status::RendererStatus;

const UNIT_PATH: &str = "/org/freedesktop/systemd1/unit/tilecast_2drenderer_2eservice";
const SYSTEMD: &str = "org.freedesktop.systemd1";

// CLD_EXITED: ExecMainStatus is a process exit code, rather than a signal.
fn exit_failure(substate: &str, code: i32, status: i32) -> Option<&'static str> {
    if !matches!(substate, "auto-restart" | "auto-restart-queued" | "failed") || code != 1 {
        return None;
    }
    match status {
        // The older renderer uses 4 for both display and web view startup.
        4 => Some("renderer_startup_failed"),
        // main.c reserves 20 for failure to connect to a DRM display.
        20 => Some("drm_display_unavailable"),
        _ => None,
    }
}

async fn read_failure() -> Option<&'static str> {
    let bus = zbus::Connection::system().await.ok()?;
    let unit = zbus::Proxy::new(&bus, SYSTEMD, UNIT_PATH, "org.freedesktop.systemd1.Unit").await.ok()?;
    let service = zbus::Proxy::new(&bus, SYSTEMD, UNIT_PATH, "org.freedesktop.systemd1.Service").await.ok()?;
    let substate: String = unit.get_property("SubState").await.ok()?;
    let code: i32 = service.get_property("ExecMainCode").await.ok()?;
    let status: i32 = service.get_property("ExecMainStatus").await.ok()?;
    exit_failure(&substate, code, status)
}

/// Only the current absence of a renderer makes the unit exit relevant.
/// A developer host without systemd and an unavailable bus report no
/// diagnosis; neither one may block a heartbeat or preview indefinitely.
pub async fn failure(renderer: &RendererStatus) -> Option<&'static str> {
    if renderer.connected {
        return None;
    }
    tokio::time::timeout(Duration::from_millis(500), read_failure()).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_current_startup_exits() {
        assert_eq!(exit_failure("auto-restart", 1, 20), Some("drm_display_unavailable"));
        assert_eq!(exit_failure("auto-restart-queued", 1, 20), Some("drm_display_unavailable"));
        assert_eq!(exit_failure("failed", 1, 4), Some("renderer_startup_failed"));
        assert_eq!(exit_failure("running", 1, 20), None);
        assert_eq!(exit_failure("dead", 1, 20), None);
        assert_eq!(exit_failure("auto-restart", 2, 20), None);
        assert_eq!(exit_failure("auto-restart", 1, 3), None);
    }
}
