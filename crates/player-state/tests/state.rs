//! Migration, restart-safety and repository tests against real SQLite files.

use player_state::repo::manifests::{self, Binding, Stage, StoredManifest, Target};
use player_state::repo::{self, cas, daemon, installation_mismatch, playback_checkpoint, renderer};
use player_state::{Migration, OpenOptions, StateDb, StateError, latest_schema_version, migrate_with, open_connection};
use player_types::capability::{Capability, CapabilityId, CapabilityState};
use player_types::{InstallationId, PlayerId, ScreenId, Sha256Digest, Timestamp};

fn now() -> Timestamp {
    Timestamp::parse("2026-09-22T19:00:00Z").expect("time")
}

fn temp_db() -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("state.db");
    (dir, path)
}

#[test]
fn fresh_database_migrates_and_reopens_idempotently() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let version = db.run_blocking(|c| player_state::schema_version(c)).expect("version");
    assert_eq!(version, latest_schema_version());
    let mode: String = db.run_blocking(|c| Ok(c.query_row("PRAGMA journal_mode", [], |r| r.get(0))?)).expect("pragma");
    assert_eq!(mode, "wal");
    let sync: i64 = db.run_blocking(|c| Ok(c.query_row("PRAGMA synchronous", [], |r| r.get(0))?)).expect("pragma");
    assert_eq!(sync, 2, "synchronous = FULL");
    drop(db);
    let reopened = StateDb::open(&path, OpenOptions { integrity_check: true }).expect("reopen");
    assert_eq!(reopened.run_blocking(|c| player_state::schema_version(c)).expect("version"), latest_schema_version());
}

#[test]
fn newer_schema_is_refused_not_rewritten() {
    let (_dir, path) = temp_db();
    drop(StateDb::open(&path, OpenOptions::default()).expect("open"));
    {
        let connection = rusqlite::Connection::open(&path).expect("raw open");
        connection
            .execute("INSERT INTO schema_migrations (version, name, applied_at_ms) VALUES (99, 'future', 0)", [])
            .expect("insert");
    }
    match StateDb::open(&path, OpenOptions::default()) {
        Err(StateError::NewerSchema { found: 99, .. }) => {}
        other => panic!("expected NewerSchema, got {other:?}"),
    }
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    let tables: i64 = connection
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'daemon_state'", [], |r| r.get(0))
        .expect("query");
    assert_eq!(tables, 1, "existing data untouched");
}

#[test]
fn failed_migration_rolls_back_completely() {
    let (_dir, path) = temp_db();
    let connection = open_connection(&path, OpenOptions::default()).expect("open");
    let latest = latest_schema_version();
    let mut broken: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    broken.push(Migration {
        version: latest + 1,
        name: "broken",
        sql: "CREATE TABLE half_done (id INTEGER); THIS IS NOT SQL;",
    });
    let error = migrate_with(&connection, &broken).expect_err("migration fails");
    assert!(matches!(error, StateError::Migration { version, .. } if version == latest + 1));
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest);
    let half: i64 = connection
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'half_done'", [], |r| r.get(0))
        .expect("query");
    assert_eq!(half, 0, "partial DDL rolled back");
}

#[test]
fn garbage_file_is_an_error_and_is_left_in_place() {
    let (_dir, path) = temp_db();
    std::fs::write(&path, vec![0x42u8; 8192]).expect("write garbage");
    assert!(StateDb::open(&path, OpenOptions { integrity_check: true }).is_err());
    assert_eq!(std::fs::read(&path).expect("read").len(), 8192, "never recreated");
}

#[test]
fn restart_cycles_track_clean_and_unclean_shutdowns() {
    let (_dir, path) = temp_db();
    for cycle in 0..200u64 {
        let db = StateDb::open(&path, OpenOptions { integrity_check: cycle % 50 == 0 }).expect("open");
        let record = db.run_blocking(|c| daemon::record_start(c, now(), "0.1.0")).expect("start");
        assert_eq!(record.boot_count, cycle + 1);
        // Every third run "crashes" without a clean shutdown.
        let crashed_previous = cycle > 0 && (cycle - 1) % 3 == 2;
        assert_eq!(record.previous_run_unclean, crashed_previous, "cycle {cycle}");
        if cycle % 3 != 2 {
            db.run_blocking(|c| daemon::record_clean_shutdown(c, now())).expect("shutdown");
            db.checkpoint().expect("checkpoint");
        }
    }
}

#[test]
fn player_identity_is_immutable() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let first: PlayerId = "1f0c3c9e-7d2a-4b6e-9a51-0c8f2e4d6b7a".parse().expect("id");
    let second: PlayerId = "2f0c3c9e-7d2a-4b6e-9a51-0c8f2e4d6b7a".parse().expect("id");
    db.run_blocking(|c| daemon::set_player_identity(c, first, daemon::PlayerIdentitySource::LegacyImport, now()))
        .expect("set");
    db.run_blocking(|c| daemon::set_player_identity(c, first, daemon::PlayerIdentitySource::LegacyImport, now()))
        .expect("idempotent");
    assert!(
        db.run_blocking(|c| daemon::set_player_identity(c, second, daemon::PlayerIdentitySource::Generated, now()))
            .is_err()
    );
}

#[test]
fn capability_revision_moves_only_on_material_change() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let make =
        |state, at: Timestamp| vec![Capability::new(CapabilityId::new("audio.pipewire").expect("id"), state, at)];
    let (first, changed) = db
        .run_blocking(|c| repo::capabilities::replace(c, make(CapabilityState::Available, now()), now()))
        .expect("replace");
    assert_eq!((first.revision, changed), (1, true));
    let later = now().saturating_add(time_minutes(5));
    let (same, changed) = db
        .run_blocking(|c| repo::capabilities::replace(c, make(CapabilityState::Available, later), later))
        .expect("replace");
    assert_eq!((same.revision, changed), (1, false));
    let (next, changed) = db
        .run_blocking(|c| repo::capabilities::replace(c, make(CapabilityState::Degraded, later), later))
        .expect("replace");
    assert_eq!((next.revision, changed), (2, true));
    let loaded = db.run_blocking(|c| repo::capabilities::load(c)).expect("load").expect("stored");
    assert_eq!(loaded.snapshot.capabilities[0].state, CapabilityState::Degraded);
}

fn time_minutes(minutes: i64) -> ::time::Duration {
    ::time::Duration::minutes(minutes)
}

#[test]
fn pinned_objects_are_never_eviction_candidates() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let a = Sha256Digest::of(b"a");
    let b = Sha256Digest::of(b"b");
    for (digest, age) in [(a, 1), (b, 2)] {
        let record = cas::ObjectRecord {
            sha256: digest,
            size_bytes: 1,
            domain: cas::Domain::Media,
            content_type: None,
            source_kind: cas::SourceKind::Origin,
            verify_state: cas::VerifyState::Verified,
            verified_at: now(),
            created_at: now(),
            last_accessed_at: Timestamp::from_unix_seconds(age).expect("time"),
        };
        db.run_blocking(|c| cas::put_object(c, &record)).expect("put");
    }
    db.run_blocking(|c| cas::replace_pins(c, cas::PinReason::ActivePresentation, "activation-1", &[a], now()))
        .expect("pin");
    let candidates = db.run_blocking(|c| cas::eviction_candidates(c, 10)).expect("candidates");
    assert_eq!(candidates.iter().map(|o| o.sha256).collect::<Vec<_>>(), vec![b]);
    let usage = db.run_blocking(|c| cas::usage(c)).expect("usage");
    assert_eq!((usage.object_count, usage.used_bytes, usage.pinned_bytes), (2, 2, 1));
}

#[test]
fn unpinned_delete_keeps_an_object_pinned_after_selection() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let a = Sha256Digest::of(b"a");
    let record = cas::ObjectRecord {
        sha256: a,
        size_bytes: 1,
        domain: cas::Domain::Media,
        content_type: None,
        source_kind: cas::SourceKind::Origin,
        verify_state: cas::VerifyState::Verified,
        verified_at: now(),
        created_at: now(),
        last_accessed_at: now(),
    };
    db.run_blocking(|c| cas::put_object(c, &record)).expect("put");
    // Eviction selected the object while it was unpinned; a pin then commits.
    assert!(!db.run_blocking(|c| cas::is_pinned(c, &a)).expect("check"));
    db.run_blocking(|c| cas::replace_pins(c, cas::PinReason::ActivePresentation, "activation-1", &[a], now()))
        .expect("pin");
    assert!(!db.run_blocking(|c| cas::delete_unpinned_object(c, &a)).expect("delete"));
    assert_eq!(db.run_blocking(|c| cas::usage(c)).expect("usage").object_count, 1);
    db.run_blocking(|c| cas::replace_pins(c, cas::PinReason::ActivePresentation, "activation-1", &[], now()))
        .expect("unpin");
    assert!(db.run_blocking(|c| cas::delete_unpinned_object(c, &a)).expect("delete"));
    assert_eq!(db.run_blocking(|c| cas::usage(c)).expect("usage").object_count, 0);
}

#[test]
fn outbox_is_bounded_oldest_first_with_counters() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    use repo::outbox::{MAX_ROWS, MAX_TELEMETRY_ROWS, OutboxKind, enqueue_activity, enqueue_telemetry, pending, stats};
    let id = |i: i64| format!("{:08x}-0000-4000-8000-{:012x}", i, i);
    // Telemetry keeps only its share of the bound, oldest dropped.
    for i in 0..(MAX_TELEMETRY_ROWS + 5) {
        db.run_blocking(|c| enqueue_telemetry(c, &id(100_000 + i), "{}", now())).expect("telemetry");
    }
    // Activity sequences are allocated in the same transaction and never reused.
    let mut sequences = vec![];
    for i in 0..(MAX_ROWS + 7) {
        let sequence = db
            .run_blocking(|c| enqueue_activity(c, &id(i), now(), |seq| format!("{{\"sequence\":{seq}}}")))
            .expect("activity");
        sequences.push(sequence);
    }
    assert_eq!(sequences.first(), Some(&1));
    assert!(sequences.windows(2).all(|w| w[1] == w[0] + 1));
    let total: i64 =
        db.run_blocking(|c| Ok(c.query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))?)).expect("count");
    assert_eq!(total, MAX_ROWS);
    let stats = db.run_blocking(|c| stats(c)).expect("stats");
    assert_eq!(stats.dropped_telemetry, MAX_TELEMETRY_ROWS as u64 + 5, "every telemetry row went before activity");
    assert_eq!(stats.dropped_activity, 7);
    let oldest = db.run_blocking(|c| pending(c, OutboxKind::ActivityEvent, 1)).expect("pending");
    assert_eq!(oldest[0].body, "{\"sequence\":8}", "the oldest activity rows were dropped first");
    // The sequence survives a reopen.
    drop(db);
    let db = StateDb::open(&path, OpenOptions::default()).expect("reopen");
    let next = db.run_blocking(|c| enqueue_activity(c, &id(9_999), now(), |seq| seq.to_string())).expect("again");
    assert_eq!(next, MAX_ROWS + 8);
}

#[test]
fn outbox_evicts_new_telemetry_before_older_activity_when_full() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    use repo::outbox::{MAX_ROWS, OutboxKind, enqueue_activity, enqueue_telemetry, pending, stats};
    let id = |i: i64| format!("{:08x}-0000-4000-8000-{:012x}", i, i);

    for i in 0..MAX_ROWS {
        db.run_blocking(|c| enqueue_activity(c, &id(i), now(), |seq| format!("{{\"sequence\":{seq}}}")))
            .expect("activity");
    }
    db.run_blocking(|c| enqueue_telemetry(c, &id(100_000), "{}", now())).expect("telemetry");

    let stats = db.run_blocking(|c| stats(c)).expect("stats");
    assert_eq!(stats.queued_activity, MAX_ROWS as u64);
    assert_eq!(stats.queued_telemetry, 0);
    assert_eq!(stats.dropped_activity, 0);
    assert_eq!(stats.dropped_telemetry, 1);
    let oldest = db.run_blocking(|c| pending(c, OutboxKind::ActivityEvent, 1)).expect("pending");
    assert_eq!(oldest[0].body, "{\"sequence\":1}");
}

#[tokio::test]
async fn async_access_runs_on_blocking_pool() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let record = db
        .run(|c| daemon::record_start(c, Timestamp::from_unix_seconds(1).expect("time"), "0.1.0"))
        .await
        .expect("start");
    assert!(record.first_start);
}

fn binding() -> Binding {
    Binding {
        installation_id: InstallationId::from_uuid(uuid::Uuid::new_v4()),
        screen_id: ScreenId::from_uuid(uuid::Uuid::new_v4()),
        server_url: "https://signage.example".to_owned(),
    }
}

fn target(db: &StateDb, binding: &Binding, digest: Sha256Digest, version: i64) {
    let target = Target {
        binding: binding.clone(),
        digest,
        version,
        etag: format!("\"{}\"", digest.to_hex()),
        document: serde_json::json!({"manifestVersion": version}),
        fetched_at: now(),
    };
    assert!(db.run_blocking(move |c| manifests::put_target(c, &target)).expect("target"));
}

fn stored(binding: &Binding, digest: Sha256Digest, version: i64) -> StoredManifest {
    StoredManifest {
        binding: binding.clone(),
        digest,
        version,
        document: serde_json::json!({"manifestVersion": version}),
        stored_at: now(),
    }
}

#[test]
fn prepared_manifest_survives_restart_and_promotes_without_losing_previous() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let binding = binding();
    let (a, b) = (Sha256Digest::of(b"a"), Sha256Digest::of(b"b"));
    let first = stored(&binding, a, 7);
    let pending = first.clone();
    assert!(!db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap(), "not the target yet");
    target(&db, &binding, a, 7);
    let pending = first.clone();
    assert!(db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap());
    drop(db);
    let db = StateDb::open(&path, OpenOptions { integrity_check: true }).expect("reopen");
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Active, &binding)).unwrap(), None);
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Pending, &binding)).unwrap(), Some(first.clone()));
    let promote = binding.clone();
    assert!(db.run_blocking(move |c| manifests::promote_pending(c, &promote, &a)).unwrap());

    let second = stored(&binding, b, 8);
    target(&db, &binding, b, 8);
    let pending = second.clone();
    assert!(db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap());
    let promote = binding.clone();
    assert!(!db.run_blocking(move |c| manifests::promote_pending(c, &promote, &a)).unwrap(), "wrong digest");
    let promote = binding.clone();
    assert!(db.run_blocking(move |c| manifests::promote_pending(c, &promote, &b)).unwrap());
    drop(db);
    let reopened = StateDb::open(&path, OpenOptions { integrity_check: true }).expect("reopen again");
    assert_eq!(reopened.run_blocking(|c| manifests::get_for(c, Stage::Active, &binding)).unwrap(), Some(second));
    assert_eq!(reopened.run_blocking(|c| manifests::get_for(c, Stage::Previous, &binding)).unwrap(), Some(first));
    assert_eq!(reopened.run_blocking(|c| manifests::get_for(c, Stage::Pending, &binding)).unwrap(), None);
}

#[test]
fn superseded_preparation_can_never_become_active() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let binding = binding();
    let (b, c_digest) = (Sha256Digest::of(b"b"), Sha256Digest::of(b"c"));
    target(&db, &binding, b, 5);
    let prepared = stored(&binding, b, 5);
    assert!(db.run_blocking(move |c| manifests::put_pending_for_target(c, &prepared)).unwrap());
    // C becomes the server's answer before B is confirmed.
    target(&db, &binding, c_digest, 6);
    let promote = binding.clone();
    assert!(!db.run_blocking(move |c| manifests::promote_pending(c, &promote, &b)).unwrap());
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Active, &binding)).unwrap(), None);
    let late = stored(&binding, b, 5);
    assert!(!db.run_blocking(move |c| manifests::put_pending_for_target(c, &late)).unwrap(), "late preparation");
    let discard = binding.clone();
    assert!(db.run_blocking(move |c| manifests::discard_pending(c, &discard, &b)).unwrap());
}

#[test]
fn cached_manifest_is_bound_to_one_screen_and_server() {
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let binding = binding();
    let digest = Sha256Digest::of(b"active");
    target(&db, &binding, digest, 10);
    let active = stored(&binding, digest, 10);
    let pending = active.clone();
    db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap();
    let promote = binding.clone();
    db.run_blocking(move |c| manifests::promote_pending(c, &promote, &digest)).unwrap();
    let stale = Target {
        binding: binding.clone(),
        digest: Sha256Digest::of(b"stale"),
        version: 9,
        etag: "\"stale\"".to_owned(),
        document: serde_json::json!({}),
        fetched_at: now(),
    };
    // A restored server database answers with a lower version. It is still
    // the server's current manifest, so it becomes the target, prepares and
    // promotes like any other; the committed presentation stays until then.
    assert!(db.run_blocking(move |c| manifests::put_target(c, &stale)).unwrap(), "a restored server is the target");
    let restored = stored(&binding, Sha256Digest::of(b"stale"), 9);
    assert!(db.run_blocking(move |c| manifests::put_pending_for_target(c, &restored)).unwrap());
    let lookup = binding.clone();
    assert_eq!(db.run_blocking(move |c| manifests::get_for(c, Stage::Active, &lookup)).unwrap().unwrap().version, 10);
    let promote = binding.clone();
    let restored = Sha256Digest::of(b"stale");
    assert!(db.run_blocking(move |c| manifests::promote_pending(c, &promote, &restored)).unwrap());
    let lookup = binding.clone();
    assert_eq!(db.run_blocking(move |c| manifests::get_for(c, Stage::Active, &lookup)).unwrap().unwrap().version, 9);
    let foreign = Binding { screen_id: ScreenId::from_uuid(uuid::Uuid::new_v4()), ..binding.clone() };
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Active, &foreign)).unwrap(), None);
    let foreign = Binding { server_url: "https://other.example".to_owned(), ..binding.clone() };
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Active, &foreign)).unwrap(), None);
    let foreign = Binding { installation_id: InstallationId::from_uuid(uuid::Uuid::new_v4()), ..binding.clone() };
    assert_eq!(db.run_blocking(|c| manifests::get_for(c, Stage::Active, &foreign)).unwrap(), None);
    assert_eq!(db.run_blocking(move |c| manifests::target(c, &foreign)).unwrap(), None);
}

#[test]
fn activation_trials_are_bound_to_the_pending_digest_and_cleared_with_it() {
    use manifests::TrialState;
    let (_dir, path) = temp_db();
    let db = StateDb::open(&path, OpenOptions::default()).expect("open");
    let binding = binding();
    let (a, b) = (Sha256Digest::of(b"a"), Sha256Digest::of(b"b"));
    let at = |seconds| Timestamp::from_unix_seconds(seconds).expect("time");
    let (trial_binding, begin) = (binding.clone(), binding.clone());
    assert!(!db.run_blocking(move |c| manifests::begin_trial(c, &begin, &a, at(1))).unwrap(), "no pending yet");
    target(&db, &binding, a, 1);
    let pending = stored(&binding, a, 1);
    db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap();
    let begin = binding.clone();
    assert!(db.run_blocking(move |c| manifests::begin_trial(c, &begin, &a, at(1))).unwrap());
    let read = || {
        let binding = trial_binding.clone();
        db.run_blocking(move |c| manifests::trial(c, &binding)).unwrap()
    };
    let running = read().unwrap();
    assert_eq!((running.state, running.failures, running.started_at), (TrialState::Running, 0, Some(at(1))));
    let fail = binding.clone();
    assert_eq!(
        db.run_blocking(move |c| manifests::fail_trial(c, &fail, &a, "trial_interrupted", at(61))).unwrap(),
        Some(1)
    );
    let failed = read().unwrap();
    assert_eq!(
        (failed.state, failed.retry_at, failed.reason.as_deref()),
        (TrialState::Failed, Some(at(61)), Some("trial_interrupted"))
    );
    // A suspension only stops a running trial; it never forgives a failure.
    let suspend = binding.clone();
    db.run_blocking(move |c| manifests::suspend_trial(c, &suspend, &a)).unwrap();
    assert_eq!(read().unwrap().state, TrialState::Failed);
    let begin = binding.clone();
    assert!(db.run_blocking(move |c| manifests::begin_trial(c, &begin, &a, at(70))).unwrap());
    let suspend = binding.clone();
    db.run_blocking(move |c| manifests::suspend_trial(c, &suspend, &a)).unwrap();
    let suspended = read().unwrap();
    assert_eq!((suspended.state, suspended.failures), (TrialState::Idle, 1), "failures survive a suspension");
    // Another binding never sees the row; a replacement pending drops it.
    let foreign = Binding { server_url: "https://other.example".to_owned(), ..binding.clone() };
    assert_eq!(db.run_blocking(move |c| manifests::trial(c, &foreign)).unwrap(), None);
    target(&db, &binding, b, 2);
    let replacement = stored(&binding, b, 2);
    db.run_blocking(move |c| manifests::put_pending_for_target(c, &replacement)).unwrap();
    assert_eq!(read(), None, "a new pending digest starts without the old failures");
    let begin = binding.clone();
    assert!(db.run_blocking(move |c| manifests::begin_trial(c, &begin, &b, at(80))).unwrap());
    let promote = binding.clone();
    assert!(db.run_blocking(move |c| manifests::promote_pending(c, &promote, &b)).unwrap());
    assert_eq!(read(), None, "promotion commits the trial in the same transaction");
    // Discarding a stale pending removes its trial too.
    let c_digest = Sha256Digest::of(b"c");
    target(&db, &binding, c_digest, 3);
    let pending = stored(&binding, c_digest, 3);
    db.run_blocking(move |c| manifests::put_pending_for_target(c, &pending)).unwrap();
    let fail = binding.clone();
    db.run_blocking(move |c| manifests::fail_trial(c, &fail, &c_digest, "renderer_refused", at(90))).unwrap();
    let discard = binding.clone();
    assert!(db.run_blocking(move |c| manifests::discard_pending(c, &discard, &c_digest)).unwrap());
    assert_eq!(read(), None);
}

#[test]
fn migration_7_drops_noise_history_and_keeps_presentation_network_state() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    // Simulate a device last migrated at version 6, with leftover meter rows.
    let v6: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 6)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v6).expect("migrate to v6");
    connection
        .execute(
            "INSERT INTO noise_history (started_at_ms, average_level, peak_level, monitored_ms, warning_ms, loud_ms, trigger_count) VALUES (0, 1.0, 2.0, 10000, 0, 0, 0)",
            [],
        )
        .expect("seed leftover row");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    let noise: i64 = connection
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'noise_history'", [], |r| r.get(0))
        .expect("query");
    assert_eq!(noise, 0, "noise_history is gone");
    let network: i64 = connection
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'presentation_network_state'", [], |r| r.get(0))
        .expect("query");
    assert_eq!(network, 1, "presentation_network_state survives");
}

#[test]
fn migration_8_keeps_cas_rows_and_admits_widget_bundles() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    // Simulate a device last migrated at version 7 with a cached object.
    let v7: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 7)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v7).expect("migrate to v7");
    let media = "ab".repeat(32);
    connection
        .execute(
            "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 12, 'media', 'image/png', 'origin', 'verified', 1, 1, 1)",
            [&media],
        )
        .expect("seed cached object");
    assert!(
        connection
            .execute(
                "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 4, 'widget_bundle', 'text/javascript', 'origin', 'verified', 1, 1, 1)",
                ["cd".repeat(32)],
            )
            .is_err(),
        "v7 rejects the new domain"
    );
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    let domain: String = connection
        .query_row("SELECT domain FROM cas_objects WHERE sha256 = ?1", [&media], |r| r.get(0))
        .expect("cached object survives");
    assert_eq!(domain, "media");
    connection
        .execute(
            "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 4, 'widget_bundle', 'text/javascript', 'origin', 'verified', 1, 1, 1)",
            ["cd".repeat(32)],
        )
        .expect("v8 admits widget bundles");
}

#[test]
fn migration_10_adds_playback_checkpoint_and_round_trips() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    // Simulate a device last migrated at version 9.
    let v9: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 9)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v9).expect("migrate to v9");
    assert!(playback_checkpoint::get(&connection).is_err(), "no checkpoint table at v9");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    assert_eq!(playback_checkpoint::get(&connection).expect("read"), None);
    let checkpoint = playback_checkpoint::PlaybackCheckpoint {
        installation_id: "installation".into(),
        screen_id: "screen".into(),
        server_url: "https://tilecast.example".into(),
        manifest_version: 3,
        manifest_digest: "ab".repeat(32),
        playlist_id: "playlist".into(),
        item_id: "item-2".into(),
        presented_at: now(),
        updated_at: now(),
    };
    playback_checkpoint::put(&connection, &checkpoint).expect("store");
    assert_eq!(playback_checkpoint::get(&connection).expect("reread"), Some(checkpoint));
    playback_checkpoint::clear(&connection).expect("clear");
    assert_eq!(playback_checkpoint::get(&connection).expect("read cleared"), None);
}

#[test]
fn migration_9_keeps_renderer_state_and_records_last_restart() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    // Simulate a device last migrated at version 8 with supervision state.
    let v8: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 8)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v8).expect("migrate to v8");
    connection
        .execute("INSERT INTO renderer_state (id, restart_count, safe_mode, updated_at_ms) VALUES (1, 7, 0, 1)", [])
        .expect("seed supervision state");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    let record = renderer::get(&connection).expect("read record");
    assert_eq!(record.restart_count, 7);
    assert_eq!(record.last_restart_at, None);
    assert_eq!(record.last_restart_reason, None);
    let restarted = renderer::RendererRecord {
        restart_count: 8,
        last_restart_at: Timestamp::from_unix_millis(1_700_000_000_000),
        last_restart_reason: Some("recovery".into()),
        ..record
    };
    renderer::put(&connection, &restarted, now()).expect("store restart");
    let round_tripped = renderer::get(&connection).expect("reread record");
    assert_eq!(round_tripped, restarted);
}

#[test]
fn migration_11_adds_installation_mismatch_and_round_trips() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    let v10: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 10)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v10).expect("migrate to v10");
    assert!(installation_mismatch::get(&connection).is_err(), "no mismatch table at v10");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    let mismatch = installation_mismatch::InstallationMismatch {
        server_url: "https://tilecast.example".into(),
        expected_installation_id: "expected".into(),
        actual_installation_id: "actual".into(),
        detected_at: now(),
        last_contact_at: Some(now()),
        quarantined_cas_dir: Some("cas-quarantined-1".into()),
        quarantined_partial_dir: None,
        quarantine_complete: false,
    };
    installation_mismatch::put(&connection, &mismatch).expect("store");
    assert_eq!(installation_mismatch::get(&connection).expect("reread"), Some(mismatch.clone()));
    // Completing the quarantine rewrites the same row with the flag set.
    let complete = installation_mismatch::InstallationMismatch { quarantine_complete: true, ..mismatch };
    installation_mismatch::put(&connection, &complete).expect("complete");
    assert_eq!(installation_mismatch::get(&connection).expect("reread complete"), Some(complete));
    installation_mismatch::clear(&connection).expect("clear");
    assert_eq!(installation_mismatch::get(&connection).expect("read cleared"), None);
}

#[test]
fn unpair_clear_forgets_binding_outbox_and_config() {
    use player_state::repo::{binding, config, outbox};
    let (_dir, path) = temp_db();
    let mut connection = rusqlite::Connection::open(&path).expect("raw open");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    let bound = player_state::repo::manifests::Binding {
        installation_id: player_types::InstallationId::from_uuid(uuid::Uuid::from_u128(1)),
        screen_id: player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(2)),
        server_url: "https://tilecast.example".into(),
    };
    binding::put(&connection, &edge_state_binding(&bound), now()).expect("bind");
    outbox::enqueue_telemetry(&mut connection, "12345678-1234-1234-1234-1234567890ab", "{}", now()).expect("queue");
    outbox::set_open_sessions(&connection, Some("[]")).expect("sessions");
    binding::clear(&connection).expect("clear binding");
    outbox::clear_all(&connection).expect("clear outbox");
    config::clear_all(&connection).expect("clear config");
    assert!(binding::get(&connection).expect("read binding").is_none());
    let stats = outbox::stats(&connection).expect("stats");
    assert_eq!((stats.queued_activity, stats.queued_telemetry), (0, 0));
    assert_eq!(outbox::open_sessions(&connection).expect("sessions"), None);
}

fn edge_state_binding(bound: &player_state::repo::manifests::Binding) -> player_state::repo::binding::ServerBinding {
    player_state::repo::binding::ServerBinding {
        installation_id: bound.installation_id,
        screen_id: Some(bound.screen_id),
        server_url: bound.server_url.clone(),
        organization_name: None,
        screen_name: None,
        credential_state: player_state::repo::binding::CredentialState::Stored,
        identity_verified_at: None,
        bound_at: now(),
    }
}

#[test]
fn migration_12_keeps_cas_rows_and_admits_widget_frames() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(&path).expect("raw open");
    // Simulate a device last migrated at version 11 with cached objects.
    let v11: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .take_while(|m| m.version <= 11)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &v11).expect("migrate to v11");
    let media = "ab".repeat(32);
    let bundle = "cd".repeat(32);
    connection
        .execute(
            "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 12, 'media', 'image/png', 'origin', 'verified', 1, 1, 1)",
            [&media],
        )
        .expect("seed cached object");
    connection
        .execute(
            "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 4, 'widget_bundle', 'text/javascript', 'origin', 'verified', 1, 1, 1)",
            [&bundle],
        )
        .expect("seed cached bundle");
    assert!(
        connection
            .execute(
                "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 4, 'widget_frame', 'text/html', 'origin', 'verified', 1, 1, 1)",
                ["ef".repeat(32)],
            )
            .is_err(),
        "v11 rejects the new domain"
    );
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), latest_schema_version());
    for (sha, domain) in [(&media, "media"), (&bundle, "widget_bundle")] {
        let kept: String = connection
            .query_row("SELECT domain FROM cas_objects WHERE sha256 = ?1", [sha], |r| r.get(0))
            .expect("cached object survives");
        assert_eq!(kept, domain);
    }
    connection
        .execute(
            "INSERT INTO cas_objects (sha256, size_bytes, domain, content_type, source_kind, verify_state, verified_at_ms, created_at_ms, last_accessed_at_ms) VALUES (?1, 4, 'widget_frame', 'text/html', 'origin', 'verified', 1, 1, 1)",
            ["ef".repeat(32)],
        )
        .expect("v12 admits widget frames");
}

#[test]
fn migration_15_keeps_pending_update_signatures_and_admits_mldsa() {
    let (_dir, path) = temp_db();
    let connection = rusqlite::Connection::open(path).unwrap();
    let migrations: Vec<_> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &migrations[..14]).unwrap();
    connection
        .execute(
            "INSERT INTO update_jobs (deployment_id, release_id, command_id, expected_version_code,
         expected_artifact_sha256, installation_mode, state, envelope_signature, created_at_ms, updated_at_ms)
         VALUES (?1, ?1, ?1, 1, ?2, 'install_now', 'downloaded', CAST('old' AS BLOB), 1, 1)",
            ["d".repeat(36), "a".repeat(64)],
        )
        .unwrap();
    migrate_with(&connection, &migrations).unwrap();
    let (state, signature): (String, Vec<u8>) = connection
        .query_row("SELECT state, envelope_signature FROM update_jobs", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(state, "downloaded");
    assert_eq!(signature, b"old");
    connection.execute("UPDATE update_jobs SET envelope_signature = zeroblob(4422)", []).unwrap();
    assert!(connection.execute("UPDATE update_jobs SET envelope_signature = zeroblob(4609)", []).is_err());
}

/// v13 to v14 adds the AirPlay session row without touching other tables;
/// the row keeps one session, never shows its secrets in `Debug`, and a stop
/// that began cannot be undone by a late update for the same session.
#[test]
fn external_presentation_row_lifecycle() {
    use player_state::repo::external_presentation::{self, ExternalPresentation, SessionState};
    let dir = tempfile::tempdir().expect("tempdir");
    let connection = rusqlite::Connection::open(dir.path().join("state.db")).expect("open");
    let through_13: Vec<Migration> = player_state::MIGRATIONS
        .iter()
        .filter(|m| m.version <= 13)
        .map(|m| Migration { version: m.version, name: m.name, sql: m.sql })
        .collect();
    migrate_with(&connection, &through_13).expect("migrate to v13");
    assert!(external_presentation::get(&connection).is_err(), "v13 has no session table");
    let owned: Vec<Migration> =
        player_state::MIGRATIONS.iter().map(|m| Migration { version: m.version, name: m.name, sql: m.sql }).collect();
    migrate_with(&connection, &owned).expect("migrate to latest");
    assert_eq!(player_state::schema_version(&connection).expect("version"), player_state::latest_schema_version());
    assert_eq!(external_presentation::get(&connection).expect("get"), None);

    let session = ExternalPresentation {
        session_id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301".into(),
        receiver_name: "Lobby".into(),
        pin: "0000".into(),
        device_id: "02:00:00:00:00:01".into(),
        profile: "1080p30".into(),
        audio_mode: "gateway_only".into(),
        presentation_network_id: None,
        expires_at_ms: 2_000,
        state: SessionState::Prepared,
        stop_reason: None,
    };
    external_presentation::put(&connection, &session, 1_000).expect("put");
    assert_eq!(external_presentation::get(&connection).expect("get").as_ref(), Some(&session));
    let debug = format!("{session:?}");
    assert!(!debug.contains("0000") && !debug.contains("02:00:00:00:00:01"), "{debug}");

    assert!(!external_presentation::set_state(&connection, "other", SessionState::Started, None, 1_100).expect("set"));
    assert!(
        external_presentation::set_state(&connection, &session.session_id, SessionState::Started, None, 1_100)
            .expect("set")
    );
    assert!(
        external_presentation::set_state(
            &connection,
            &session.session_id,
            SessionState::Stopping,
            Some("expired"),
            1_200
        )
        .expect("set")
    );
    assert!(
        !external_presentation::set_state(&connection, &session.session_id, SessionState::Started, None, 1_300)
            .expect("set"),
        "a stop that began is never undone"
    );
    let stored = external_presentation::get(&connection).expect("get").expect("row");
    assert_eq!((stored.state, stored.stop_reason.as_deref()), (SessionState::Stopping, Some("expired")));
    assert!(external_presentation::delete(&connection, &session.session_id).expect("delete"));
    assert!(!external_presentation::delete(&connection, &session.session_id).expect("delete"));
    assert_eq!(external_presentation::get(&connection).expect("get"), None);
    let mut bad = session.clone();
    bad.pin = "00000".into();
    assert!(external_presentation::put(&connection, &bad, 1_000).is_err(), "the schema checks the PIN length");
}
