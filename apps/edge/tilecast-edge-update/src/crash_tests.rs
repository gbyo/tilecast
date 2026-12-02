//! Crash, power-loss and failure tests for every durable update transition.
//!
//! Each test runs real release files in a temporary layout against the fake
//! host. A "crash" ends the operation at a named point without any cleanup;
//! recovery is what production does next: the guard timer or the next helper
//! start (no power loss), or a boot with the guard first (power loss). After
//! recovery every test checks the same invariants ([`World::assert_consistent`]).

#![allow(clippy::unwrap_used)]

use std::os::unix::fs::MetadataExt as _;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use edge_release::desktop::{CONFIG_NAME, SOCKET_OWNER_DROP_INS, SOCKET_UNIT as DESKTOP_SOCKET};
use edge_release::install::{
    Layout, StageOutcome, current_version, install_with_key, installed_versions, verify_installed, write_atomic,
};
use edge_release::protocol::{HelperRequest, Phase};
use edge_release::testing::{Signer, layout, rehash, write_archive, write_desktop_units};

use crate::fake::{Behavior, FakeHost};
use crate::host::{EDGE_DAEMON, EDGE_RENDERER, EDGE_WEB};
use crate::transaction::{Transaction, TransactionStore};
use crate::updater::{CrashPoint, HelperPaths, Timing, UpdateError, Updater};

const TIMING: Timing = Timing {
    provisional: Duration::from_secs(600),
    daemon_restart_limit: 3,
    renderer_restart_limit: 5,
    after_rollback_wait: Duration::from_secs(10),
    poll: Duration::from_secs(1),
};
const AIRPLAY_UNITS: &[&str] = &["tilecast-airplay.service", "tilecast-airplay.socket"];
const FUTURE_USER_UNIT: &str = "tilecast-future.path";

struct Candidate {
    envelope: Vec<u8>,
    signature: Vec<u8>,
    artifact: String,
}

struct World {
    root: tempfile::TempDir,
    layout: Layout,
    store: TransactionStore,
    host: FakeHost,
    signer: Signer,
    cas_root: PathBuf,
    reserve_bytes: u64,
}

impl World {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        Self::with_profile(root, false)
    }

    fn with_profile(root: tempfile::TempDir, desktop: bool) -> Self {
        let directory = root.path().canonicalize().unwrap();
        let layout = layout(&directory);
        let signer = Signer::new();
        let first = directory.join("tree-0.1.0");
        signer.write_release(&first, "0.1.0");
        if desktop {
            write_atomic(&directory, CONFIG_NAME, b"TILECAST_DESKTOP_UID=1001\nTILECAST_DESKTOP_SEAT=seat0\n", 0o600)
                .unwrap();
            for path in SOCKET_OWNER_DROP_INS {
                let socket_drop_in = layout.unit_dir.join(path);
                let drop_in_dir = socket_drop_in.parent().unwrap();
                std::fs::create_dir_all(drop_in_dir).unwrap();
                write_atomic(
                    drop_in_dir,
                    socket_drop_in.file_name().unwrap().to_str().unwrap(),
                    b"[Socket]\nSocketUser=1001\n",
                    0o644,
                )
                .unwrap();
            }
            write_desktop_units(&first, "0.1.0");
            signer.sign(&first, &serde_json::to_vec(&rehash(&first)).unwrap());
        }
        install_with_key(&first, &layout, &signer.public()).unwrap();
        let host = FakeHost::new(layout.install_root.clone());
        host.with(|s| {
            s.running_version = Some("0.1.0".into());
            if desktop {
                s.active.insert(DESKTOP_SOCKET.to_owned());
            }
        });
        let store = TransactionStore::new(root.path().join("update-state"));
        // The helper follows no link on the way to an object, and the
        // temporary directory may sit behind one (/var on macOS).
        let cas_root = root.path().canonicalize().unwrap().join("cas");
        Self { root, layout, store, host, signer, cas_root, reserve_bytes: 0 }
    }

    fn updater(&self, crash: Option<CrashPoint>) -> Updater<'_, FakeHost> {
        self.updater_running("0.1.0", crash)
    }

    fn updater_running(&self, version: &str, crash: Option<CrashPoint>) -> Updater<'_, FakeHost> {
        let paths =
            HelperPaths { cas_root: self.cas_root.clone(), tilecast_uid: None, reserve_bytes: self.reserve_bytes };
        Updater::new(&self.host, self.layout.clone(), self.store.clone(), self.signer.public(), paths)
            .with_running_version(version)
            .with_timing(TIMING)
            .crash_at(crash)
    }

    /// Builds a signed release, its archive and envelope, and puts the
    /// archive where `tilecastd` would have: in the content store.
    fn candidate(&self, version: &str) -> Candidate {
        self.candidate_with(version, None, |tree| {
            for unit in AIRPLAY_UNITS {
                std::fs::write(tree.join("packaging/systemd").join(unit), "[Unit]\n").unwrap();
            }
            std::fs::write(tree.join("packaging/systemd-user").join(FUTURE_USER_UNIT), "[Path]\n").unwrap();
        })
    }

    fn candidate_with(&self, version: &str, minimum: Option<&str>, change: impl FnOnce(&std::path::Path)) -> Candidate {
        let tree = self.root.path().join(format!("tree-{version}"));
        self.signer.write_release(&tree, version);
        change(&tree);
        let mut manifest = rehash(&tree);
        if let Some(minimum) = minimum {
            manifest["minimumUpdaterVersion"] = serde_json::json!(minimum);
        }
        self.signer.sign(&tree, &serde_json::to_vec(&manifest).unwrap());
        let archive = self.root.path().join(format!("{version}.tar.zst"));
        write_archive(&tree, &archive);
        let envelope = self.signer.envelope_bytes(&tree, &archive, 6);
        let signature = self.signer.signature(&envelope);
        let digest = edge_protocol::Sha256Digest::of(&std::fs::read(&archive).unwrap());
        let object = self.cas_root.join("sha256").join(digest.fanout()).join(digest.to_hex());
        std::fs::create_dir_all(object.parent().unwrap()).unwrap();
        std::fs::copy(&archive, &object).unwrap();
        Candidate { envelope, signature, artifact: digest.to_hex() }
    }

    async fn stage(&self, candidate: &Candidate) -> Result<StageOutcome, UpdateError> {
        self.updater(None).stage(&candidate.artifact, &candidate.envelope, &candidate.signature).await
    }

    async fn staged(&self, version: &str) {
        let candidate = self.candidate(version);
        assert_eq!(self.stage(&candidate).await.unwrap(), StageOutcome::Staged { version: version.into() });
    }

    fn units_version(&self) -> String {
        let text = std::fs::read_to_string(self.layout.unit_dir.join("tilecast-edge.service")).unwrap();
        text.trim().rsplit(' ').next().unwrap().to_owned()
    }

    fn latest(&self) -> Transaction {
        self.store.latest().unwrap().unwrap()
    }

    async fn crash_during_rollback(&self, point: CrashPoint) {
        if point == CrashPoint::AfterRollbackCleanupPending {
            self.host.with(|s| s.refuse_stop.insert("tilecast-airplay.service".into()));
        }
        let error = self.updater(Some(point)).rollback("candidate_safe_mode").await.unwrap_err();
        assert!(matches!(error, UpdateError::Crashed(p) if p == point));
        self.host.with(|s| s.refuse_stop.clear());
    }

    /// What production does after a crash of the helper.
    async fn recover(&self, power_loss: bool) {
        if power_loss {
            self.host.power_loss();
            // The guard service runs before Edge at boot, if it is armed.
            if self.host.with(|s| s.guard_armed_for.is_some()) {
                self.updater(None).guard().await.unwrap();
            }
            self.host.boot_edge();
        }
        // The guard timer, or the next helper start, settles the rest.
        self.updater(None).guard().await.unwrap();
    }

    /// Lets a provisional candidate confirm, as its daemon would.
    async fn confirm_if_provisional(&self) {
        if self.store.load().unwrap().is_some_and(|t| t.phase == Phase::Provisional) {
            self.updater(None).confirm("0.2.0").await.unwrap();
        }
    }

    fn assert_consistent(&self, expected: Phase) {
        let transaction = self.latest();
        assert!(self.store.load().unwrap().is_none(), "a finished transaction is archived");
        assert_eq!(transaction.phase, expected, "{:?}", transaction.events);
        let current = current_version(&self.layout).unwrap();
        let wanted = if expected == Phase::Confirmed { "0.2.0" } else { "0.1.0" };
        assert_eq!(current, wanted);
        assert_eq!(self.units_version(), wanted, "system files describe the current release");
        for unit in AIRPLAY_UNITS {
            assert_eq!(self.layout.unit_dir.join(unit).exists(), expected == Phase::Confirmed);
        }
        assert_eq!(self.layout.user_unit_dir.join(FUTURE_USER_UNIT).exists(), expected == Phase::Confirmed);
        assert!(self.host.with(|s| s.guard_armed_for.is_none()), "the guard ends with the transaction");
        assert!(
            self.host.is_active(EDGE_DAEMON) && self.host.is_active(EDGE_WEB) && self.host.is_active(EDGE_RENDERER),
            "the screen runs"
        );
        assert_eq!(self.host.with(|s| s.running_version.clone()).as_deref(), Some(wanted));
        for version in ["0.1.0", "0.2.0"] {
            verify_installed(&self.layout.version_dir(version), &self.signer.public())
                .unwrap_or_else(|e| panic!("{version} must stay installed and intact: {e}"));
        }
    }
}

#[tokio::test]
async fn desktop_updates_wait_for_a_session_and_switch_through_the_listener() {
    let root = tempfile::tempdir().unwrap();
    if std::fs::metadata(root.path()).unwrap().uid() != 0 {
        // The profile is accepted only when owned by root. The Linux CI
        // container exercises this case with real file ownership.
        return;
    }
    let world = World::with_profile(root, true);
    let candidate = world.candidate_with("0.2.0", None, |tree| write_desktop_units(tree, "0.2.0"));
    world.stage(&candidate).await.unwrap();
    let updater = world.updater(None);
    world.host.with(|s| s.active.remove(EDGE_RENDERER));
    assert_eq!(updater.activate("0.2.0").await.unwrap_err().reason_code(), "desktop_session_unavailable");
    assert!(world.store.load().unwrap().is_none());
    assert!(world.host.with(|s| s.log.is_empty()));

    world.host.with(|s| s.active.insert(EDGE_RENDERER.into()));
    assert_eq!(updater.activate("0.2.0").await.unwrap().phase, Phase::Provisional);
    let actions = world.host.with(|s| s.log.clone());
    assert!(actions.windows(3).any(|entries| entries
        == [format!("stop {EDGE_WEB}"), format!("stop {DESKTOP_SOCKET}"), format!("stop {EDGE_RENDERER}"),]));
    assert!(world.host.is_active(DESKTOP_SOCKET));
    assert!(!world.host.is_active(EDGE_RENDERER));
    assert_eq!(updater.guard().await.unwrap().unwrap().phase, Phase::Provisional);
    assert!(!world.host.is_active(EDGE_RENDERER));

    world.host.advance(TIMING.provisional);
    let rolled_back = updater.guard().await.unwrap().unwrap();
    assert_eq!(rolled_back.phase, Phase::RolledBack);
    assert_eq!(rolled_back.reason.as_deref(), Some("desktop_session_unavailable"));
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
    assert!(world.host.is_active(DESKTOP_SOCKET));
    assert!(updater.activate("0.2.0").await.is_err());
    world.host.with(|s| s.active.insert(EDGE_RENDERER.into()));
    assert_eq!(updater.activate("0.2.0").await.unwrap().phase, Phase::Provisional);

    world.host.power_loss();
    let rolled_back = updater.guard().await.unwrap().unwrap();
    assert_eq!(rolled_back.phase, Phase::RolledBack);
    assert_eq!(rolled_back.reason.as_deref(), Some("rebooted_while_provisional"));
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
    assert!(world.host.is_active(DESKTOP_SOCKET));
    assert!(!world.host.is_active(EDGE_RENDERER));
}

#[tokio::test]
async fn missing_desktop_profile_keeps_daemon_running_until_rollback_can_resume() {
    for (reboot, reason) in [(false, "confirmation_timeout"), (true, "rebooted_while_provisional")] {
        let root = tempfile::tempdir().unwrap();
        if std::fs::metadata(root.path()).unwrap().uid() != 0 {
            return;
        }
        let world = World::with_profile(root, true);
        let candidate = world.candidate_with("0.2.0", None, |tree| write_desktop_units(tree, "0.2.0"));
        world.stage(&candidate).await.unwrap();
        let error = world.updater(Some(CrashPoint::AfterProvisionalSaved)).activate("0.2.0").await.unwrap_err();
        assert!(matches!(error, UpdateError::Crashed(CrashPoint::AfterProvisionalSaved)));
        let profile = world.layout.desktop_config.clone();
        let saved = profile.with_extension("saved");
        std::fs::rename(&profile, &saved).unwrap();
        if reboot {
            world.host.power_loss();
        } else {
            world.host.advance(TIMING.provisional);
        }
        let updater = world.updater(None);
        for _ in 0..2 {
            assert_eq!(updater.guard().await.unwrap_err().reason_code(), "desktop_profile_invalid");
            let pending = world.store.load().unwrap().unwrap();
            assert_eq!(pending.phase, Phase::RollbackIntent);
            assert_eq!(pending.reason.as_deref(), Some(reason));
            assert_eq!(current_version(&world.layout).as_deref(), Some("0.2.0"));
            assert!(world.host.is_active(EDGE_DAEMON) && world.host.is_active(EDGE_WEB));
            assert!(!world.host.is_active(DESKTOP_SOCKET));
            assert!(!world.host.is_active(EDGE_RENDERER));
            assert!(!profile.exists());
            assert!(world.host.with(|s| s.guard_armed_for.is_some()));
        }
        std::fs::rename(saved, profile).unwrap();
        let rolled_back = updater.guard().await.unwrap().unwrap();
        assert_eq!(rolled_back.phase, Phase::RolledBack);
        assert_eq!(rolled_back.reason.as_deref(), Some(reason));
        assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
        assert_eq!(world.units_version(), "0.1.0");
        assert!(world.host.is_active(EDGE_DAEMON) && world.host.is_active(EDGE_WEB));
        assert!(world.host.is_active(DESKTOP_SOCKET));
        assert!(!world.host.is_active(EDGE_RENDERER));
        assert!(world.store.load().unwrap().is_none());
        assert!(world.host.with(|s| s.guard_armed_for.is_none()));
    }
}

#[tokio::test]
async fn failed_desktop_rollback_file_write_keeps_management_running_until_retry() {
    let root = tempfile::tempdir().unwrap();
    if std::fs::metadata(root.path()).unwrap().uid() != 0 {
        return;
    }
    let world = World::with_profile(root, true);
    let candidate = world.candidate_with("0.2.0", None, |tree| write_desktop_units(tree, "0.2.0"));
    world.stage(&candidate).await.unwrap();
    let updater = world.updater(None);
    assert_eq!(updater.activate("0.2.0").await.unwrap().phase, Phase::Provisional);
    // The directory prevents the atomic writer from creating its temporary
    // file, even when the test runs as root.
    let blocked = world.layout.unit_dir.join(".tilecast-edge.service.tmp");
    std::fs::create_dir(&blocked).unwrap();

    assert_eq!(updater.rollback("operator_requested").await.unwrap_err().reason_code(), "release_io_error");
    for _ in 0..2 {
        let pending = world.store.load().unwrap().unwrap();
        assert_eq!(pending.phase, Phase::RollbackIntent);
        assert_eq!(pending.reason.as_deref(), Some("operator_requested"));
        assert_eq!(current_version(&world.layout).as_deref(), Some("0.2.0"));
        assert!(world.host.is_active(EDGE_DAEMON) && world.host.is_active(EDGE_WEB));
        assert!(!world.host.is_active(DESKTOP_SOCKET));
        assert!(!world.host.is_active(EDGE_RENDERER));
        assert!(world.host.with(|s| s.guard_armed_for.is_some()));
        assert_eq!(updater.guard().await.unwrap_err().reason_code(), "release_io_error");
    }

    std::fs::remove_dir(&blocked).unwrap();
    let rolled_back = updater.guard().await.unwrap().unwrap();
    assert_eq!(rolled_back.phase, Phase::RolledBack);
    assert_eq!(rolled_back.reason.as_deref(), Some("operator_requested"));
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
    assert_eq!(world.units_version(), "0.1.0");
    assert!(world.host.is_active(EDGE_DAEMON) && world.host.is_active(EDGE_WEB));
    assert!(world.host.is_active(DESKTOP_SOCKET));
    assert!(!world.host.is_active(EDGE_RENDERER));
    assert!(world.store.load().unwrap().is_none());
    assert!(world.host.with(|s| s.guard_armed_for.is_none()));
}

#[tokio::test]
async fn a_healthy_candidate_is_activated_confirmed_and_older_releases_are_removed() {
    let world = World::new();
    // An older release left from before: removed only after confirmation.
    let old = world.root.path().join("tree-0.0.9");
    world.signer.write_release(&old, "0.0.9");
    edge_release::install::stage_from_dir(&old, &world.layout, &world.signer.public()).unwrap();
    world.staged("0.2.0").await;
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"), "staging never activates");

    let transaction = world.updater(None).activate("0.2.0").await.unwrap();
    assert_eq!(transaction.phase, Phase::Provisional);
    assert_eq!(world.host.with(|s| s.guard_armed_for.clone()).as_deref(), Some("0.1.0"));
    assert_eq!(world.units_version(), "0.2.0");
    assert_eq!(world.host.with(|s| s.running_version.clone()).as_deref(), Some("0.2.0"));
    assert!(installed_versions(&world.layout).unwrap().contains(&"0.0.9".to_owned()), "kept while provisional");
    let log = world.host.with(|s| s.log.clone());
    let web_stop = log.iter().position(|l| l == "stop tilecast-web-renderer.service").unwrap();
    let renderer_stop = log.iter().position(|l| l == "stop tilecast-renderer.service").unwrap();
    let daemon_stop = log.iter().position(|l| l == "stop tilecast-edge.service").unwrap();
    assert!(web_stop < renderer_stop && renderer_stop < daemon_stop, "the web helper stops before the renderer");
    let daemon_start = log.iter().position(|l| l == "start tilecast-edge.service").unwrap();
    let web_start = log.iter().position(|l| l == "start tilecast-web-renderer.service").unwrap();
    let renderer_start = log.iter().position(|l| l == "start tilecast-renderer.service").unwrap();
    assert!(daemon_start < web_start && web_start < renderer_start, "the daemon starts before the web helper");

    let confirmed = world.updater(None).confirm("0.2.0").await.unwrap();
    assert_eq!(confirmed.phase, Phase::Confirmed);
    world.assert_consistent(Phase::Confirmed);
    assert_eq!(installed_versions(&world.layout).unwrap(), vec!["0.2.0".to_owned(), "0.1.0".to_owned()]);

    // A confirmation whose answer was lost is asked again.
    assert_eq!(world.updater(None).confirm("0.2.0").await.unwrap().phase, Phase::Confirmed);
}

#[tokio::test]
async fn every_activation_crash_point_recovers_with_and_without_power_loss() {
    for point in CrashPoint::ACTIVATION {
        for power_loss in [false, true] {
            let world = World::new();
            world.staged("0.2.0").await;
            let error = world.updater(Some(point)).activate("0.2.0").await.unwrap_err();
            assert!(matches!(error, UpdateError::Crashed(p) if p == point));
            world.recover(power_loss).await;
            world.confirm_if_provisional().await;
            // Before the window opened, or after any reboot, the candidate
            // never counts: a crash never confirms.
            let started = matches!(
                point,
                CrashPoint::AfterProvisionalSaved
                    | CrashPoint::AfterDaemonStarted
                    | CrashPoint::AfterWebStarted
                    | CrashPoint::AfterRendererStarted
            );
            let expected = if started && !power_loss { Phase::Confirmed } else { Phase::RolledBack };
            world.assert_consistent(expected);
            if expected == Phase::RolledBack {
                let wanted = if started { "rebooted_while_provisional" } else { "activation_interrupted" };
                assert_eq!(world.latest().reason.as_deref(), Some(wanted), "{point:?} power loss {power_loss}");
            }
        }
    }
}

#[tokio::test]
async fn every_confirmation_crash_point_finishes_the_confirmation() {
    for point in CrashPoint::CONFIRMATION {
        for power_loss in [false, true] {
            let world = World::new();
            world.staged("0.2.0").await;
            world.updater(None).activate("0.2.0").await.unwrap();
            let error = world.updater(Some(point)).confirm("0.2.0").await.unwrap_err();
            assert!(matches!(error, UpdateError::Crashed(p) if p == point));
            // The checks passed and ConfirmIntent is durable: recovery
            // finishes the confirmation, even after a power loss.
            world.recover(power_loss).await;
            world.assert_consistent(Phase::Confirmed);
        }
    }
}

#[tokio::test]
async fn every_rollback_crash_point_finishes_the_rollback() {
    for point in CrashPoint::ROLLBACK {
        for power_loss in [false, true] {
            let world = World::new();
            world.staged("0.2.0").await;
            world.updater(None).activate("0.2.0").await.unwrap();
            world.crash_during_rollback(point).await;
            world.recover(power_loss).await;
            world.assert_consistent(Phase::RolledBack);
            assert_eq!(world.latest().reason.as_deref(), Some("candidate_safe_mode"), "{point:?}");
        }
    }
}

#[tokio::test]
async fn a_candidate_without_valid_evidence_is_refused_and_rolled_back_at_the_deadline() {
    for (behavior, refusal) in [
        (Behavior::NoServer, "server_not_connected"),
        (Behavior::NoEvidence, "no_playback_evidence"),
        (Behavior::SafeMode, "renderer_safe_mode"),
        (Behavior::Silent, "daemon_unreachable"),
    ] {
        let world = World::new();
        world.staged("0.2.0").await;
        world.host.with(|s| s.behavior.insert("0.2.0".into(), behavior));
        world.updater(None).activate("0.2.0").await.unwrap();
        let error = world.updater(None).confirm("0.2.0").await.unwrap_err();
        assert_eq!(error.reason_code(), refusal);
        world.host.advance(Duration::from_secs(599));
        world.updater(None).guard().await.unwrap();
        assert_eq!(world.store.load().unwrap().unwrap().phase, Phase::Provisional, "not before the deadline");
        world.host.advance(Duration::from_secs(2));
        world.updater(None).guard().await.unwrap();
        world.assert_consistent(Phase::RolledBack);
        assert_eq!(world.latest().reason.as_deref(), Some("confirmation_timeout"));
    }
}

#[tokio::test]
async fn a_late_confirmation_rolls_back_instead() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    world.host.advance(Duration::from_secs(601));
    let error = world.updater(None).confirm("0.2.0").await.unwrap_err();
    assert_eq!(error.reason_code(), "confirmation_timeout");
    world.assert_consistent(Phase::RolledBack);
}

#[tokio::test]
async fn a_crashing_candidate_daemon_or_renderer_is_rolled_back_early() {
    for (unit, count, reason) in
        [(EDGE_DAEMON, 4, "candidate_daemon_restarting"), (EDGE_RENDERER, 6, "candidate_renderer_restarting")]
    {
        let world = World::new();
        world.staged("0.2.0").await;
        world.updater(None).activate("0.2.0").await.unwrap();
        world.host.with(|s| s.restarts.insert(unit.into(), count - 1));
        world.updater(None).guard().await.unwrap();
        assert_eq!(world.store.load().unwrap().unwrap().phase, Phase::Provisional, "within the limit");
        world.host.with(|s| s.restarts.insert(unit.into(), count));
        world.updater(None).guard().await.unwrap();
        world.assert_consistent(Phase::RolledBack);
        assert_eq!(world.latest().reason.as_deref(), Some(reason));
    }
}

#[tokio::test]
async fn a_power_loss_while_provisional_rolls_back_before_edge_starts() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    world.host.power_loss();
    // The guard runs before Edge at boot.
    world.updater(None).guard().await.unwrap();
    assert_eq!(world.latest().reason.as_deref(), Some("rebooted_while_provisional"));
    world.host.boot_edge();
    world.assert_consistent(Phase::RolledBack);
}

#[tokio::test]
async fn rollback_removes_new_units_even_if_the_candidate_tree_is_lost() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    assert!(world.layout.unit_dir.join("tilecast-airplay.socket").is_file());
    std::fs::remove_dir_all(world.layout.version_dir("0.2.0")).unwrap();
    let transaction = world.updater(None).rollback("operator_requested").await.unwrap();
    assert_eq!(transaction.phase, Phase::RolledBack);
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
    assert!(!world.layout.unit_dir.join("tilecast-airplay.socket").exists());
    assert!(world.host.with(|s| s.log.iter().any(|entry| entry == "stop tilecast-airplay.socket")));
}

#[tokio::test]
async fn signed_candidates_cannot_install_host_or_guard_units() {
    for unit in ["sshd.service", "tilecast-edge-update-guard.service", "tilecast-airplay.socket.d/override.conf"] {
        let world = World::new();
        let candidate = world.candidate_with("0.2.0", None, |tree| {
            let path = tree.join("packaging/systemd").join(unit);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "[Unit]\n").unwrap();
        });
        assert_eq!(world.stage(&candidate).await.unwrap_err().reason_code(), "release_manifest_invalid");
        assert!(!world.layout.unit_dir.join(unit).exists());
        assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
    }
}

#[tokio::test]
async fn a_new_release_unit_cannot_overwrite_a_local_mask() {
    let world = World::new();
    world.staged("0.2.0").await;
    let unit = world.layout.unit_dir.join("tilecast-airplay.socket");
    std::os::unix::fs::symlink("/dev/null", &unit).unwrap();
    assert!(world.updater(None).activate("0.2.0").await.is_err());
    assert_eq!(std::fs::read_link(unit).unwrap(), std::path::Path::new("/dev/null"));
    assert!(world.store.load().unwrap().is_none());
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
}

#[tokio::test]
async fn activation_preserves_a_mask_added_after_the_intent() {
    let world = World::new();
    world.staged("0.2.0").await;
    let updater = world.updater(None);
    let intent = updater.begin_activation("0.2.0").await.unwrap();
    let unit = world.layout.unit_dir.join("tilecast-airplay.socket");
    std::os::unix::fs::symlink("/dev/null", &unit).unwrap();
    assert_eq!(updater.run_activation(intent).await.unwrap().phase, Phase::RolledBack);
    assert_eq!(std::fs::read_link(unit).unwrap(), std::path::Path::new("/dev/null"));
    assert!(world.host.is_active(EDGE_DAEMON));
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"));
}

#[tokio::test]
async fn auxiliary_stop_failure_restores_playback_and_retries_without_stopping_it() {
    let world = World::new();
    world.staged("0.2.0").await;
    let updater = world.updater(None);
    updater.activate("0.2.0").await.unwrap();
    let unit = "tilecast-airplay.service";
    world.host.with(|s| s.refuse_stop.insert(unit.into()));

    assert_eq!(updater.rollback("operator_requested").await.unwrap_err().reason_code(), "rollback_cleanup_pending");
    assert!(world.latest().rollback_cleanup_pending);
    assert_eq!(world.host.with(|s| s.running_version.clone()).as_deref(), Some("0.1.0"));
    assert!(world.layout.unit_dir.join(unit).exists());
    assert!(world.host.with(|s| s.guard_armed_for.is_some()));
    let log = world.host.with(|s| s.log.len());
    assert!(updater.guard().await.is_err(), "the persistent stop error keeps the guard armed");
    world.host.with(|s| s.refuse_stop.clear());
    updater.guard().await.unwrap();
    assert!(world.host.with(|s| !s.log[log..].iter().any(|event| event == "stop tilecast-edge.service")));
    world.assert_consistent(Phase::RolledBack);
}

#[tokio::test]
async fn a_signed_updater_prerequisite_is_checked_at_stage_and_activation() {
    let world = World::new();
    let candidate = world.candidate_with("0.3.0", Some("0.2.0"), |_| {});
    assert_eq!(world.stage(&candidate).await.unwrap_err().reason_code(), "update_bootstrap_required");
    // A previously staged tree cannot skip the check when current has rolled back.
    edge_release::install::stage_from_dir(&world.root.path().join("tree-0.3.0"), &world.layout, &world.signer.public())
        .unwrap();
    assert_eq!(
        world.updater_running("0.2.0", None).activate("0.3.0").await.unwrap_err().reason_code(),
        "update_bootstrap_required"
    );
    assert!(world.store.load().unwrap().is_none());

    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    world.updater(None).confirm("0.2.0").await.unwrap();
    // The previous helper can still be serving requests after confirmation.
    assert_eq!(world.stage(&candidate).await.unwrap_err().reason_code(), "update_bootstrap_required");
    assert_eq!(world.updater(None).activate("0.3.0").await.unwrap_err().reason_code(), "update_bootstrap_required");

    let restarted = world.updater_running("0.2.0", None);
    assert_eq!(
        restarted.stage(&candidate.artifact, &candidate.envelope, &candidate.signature).await.unwrap(),
        StageOutcome::AlreadyStaged { version: "0.3.0".into() }
    );
    assert_eq!(restarted.activate("0.3.0").await.unwrap().phase, Phase::Provisional);
}

#[tokio::test]
async fn a_forced_rollback_ends_the_window_and_a_retry_can_confirm() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    assert_eq!(world.updater(None).rollback("operator_requested").await.unwrap().phase, Phase::RolledBack);
    world.assert_consistent(Phase::RolledBack);
    assert_eq!(world.updater(None).rollback("operator_requested").await.unwrap().phase, Phase::RolledBack);

    // A retry of the same release activates it again.
    world.updater(None).activate("0.2.0").await.unwrap();
    world.updater(None).confirm("0.2.0").await.unwrap();
    world.assert_consistent(Phase::Confirmed);
    let error = world.updater(None).rollback("operator_requested").await.unwrap_err();
    assert_eq!(error.reason_code(), "already_confirmed", "confirmation ends the rollback window");
}

#[tokio::test]
async fn a_previous_release_that_refuses_the_newer_schema_is_reported_and_not_repaired() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.host.with(|s| s.behavior.insert("0.1.0".into(), Behavior::NewerSchemaRefused));
    world.updater(None).activate("0.2.0").await.unwrap();
    world.updater(None).rollback("candidate_safe_mode").await.unwrap();
    world.assert_consistent(Phase::RolledBack);
    assert!(world.latest().schema_incompatible, "the refusal is recorded");
    let view = world.updater(None).status().transaction.unwrap();
    assert!(view.schema_incompatible);
}

#[tokio::test]
async fn a_corrupt_previous_release_keeps_the_screen_running_and_the_rollback_open() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    std::fs::write(world.layout.version_dir("0.1.0").join("bin/tilecastd"), b"changed").unwrap();
    let error = world.updater(None).rollback("candidate_safe_mode").await.unwrap_err();
    assert_eq!(error.reason_code(), "previous_release_corrupt");
    assert_eq!(world.store.load().unwrap().unwrap().phase, Phase::RollbackIntent, "the guard keeps trying");
    assert!(
        world.host.is_active(EDGE_DAEMON) && world.host.is_active(EDGE_WEB) && world.host.is_active(EDGE_RENDERER),
        "never a dark screen"
    );
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.2.0"));
}

#[tokio::test]
async fn staging_refuses_bad_signatures_digests_space_and_downgrades() {
    let world = World::new();
    let candidate = world.candidate("0.2.0");

    // Bad outer signature.
    let forged = Signer::new().signature(&candidate.envelope);
    let error = world.updater(None).stage(&candidate.artifact, &candidate.envelope, &forged).await.unwrap_err();
    assert_eq!(error.reason_code(), "release_signature_invalid");

    // A request whose digest is not the envelope's.
    let error =
        world.updater(None).stage(&"0".repeat(64), &candidate.envelope, &candidate.signature).await.unwrap_err();
    assert_eq!(error.reason_code(), "artifact_mismatch");

    // The content-store object changed after tilecastd verified it.
    let digest = edge_protocol::Sha256Digest::parse(&candidate.artifact).unwrap();
    let object = world.cas_root.join("sha256").join(digest.fanout()).join(digest.to_hex());
    let mut bytes = std::fs::read(&object).unwrap();
    bytes[10] ^= 0xff;
    std::fs::write(&object, &bytes).unwrap();
    assert_eq!(world.stage(&candidate).await.unwrap_err().reason_code(), "artifact_digest_mismatch");
    assert!(!world.layout.version_dir("0.2.0").exists());
    assert_eq!(std::fs::read_dir(world.store.work_dir()).unwrap().count(), 0, "no private copy is kept");
    std::fs::remove_file(&object).unwrap();
    assert_eq!(world.stage(&candidate).await.unwrap_err().reason_code(), "artifact_not_downloaded");

    // Not enough space for the private copy.
    let mut tight = World::new();
    tight.reserve_bytes = u64::MAX / 4;
    let candidate = tight.candidate("0.2.0");
    assert_eq!(tight.stage(&candidate).await.unwrap_err().reason_code(), "insufficient_disk");

    // Not newer than the current release.
    let world = World::new();
    let older = world.candidate("0.0.5");
    assert_eq!(world.stage(&older).await.unwrap_err().reason_code(), "update_not_newer");
}

#[tokio::test]
async fn an_interrupted_stage_is_redone_and_a_durable_one_is_kept() {
    let world = World::new();
    // A stage that died while unpacking leaves only its staging directory.
    std::fs::create_dir_all(world.layout.install_root.join("0.2.0.staging/bin")).unwrap();
    std::fs::write(world.layout.install_root.join("0.2.0.staging/bin/tilecastd"), b"half").unwrap();
    let candidate = world.candidate("0.2.0");
    assert_eq!(world.stage(&candidate).await.unwrap(), StageOutcome::Staged { version: "0.2.0".into() });
    assert!(!world.layout.install_root.join("0.2.0.staging").exists());
    // Once the version directory exists, staging again is a verified no-op.
    assert_eq!(world.stage(&candidate).await.unwrap(), StageOutcome::AlreadyStaged { version: "0.2.0".into() });
    // A crash after the directory became durable and before activation
    // leaves a release that activates normally later.
    world.updater(None).activate("0.2.0").await.unwrap();
    world.updater(None).confirm("0.2.0").await.unwrap();
    world.assert_consistent(Phase::Confirmed);
}

#[tokio::test]
async fn activation_preflight_refuses_what_it_cannot_finish() {
    let world = World::new();
    assert_eq!(world.updater(None).activate("0.2.0").await.unwrap_err().reason_code(), "release_not_staged");
    assert_eq!(world.updater(None).activate("0.1.0").await.unwrap_err().reason_code(), "already_current");
    assert_eq!(world.updater(None).activate("../0.1.0").await.unwrap_err().reason_code(), "invalid_version");
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    world.staged("0.3.0").await;
    assert_eq!(world.updater(None).activate("0.3.0").await.unwrap_err().reason_code(), "transaction_open");
    assert!(world.host.with(|s| s.log.is_empty() || !s.log.last().unwrap().contains("0.3.0")));
}

#[tokio::test]
async fn the_request_handler_speaks_only_the_fixed_vocabulary() {
    let world = World::new();
    let updater = world.updater(None);
    let (response, continuation) = crate::server::handle(&updater, HelperRequest::Status {}).await;
    assert!(response.ok && continuation.is_none());
    assert_eq!(response.status.unwrap().current.unwrap().version_name, "0.1.0");

    let (response, _) = crate::server::handle(
        &updater,
        HelperRequest::Stage { artifact_sha256: "0".repeat(64), envelope: "!!".into(), signature: "!!".into() },
    )
    .await;
    assert_eq!(response.code, "invalid_request");
    let (response, _) = crate::server::handle(&updater, HelperRequest::Rollback { reason: "; rm -rf /".into() }).await;
    assert_eq!(response.code, "invalid_request");

    let candidate = world.candidate("0.2.0");
    let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    let (response, _) = crate::server::handle(
        &updater,
        HelperRequest::Stage {
            artifact_sha256: candidate.artifact.clone(),
            envelope: b64(&candidate.envelope),
            signature: b64(&candidate.signature),
        },
    )
    .await;
    assert_eq!((response.ok, response.code.as_str()), (true, "staged"));
    let (response, continuation) =
        crate::server::handle(&updater, HelperRequest::Activate { version_name: "0.2.0".into() }).await;
    assert_eq!(response.code, "activation_started");
    assert_eq!(current_version(&world.layout).as_deref(), Some("0.1.0"), "nothing runs differently yet");
    updater.run_activation(continuation.unwrap()).await.unwrap();
    let (response, _) = crate::server::handle(&updater, HelperRequest::Confirm { version_name: "0.2.0".into() }).await;
    assert_eq!(response.code, "confirmed");
    world.assert_consistent(Phase::Confirmed);
}

#[tokio::test]
async fn the_socket_serves_one_request_per_connection_and_refuses_disallowed_peers() {
    struct Allow(bool);
    impl crate::server::PeerPolicy for Allow {
        fn allow(&self, _stream: &tokio::net::UnixStream) -> Result<(), &'static str> {
            if self.0 { Ok(()) } else { Err("peer_not_allowed") }
        }
    }
    use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _};
    for (allowed, expected) in [(true, "status"), (false, "peer_not_allowed")] {
        let world = World::new();
        let path = world.root.path().join("update.sock");
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let client = async {
            let mut stream = tokio::net::UnixStream::connect(&path).await.unwrap();
            // A denied peer receives the refusal before the server reads a request.
            // Writing to that connection races the server closing it.
            if allowed {
                stream.write_all(b"{\"op\":\"status\"}\n").await.unwrap();
            }
            let mut line = String::new();
            tokio::io::BufReader::new(stream).read_line(&mut line).await.unwrap();
            serde_json::from_str::<edge_release::protocol::HelperResponse>(&line).unwrap()
        };
        let updater = world.updater(None);
        let policy = Allow(allowed);
        let server = crate::server::serve(listener, &updater, &policy, Duration::from_millis(300));
        let (response, ()) = tokio::join!(client, server);
        assert_eq!(response.code, expected);
    }
}

#[tokio::test]
async fn restarts_of_the_previous_daemon_do_not_raise_the_candidates_limit() {
    let world = World::new();
    world.staged("0.2.0").await;
    // The previous daemon crashed and was restarted before this update.
    world.host.with(|s| s.restarts.insert(EDGE_DAEMON.into(), 7));
    world.updater(None).activate("0.2.0").await.unwrap();
    world.host.with(|s| s.restarts.insert(EDGE_DAEMON.into(), 4));
    world.updater(None).guard().await.unwrap();
    world.assert_consistent(Phase::RolledBack);
    assert_eq!(world.latest().reason.as_deref(), Some("candidate_daemon_restarting"));
}

#[tokio::test]
async fn a_guard_tick_keeps_the_candidates_restart_count() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.updater(None).activate("0.2.0").await.unwrap();
    world.host.with(|s| s.restarts.insert(EDGE_DAEMON.into(), 2));
    world.updater(None).guard().await.unwrap();
    assert_eq!(world.store.load().unwrap().unwrap().phase, Phase::Provisional);
    assert_eq!(world.host.with(|s| s.restarts.get(EDGE_DAEMON).copied()), Some(2), "the guard did not restart it");
    world.host.with(|s| s.restarts.insert(EDGE_DAEMON.into(), 4));
    world.updater(None).guard().await.unwrap();
    world.assert_consistent(Phase::RolledBack);
}

#[tokio::test]
async fn a_candidate_unit_that_systemd_gave_up_on_is_rolled_back() {
    for (unit, reason) in [(EDGE_DAEMON, "candidate_daemon_failed"), (EDGE_RENDERER, "candidate_renderer_failed")] {
        let world = World::new();
        world.staged("0.2.0").await;
        world.updater(None).activate("0.2.0").await.unwrap();
        world.host.with(|s| {
            s.active.remove(unit);
            s.failed.insert(unit.into());
        });
        world.updater(None).guard().await.unwrap();
        world.assert_consistent(Phase::RolledBack);
        assert_eq!(world.latest().reason.as_deref(), Some(reason));
    }
}

#[tokio::test]
async fn a_guard_rollback_never_waits_for_the_previous_daemon() {
    let world = World::new();
    world.staged("0.2.0").await;
    world.host.with(|s| s.behavior.insert("0.1.0".into(), Behavior::Silent));
    world.updater(None).activate("0.2.0").await.unwrap();
    world.host.power_loss();
    let before = world.host.with(|s| s.boottime_ms);
    world.updater(None).guard().await.unwrap();
    assert_eq!(world.host.with(|s| s.boottime_ms), before, "the Edge units wait for the guard to exit");
    world.host.boot_edge();
    world.assert_consistent(Phase::RolledBack);
}

// ---- the 0.2.0 field workaround ------------------------------------------------

mod field_workaround {
    use super::*;
    use crate::field_workaround::Roots;
    use crate::field_workaround::tests::{FIXTURES, Machine, machine};
    use std::os::unix::fs::PermissionsExt as _;

    impl World {
        fn field(&self, machine: &Machine) -> Updater<'_, FakeHost> {
            self.updater(None).with_field_workaround(machine.roots.clone())
        }
    }

    fn assert_untouched(machine: &Machine, context: &str) {
        for (index, bytes) in FIXTURES.iter().enumerate() {
            assert_eq!(std::fs::read(machine.path(index)).unwrap(), *bytes, "{context}: file {index}");
            assert_eq!(std::fs::metadata(machine.path(index)).unwrap().permissions().mode() & 0o777, 0o644);
        }
    }

    #[tokio::test]
    async fn the_files_stay_through_the_provisional_window_and_go_only_after_confirmation() {
        let world = World::new();
        let machine = machine();
        machine.install_all();
        world.staged("0.2.0").await;
        world.updater(None).activate("0.2.0").await.unwrap();
        // The window is open: even the candidate's own helper leaves them.
        assert!(world.field(&machine).settle_field_workaround("0.2.0").await.unwrap().is_none());
        assert_untouched(&machine, "provisional");
        // Confirmation by the running helper (the previous release's helper
        // in production), which does not touch them either.
        world.updater(None).confirm("0.2.0").await.unwrap();
        assert_untouched(&machine, "just confirmed");
        // A helper that is not the current release's never acts.
        assert!(world.field(&machine).settle_field_workaround("0.1.0").await.unwrap().is_none());
        assert_untouched(&machine, "old helper");
        // The new release's helper does, once.
        let reloads = world.host.with(|s| s.reloads);
        let report = world.field(&machine).settle_field_workaround("0.2.0").await.unwrap().unwrap();
        assert_eq!(report.removed.len(), 5);
        for index in 0..5 {
            assert!(!machine.path(index).exists());
        }
        assert_eq!(world.host.with(|s| s.reloads), reloads + 1);
        world.assert_consistent(Phase::Confirmed);
    }

    #[tokio::test]
    async fn every_rollback_leaves_the_workaround_exactly_as_it_was() {
        for point in CrashPoint::ROLLBACK {
            for power_loss in [false, true] {
                let world = World::new();
                let machine = machine();
                machine.install_all();
                world.staged("0.2.0").await;
                world.updater(None).activate("0.2.0").await.unwrap();
                world.crash_during_rollback(point).await;
                world.recover(power_loss).await;
                world.assert_consistent(Phase::RolledBack);
                assert_untouched(&machine, &format!("{point:?} power loss {power_loss}"));
            }
        }
        // A candidate that never confirms is rolled back at its deadline.
        let world = World::new();
        let machine = machine();
        machine.install_all();
        world.staged("0.2.0").await;
        world.host.with(|s| s.behavior.insert("0.2.0".into(), Behavior::NoEvidence));
        world.updater(None).activate("0.2.0").await.unwrap();
        world.host.advance(Duration::from_secs(601));
        world.updater(None).guard().await.unwrap();
        world.assert_consistent(Phase::RolledBack);
        assert_untouched(&machine, "timeout");
        assert!(world.field(&machine).settle_field_workaround("0.2.0").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_migration_that_is_settling_blocks_the_cleanup() {
        let world = World::new();
        let machine = machine();
        machine.install_all();
        std::fs::create_dir_all(machine.roots.probation_file.parent().unwrap()).unwrap();
        std::fs::write(&machine.roots.probation_file, "").unwrap();
        assert!(world.field(&machine).settle_field_workaround("0.1.0").await.unwrap().is_none());
        assert_untouched(&machine, "probation");
        std::fs::remove_file(&machine.roots.probation_file).unwrap();
        let report = world.field(&machine).settle_field_workaround("0.1.0").await.unwrap().unwrap();
        assert_eq!(report.removed.len(), 5);
    }

    #[tokio::test]
    async fn an_unknown_override_is_reported_and_survives() {
        let world = World::new();
        let machine = machine();
        machine.install_all();
        let edited = b"[Service]\nEnvironment=MINE=1\n";
        machine.install(1, edited);
        let report = world.field(&machine).settle_field_workaround("0.1.0").await.unwrap().unwrap();
        assert_eq!(report.unknown_overrides.len(), 1);
        assert!(report.unknown_overrides[0].path.ends_with("tilecast-renderer.service.d/edge-0.2.0-field-fix.conf"));
        assert_eq!(std::fs::read(machine.path(1)).unwrap(), edited);
    }

    #[tokio::test]
    async fn without_roots_the_updater_never_touches_anything() {
        let world = World::new();
        assert!(world.updater(None).settle_field_workaround("0.1.0").await.unwrap().is_none());
        let _: Option<Roots> = None;
    }
}
