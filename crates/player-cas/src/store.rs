//! The content store. See the crate documentation for invariants.

use std::collections::HashMap;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

use crate::open::{RegularOpen, SecureOpener};
use crate::space::SpaceProbe;
use player_state::StateDb;
use player_state::repo::cas::{
    self as repo, Domain, ObjectRecord, PartialRecord, PinReason, SourceKind as RecordSource, VerifyState,
};
use player_types::digest::Sha256Hasher;
use player_types::time::SharedClock;
use player_types::{Sha256Digest, Timestamp};
use tokio::sync::OwnedMutexGuard;

use crate::policy::EvictionPolicy;

#[derive(Debug, thiserror::Error)]
pub enum CasError {
    #[error("filesystem error: {0}")]
    Io(#[from] std::io::Error),
    #[error("state error: {0}")]
    State(#[from] player_state::StateError),
    #[error("not enough free space for {needed} bytes")]
    InsufficientSpace { needed: u64 },
    #[error("object would exceed the cache limit even after eviction")]
    OverLimit,
    #[error("received more bytes than the expected {expected}")]
    TooLarge { expected: u64 },
    #[error("object is {actual} bytes, expected {expected}")]
    SizeMismatch { expected: u64, actual: u64 },
    #[error("object digest does not match {expected}")]
    DigestMismatch { expected: Sha256Digest },
    #[error("object {0:?} is pinned")]
    Pinned(Sha256Digest),
    #[error("background task failed")]
    Task,
}

/// Required downloads preparation runs at once without a configured limit.
pub const DEFAULT_DOWNLOAD_CONCURRENCY: usize = 2;

/// Size limits applied to ingest.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StorePolicy {
    pub limit_bytes: u64,
    pub reserved_free_bytes: u64,
}

/// Metadata recorded with a newly ingested object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IngestMeta {
    pub domain: Domain,
    pub content_type: Option<String>,
    pub source: RecordSource,
}

struct Inner {
    cas_dir: PathBuf,
    partial_dir: PathBuf,
    db: StateDb,
    clock: SharedClock,
    space: Arc<dyn SpaceProbe>,
    opener: Arc<dyn SecureOpener>,
    policy: Mutex<StorePolicy>,
    automatic_threshold: Mutex<Option<u64>>,
    download_concurrency: Mutex<usize>,
    eviction: Arc<dyn EvictionPolicy>,
    writers: Mutex<HashMap<Sha256Digest, Weak<tokio::sync::Mutex<()>>>>,
    touches: Mutex<HashMap<Sha256Digest, Timestamp>>,
    /// Expected sizes of open write sessions. Space checks count the bytes
    /// these sessions have not written yet, so concurrent writers for
    /// different digests cannot all fit into the same free space.
    reservations: Mutex<HashMap<Sha256Digest, u64>>,
    /// Serializes space checks with the reservation each one records.
    room: Arc<tokio::sync::Mutex<()>>,
    /// In-process leases survive awaits but release on cancellation. They
    /// protect a preparation's entire required set, including not-yet-fetched
    /// digests, until the manifest's durable pins take over.
    protected: Mutex<HashMap<Sha256Digest, usize>>,
}

/// Eviction candidates read from the index per round.
const EVICTION_BATCH: usize = 10_000;

#[derive(Clone)]
pub struct ContentStore {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for ContentStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ContentStore").field("cas_dir", &self.inner.cas_dir).finish()
    }
}

fn object_path(cas_dir: &Path, digest: &Sha256Digest) -> PathBuf {
    cas_dir.join("sha256").join(digest.fanout()).join(digest.to_hex())
}

fn partial_path(partial_dir: &Path, digest: &Sha256Digest) -> PathBuf {
    partial_dir.join(format!("{}.part", digest.to_hex()))
}

fn fsync_dir(path: &Path) {
    // Best effort: not every filesystem supports directory fsync.
    if let Ok(dir) = std::fs::File::open(path) {
        let _ = dir.sync_all();
    }
}

/// Hashes a file and returns its digest and length.
pub fn hash_file(path: &Path) -> std::io::Result<(Sha256Digest, u64)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256Hasher::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut total = 0u64;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        total += read as u64;
    }
    Ok((hasher.finish(), total))
}

impl ContentStore {
    /// Opens the store rooted at `cas_dir` (`<state>/cas`) with partials in
    /// `partial_dir`, reconciling files with metadata (crate invariant 2).
    #[allow(clippy::too_many_arguments)]
    pub async fn open(
        cas_dir: PathBuf,
        partial_dir: PathBuf,
        db: StateDb,
        clock: SharedClock,
        space: Arc<dyn SpaceProbe>,
        opener: Arc<dyn SecureOpener>,
        policy: StorePolicy,
        eviction: Arc<dyn EvictionPolicy>,
    ) -> Result<Self, CasError> {
        tokio::fs::create_dir_all(cas_dir.join("sha256")).await?;
        tokio::fs::create_dir_all(&partial_dir).await?;
        let store = Self {
            inner: Arc::new(Inner {
                cas_dir,
                partial_dir,
                db,
                clock,
                space,
                opener,
                policy: Mutex::new(policy),
                automatic_threshold: Mutex::new(None),
                download_concurrency: Mutex::new(DEFAULT_DOWNLOAD_CONCURRENCY),
                eviction,
                writers: Mutex::new(HashMap::new()),
                touches: Mutex::new(HashMap::new()),
                reservations: Mutex::new(HashMap::new()),
                room: Arc::new(tokio::sync::Mutex::new(())),
                protected: Mutex::new(HashMap::new()),
            }),
        };
        store.reconcile().await?;
        Ok(store)
    }

    pub fn set_policy(&self, policy: StorePolicy) {
        *self.inner.policy.lock().unwrap_or_else(|p| p.into_inner()) = policy;
    }

    pub fn policy(&self) -> StorePolicy {
        *self.inner.policy.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Sets the configured Automatic delivery threshold; `None` leaves only
    /// the cache-limit bound.
    pub fn set_automatic_threshold(&self, threshold: Option<u64>) {
        *self.inner.automatic_threshold.lock().unwrap_or_else(|p| p.into_inner()) = threshold;
    }

    /// Sets how many required downloads preparation runs at once; `None`
    /// restores the default.
    pub fn set_download_concurrency(&self, limit: Option<u8>) {
        *self.inner.download_concurrency.lock().unwrap_or_else(|p| p.into_inner()) =
            limit.map_or(DEFAULT_DOWNLOAD_CONCURRENCY, |value| usize::from(value.max(1)));
    }

    pub fn download_concurrency(&self) -> usize {
        *self.inner.download_concurrency.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The configured Automatic delivery threshold, capped at half the cache
    /// limit: `automatic` videos larger than this become stream claims
    /// instead of downloads, so one object can never consume the whole
    /// store. Explicit `download` still fails rather than streaming. The
    /// one-byte floor keeps the comparison total.
    pub fn download_threshold_bytes(&self) -> u64 {
        let configured = *self.inner.automatic_threshold.lock().unwrap_or_else(|p| p.into_inner());
        let half = self.policy().limit_bytes / 2;
        configured.map_or(half, |value| value.min(half)).max(1)
    }

    pub fn cas_dir(&self) -> &Path {
        &self.inner.cas_dir
    }

    fn now(&self) -> Timestamp {
        self.inner.clock.now()
    }

    async fn reconcile(&self) -> Result<(), CasError> {
        let inner = Arc::clone(&self.inner);
        let now = self.now();
        let summary = tokio::task::spawn_blocking(move || -> Result<(usize, usize, usize, usize), CasError> {
            let (mut dropped_rows, mut adopted, mut removed_partials, mut removed_files) = (0, 0, 0, 0);
            // Rows whose files are gone.
            let digests = inner.db.run_blocking(|c| repo::all_digests(c))?;
            for digest in &digests {
                if !object_path(&inner.cas_dir, digest).is_file() {
                    inner.db.run_blocking(|c| repo::delete_object(c, digest))?;
                    dropped_rows += 1;
                }
            }
            // Object files without rows: verified before rename, so re-hash
            // and adopt when the bytes still match their name.
            let known: std::collections::HashSet<Sha256Digest> = digests.into_iter().collect();
            for fanout in std::fs::read_dir(inner.cas_dir.join("sha256"))?.flatten() {
                let Ok(entries) = std::fs::read_dir(fanout.path()) else { continue };
                for entry in entries.flatten() {
                    let path = entry.path();
                    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
                    let Ok(digest) = Sha256Digest::parse(name) else {
                        let _ = std::fs::remove_file(&path);
                        removed_files += 1;
                        continue;
                    };
                    if known.contains(&digest) {
                        continue;
                    }
                    match hash_file(&path) {
                        Ok((actual, size)) if actual == digest => {
                            let record = ObjectRecord {
                                sha256: digest,
                                size_bytes: size,
                                domain: Domain::Media,
                                content_type: None,
                                source_kind: RecordSource::Local,
                                verify_state: VerifyState::Verified,
                                verified_at: now,
                                created_at: now,
                                last_accessed_at: now,
                            };
                            inner.db.run_blocking(|c| repo::put_object(c, &record))?;
                            adopted += 1;
                        }
                        _ => {
                            let _ = std::fs::remove_file(&path);
                            removed_files += 1;
                        }
                    }
                }
            }
            // Partials: keep only those with both a file and a row.
            let partial_rows = inner.db.run_blocking(|c| repo::all_partials(c))?;
            for row in &partial_rows {
                let path = partial_path(&inner.partial_dir, &row.sha256);
                match std::fs::metadata(&path) {
                    Ok(meta) => {
                        let present = meta.len().min(row.expected_size);
                        if meta.len() > row.expected_size {
                            let _ = std::fs::remove_file(&path);
                            inner.db.run_blocking(|c| repo::delete_partial(c, &row.sha256))?;
                            removed_partials += 1;
                        } else if present != row.bytes_present {
                            let updated = PartialRecord { bytes_present: present, ..row.clone() };
                            inner.db.run_blocking(|c| repo::put_partial(c, &updated, now))?;
                        }
                    }
                    Err(_) => {
                        inner.db.run_blocking(|c| repo::delete_partial(c, &row.sha256))?;
                        removed_partials += 1;
                    }
                }
            }
            let rows: std::collections::HashSet<Sha256Digest> = partial_rows.iter().map(|r| r.sha256).collect();
            for entry in std::fs::read_dir(&inner.partial_dir)?.flatten() {
                let path = entry.path();
                let digest = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.strip_suffix(".part"))
                    .and_then(|hex| Sha256Digest::parse(hex).ok());
                if digest.is_none_or(|d| !rows.contains(&d)) {
                    let _ = std::fs::remove_file(&path);
                    removed_partials += 1;
                }
            }
            Ok((dropped_rows, adopted, removed_partials, removed_files))
        })
        .await
        .map_err(|_| CasError::Task)??;
        tracing::info!(
            component = "cas",
            event = "reconciled",
            dropped_rows = summary.0,
            adopted = summary.1,
            removed_partials = summary.2,
            removed_files = summary.3
        );
        Ok(())
    }

    /// Metadata for a stored object.
    pub async fn stat(&self, digest: &Sha256Digest) -> Result<Option<ObjectRecord>, CasError> {
        let digest = *digest;
        Ok(self.inner.db.run(move |c| repo::get_object(c, &digest)).await?)
    }

    /// Path of a verified object for trusted daemon-side local consumers.
    /// Only returned after verification; suspect objects are re-hashed first.
    pub async fn verified_path(&self, digest: &Sha256Digest) -> Result<Option<PathBuf>, CasError> {
        match self.open_verified(digest).await? {
            Some(_) => Ok(Some(object_path(&self.inner.cas_dir, digest))),
            None => Ok(None),
        }
    }

    /// Opens a verified object for daemon-owned renderer media serving.
    pub async fn open_verified(
        &self,
        digest: &Sha256Digest,
    ) -> Result<Option<(std::fs::File, ObjectRecord)>, CasError> {
        let _guard = self.writer_lock(digest).await;
        self.open_verified_locked(digest).await
    }

    async fn open_verified_locked(
        &self,
        digest: &Sha256Digest,
    ) -> Result<Option<(std::fs::File, ObjectRecord)>, CasError> {
        let Some(record) = self.ensure_verified(digest).await? else {
            return Ok(None);
        };
        let path = object_path(&self.inner.cas_dir, digest);
        match self.inner.opener.open_regular(&path, record.size_bytes)? {
            RegularOpen::Missing => {
                let digest = *digest;
                self.inner.db.run(move |c| repo::delete_object(c, &digest)).await?;
                Ok(None)
            }
            RegularOpen::Refused => {
                self.remove_unchecked(digest).await?;
                Ok(None)
            }
            RegularOpen::Opened(file, size) => {
                if size != record.size_bytes {
                    self.remove_unchecked(digest).await?;
                    return Ok(None);
                }
                self.touch(digest);
                Ok(Some((file, record)))
            }
        }
    }

    async fn ensure_verified(&self, digest: &Sha256Digest) -> Result<Option<ObjectRecord>, CasError> {
        let Some(record) = self.stat(digest).await? else {
            return Ok(None);
        };
        if record.verify_state == VerifyState::Verified {
            return Ok(Some(record));
        }
        match self.verify_locked(digest).await? {
            VerifyOutcome::Verified => Ok(self.stat(digest).await?),
            VerifyOutcome::Missing | VerifyOutcome::Corrupt => Ok(None),
        }
    }

    /// Re-hashes an object. A mismatch removes it (even if pinned: corrupt
    /// bytes must never be served) so it can be fetched again.
    pub async fn verify(&self, digest: &Sha256Digest) -> Result<VerifyOutcome, CasError> {
        let _guard = self.writer_lock(digest).await;
        self.verify_locked(digest).await
    }

    async fn verify_locked(&self, digest: &Sha256Digest) -> Result<VerifyOutcome, CasError> {
        let digest = *digest;
        let Some(record) = self.stat(&digest).await? else {
            return Ok(VerifyOutcome::Missing);
        };
        let path = object_path(&self.inner.cas_dir, &digest);
        let result = tokio::task::spawn_blocking(move || hash_file(&path)).await.map_err(|_| CasError::Task)?;
        let now = self.now();
        match result {
            Ok((actual, size)) if actual == digest && size == record.size_bytes => {
                self.inner.db.run(move |c| repo::mark_verified(c, &digest, now)).await?;
                Ok(VerifyOutcome::Verified)
            }
            Ok(_) => {
                tracing::warn!(component = "cas", event = "object_corrupt", sha256 = %digest.short());
                self.remove_unchecked(&digest).await?;
                Ok(VerifyOutcome::Corrupt)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                self.inner.db.run(move |c| repo::delete_object(c, &digest)).await?;
                Ok(VerifyOutcome::Missing)
            }
            Err(error) => Err(error.into()),
        }
    }

    fn touch(&self, digest: &Sha256Digest) {
        let now = self.now();
        self.inner.touches.lock().unwrap_or_else(|p| p.into_inner()).insert(*digest, now);
    }

    /// Writes batched access times (call on a cadence and at shutdown).
    pub async fn flush_touches(&self) -> Result<(), CasError> {
        let touches: Vec<(Sha256Digest, Timestamp)> =
            self.inner.touches.lock().unwrap_or_else(|p| p.into_inner()).drain().collect();
        if touches.is_empty() {
            return Ok(());
        }
        self.inner.db.run(move |c| repo::touch_many(c, &touches)).await?;
        Ok(())
    }

    /// Replaces the pins `holder` holds for `reason` with exactly `digests`.
    pub async fn replace_pins(
        &self,
        reason: PinReason,
        holder: &str,
        digests: Vec<Sha256Digest>,
    ) -> Result<(), CasError> {
        let holder = holder.to_owned();
        let now = self.now();
        self.inner.db.run(move |c| repo::replace_pins(c, reason, &holder, &digests, now)).await?;
        Ok(())
    }

    pub async fn usage(&self) -> Result<repo::Usage, CasError> {
        let _room = self.inner.room.lock().await;
        let mut usage = self.inner.db.run(|c| repo::usage(c)).await?;
        usage.partial_bytes = self.partial_files().await?.iter().map(|(_, size)| *size).sum();
        Ok(usage)
    }

    /// Protects the full required set against eviction until the returned
    /// lease is dropped. Acquire before checking/downloading any object.
    pub async fn protect(&self, mut digests: Vec<Sha256Digest>) -> ContentLease {
        digests.sort_unstable();
        digests.dedup();
        let _room = self.inner.room.lock().await;
        let mut protected = self.inner.protected.lock().unwrap_or_else(|p| p.into_inner());
        for digest in &digests {
            *protected.entry(*digest).or_default() += 1;
        }
        ContentLease { store: self.clone(), digests }
    }

    fn is_protected(&self, digest: &Sha256Digest) -> bool {
        self.inner.protected.lock().unwrap_or_else(|p| p.into_inner()).contains_key(digest)
    }

    /// Removes an unpinned object. The pin check and the row deletion are one
    /// statement, so a pin taken concurrently always wins.
    pub async fn remove(&self, digest: &Sha256Digest) -> Result<(), CasError> {
        let _room = self.inner.room.lock().await;
        self.remove_locked(digest).await
    }

    async fn remove_locked(&self, digest: &Sha256Digest) -> Result<(), CasError> {
        if self.is_protected(digest) {
            return Err(CasError::Pinned(*digest));
        }
        // Never wait for a writer while holding the capacity lock: that
        // writer may itself be waiting to reserve capacity.
        let _guard = self.writer_mutex(digest).try_lock_owned().map_err(|_| CasError::Pinned(*digest))?;
        let d = *digest;
        // Row first: a crash after this leaves an orphan file, which the
        // next reconciliation re-hashes and adopts or deletes.
        if !self.inner.db.run(move |c| repo::delete_unpinned_object(c, &d)).await? {
            return Err(CasError::Pinned(*digest));
        }
        self.remove_file(digest).await
    }

    async fn remove_unchecked(&self, digest: &Sha256Digest) -> Result<(), CasError> {
        let d = *digest;
        // Row first: a crash after this leaves an orphan file, which the
        // next reconciliation re-hashes and adopts or deletes.
        self.inner.db.run(move |c| repo::delete_object(c, &d)).await?;
        self.remove_file(digest).await
    }

    async fn remove_file(&self, digest: &Sha256Digest) -> Result<(), CasError> {
        let path = object_path(&self.inner.cas_dir, digest);
        match tokio::fs::remove_file(&path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error)
                if matches!(error.kind(), std::io::ErrorKind::IsADirectory | std::io::ErrorKind::PermissionDenied)
                    && std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir()) =>
            {
                tokio::fs::remove_dir(path).await?;
            }
            Err(error) => return Err(error.into()),
        }
        Ok(())
    }

    /// Frees at least `bytes` by reclaiming idle partials and evicting unpinned
    /// objects. Returns bytes freed. Active writers and leases always win.
    /// Candidates are read in batches, so `u64::MAX` clears every eligible
    /// object rather than only the first batch.
    pub async fn evict(&self, bytes: u64) -> Result<u64, CasError> {
        let _room = self.inner.room.lock().await;
        self.evict_locked(bytes, None).await
    }

    async fn evict_locked(&self, bytes: u64, keep: Option<Sha256Digest>) -> Result<u64, CasError> {
        let mut freed = 0u64;
        for (partial, _) in self.partial_files().await? {
            if freed >= bytes {
                break;
            }
            let digest = partial.sha256;
            if Some(digest) == keep || self.is_protected(&digest) {
                continue;
            }
            let Ok(_guard) = self.writer_mutex(&digest).try_lock_owned() else { continue };
            if self.inner.db.run(move |c| repo::is_pinned(c, &digest)).await? {
                continue;
            }
            let path = partial_path(&self.inner.partial_dir, &digest);
            let size = match tokio::fs::symlink_metadata(&path).await {
                Ok(metadata) => metadata.len(),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
                Err(error) => return Err(error.into()),
            };
            match tokio::fs::remove_file(&path).await {
                Ok(()) => freed = freed.saturating_add(size),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            self.inner.db.run(move |c| repo::delete_partial(c, &digest)).await?;
            tracing::info!(component = "cas", event = "partial_evicted", sha256 = %digest.short(), bytes = size);
        }
        while freed < bytes {
            let protected = self.inner.protected.lock().unwrap_or_else(|p| p.into_inner()).len();
            let limit = EVICTION_BATCH.saturating_add(protected);
            let mut candidates = self.inner.db.run(move |c| repo::eviction_candidates(c, limit)).await?;
            let last_batch = candidates.len() < limit;
            candidates.retain(|candidate| !self.is_protected(&candidate.sha256));
            let selected = self.inner.eviction.select(&candidates, bytes - freed);
            let mut removed = 0usize;
            for digest in selected {
                let size = candidates.iter().find(|c| c.sha256 == digest).map_or(0, |c| c.size_bytes);
                // Re-checked inside remove(): a pin taken since selection wins.
                match self.remove_locked(&digest).await {
                    Ok(()) => {
                        freed += size;
                        removed += 1;
                        tracing::info!(component = "cas", event = "evicted", sha256 = %digest.short(), bytes = size);
                    }
                    Err(CasError::Pinned(_)) => {}
                    Err(error) => return Err(error),
                }
                if freed >= bytes {
                    break;
                }
            }
            // A batch that freed nothing would return the same rows again.
            if last_batch || removed == 0 {
                break;
            }
        }
        Ok(freed)
    }

    /// The filesystem, not the last checkpoint, is authoritative for partial
    /// sizes. Dropping an aborted future can bypass suspend().
    async fn partial_files(&self) -> Result<Vec<(PartialRecord, u64)>, CasError> {
        let rows = self.inner.db.run(|c| repo::all_partials(c)).await?;
        let mut files = Vec::with_capacity(rows.len());
        for row in rows {
            let path = partial_path(&self.inner.partial_dir, &row.sha256);
            let size = match tokio::fs::symlink_metadata(&path).await {
                Ok(metadata) => metadata.len(),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
                Err(error) => return Err(error.into()),
            };
            files.push((row, size));
        }
        Ok(files)
    }

    /// Ensures the rest of `digest` (`expected_size` less `offset` already
    /// present) fits under the limit and above the free space reserve,
    /// counting bytes other open writers still expect, evicting unpinned
    /// objects if necessary. Returns the reservation for the new writer.
    async fn make_room(&self, digest: Sha256Digest, expected_size: u64, offset: u64) -> Result<Reservation, CasError> {
        let needed = expected_size - offset;
        let others = self.inner.reservations.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let partials = self.partial_files().await?;
        let mut pending = 0u64;
        let mut reserved_bytes = 0u64;
        for (reserved, expected) in &others {
            if *reserved == digest {
                continue;
            }
            let present = partials.iter().find(|(row, _)| row.sha256 == *reserved).map_or(0, |(_, size)| *size);
            reserved_bytes = reserved_bytes.checked_add(*expected).ok_or(CasError::OverLimit)?;
            pending = pending.checked_add(expected.saturating_sub(present)).ok_or(CasError::OverLimit)?;
        }
        let policy = self.policy();
        let usage = self.inner.db.run(|c| repo::usage(c)).await?;
        let idle = partials
            .iter()
            .filter(|(row, _)| row.sha256 != digest && !others.contains_key(&row.sha256))
            .try_fold(0u64, |total, (_, size)| total.checked_add(*size))
            .ok_or(CasError::OverLimit)?;
        let total = usage
            .used_bytes
            .checked_add(idle)
            .and_then(|total| total.checked_add(reserved_bytes))
            .and_then(|total| total.checked_add(expected_size))
            .ok_or(CasError::OverLimit)?;
        // An unrepresentable requirement cannot fit in any reported free space.
        let required = needed
            .checked_add(pending)
            .and_then(|total| total.checked_add(policy.reserved_free_bytes))
            .ok_or(CasError::InsufficientSpace { needed })?;
        let over_limit = total.saturating_sub(policy.limit_bytes);
        if over_limit > 0 && self.evict_locked(over_limit, Some(digest)).await? < over_limit {
            return Err(CasError::OverLimit);
        }
        let available = self.inner.space.available_bytes(&self.inner.partial_dir)?;
        let shortfall = required.saturating_sub(available);
        if shortfall > 0 && self.evict_locked(shortfall, Some(digest)).await? < shortfall {
            return Err(CasError::InsufficientSpace { needed });
        }
        self.inner.reservations.lock().unwrap_or_else(|p| p.into_inner()).insert(digest, expected_size);
        Ok(Reservation { store: self.clone(), digest })
    }

    fn writer_mutex(&self, digest: &Sha256Digest) -> Arc<tokio::sync::Mutex<()>> {
        let mut writers = self.inner.writers.lock().unwrap_or_else(|p| p.into_inner());
        writers.retain(|_, weak| weak.strong_count() > 0);
        match writers.get(digest).and_then(Weak::upgrade) {
            Some(lock) => lock,
            None => {
                let lock = Arc::new(tokio::sync::Mutex::new(()));
                writers.insert(*digest, Arc::downgrade(&lock));
                lock
            }
        }
    }

    async fn writer_lock(&self, digest: &Sha256Digest) -> OwnedMutexGuard<()> {
        self.writer_mutex(digest).lock_owned().await
    }

    /// Starts (or resumes) writing `digest`. Returns `None` if a verified
    /// copy is already present. Waits if another writer holds the digest.
    pub async fn begin_write(
        &self,
        digest: Sha256Digest,
        expected_size: u64,
        meta: IngestMeta,
    ) -> Result<Option<WriteSession>, CasError> {
        let guard = self.writer_lock(&digest).await;
        if self.open_verified_locked(&digest).await?.is_some() {
            return Ok(None);
        }
        let _room = self.inner.room.lock().await;
        let path = partial_path(&self.inner.partial_dir, &digest);
        let existing = self.inner.db.run(move |c| repo::get_partial(c, &digest)).await?;
        let on_disk = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
        let offset = match existing {
            Some(row) if row.expected_size == expected_size && on_disk <= expected_size => on_disk,
            _ => 0,
        };
        // An invalid old partial will not contribute to the new write.
        if offset == 0 && on_disk > 0 {
            tokio::fs::remove_file(&path).await?;
        }
        let reservation = self.make_room(digest, expected_size, offset).await?;
        let file = tokio::fs::OpenOptions::new()
            .create(true)
            .truncate(offset == 0)
            .write(true)
            .read(true)
            .open(&path)
            .await?
            .into_std()
            .await;
        let session = WriteSession {
            store: self.clone(),
            _guard: guard,
            _reservation: reservation,
            digest,
            expected_size,
            meta,
            path,
            file: Some(file),
            written: offset,
        };
        session.persist_partial(None).await?;
        Ok(Some(session))
    }

    /// Imports a local file (legacy cache, fixtures) through the same verified
    /// commit path as a download. The source file is copied, never moved, so
    /// legacy state stays intact for rollback.
    pub async fn import_file(
        &self,
        source: &Path,
        digest: Sha256Digest,
        expected_size: u64,
        meta: IngestMeta,
    ) -> Result<ObjectRecord, CasError> {
        // Never follow a symbolic link or block on a FIFO; an oversized or
        // special file fails like a file of the wrong size.
        let RegularOpen::Opened(file, actual) = self.inner.opener.open_regular(source, expected_size)? else {
            return Err(CasError::SizeMismatch { expected: expected_size, actual: 0 });
        };
        if actual != expected_size {
            return Err(CasError::SizeMismatch { expected: expected_size, actual });
        }
        self.import_open_file(file, digest, expected_size, meta).await
    }

    /// Copies an already opened file into the store through the verified
    /// commit path. The caller has checked what the file is.
    pub async fn import_open_file(
        &self,
        mut input: std::fs::File,
        digest: Sha256Digest,
        expected_size: u64,
        meta: IngestMeta,
    ) -> Result<ObjectRecord, CasError> {
        if let Some(mut session) = self.begin_write(digest, expected_size, meta).await? {
            session.restart()?;
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                let read = input.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                session.write(&buffer[..read])?;
            }
            session.commit().await
        } else {
            self.stat(&digest).await?.ok_or(CasError::Task)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerifyOutcome {
    Verified,
    Missing,
    Corrupt,
}

/// A cancellation-safe, process-local eviction lease.
#[derive(Debug)]
pub struct ContentLease {
    store: ContentStore,
    digests: Vec<Sha256Digest>,
}

impl Drop for ContentLease {
    fn drop(&mut self) {
        let mut protected = self.store.inner.protected.lock().unwrap_or_else(|p| p.into_inner());
        for digest in &self.digests {
            if let Some(count) = protected.get_mut(digest) {
                *count -= 1;
                if *count == 0 {
                    protected.remove(digest);
                }
            }
        }
    }
}

/// The space a write session holds until it ends.
struct Reservation {
    store: ContentStore,
    digest: Sha256Digest,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        self.store.inner.reservations.lock().unwrap_or_else(|p| p.into_inner()).remove(&self.digest);
    }
}

/// Exclusive write access to one digest's partial file.
pub struct WriteSession {
    store: ContentStore,
    digest: Sha256Digest,
    expected_size: u64,
    meta: IngestMeta,
    path: PathBuf,
    file: Option<std::fs::File>,
    written: u64,
    // Close the file and release the reservation before releasing the digest
    // lock, so a new writer cannot lose its reservation to this one's Drop.
    _reservation: Reservation,
    _guard: OwnedMutexGuard<()>,
}

impl std::fmt::Debug for WriteSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WriteSession")
            .field("digest", &self.digest)
            .field("written", &self.written)
            .field("expected", &self.expected_size)
            .finish()
    }
}

impl WriteSession {
    pub fn digest(&self) -> Sha256Digest {
        self.digest
    }

    /// Bytes already present (the resume offset).
    pub fn offset(&self) -> u64 {
        self.written
    }

    pub fn expected_size(&self) -> u64 {
        self.expected_size
    }

    /// Records which source supplied the final verified bytes. A partial may
    /// have been resumed through several sources; provenance follows the
    /// source that completed the object, never a manifest's optimistic hint.
    pub fn set_completed_source(&mut self, source: crate::source::SourceKind) {
        self.meta.source = match source {
            crate::source::SourceKind::Origin => RecordSource::Origin,
            crate::source::SourceKind::Local => RecordSource::Local,
        };
    }

    fn file(&mut self) -> std::io::Result<&mut std::fs::File> {
        self.file.as_mut().ok_or_else(|| std::io::Error::other("write session closed"))
    }

    /// Discards partial bytes and starts from zero (a source sent the full
    /// object instead of the requested range, or an integrity check failed).
    pub fn restart(&mut self) -> Result<(), CasError> {
        let file = self.file()?;
        file.set_len(0)?;
        file.seek(SeekFrom::Start(0))?;
        self.written = 0;
        Ok(())
    }

    /// Appends bytes. More bytes than expected is an error, and the caller
    /// must abandon the source.
    pub fn write(&mut self, bytes: &[u8]) -> Result<(), CasError> {
        use std::io::Write as _;
        if self.written + bytes.len() as u64 > self.expected_size {
            return Err(CasError::TooLarge { expected: self.expected_size });
        }
        let written = self.written;
        let file = self.file()?;
        file.seek(SeekFrom::Start(written))?;
        file.write_all(bytes)?;
        self.written += bytes.len() as u64;
        Ok(())
    }

    async fn persist_partial(&self, source: Option<&str>) -> Result<(), CasError> {
        let record = PartialRecord {
            sha256: self.digest,
            expected_size: self.expected_size,
            bytes_present: self.written,
            last_source: source.map(str::to_owned),
            source_validator: None,
        };
        let now = self.store.now();
        self.store.inner.db.run(move |c| repo::put_partial(c, &record, now)).await?;
        Ok(())
    }

    /// Keeps the partial for a later resume (after a transient failure).
    pub async fn suspend(mut self, last_source: &str) -> Result<(), CasError> {
        if let Some(file) = self.file.take() {
            file.sync_all()?;
        }
        self.persist_partial(Some(last_source)).await
    }

    /// Deletes the partial entirely.
    pub async fn discard(mut self) -> Result<(), CasError> {
        self.file.take();
        let _ = tokio::fs::remove_file(&self.path).await;
        let digest = self.digest;
        self.store.inner.db.run(move |c| repo::delete_partial(c, &digest)).await?;
        Ok(())
    }

    /// Verifies and promotes the object (crate invariants 1 and 2). On a
    /// size or digest mismatch the partial is deleted and nothing is
    /// promoted.
    pub async fn commit(mut self) -> Result<ObjectRecord, CasError> {
        let file = self.file.take().ok_or(CasError::Task)?;
        file.sync_all()?;
        drop(file);
        let path = self.path.clone();
        let (actual, size) =
            tokio::task::spawn_blocking(move || hash_file(&path)).await.map_err(|_| CasError::Task)??;
        if size != self.expected_size || actual != self.digest {
            let digest = self.digest;
            let _ = tokio::fs::remove_file(&self.path).await;
            self.store.inner.db.run(move |c| repo::delete_partial(c, &digest)).await?;
            return Err(if size != self.expected_size {
                CasError::SizeMismatch { expected: self.expected_size, actual: size }
            } else {
                CasError::DigestMismatch { expected: self.digest }
            });
        }
        // Commit and reservation accounting move together. The blocking
        // closure keeps both locks even if the calling future is cancelled.
        let room = self.store.inner.room.clone().lock_owned().await;
        tokio::task::spawn_blocking(move || {
            let _room = room;
            self.promote_verified()
        })
        .await
        .map_err(|_| CasError::Task)?
    }

    fn promote_verified(self) -> Result<ObjectRecord, CasError> {
        let final_path = object_path(&self.store.inner.cas_dir, &self.digest);
        let fanout = final_path.parent().map(Path::to_path_buf).ok_or(CasError::Task)?;
        std::fs::create_dir_all(&fanout)?;
        std::fs::rename(&self.path, &final_path)?;
        fsync_dir(&fanout);
        fsync_dir(&self.store.inner.partial_dir);
        let now = self.store.now();
        let record = ObjectRecord {
            sha256: self.digest,
            size_bytes: self.expected_size,
            domain: self.meta.domain,
            content_type: self.meta.content_type.clone(),
            source_kind: self.meta.source,
            verify_state: VerifyState::Verified,
            verified_at: now,
            created_at: now,
            last_accessed_at: now,
        };
        let stored = record.clone();
        let digest = self.digest;
        self.store.inner.db.run_blocking(move |c| {
            let tx = c.transaction()?;
            repo::put_object(&tx, &stored)?;
            repo::delete_partial(&tx, &digest)?;
            tx.commit()?;
            Ok(())
        })?;
        tracing::info!(component = "cas", event = "object_added", sha256 = %self.digest.short(), bytes = self.expected_size);
        Ok(record)
    }
}
