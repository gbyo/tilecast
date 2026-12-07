//! The M7 crash-point and failure matrix, against the in-memory machine.

use crate::fake::{Broken, Edge, FakeHost, SelfTestRenderer};
use crate::host::*;
use crate::migrate::{CrashPoint, MigrateError, Migrator, Options, Timing};
use crate::state::{Backend, Kind, Phase, StateStore};

fn options() -> Options {
    Options { kind: Kind::Migration, kiosk_user: Some("kiosk".into()), backend: Backend::Drm, settle_seconds: 600 }
}

fn clean_options() -> Options {
    Options { kind: Kind::CleanInstall, kiosk_user: None, ..options() }
}

fn migrator<'a>(host: &'a FakeHost, dir: &tempfile::TempDir) -> Migrator<'a, FakeHost> {
    Migrator::new(host, StateStore::new(dir.path().join("state"))).with_timing(Timing::default())
}

/// The machine runs exactly one player, as it should after `phase`.
fn assert_one_stack(host: &FakeHost, phase: Phase, context: &str) {
    let world = host.world.lock().unwrap();
    assert!(world.violations.is_empty(), "{context}: {:?}", world.violations);
    assert!(!world.staged, "{context}: the legacy copy (with the credential file) was removed");
    assert!(!world.probation, "{context}: probation ends with the attempt");
    let expected = world.legacy_file_digests();
    drop(world);
    let edge = [host.unit_state(EDGE_DAEMON), host.unit_state(EDGE_WEB), host.unit_state(EDGE_RENDERER)];
    let update_socket = host.unit_state(crate::host::UPDATE_SOCKET);
    let recover = host.unit_state(RECOVER_UNIT);
    let display = host.unit_state("gdm3.service");
    let legacy = host.world.lock().unwrap().legacy;
    assert!(!recover.0, "{context}: the recover unit is disabled after a terminal phase");
    match phase {
        Phase::Accepted => {
            assert_eq!(edge, [(true, true), (true, true), (true, true)], "{context}: Edge runs");
            assert!(update_socket.0, "{context}: the update helper's socket is enabled with Edge");
            assert_eq!(legacy, (false, false), "{context}: legacy is disabled but left on disk");
            assert_eq!(display, (false, false), "{context}: Edge owns the display");
            assert!(host.display_manager_masked(), "{context}: the display manager stays masked");
        }
        Phase::RolledBack | Phase::Refused => {
            assert_eq!(edge, [(false, false), (false, false), (false, false)], "{context}: Edge is off");
            assert_eq!(update_socket, (false, false), "{context}: no Edge unit stays enabled");
            assert_eq!(legacy, (true, true), "{context}: the legacy player runs again");
            assert_eq!(display, (true, true), "{context}: the display session is back");
            assert!(!host.display_manager_masked(), "{context}: rollback restores the display manager");
        }
        other => panic!("{context}: not terminal: {other:?}"),
    }
    assert_eq!(host.world.lock().unwrap().legacy_file_digests(), expected);
}

#[tokio::test]
async fn a_healthy_migration_is_accepted_only_after_settlement() {
    let host = FakeHost::migration();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted, "{:?}", attempt.reason);
    assert_one_stack(&host, Phase::Accepted, "healthy");
    let started = attempt.edge_started_at_ms.unwrap();
    let accepted = attempt.events.last().unwrap().at_ms;
    assert!(accepted - started >= 60_000, "a full stable window, not the first good sample");
    assert_eq!(attempt.display_units.len(), 2, "the display manager and the console were recorded");
    assert!(attempt.settlement.is_some() && attempt.self_test.is_some() && attempt.compat.is_some());
    // Accepting ends the rollback window.
    assert!(matches!(migrator(&host, &dir).operator_rollback().await, Err(MigrateError::AlreadyAccepted)));
}

#[tokio::test]
async fn a_display_manager_that_cannot_be_masked_prevents_acceptance() {
    let host = FakeHost::migration().with(|world| world.display_mask_ineffective = true);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::RolledBack);
    assert_eq!(attempt.reason.as_deref(), Some("display_manager_not_masked: gdm3.service"));
    assert_one_stack(&host, Phase::RolledBack, "display manager not masked");
}

#[tokio::test]
async fn a_display_manager_that_returns_during_settlement_rolls_back() {
    let host = FakeHost::migration().with(|world| world.display_returns_during_settlement = true);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::RolledBack);
    assert_eq!(attempt.reason.as_deref(), Some("display_unit_still_enabled_or_active: gdm3.service"));
    assert_one_stack(&host, Phase::RolledBack, "display manager returned");
}

#[tokio::test]
async fn accepted_migration_survives_a_recreated_display_manager_boot_link() {
    let host = FakeHost::migration();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted);
    host.restore_display_manager_boot_link();
    host.reboot();
    host.finish_boot();
    assert_eq!(host.unit_state("gdm3.service"), (true, false));
    assert_eq!(host.unit_state(EDGE_RENDERER), (true, true));
}

#[tokio::test]
async fn accepted_drm_repair_restores_the_mask_after_legacy_migration() {
    use crate::migrate::repair_display_ownership;

    let host = FakeHost::migration();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted);
    // Model the old migrator's disable-only cutover and a later package update.
    host.unmask_display_manager("gdm3.service").await.unwrap();
    host.restore_display_manager_boot_link();
    host.reboot();
    host.finish_boot();
    assert_eq!(host.unit_state("gdm3.service"), (true, true));
    let before = host.world.lock().unwrap().legacy_file_digests();
    assert!(repair_display_ownership(&host, &attempt).await.unwrap());
    assert_one_stack(&host, Phase::Accepted, "repaired");
    assert_eq!(host.world.lock().unwrap().legacy_file_digests(), before);
    assert!(!repair_display_ownership(&host, &attempt).await.unwrap(), "second repair is a no-op");
    host.restore_display_manager_boot_link();
    host.reboot();
    host.finish_boot();
    assert_eq!(host.unit_state("gdm3.service"), (true, false), "persistent mask prevents activation");
    assert_eq!(host.unit_state(EDGE_RENDERER), (true, true));
}

#[tokio::test]
async fn accepted_drm_repair_respects_the_rollback_window_and_desktop_profile() {
    use crate::migrate::repair_display_ownership;

    let dir = tempfile::tempdir().unwrap();
    let original = FakeHost::migration();
    let mut attempt = migrator(&original, &dir).run(&options()).await.unwrap();
    for (phase, backend) in [
        (Phase::Settling, Backend::Drm),
        (Phase::RolledBack, Backend::Drm),
        (Phase::Accepted, Backend::Wayland),
        (Phase::Accepted, Backend::Headless),
    ] {
        let host = FakeHost::migration();
        attempt.phase = phase;
        attempt.backend = backend;
        assert!(!repair_display_ownership(&host, &attempt).await.unwrap());
        assert_eq!(host.unit_state("gdm3.service"), (true, true));
        assert!(!host.display_manager_masked());
    }
    attempt.phase = Phase::Accepted;
    attempt.backend = Backend::Drm;
    let desktop = FakeHost::migration().with(|world| world.desktop_selected = true);
    assert!(!repair_display_ownership(&desktop, &attempt).await.unwrap());
    assert_eq!(desktop.unit_state("gdm3.service"), (true, true));
    let different = FakeHost::migration();
    attempt.display_units[0].name = "lightdm.service".into();
    assert!(repair_display_ownership(&different, &attempt).await.is_err());
    assert_eq!(different.unit_state("gdm3.service"), (true, true), "unrecorded manager is unchanged");
    attempt.display_units[0].name = EDGE_DAEMON.into();
    assert!(repair_display_ownership(&different, &attempt).await.is_err());
    assert_eq!(different.unit_state("gdm3.service"), (true, true));
}

#[tokio::test]
async fn rollback_preserves_an_existing_administrator_display_mask() {
    let host = FakeHost::migration().with(|world| world.edge = Edge::NeverConnects);
    host.preexisting_display_mask();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::RolledBack);
    assert!(host.display_manager_masked());
    assert_eq!(host.unit_state("gdm3.service"), (false, false));
}

#[tokio::test]
async fn a_runtime_masked_display_manager_refuses_cutover_before_changing_units() {
    let host = FakeHost::migration();
    host.runtime_display_mask();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Refused);
    assert_eq!(attempt.reason.as_deref(), Some("display_unit_runtime_masked: gdm3.service"));
    assert!(host.unit(DISPLAY_MANAGER_UNIT).await.unwrap().runtime_masked);
    assert_eq!(host.unit_state("gdm3.service"), (true, false));
    assert!(!host.display_manager_masked());
    assert_eq!(host.world.lock().unwrap().legacy, (true, true));
    assert_eq!(host.unit_state(EDGE_DAEMON), (false, false));
    host.reboot();
    host.finish_boot();
    assert_eq!(host.unit_state("gdm3.service"), (true, true));
    assert_eq!(host.unit_state(EDGE_RENDERER), (false, false));
}

/// Crash points on the rollback path need a settlement that fails.
fn scenario_for(point: CrashPoint) -> Edge {
    use CrashPoint::*;
    match point {
        AfterRollbackIntent | AfterEdgeDisabled | AfterEdgeStopped | AfterDisplayRestored | AfterLegacyEnabled
        | AfterLegacyStarted => Edge::NeverConnects,
        _ => Edge::Healthy,
    }
}

fn expected_after(point: CrashPoint) -> Phase {
    use CrashPoint::*;
    match point {
        AfterStarted | AfterSelfTest | AfterCompat => Phase::Refused,
        AfterAcceptIntent | AfterProbationCleared | AfterRecoverDisabled => Phase::Accepted,
        _ => Phase::RolledBack,
    }
}

#[tokio::test]
async fn every_crash_point_recovers_to_exactly_one_player() {
    for reboot in [false, true] {
        for point in CrashPoint::ALL {
            let context = format!("{point:?} (reboot: {reboot})");
            let host = FakeHost::migration().with(|w| w.edge = scenario_for(point));
            let dir = tempfile::tempdir().unwrap();
            let crashed = migrator(&host, &dir).crash_at(Some(point)).run(&options()).await;
            assert!(matches!(crashed, Err(MigrateError::Crashed(p)) if p == point), "{context}: {crashed:?}");
            if reboot {
                host.reboot();
            }
            // The Edge link recovers after the crash, so a rollback is the
            // crash's doing, not a failing server.
            host.world.lock().unwrap().edge = Edge::Healthy;
            let recovered = migrator(&host, &dir).recover().await.unwrap().expect("an attempt");
            if reboot {
                host.finish_boot();
            }
            assert_eq!(recovered.phase, expected_after(point), "{context}: {:?}", recovered.reason);
            assert_one_stack(&host, recovered.phase, &context);
            if recovered.phase == Phase::RolledBack && recovered.kiosk.is_some() {
                assert_eq!(recovered.legacy_files_unchanged, Some(true), "{context}");
            }
            // A second recovery changes nothing.
            let again = migrator(&host, &dir).recover().await.unwrap().unwrap();
            assert_eq!(again.phase, recovered.phase, "{context}");
        }
    }
}

fn desktop_options() -> Options {
    Options { backend: Backend::Wayland, ..options() }
}

fn assert_desktop_stack(host: &FakeHost, phase: Phase, context: &str) {
    let accepted = phase == Phase::Accepted;
    assert_eq!(host.unit_state("gdm3.service"), (true, true), "{context}: display manager unchanged");
    assert!(host.unit_state(CONSOLE_UNIT).0, "{context}: tty1 enablement unchanged");
    assert_eq!(host.unit_state(DESKTOP_SOCKET), (accepted, accepted), "{context}: listener");
    assert_eq!(host.unit_state(EDGE_RENDERER), (false, accepted), "{context}: socket activation only");
    assert_eq!(host.unit_state(EDGE_DAEMON), (accepted, accepted), "{context}: daemon");
    assert_eq!(host.unit_state(EDGE_WEB), (accepted, accepted), "{context}: web");
    assert_eq!(host.unit_state(UPDATE_SOCKET), (accepted, accepted), "{context}: updater");
    assert!(!host.unit_state(RECOVER_UNIT).0, "{context}: recovery disarmed");
    let world = host.world.lock().unwrap();
    assert_eq!(world.legacy, (!accepted, !accepted), "{context}: Legacy");
    assert_eq!(world.desktop_connector_active, accepted, "{context}: connector");
    assert!(world.violations.is_empty(), "{context}: {:?}", world.violations);
    assert!(!world.staged && !world.probation, "{context}: no temporary credential or probation");
}

#[tokio::test]
async fn desktop_migration_and_every_crash_point_preserve_the_display() {
    let host = FakeHost::migration().with(|w| w.desktop_selected = true);
    let dir = tempfile::tempdir().unwrap();
    let accepted = migrator(&host, &dir).run(&desktop_options()).await.unwrap();
    assert_eq!(accepted.phase, Phase::Accepted, "{:?}", accepted.reason);
    assert!(accepted.display_units.is_empty() && accepted.drm_probe.is_none() && accepted.wayland_probe.is_some());
    assert_desktop_stack(&host, accepted.phase, "accepted");
    for reboot in [false, true] {
        for point in CrashPoint::ALL {
            let context = format!("{point:?} (reboot: {reboot})");
            let host = FakeHost::migration().with(|w| {
                w.desktop_selected = true;
                w.edge = scenario_for(point);
            });
            let dir = tempfile::tempdir().unwrap();
            let crashed = migrator(&host, &dir).crash_at(Some(point)).run(&desktop_options()).await;
            assert!(matches!(crashed, Err(MigrateError::Crashed(p)) if p == point), "{context}: {crashed:?}");
            if reboot {
                host.reboot();
            }
            host.world.lock().unwrap().edge = Edge::Healthy;
            let recovered = migrator(&host, &dir).recover().await.unwrap().unwrap();
            if reboot {
                host.finish_boot();
            }
            assert_eq!(recovered.phase, expected_after(point), "{context}: {:?}", recovered.reason);
            assert_desktop_stack(&host, recovered.phase, &context);
            assert_eq!(migrator(&host, &dir).recover().await.unwrap().unwrap().phase, recovered.phase);
        }
    }
}

#[tokio::test]
async fn desktop_preflight_refuses_and_session_loss_rolls_back() {
    for (probe, edge, phase, reason) in [
        (false, Edge::Healthy, Phase::Refused, "wayland_probe_failed: desktop_session_locked"),
        (true, Edge::DesktopUnavailable, Phase::RolledBack, "settlement_timeout: renderer_not_connected"),
    ] {
        let host = FakeHost::migration().with(|w| {
            w.desktop_selected = true;
            w.desktop_probe_passes = probe;
            w.edge = edge;
        });
        let dir = tempfile::tempdir().unwrap();
        let before = host.world.lock().unwrap().legacy_file_digests();
        let attempt = migrator(&host, &dir).run(&desktop_options()).await.unwrap();
        assert_eq!((attempt.phase, attempt.reason.as_deref()), (phase, Some(reason)));
        assert_desktop_stack(&host, phase, reason);
        assert_eq!(host.world.lock().unwrap().legacy_file_digests(), before);
    }
}

#[tokio::test]
async fn desktop_rollback_never_restarts_legacy_while_listener_is_active() {
    let host = FakeHost::migration().with(|w| {
        w.desktop_selected = true;
        w.edge = Edge::DesktopUnavailable;
        w.desktop_stop_fails = true;
    });
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(migrator(&host, &dir).run(&desktop_options()).await, Err(MigrateError::RollbackIncomplete(_))));
    assert_eq!(host.world.lock().unwrap().legacy, (false, false));
    assert!(host.unit_state(DESKTOP_SOCKET).1);
    host.world.lock().unwrap().desktop_stop_fails = false;
    let recovered = migrator(&host, &dir).recover().await.unwrap().unwrap();
    assert_desktop_stack(&host, recovered.phase, "recovered listener");
}

#[tokio::test]
async fn clean_desktop_install_requires_explicit_profile_and_real_evidence() {
    let options = Options { backend: Backend::Wayland, ..clean_options() };
    for (selected, edge, expected) in [
        (false, Edge::Unpaired, Phase::Refused),
        (true, Edge::DesktopUnavailable, Phase::RolledBack),
        (true, Edge::Unpaired, Phase::Accepted),
    ] {
        let host = FakeHost::clean().with(|w| {
            w.desktop_selected = selected;
            w.edge = edge;
        });
        let dir = tempfile::tempdir().unwrap();
        let attempt = migrator(&host, &dir).run(&options).await.unwrap();
        assert_eq!(attempt.phase, expected, "{:?}", attempt.reason);
        assert_eq!(host.unit_state("gdm3.service"), (true, true));
        assert_eq!(host.unit_state(CONSOLE_UNIT), (true, false));
        let accepted = expected == Phase::Accepted;
        assert_eq!(host.unit_state(DESKTOP_SOCKET), (accepted, accepted));
        assert_eq!(host.unit_state(EDGE_RENDERER), (false, accepted));
        assert_eq!(host.world.lock().unwrap().desktop_connector_active, accepted);
    }
}

#[tokio::test]
async fn a_static_policy_surface_settles_without_fresh_progress() {
    let host = FakeHost::migration().with(|w| w.edge = Edge::StaticPolicy);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted, "{:?}", attempt.reason);
    assert_one_stack(&host, Phase::Accepted, "static policy");
}

#[tokio::test]
async fn failed_settlement_rolls_back_with_its_reason() {
    for (edge, reason) in [
        (Edge::NeverConnects, "settlement_timeout: server_not_connected"),
        (Edge::Incompatible, "presentation_incompatible"),
        (Edge::Frozen, "settlement_timeout: no_fresh_progress"),
        (Edge::LegacyReturns, "legacy_started_during_settlement"),
    ] {
        let host = FakeHost::migration().with(|w| w.edge = edge);
        let dir = tempfile::tempdir().unwrap();
        let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
        assert_eq!((attempt.phase, attempt.reason.as_deref()), (Phase::RolledBack, Some(reason)), "{edge:?}");
        if edge != Edge::LegacyReturns {
            assert_one_stack(&host, Phase::RolledBack, reason);
        }
        assert_eq!(attempt.legacy_active_after_rollback, Some(true));
        assert!(attempt.settlement.is_some(), "the deciding sample is recorded");
    }
}

#[tokio::test]
async fn failures_before_the_cutover_refuse_and_touch_nothing() {
    type Change = Box<dyn Fn(&mut crate::fake::World)>;
    let cases: Vec<(Change, &str)> = vec![
        (Box::new(|w| w.desktop_selected = true), "desktop_profile_requires_wayland_cutover"),
        (Box::new(|w| w.probe_usable = false), "drm_output_unavailable"),
        (Box::new(|w| w.self_test_passes = false), "self_test_failed: evidence_timeout"),
        (Box::new(|w| w.compat_exit = 3), "legacy_presentation_incompatible"),
        (Box::new(|w| w.legacy_installed = false), "legacy_unit_not_found"),
    ];
    for (change, reason) in cases {
        let host = FakeHost::migration();
        change(&mut host.world.lock().unwrap());
        let before = host.world.lock().unwrap().legacy;
        let dir = tempfile::tempdir().unwrap();
        let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
        assert_eq!((attempt.phase, attempt.reason.as_deref()), (Phase::Refused, Some(reason)));
        let world = host.world.lock().unwrap();
        assert_eq!(world.legacy, before, "{reason}: legacy untouched");
        assert!(!world.probation && world.violations.is_empty());
        drop(world);
        assert_eq!(host.unit_state("gdm3.service"), (true, true), "{reason}: display untouched");
        assert_eq!(host.unit_state(EDGE_DAEMON), (false, false));
    }

    // Without a kiosk account, and with Edge already enabled.
    let host = FakeHost::migration();
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&Options { kiosk_user: None, ..options() }).await.unwrap();
    assert_eq!(attempt.reason.as_deref(), Some("kiosk_account_required"));
    host.enable(&[EDGE_DAEMON]).await.unwrap();
    host.world.lock().unwrap().violations.clear();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.reason.as_deref(), Some("edge_already_enabled"));
}

const LOADER_ERROR: &str =
    "error while loading shared libraries: libwpe-1.0.so.1: cannot open shared object file: No such file or directory";

fn broken(exit_status: i32, signaled: bool, diagnostic: Option<&str>) -> Broken {
    Broken { exit_status, signaled, diagnostic: diagnostic.map(str::to_owned) }
}

async fn refused_with(change: impl FnOnce(&mut crate::fake::World)) -> (FakeHost, crate::state::Attempt) {
    let host = FakeHost::migration();
    change(&mut host.world.lock().unwrap());
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Refused, "{:?}", attempt.reason);
    assert_eq!(host.world.lock().unwrap().legacy, (true, true), "legacy untouched");
    (host, attempt)
}

#[tokio::test]
async fn a_probe_that_cannot_start_is_a_probe_failure_not_a_missing_output() {
    // Exit 127 is the dynamic loader failing: the real 0.2.0 failure.
    let (_, attempt) = refused_with(|w| w.probe_broken = Some(broken(127, false, Some(LOADER_ERROR)))).await;
    let reason = attempt.reason.unwrap();
    assert!(reason.starts_with("drm_probe_failed: exit status 127: error while loading shared libraries"), "{reason}");
    assert!(reason.contains("libwpe-1.0.so.1"));
    assert!(!reason.contains("drm_output_unavailable"));

    let (_, attempt) = refused_with(|w| w.probe_broken = Some(broken(11, true, None))).await;
    assert_eq!(attempt.reason.as_deref(), Some("drm_probe_failed: signal 11"));

    // A probe that ran and found no output is still that, with its exit 5.
    let (_, attempt) = refused_with(|w| w.probe_usable = false).await;
    assert_eq!(attempt.reason.as_deref(), Some("drm_output_unavailable"));
}

#[tokio::test]
async fn a_renderer_that_cannot_start_ends_the_self_test_at_once() {
    let (host, attempt) = refused_with(|w| {
        w.self_test_renderer = SelfTestRenderer::FailsToStart(broken(127, false, Some(LOADER_ERROR)));
    })
    .await;
    let reason = attempt.reason.unwrap();
    assert!(reason.starts_with("self_test_failed: renderer_start_failed: exit status 127"), "{reason}");
    assert!(reason.contains("libwpe-1.0.so.1"));
    let report = attempt.self_test.unwrap();
    assert_eq!(report["outcome"], "failed");
    assert_eq!(report["reason"], "renderer_start_failed");
    assert!(report["detail"].as_str().unwrap().contains("exit status 127"));
    assert!(!host.world.lock().unwrap().self_test_host_ran, "the host never waited for a dead renderer");
}

#[tokio::test]
async fn a_renderer_that_crashes_during_the_self_test_ends_it_with_its_signal() {
    // WebKit's sandbox failing aborts the renderer with SIGTRAP (signal 5).
    let (host, attempt) =
        refused_with(|w| w.self_test_renderer = SelfTestRenderer::EndsEarly(broken(5, true, Some("bwrap: denied"))))
            .await;
    assert_eq!(attempt.reason.as_deref(), Some("self_test_failed: renderer_exited: signal 5: bwrap: denied"));
    assert_eq!(attempt.self_test.unwrap()["reason"], "renderer_exited");
    assert!(!host.world.lock().unwrap().self_test_host_ran);
    assert_eq!(host.unit_state(SELFTEST_RENDERER_UNIT), (false, false), "the renderer unit is stopped");
}

#[tokio::test]
async fn the_hosts_own_reason_and_detail_reach_the_attempt() {
    // The host names the failing layer; a fixture import failure is not
    // reported as a timeout.
    let host = FakeHost::migration();
    {
        let mut world = host.world.lock().unwrap();
        world.self_test_passes = false;
        world.self_test_reason = "fixture_import_failed";
    }
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.reason.as_deref(), Some("self_test_failed: fixture_import_failed"));
    assert_eq!(attempt.self_test.unwrap()["reason"], "fixture_import_failed");
}

#[tokio::test]
async fn acceptance_clears_the_failed_state_of_the_stopped_legacy_player() {
    let host = FakeHost::migration().with(|w| w.legacy_stop_leaves_failed = true);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted);
    let world = host.world.lock().unwrap();
    assert!(!world.legacy_failed, "disabled and inactive, not failed");
    assert_eq!(world.legacy_reset_failed_calls, 1);
    assert!(world.legacy_installed, "the unit itself stays");
    assert_eq!(world.legacy, (false, false));
}

#[tokio::test]
async fn a_rollback_leaves_the_legacy_player_unit_state_alone() {
    let host = FakeHost::migration().with(|w| {
        w.legacy_stop_leaves_failed = true;
        w.edge = Edge::NeverConnects;
    });
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::RolledBack);
    assert_eq!(host.world.lock().unwrap().legacy_reset_failed_calls, 0, "only acceptance normalizes it");
}

#[tokio::test]
async fn a_failed_import_rolls_back_before_edge_ever_starts() {
    let host = FakeHost::migration().with(|w| w.import_exit = 1);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::RolledBack);
    assert_eq!(attempt.reason.as_deref(), Some("import_failed: installation_identity_mismatch"));
    assert!(attempt.edge_started_at_ms.is_none());
    assert_one_stack(&host, Phase::RolledBack, "import failure");
}

#[tokio::test]
async fn a_second_migration_after_a_rollback_imports_again() {
    let host = FakeHost::migration().with(|w| w.edge = Edge::NeverConnects);
    let dir = tempfile::tempdir().unwrap();
    let first = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(first.phase, Phase::RolledBack);
    host.world.lock().unwrap().edge = Edge::Healthy;
    let second = migrator(&host, &dir).run(&options()).await.unwrap();
    assert_eq!(second.phase, Phase::Accepted);
    assert_ne!(first.attempt_id, second.attempt_id);
    assert_eq!(host.world.lock().unwrap().imports, 2, "every attempt imports (with --refresh)");
    assert!(dir.path().join("state/previous.json").exists(), "the earlier attempt is kept");
    assert_one_stack(&host, Phase::Accepted, "second attempt");
}

#[tokio::test]
async fn an_unfinished_attempt_must_be_recovered_first() {
    let host = FakeHost::migration();
    let dir = tempfile::tempdir().unwrap();
    let crashed = migrator(&host, &dir).crash_at(Some(CrashPoint::AfterImport)).run(&options()).await;
    assert!(matches!(crashed, Err(MigrateError::Crashed(_))));
    assert!(matches!(migrator(&host, &dir).run(&options()).await, Err(MigrateError::Unfinished)));
    // An operator rollback finishes it.
    let rolled = migrator(&host, &dir).operator_rollback().await.unwrap().unwrap();
    assert_eq!((rolled.phase, rolled.reason.as_deref()), (Phase::RolledBack, Some("operator_requested")));
    assert_one_stack(&host, Phase::RolledBack, "operator rollback");
}

#[tokio::test]
async fn a_clean_install_settles_on_the_setup_surface_or_restores_the_display() {
    let host = FakeHost::clean().with(|w| w.edge = Edge::Unpaired);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&clean_options()).await.unwrap();
    assert_eq!(attempt.phase, Phase::Accepted, "{:?}", attempt.reason);
    assert!(attempt.compat.is_none() && attempt.import.is_none(), "nothing to check or import");
    assert_eq!(host.unit_state(EDGE_DAEMON), (true, true));
    assert_eq!(host.unit_state("gdm3.service"), (false, false));
    assert!(host.world.lock().unwrap().violations.is_empty());

    // A renderer that cannot show the setup surface: Edge is disabled again
    // and the display session comes back.
    let host = FakeHost::clean().with(|w| w.edge = Edge::Incompatible);
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&clean_options()).await.unwrap();
    assert_eq!((attempt.phase, attempt.reason.as_deref()), (Phase::RolledBack, Some("presentation_incompatible")));
    assert_eq!(host.unit_state(EDGE_DAEMON), (false, false));
    assert_eq!(host.unit_state("gdm3.service"), (true, true));
    assert!(host.world.lock().unwrap().violations.is_empty());

    // A legacy player that is running blocks a clean install.
    let host = FakeHost::clean().with(|w| w.legacy = (true, true));
    let dir = tempfile::tempdir().unwrap();
    let attempt = migrator(&host, &dir).run(&clean_options()).await.unwrap();
    assert_eq!(attempt.reason.as_deref(), Some("legacy_player_running"));
}

/// Exhaustive on purpose: a new crash point does not compile until it is
/// placed here, and the test then requires it in `CrashPoint::ALL`, which
/// the matrix above runs.
fn position(point: CrashPoint) -> usize {
    use CrashPoint::*;
    match point {
        AfterStarted => 0,
        AfterSelfTest => 1,
        AfterCompat => 2,
        AfterCutoverIntent => 3,
        AfterProbation => 4,
        AfterRecoverEnabled => 5,
        AfterLegacyDisabled => 6,
        AfterLegacyStopped => 7,
        AfterDisplayStopped => 8,
        AfterLegacyStoppedSaved => 9,
        AfterStage => 10,
        AfterImport => 11,
        AfterImportedSaved => 12,
        AfterEdgeStartIntent => 13,
        AfterEdgeEnabled => 14,
        AfterDaemonStarted => 15,
        AfterWebStarted => 16,
        AfterRendererStarted => 17,
        AfterSettlingSaved => 18,
        DuringSettling => 19,
        AfterAcceptIntent => 20,
        AfterProbationCleared => 21,
        AfterRecoverDisabled => 22,
        AfterRollbackIntent => 23,
        AfterEdgeDisabled => 24,
        AfterEdgeStopped => 25,
        AfterDisplayRestored => 26,
        AfterLegacyEnabled => 27,
        AfterLegacyStarted => 28,
    }
}

#[test]
fn every_crash_point_is_in_the_matrix() {
    for (index, point) in CrashPoint::ALL.into_iter().enumerate() {
        assert_eq!(position(point), index, "{point:?}");
        assert_eq!(CrashPoint::parse(&point.name()), Some(point));
    }
}
