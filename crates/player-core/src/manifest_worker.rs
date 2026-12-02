//! Target-bound preparation and an independent committed-content repair worker.
use crate::{Dependencies, ManifestPrepared};
use async_trait::async_trait;
use player_state::repo::manifests::{self, Binding, Stage, StoredManifest, Target};
use player_types::Sha256Digest;
use std::sync::{Arc, Mutex};
use tokio::task::JoinHandle;
use tokio::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ManifestPreparationStatus {
    pub target: Option<Sha256Digest>,
    pub state: &'static str,
    pub reason: Option<String>,
}

pub type SharedManifestPreparationStatus = Arc<Mutex<ManifestPreparationStatus>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestFailureKind {
    Incompatible,
    Invalid,
    Retryable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ManifestWorkerFailure {
    pub kind: ManifestFailureKind,
    pub reason: &'static str,
}

/// Hosts supply renderer compatibility and the authenticated content source.
/// Verified preparation and pending storage use the native manifest coordinator.
#[async_trait]
pub trait ManifestWorkerHost: Send + Sync + 'static {
    async fn content_intact(&self, target: &Target) -> bool;
    async fn prepare(&self, target: &Target) -> Result<ManifestPrepared, ManifestWorkerFailure>;
    /// Verify and repair the active stage only, never publish target status.
    async fn repair_active(&self, active: &StoredManifest) -> Result<ManifestPrepared, ManifestWorkerFailure>;
}

#[derive(Debug)]
pub struct ManifestPreparationCoordinator {
    dependencies: Dependencies,
    status: SharedManifestPreparationStatus,
    worker: Option<(Sha256Digest, JoinHandle<()>)>,
    frame_retry: Arc<Mutex<Option<FrameRetry>>>,
    active_worker: Option<(Binding, Sha256Digest, JoinHandle<()>)>,
    active_retry: Option<(Binding, Sha256Digest, Instant)>,
}

#[derive(Debug)]
struct FrameRetry {
    target: Sha256Digest,
    failures: u32,
    not_before: Instant,
}

fn is_frame_failure(reason: &str) -> bool {
    matches!(reason, "widget_frame_missing" | "widget_frame_digest_invalid" | "widget_frame_fetch_failed")
}

impl ManifestPreparationCoordinator {
    pub fn new(dependencies: Dependencies, status: SharedManifestPreparationStatus) -> Self {
        Self {
            dependencies,
            status,
            worker: None,
            frame_retry: Arc::default(),
            active_worker: None,
            active_retry: None,
        }
    }

    pub fn abort(&mut self) {
        self.abort_target();
        self.abort_active();
        self.active_retry = None;
    }

    fn abort_active(&mut self) {
        if let Some((_, _, task)) = self.active_worker.take() {
            task.abort();
        }
    }

    fn abort_target(&mut self) {
        if let Some((_, task)) = self.worker.take() {
            task.abort();
        }
    }

    pub async fn reap(&mut self) {
        if self.worker.as_ref().is_some_and(|(_, task)| task.is_finished())
            && let Some((_, task)) = self.worker.take()
        {
            let _ = task.await;
        }
        if self.active_worker.as_ref().is_some_and(|(_, _, task)| task.is_finished())
            && let Some((_, _, task)) = self.active_worker.take()
        {
            let _ = task.await;
        }
    }

    /// Independently check the last committed manifest. A newer target may
    /// fail permanently or spend minutes fetching; neither blocks repair.
    async fn ensure_active<H: ManifestWorkerHost>(
        &mut self,
        target: &Target,
        host: Arc<H>,
        shutdown: &CancellationToken,
    ) {
        let lookup = target.binding.clone();
        let Ok(active) = self.dependencies.state.run(move |c| manifests::get_for(c, Stage::Active, &lookup)).await
        else {
            return;
        };
        let Some(active) = active.filter(|active| active.digest != target.digest) else {
            self.abort_active();
            self.active_retry = None;
            return;
        };
        let digest = active.digest;
        let binding = active.binding.clone();
        if self.active_worker.as_ref().is_some_and(|(b, d, task)| *b == binding && *d == digest && !task.is_finished())
        {
            return;
        }
        self.abort_active();
        if self
            .active_retry
            .as_ref()
            .is_some_and(|(b, d, not_before)| *b == binding && *d == digest && Instant::now() < *not_before)
        {
            return;
        }
        self.active_retry = Some((binding.clone(), digest, Instant::now() + Duration::from_secs(30)));
        let shutdown = shutdown.clone();
        let task = tokio::spawn(async move {
            let result = tokio::select! {
                () = shutdown.cancelled() => return,
                result = host.repair_active(&active) => result,
            };
            if let Err(error) = result {
                tracing::warn!(component = "manifest", event = "active_repair_failed",
                    manifest = %digest.short(), reason = error.reason);
            }
        });
        self.active_worker = Some((binding, digest, task));
    }

    /// Replacement cancels the obsolete worker; CAS partials remain resumable.
    /// The native coordinator checks the target again before pending storage.
    pub async fn ensure<H: ManifestWorkerHost>(
        &mut self,
        target: Option<Target>,
        host: Arc<H>,
        shutdown: &CancellationToken,
    ) {
        let Some(target) = target else {
            self.abort();
            *self.frame_retry.lock().unwrap_or_else(|error| error.into_inner()) = None;
            return;
        };
        self.ensure_active(&target, host.clone(), shutdown).await;
        let digest = target.digest;
        if self.worker.as_ref().is_some_and(|(running, task)| *running == digest && !task.is_finished()) {
            return;
        }
        self.abort_target();
        for stage in [Stage::Active, Stage::Pending] {
            let binding = target.binding.clone();
            if self
                .dependencies
                .state
                .run(move |connection| manifests::get_for(connection, stage, &binding))
                .await
                .ok()
                .flatten()
                .is_some_and(|stored| stored.digest == digest)
                && host.content_intact(&target).await
            {
                return;
            }
        }
        // A deterministic rejection is final for this exact target.
        let known_final = {
            let status = self.status.lock().unwrap_or_else(|error| error.into_inner());
            status.target == Some(digest) && matches!(status.state, "incompatible" | "invalid")
        };
        if known_final {
            return;
        }
        {
            let mut retry = self.frame_retry.lock().unwrap_or_else(|error| error.into_inner());
            if retry.as_ref().is_some_and(|retry| retry.target != digest) {
                *retry = None;
            }
            if retry.as_ref().is_some_and(|retry| Instant::now() < retry.not_before) {
                return;
            }
        }
        *self.status.lock().unwrap_or_else(|error| error.into_inner()) =
            ManifestPreparationStatus { target: Some(digest), state: "preparing", reason: None };
        let status = self.status.clone();
        let frame_retry = self.frame_retry.clone();
        let shutdown = shutdown.clone();
        let task = tokio::spawn(async move {
            let result = tokio::select! {
                () = shutdown.cancelled() => return,
                result = host.prepare(&target) => result,
            };
            let (state, reason) = match result {
                Ok(ManifestPrepared::Current) => ("current", None),
                Ok(ManifestPrepared::Repaired) => ("repaired", None),
                Ok(ManifestPrepared::Pending) => ("pending", None),
                Ok(ManifestPrepared::Superseded) => ("superseded", None),
                Err(error) => {
                    let state = match error.kind {
                        ManifestFailureKind::Incompatible => "incompatible",
                        ManifestFailureKind::Invalid => "invalid",
                        ManifestFailureKind::Retryable => "failed",
                    };
                    (state, Some(error.reason.to_owned()))
                }
            };
            let mut status = status.lock().unwrap_or_else(|error| error.into_inner());
            if status.target == Some(digest) {
                let mut retry = frame_retry.lock().unwrap_or_else(|error| error.into_inner());
                if state == "failed" && reason.as_deref().is_some_and(is_frame_failure) {
                    let failures = retry
                        .as_ref()
                        .filter(|retry| retry.target == digest)
                        .map_or(1, |retry| retry.failures.saturating_add(1));
                    let delay = Duration::from_secs((5u64 << failures.saturating_sub(1).min(6)).min(300));
                    *retry = Some(FrameRetry { target: digest, failures, not_before: Instant::now() + delay });
                } else {
                    *retry = None;
                }
                *status = ManifestPreparationStatus { target: Some(digest), state, reason };
            }
        });
        self.worker = Some((digest, task));
    }
}

impl Drop for ManifestPreparationCoordinator {
    fn drop(&mut self) {
        self.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use player_state::{OpenOptions, StateDb};
    use player_types::{InstallationId, ScreenId, Timestamp, time::ManualClock};
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use tokio::sync::{mpsc, oneshot};

    type Answer = Result<ManifestPrepared, ManifestWorkerFailure>;
    struct Host {
        calls: mpsc::UnboundedSender<Sha256Digest>,
        replies: Mutex<HashMap<Sha256Digest, oneshot::Receiver<Answer>>>,
        intact: AtomicBool,
    }

    #[async_trait]
    impl ManifestWorkerHost for Host {
        async fn content_intact(&self, _: &Target) -> bool {
            self.intact.load(Ordering::Relaxed)
        }
        async fn prepare(&self, target: &Target) -> Answer {
            let reply = self.replies.lock().unwrap().remove(&target.digest).unwrap();
            self.calls.send(target.digest).unwrap();
            reply.await.unwrap()
        }
        async fn repair_active(&self, active: &StoredManifest) -> Answer {
            let reply = self.replies.lock().unwrap().remove(&active.digest).unwrap();
            self.calls.send(active.digest).unwrap();
            reply.await.unwrap()
        }
    }

    impl Host {
        fn reply(&self, target: &Target) -> oneshot::Sender<Answer> {
            let (sender, receiver) = oneshot::channel();
            self.replies.lock().unwrap().insert(target.digest, receiver);
            sender
        }
    }

    fn fixture() -> (tempfile::TempDir, ManifestPreparationCoordinator, Arc<Host>, mpsc::UnboundedReceiver<Sha256Digest>)
    {
        let dir = tempfile::tempdir().unwrap();
        let state = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
        let clock = ManualClock::new(Timestamp::parse("2026-10-04T12:00:00Z").unwrap());
        let core = ManifestPreparationCoordinator::new(Dependencies { state, clock }, Arc::default());
        let (calls, receiver) = mpsc::unbounded_channel();
        let host = Arc::new(Host { calls, replies: Mutex::default(), intact: AtomicBool::new(true) });
        (dir, core, host, receiver)
    }

    fn target(version: i64) -> Target {
        let binding = Binding {
            installation_id: InstallationId::from_uuid(uuid::Uuid::from_u128(1)),
            screen_id: ScreenId::from_uuid(uuid::Uuid::from_u128(2)),
            server_url: "https://signs.example.org".into(),
        };
        let document = json!({"schemaVersion":16,"manifestVersion":version,"screenId":binding.screen_id.to_string(),
            "futureRuntimeOption":{"transition":"unknown"}});
        Target {
            binding,
            digest: crate::manifest_digest(&document),
            version,
            document,
            etag: version.to_string(),
            fetched_at: Timestamp::parse("2026-10-04T12:00:00Z").unwrap(),
        }
    }

    async fn completed(core: &mut ManifestPreparationCoordinator) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while core.worker.as_ref().is_some_and(|(_, task)| !task.is_finished()) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        core.reap().await;
    }

    #[tokio::test]
    async fn replacement_and_shutdown_cancel_obsolete_workers() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let first = target(1);
        let mut first_reply = host.reply(&first);
        core.ensure(Some(first.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(first.digest));
        core.ensure(Some(first.clone()), host.clone(), &shutdown).await;
        assert!(calls.try_recv().is_err(), "one worker for the same target");

        let second = target(2);
        let mut second_reply = host.reply(&second);
        core.ensure(Some(second.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(second.digest));
        tokio::time::timeout(Duration::from_secs(2), first_reply.closed()).await.unwrap();
        assert_eq!(core.status.lock().unwrap().target, Some(second.digest));
        assert_eq!(core.status.lock().unwrap().state, "preparing");

        shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(2), second_reply.closed()).await.unwrap();
        completed(&mut core).await;
        assert!(core.worker.is_none());
        assert_eq!(core.status.lock().unwrap().state, "preparing", "cancelled work reports no success");
    }

    #[tokio::test]
    async fn deterministic_failures_wait_for_a_new_target_but_transient_failures_retry() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let first = target(1);
        for kind in [ManifestFailureKind::Retryable, ManifestFailureKind::Incompatible] {
            let reply = host.reply(&first);
            core.ensure(Some(first.clone()), host.clone(), &shutdown).await;
            assert_eq!(calls.recv().await, Some(first.digest));
            reply.send(Err(ManifestWorkerFailure { kind, reason: "fixture_refusal" })).unwrap();
            completed(&mut core).await;
        }
        assert_eq!(core.status.lock().unwrap().state, "incompatible");
        assert_eq!(core.status.lock().unwrap().reason.as_deref(), Some("fixture_refusal"));
        core.ensure(Some(first), host.clone(), &shutdown).await;
        assert!(calls.try_recv().is_err());
        assert!(core.worker.is_none());
        let second = target(2);
        let reply = host.reply(&second);
        core.ensure(Some(second.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(second.digest));
        reply.send(Ok(ManifestPrepared::Pending)).unwrap();
        completed(&mut core).await;
        assert_eq!(core.status.lock().unwrap().state, "pending");
        assert!(core.status.lock().unwrap().reason.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn recovered_widget_frame_retries_same_target_after_backoff() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let target = target(1);
        for (reason, delay) in [("widget_frame_missing", 5), ("widget_frame_digest_invalid", 10)] {
            let reply = host.reply(&target);
            core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
            assert_eq!(calls.recv().await, Some(target.digest));
            reply.send(Err(ManifestWorkerFailure { kind: ManifestFailureKind::Retryable, reason })).unwrap();
            completed(&mut core).await;
            core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
            assert!(calls.try_recv().is_err());
            assert_eq!(core.status.lock().unwrap().reason.as_deref(), Some(reason));
            tokio::time::advance(Duration::from_secs(delay)).await;
        }
        let reply = host.reply(&target);
        core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(target.digest));
        reply.send(Ok(ManifestPrepared::Pending)).unwrap();
        completed(&mut core).await;
        assert_eq!(core.status.lock().unwrap().state, "pending");
    }

    #[tokio::test]
    async fn a_finished_retryable_worker_restarts_without_waiting_for_reap() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let target = target(1);
        let reply = host.reply(&target);
        core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(target.digest));
        reply
            .send(Err(ManifestWorkerFailure { kind: ManifestFailureKind::Retryable, reason: "fixture_retry" }))
            .unwrap();
        // The worker finished after the loop's reap: ensure must still restart it.
        tokio::time::timeout(Duration::from_secs(2), async {
            while core.worker.as_ref().is_some_and(|(_, task)| !task.is_finished()) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(core.status.lock().unwrap().state, "failed");
        let retry = host.reply(&target);
        core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
        let restarted = tokio::time::timeout(Duration::from_secs(2), calls.recv()).await.unwrap();
        assert_eq!(restarted, Some(target.digest));
        assert_eq!(core.status.lock().unwrap().state, "preparing");
        retry.send(Ok(ManifestPrepared::Pending)).unwrap();
        completed(&mut core).await;
        assert_eq!(core.status.lock().unwrap().state, "pending");
    }

    #[tokio::test]
    async fn cached_content_is_rechecked_and_missing_content_is_repaired() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let target = target(1);
        let stored_target = target.clone();
        core.dependencies
            .state
            .run(move |connection| {
                assert!(manifests::put_target(connection, &stored_target)?);
                let manifest = StoredManifest {
                    binding: stored_target.binding,
                    digest: stored_target.digest,
                    version: stored_target.version,
                    document: stored_target.document,
                    stored_at: stored_target.fetched_at,
                };
                assert!(manifests::put_pending_for_target(connection, &manifest)?);
                Ok(())
            })
            .await
            .unwrap();
        core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
        assert!(calls.try_recv().is_err());
        assert!(core.worker.is_none());
        host.intact.store(false, Ordering::Relaxed);
        let reply = host.reply(&target);
        core.ensure(Some(target.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(target.digest));
        reply.send(Ok(ManifestPrepared::Repaired)).unwrap();
        completed(&mut core).await;
        assert_eq!(core.status.lock().unwrap().state, "repaired");
    }
    #[tokio::test(start_paused = true)]
    async fn committed_repair_runs_beside_an_incompatible_target_and_retries_independently() {
        let (_dir, mut core, host, mut calls) = fixture();
        let shutdown = CancellationToken::new();
        let committed = target(1);
        let newer = target(2);
        let old = committed.clone();
        let next = newer.clone();
        core.dependencies
            .state
            .run(move |connection| {
                assert!(manifests::put_target(connection, &old)?);
                let stored = StoredManifest {
                    binding: old.binding.clone(),
                    digest: old.digest,
                    version: old.version,
                    document: old.document,
                    stored_at: old.fetched_at,
                };
                assert!(manifests::put_pending_for_target(connection, &stored)?);
                assert!(manifests::promote_pending(connection, &old.binding, &old.digest)?);
                assert!(manifests::put_target(connection, &next)?);
                Ok(())
            })
            .await
            .unwrap();
        let active_reply = host.reply(&committed);
        let target_reply = host.reply(&newer);
        core.ensure(Some(newer.clone()), host.clone(), &shutdown).await;
        let calls_seen = [calls.recv().await.unwrap(), calls.recv().await.unwrap()];
        assert!(calls_seen.contains(&committed.digest) && calls_seen.contains(&newer.digest));
        target_reply
            .send(Err(ManifestWorkerFailure {
                kind: ManifestFailureKind::Incompatible,
                reason: "fixture_incompatible",
            }))
            .unwrap();
        active_reply
            .send(Err(ManifestWorkerFailure { kind: ManifestFailureKind::Retryable, reason: "media_fetch_failed" }))
            .unwrap();
        core.worker.take().unwrap().1.await.unwrap();
        core.active_worker.take().unwrap().2.await.unwrap();
        let status = core.status.lock().unwrap().clone();
        assert_eq!(status.target, Some(newer.digest));
        assert_eq!(status.state, "incompatible");
        core.ensure(Some(newer.clone()), host.clone(), &shutdown).await;
        assert!(calls.try_recv().is_err(), "failed active repair has its own bounded backoff");
        tokio::time::advance(Duration::from_secs(30)).await;
        let repaired = host.reply(&committed);
        core.ensure(Some(newer.clone()), host.clone(), &shutdown).await;
        assert_eq!(calls.recv().await, Some(committed.digest), "final target refusal cannot block repair");
        repaired.send(Ok(ManifestPrepared::Repaired)).unwrap();
        core.active_worker.take().unwrap().2.await.unwrap();
        assert_eq!(*core.status.lock().unwrap(), status, "active repair must not overwrite target state");
        tokio::time::advance(Duration::from_secs(30)).await;
        let mut pending_repair = host.reply(&committed);
        core.ensure(Some(newer), host, &shutdown).await;
        assert_eq!(calls.recv().await, Some(committed.digest));
        shutdown.cancel();
        pending_repair.closed().await;
        core.abort();
        assert!(core.active_worker.is_none());
    }
}
