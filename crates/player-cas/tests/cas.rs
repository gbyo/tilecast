//! Content store integrity, crash-safety and fallback tests.
#![allow(clippy::unwrap_used)]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use futures_util::StreamExt as _;
use player_cas::fetch::{AttemptOutcome, LocalFileSource};
use player_cas::space::SpaceProbe;
use player_cas::store::VerifyOutcome;
use player_cas::{
    BlobSource, CasError, ContentStore, FetchError, FetchObserver, FetchRequest, Fetcher, IngestMeta, LruByDomain,
    SourceError, SourceKind, SourceStream, StorePolicy,
};
use player_state::repo::cas::{Domain, PinReason, SourceKind as RecordSource};
use player_state::{OpenOptions, StateDb};
use player_types::Sha256Digest;
use player_types::time::{ManualClock, SharedClock};

struct Env {
    dir: tempfile::TempDir,
    db: StateDb,
}

fn env() -> Env {
    let dir = tempfile::tempdir().unwrap();
    let db = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
    Env { dir, db }
}

fn policy(limit: u64) -> StorePolicy {
    StorePolicy { limit_bytes: limit, reserved_free_bytes: 0 }
}

async fn store_with(env: &Env, limit: u64, free: u64) -> ContentStore {
    ContentStore::open(
        env.dir.path().join("cas"),
        env.dir.path().join("partial"),
        env.db.clone(),
        test_clock(),
        Arc::new(FixedSpace(free)),
        Arc::new(TestOpener),
        policy(limit),
        Arc::new(LruByDomain),
    )
    .await
    .unwrap()
}

async fn store(env: &Env) -> ContentStore {
    store_with(env, 1 << 30, 1 << 40).await
}

fn meta() -> IngestMeta {
    IngestMeta { domain: Domain::Media, content_type: Some("image/png".into()), source: RecordSource::Origin }
}

fn request(bytes: &[u8]) -> FetchRequest {
    FetchRequest { digest: Sha256Digest::of(bytes), size_bytes: bytes.len() as u64, meta: meta() }
}

/// A scripted in-memory source.
#[derive(Debug)]
struct Scripted {
    label: &'static str,
    bytes: Vec<u8>,
    /// Stop with a transient error after this many bytes of the stream.
    fail_after: Option<usize>,
    /// Ignore the requested offset and send everything (HTTP 200 to a Range).
    ignore_offset: bool,
    opens: Arc<Mutex<Vec<u64>>>,
    delay: Option<Duration>,
}

impl Scripted {
    fn new(label: &'static str, bytes: &[u8]) -> Self {
        Self {
            label,
            bytes: bytes.to_vec(),
            fail_after: None,
            ignore_offset: false,
            opens: Arc::default(),
            delay: None,
        }
    }
}

#[async_trait]
impl BlobSource for Scripted {
    fn kind(&self) -> SourceKind {
        SourceKind::Origin
    }
    fn label(&self) -> String {
        self.label.into()
    }
    async fn open(&self, _digest: &Sha256Digest, _size: u64, offset: u64) -> Result<SourceStream, SourceError> {
        self.opens.lock().unwrap().push(offset);
        if let Some(delay) = self.delay {
            tokio::time::sleep(delay).await;
        }
        let start = if self.ignore_offset { 0 } else { offset as usize };
        let mut body: Vec<u8> = self.bytes[start.min(self.bytes.len())..].to_vec();
        let mut chunks: Vec<Result<Bytes, SourceError>> = Vec::new();
        if let Some(limit) = self.fail_after {
            body.truncate(limit);
            chunks.push(Ok(Bytes::from(body)));
            chunks.push(Err(SourceError::Retryable("connection reset".into())));
        } else {
            for chunk in body.chunks(7) {
                chunks.push(Ok(Bytes::copy_from_slice(chunk)));
            }
        }
        Ok(SourceStream { start: start as u64, total_length: None, body: futures_util::stream::iter(chunks).boxed() })
    }
}

#[derive(Default)]
struct Outcomes(Mutex<Vec<(String, AttemptOutcome)>>);

impl FetchObserver for Outcomes {
    fn attempt(&self, source: &dyn BlobSource, outcome: AttemptOutcome, _bytes: u64, _elapsed: Duration) {
        self.0.lock().unwrap().push((source.label(), outcome));
    }
}

const DATA: &[u8] = b"Tilecast Edge content-addressed store test payload 0123456789";

#[tokio::test]
async fn missing_verified_object_is_refetched_without_reopening_store() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let req = request(DATA);
    fetcher.fetch(&req, &[Arc::new(Scripted::new("first", DATA))], None).await.unwrap();
    std::fs::remove_file(store.verified_path(&req.digest).await.unwrap().unwrap()).unwrap();
    assert!(store.open_verified(&req.digest).await.unwrap().is_none());
    assert!(store.stat(&req.digest).await.unwrap().is_none());
    let source = Scripted::new("repair", DATA);
    let opens = source.opens.clone();
    fetcher.fetch(&req, &[Arc::new(source)], None).await.unwrap();
    assert_eq!(*opens.lock().unwrap(), vec![0]);
    assert_eq!(std::fs::read(store.verified_path(&req.digest).await.unwrap().unwrap()).unwrap(), DATA);
}

#[tokio::test]
async fn abandoned_partial_does_not_block_new_content_after_reopen() {
    let env = env();
    let store = store_with(&env, 100, 1 << 40).await;
    for (size, written, byte) in [(60, 55, 1u8), (40, 35, 2u8)] {
        let data = vec![byte; size];
        let mut session = store.begin_write(Sha256Digest::of(&data), size as u64, meta()).await.unwrap().unwrap();
        session.write(&data[..written]).unwrap();
        session.suspend("origin").await.unwrap();
    }
    assert_eq!(store.usage().await.unwrap().partial_bytes, 90);
    drop(store);
    let store = store_with(&env, 100, 1 << 40).await;
    let bytes = vec![3u8; 20];
    Fetcher::new(store.clone(), 1)
        .fetch(&request(&bytes), &[Arc::new(Scripted::new("new", &bytes))], None)
        .await
        .unwrap();
    let usage = store.usage().await.unwrap();
    assert_eq!(usage.used_bytes, 20);
    assert!(usage.partial_bytes + usage.used_bytes <= 100);
    store.evict(u64::MAX).await.unwrap();
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn cancelled_writes_are_counted_and_resumes_respect_quota() {
    let env = env();
    let store = store_with(&env, 100, 1 << 40).await;
    let a = vec![1u8; 80];
    let b = vec![2u8; 40];
    let mut session = store.begin_write(Sha256Digest::of(&a), 80, meta()).await.unwrap().unwrap();
    session.write(&a[..60]).unwrap();
    drop(session);
    assert_eq!(store.usage().await.unwrap().partial_bytes, 60);
    let fetcher = Fetcher::new(store.clone(), 1);
    fetcher.fetch(&request(&b), &[Arc::new(Scripted::new("b", &b))], None).await.unwrap();
    fetcher.fetch(&request(&a), &[Arc::new(Scripted::new("a", &a))], None).await.unwrap();
    let usage = store.usage().await.unwrap();
    assert_eq!(usage.used_bytes, 80);
    assert_eq!(usage.partial_bytes, 0);
}

#[tokio::test]
async fn eviction_preserves_active_writes_and_preparation_leases() {
    let env = env();
    let store = store_with(&env, 100, 1 << 40).await;
    let a = vec![1u8; 60];
    let b = vec![2u8; 40];
    let ad = Sha256Digest::of(&a);
    let bd = Sha256Digest::of(&b);
    let mut active = store.begin_write(ad, 60, meta()).await.unwrap().unwrap();
    active.write(&a[..50]).unwrap();
    let lease = store.protect(vec![bd]).await;
    let mut idle = store.begin_write(bd, 40, meta()).await.unwrap().unwrap();
    idle.write(&b[..35]).unwrap();
    drop(idle);
    assert_eq!(store.evict(u64::MAX).await.unwrap(), 0);
    drop(lease);
    assert_eq!(store.evict(u64::MAX).await.unwrap(), 35);
    assert_eq!(store.usage().await.unwrap().partial_bytes, 50);
    active.write(&a[50..]).unwrap();
    active.commit().await.unwrap();
}

#[tokio::test]
async fn fetch_verifies_and_promotes() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 2);
    let sources: Vec<Arc<dyn BlobSource>> = vec![Arc::new(Scripted::new("origin-a", DATA))];
    let record = fetcher.fetch(&request(DATA), &sources, None).await.unwrap();
    assert_eq!(record.size_bytes, DATA.len() as u64);
    assert_eq!(record.source_kind, RecordSource::Origin, "provenance is the source that completed the object");
    let path = store.verified_path(&record.sha256).await.unwrap().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), DATA);
    assert!(path.ends_with(format!("sha256/{}/{}", record.sha256.fanout(), record.sha256.to_hex())));
    assert_eq!(
        store.stat(&record.sha256).await.unwrap().unwrap().source_kind,
        player_state::repo::cas::SourceKind::Origin
    );
    // A second fetch is a no-op.
    let again = fetcher.fetch(&request(DATA), &[], None).await.unwrap();
    assert_eq!(again.sha256, record.sha256);
}

#[cfg(unix)]
#[tokio::test]
async fn daemon_media_open_rejects_symlink_and_truncated_object() {
    use std::os::unix::fs::symlink;

    let env = env();
    let store = store(&env).await;
    let source = env.dir.path().join("source.png");
    std::fs::write(&source, DATA).unwrap();
    let digest = Sha256Digest::of(DATA);
    store.import_file(&source, digest, DATA.len() as u64, meta()).await.unwrap();
    let path = store.verified_path(&digest).await.unwrap().unwrap();
    std::fs::write(&path, &DATA[..DATA.len() - 1]).unwrap();
    assert!(store.open_verified(&digest).await.unwrap().is_none());
    assert!(store.stat(&digest).await.unwrap().is_none());
    store.import_file(&source, digest, DATA.len() as u64, meta()).await.unwrap();
    std::fs::remove_file(&path).unwrap();
    symlink(&source, &path).unwrap();
    assert!(store.open_verified(&digest).await.unwrap().is_none());
    assert!(store.stat(&digest).await.unwrap().is_none());
    store.import_file(&source, digest, DATA.len() as u64, meta()).await.unwrap();
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(store.open_verified(&digest).await.unwrap().is_none());
    assert!(store.stat(&digest).await.unwrap().is_none());
}

#[tokio::test]
async fn corrupt_same_size_bytes_never_enter_the_store() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 2);
    let mut evil = DATA.to_vec();
    evil[3] ^= 0xff;
    let observer = Outcomes::default();
    let sources: Vec<Arc<dyn BlobSource>> =
        vec![Arc::new(Scripted::new("evil-source", &evil)), Arc::new(Scripted::new("origin", DATA))];
    let record = fetcher.fetch(&request(DATA), &sources, Some(&observer)).await.unwrap();
    assert_eq!(std::fs::read(store.verified_path(&record.sha256).await.unwrap().unwrap()).unwrap(), DATA);
    assert_eq!(
        *observer.0.lock().unwrap(),
        vec![
            ("evil-source".to_owned(), AttemptOutcome::IntegrityFailure),
            ("origin".to_owned(), AttemptOutcome::Completed)
        ]
    );

    // With only the corrupt source, nothing is promoted and no partial remains.
    let other = b"another object entirely";
    let mut corrupt = other.to_vec();
    corrupt[0] ^= 1;
    let result =
        fetcher.fetch(&request(other), &[Arc::new(Scripted::new("evil", &corrupt)) as Arc<dyn BlobSource>], None).await;
    assert!(matches!(result, Err(FetchError::Exhausted)));
    assert!(store.stat(&Sha256Digest::of(other)).await.unwrap().is_none());
}

#[tokio::test]
async fn oversized_stream_is_rejected() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let mut longer = DATA.to_vec();
    longer.extend_from_slice(b"trailing garbage");
    let observer = Outcomes::default();
    let result = fetcher
        .fetch(&request(DATA), &[Arc::new(Scripted::new("long", &longer)) as Arc<dyn BlobSource>], Some(&observer))
        .await;
    assert!(result.is_err());
    assert_eq!(observer.0.lock().unwrap()[0].1, AttemptOutcome::IntegrityFailure);
}

#[tokio::test]
async fn interrupted_transfer_resumes_from_another_source() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let mut first = Scripted::new("origin-a", DATA);
    first.fail_after = Some(20);
    let second = Scripted::new("origin", DATA);
    let second_opens = Arc::clone(&second.opens);
    let sources: Vec<Arc<dyn BlobSource>> = vec![Arc::new(first), Arc::new(second)];
    fetcher.fetch(&request(DATA), &sources, None).await.unwrap();
    assert_eq!(*second_opens.lock().unwrap(), vec![20], "second source resumed at the partial offset");
}

#[tokio::test]
async fn full_body_answer_to_a_range_restarts_the_partial() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let mut first = Scripted::new("origin-a", DATA);
    first.fail_after = Some(10);
    let mut second = Scripted::new("origin", DATA);
    second.ignore_offset = true;
    let sources: Vec<Arc<dyn BlobSource>> = vec![Arc::new(first), Arc::new(second)];
    let record = fetcher.fetch(&request(DATA), &sources, None).await.unwrap();
    assert_eq!(std::fs::read(store.verified_path(&record.sha256).await.unwrap().unwrap()).unwrap(), DATA);
}

#[tokio::test]
async fn partial_survives_a_crash_and_resumes_after_reopen() {
    let env = env();
    let digest = Sha256Digest::of(DATA);
    {
        let store = store(&env).await;
        let mut session = store.begin_write(digest, DATA.len() as u64, meta()).await.unwrap().unwrap();
        session.write(&DATA[..25]).unwrap();
        // Crash: the session is dropped without suspend or commit.
        drop(session);
    }
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let source = Scripted::new("origin", DATA);
    let opens = Arc::clone(&source.opens);
    fetcher.fetch(&request(DATA), &[Arc::new(source) as Arc<dyn BlobSource>], None).await.unwrap();
    assert_eq!(*opens.lock().unwrap(), vec![25], "resumed from the bytes on disk");
}

#[tokio::test]
async fn complete_partial_is_verified_after_reopen_without_opening_a_source() {
    let env = env();
    let req = request(DATA);
    {
        let store = store(&env).await;
        let mut session = store.begin_write(req.digest, req.size_bytes, meta()).await.unwrap().unwrap();
        session.write(DATA).unwrap();
        // Crash after the last byte but before verification or promotion.
        drop(session);
    }
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let source = Scripted::new("origin", DATA);
    let opens = Arc::clone(&source.opens);
    let record = fetcher.fetch(&req, &[Arc::new(source)], None).await.unwrap();
    assert!(opens.lock().unwrap().is_empty(), "a complete partial must not request a range at EOF");
    assert_eq!(record.source_kind, RecordSource::Local);
    assert_eq!(std::fs::read(store.verified_path(&req.digest).await.unwrap().unwrap()).unwrap(), DATA);
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn corrupt_complete_partial_is_discarded_and_downloaded_from_zero() {
    let env = env();
    let req = request(DATA);
    let store = store(&env).await;
    let mut corrupt = DATA.to_vec();
    corrupt[0] ^= 1;
    let mut session = store.begin_write(req.digest, req.size_bytes, meta()).await.unwrap().unwrap();
    session.write(&corrupt).unwrap();
    session.suspend("origin").await.unwrap();
    let fetcher = Fetcher::new(store.clone(), 1);
    // A full length is not proof of integrity, even with no source available.
    assert!(matches!(fetcher.fetch(&req, &[], None).await, Err(FetchError::Exhausted)));
    assert!(store.stat(&req.digest).await.unwrap().is_none());
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);

    let mut session = store.begin_write(req.digest, req.size_bytes, meta()).await.unwrap().unwrap();
    session.write(&corrupt).unwrap();
    session.suspend("origin").await.unwrap();
    let source = Scripted::new("origin", DATA);
    let opens = Arc::clone(&source.opens);
    let record = fetcher.fetch(&req, &[Arc::new(source)], None).await.unwrap();
    assert_eq!(*opens.lock().unwrap(), vec![0], "a corrupt complete partial must restart from zero");
    assert_eq!(record.source_kind, RecordSource::Origin);
    assert_eq!(std::fs::read(store.verified_path(&req.digest).await.unwrap().unwrap()).unwrap(), DATA);
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn transport_error_after_last_byte_still_verifies_complete_object() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let mut first = Scripted::new("origin-a", DATA);
    first.fail_after = Some(DATA.len());
    let second = Scripted::new("origin-b", DATA);
    let second_opens = Arc::clone(&second.opens);
    let sources: Vec<Arc<dyn BlobSource>> = vec![Arc::new(first), Arc::new(second)];
    let observer = Outcomes::default();
    let record = fetcher.fetch(&request(DATA), &sources, Some(&observer)).await.unwrap();
    assert!(second_opens.lock().unwrap().is_empty(), "no fallback request at EOF");
    assert_eq!(*observer.0.lock().unwrap(), vec![("origin-a".to_owned(), AttemptOutcome::Completed)]);
    assert_eq!(record.source_kind, RecordSource::Origin);
    assert_eq!(std::fs::read(store.verified_path(&record.sha256).await.unwrap().unwrap()).unwrap(), DATA);
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn reconciliation_handles_every_crash_boundary() {
    let env = env();
    let good = Sha256Digest::of(DATA);
    let cas = env.dir.path().join("cas/sha256");
    {
        let store = store(&env).await;
        store.import_file(&write_temp(&env, "good", DATA), good, DATA.len() as u64, meta()).await.unwrap();
    }
    // (a) Row without file: the file vanished.
    let vanished = Sha256Digest::of(b"vanished");
    {
        let store = store(&env).await;
        store.import_file(&write_temp(&env, "v", b"vanished"), vanished, 8, meta()).await.unwrap();
    }
    std::fs::remove_file(cas.join(vanished.fanout()).join(vanished.to_hex())).unwrap();
    // (b) File renamed into place but the row was never written.
    let adopted = Sha256Digest::of(b"adopt me");
    std::fs::create_dir_all(cas.join(adopted.fanout())).unwrap();
    std::fs::write(cas.join(adopted.fanout()).join(adopted.to_hex()), b"adopt me").unwrap();
    // (c) A file whose bytes do not match its name.
    let liar = Sha256Digest::of(b"liar");
    std::fs::create_dir_all(cas.join(liar.fanout())).unwrap();
    std::fs::write(cas.join(liar.fanout()).join(liar.to_hex()), b"not liar").unwrap();
    // (d) An orphan partial without a row, and junk in the CAS tree.
    std::fs::write(env.dir.path().join("partial").join(format!("{}.part", Sha256Digest::of(b"x").to_hex())), b"x")
        .unwrap();
    std::fs::write(cas.join(good.fanout()).join("not-a-digest"), b"junk").unwrap();

    let store = store(&env).await;
    assert!(store.stat(&good).await.unwrap().is_some());
    assert!(store.stat(&vanished).await.unwrap().is_none());
    let adopted_record = store.stat(&adopted).await.unwrap().unwrap();
    assert_eq!(
        adopted_record.source_kind,
        player_state::repo::cas::SourceKind::Local,
        "adopted orphans are recorded as local"
    );
    assert!(store.stat(&liar).await.unwrap().is_none());
    assert!(!cas.join(liar.fanout()).join(liar.to_hex()).exists());
    assert_eq!(std::fs::read_dir(env.dir.path().join("partial")).unwrap().count(), 0);
    assert!(!cas.join(good.fanout()).join("not-a-digest").exists());
}

fn write_temp(env: &Env, name: &str, bytes: &[u8]) -> PathBuf {
    let path = env.dir.path().join(format!("{name}.src"));
    std::fs::write(&path, bytes).unwrap();
    path
}

#[tokio::test]
async fn concurrent_fetches_of_one_object_open_one_source() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 4);
    let mut source = Scripted::new("origin", DATA);
    source.delay = Some(Duration::from_millis(100));
    let opens = Arc::clone(&source.opens);
    let source: Arc<dyn BlobSource> = Arc::new(source);
    let mut tasks = Vec::new();
    for _ in 0..4 {
        let fetcher = fetcher.clone();
        let source = Arc::clone(&source);
        tasks.push(tokio::spawn(async move { fetcher.fetch(&request(DATA), &[source], None).await }));
    }
    for task in tasks {
        task.await.unwrap().unwrap();
    }
    assert_eq!(opens.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn eviction_respects_pins_and_limits() {
    let env = env();
    let store = store_with(&env, 100, 1 << 40).await;
    let a = vec![b'a'; 40];
    let b = vec![b'b'; 40];
    let c = vec![b'c'; 40];
    for bytes in [&a, &b] {
        store.import_file(&write_temp(&env, "x", bytes), Sha256Digest::of(bytes), 40, meta()).await.unwrap();
    }
    store.replace_pins(PinReason::ActivePresentation, "activation-1", vec![Sha256Digest::of(&a)]).await.unwrap();
    store.import_file(&write_temp(&env, "c", &c), Sha256Digest::of(&c), 40, meta()).await.unwrap();
    assert!(store.stat(&Sha256Digest::of(&a)).await.unwrap().is_some(), "pinned object kept");
    assert!(store.stat(&Sha256Digest::of(&b)).await.unwrap().is_none(), "unpinned object evicted");
    // Pin everything: a new object cannot fit and nothing is deleted.
    store
        .replace_pins(PinReason::ActivePresentation, "activation-1", vec![Sha256Digest::of(&a), Sha256Digest::of(&c)])
        .await
        .unwrap();
    let d = vec![b'd'; 40];
    let result = store.import_file(&write_temp(&env, "d", &d), Sha256Digest::of(&d), 40, meta()).await;
    assert!(matches!(result, Err(CasError::OverLimit)));
    assert!(matches!(store.remove(&Sha256Digest::of(&a)).await, Err(CasError::Pinned(_))));
}

#[tokio::test]
async fn free_space_reserve_is_enforced() {
    let env = env();
    let store = ContentStore::open(
        env.dir.path().join("cas"),
        env.dir.path().join("partial"),
        env.db.clone(),
        test_clock(),
        Arc::new(FixedSpace(1_000)),
        Arc::new(TestOpener),
        StorePolicy { limit_bytes: 1 << 30, reserved_free_bytes: 990 },
        Arc::new(LruByDomain),
    )
    .await
    .unwrap();
    let result =
        store.import_file(&write_temp(&env, "big", DATA), Sha256Digest::of(DATA), DATA.len() as u64, meta()).await;
    assert!(matches!(result, Err(CasError::InsufficientSpace { .. })));
}

#[tokio::test]
async fn overflowing_free_space_requirement_fails_closed() {
    let env = env();
    let store = store_with(&env, u64::MAX, u64::MAX).await;
    store.set_policy(StorePolicy { limit_bytes: u64::MAX, reserved_free_bytes: u64::MAX });
    let digest = Sha256Digest::of(DATA);
    let result = store.begin_write(digest, DATA.len() as u64, meta()).await;
    assert!(matches!(result, Err(CasError::InsufficientSpace { .. })));
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn overflowing_cache_requirement_fails_closed() {
    let env = env();
    let store = store_with(&env, u64::MAX, u64::MAX).await;
    let digest = Sha256Digest::of(DATA);
    store.import_file(&write_temp(&env, "existing", DATA), digest, DATA.len() as u64, meta()).await.unwrap();
    let result = store.begin_write(Sha256Digest::of(b"oversized"), u64::MAX, meta()).await;
    assert!(matches!(result, Err(CasError::OverLimit)));
    assert!(store.stat(&digest).await.unwrap().is_some());
    assert_eq!(store.usage().await.unwrap().partial_bytes, 0);
}

#[tokio::test]
async fn suspect_objects_are_rehashed_before_use() {
    let env = env();
    let digest = Sha256Digest::of(DATA);
    let store = store(&env).await;
    store.import_file(&write_temp(&env, "d", DATA), digest, DATA.len() as u64, meta()).await.unwrap();
    env.db.run_blocking(|c| player_state::repo::cas::mark_all_suspect(c)).unwrap();
    // Same-size corruption on disk after an unclean shutdown.
    let path = env.dir.path().join("cas/sha256").join(digest.fanout()).join(digest.to_hex());
    let mut bytes = DATA.to_vec();
    bytes[0] ^= 0x20;
    std::fs::write(&path, &bytes).unwrap();
    assert!(store.verified_path(&digest).await.unwrap().is_none());
    assert!(store.stat(&digest).await.unwrap().is_none());
    assert!(!path.exists());
    assert_eq!(store.verify(&digest).await.unwrap(), VerifyOutcome::Missing);
}

#[tokio::test]
async fn local_file_source_imports_and_resumes() {
    let env = env();
    let store = store(&env).await;
    let fetcher = Fetcher::new(store.clone(), 1);
    let path = write_temp(&env, "local", DATA);
    let source: Arc<dyn BlobSource> = Arc::new(LocalFileSource { path });
    let record = fetcher.fetch(&request(DATA), &[source], None).await.unwrap();
    assert_eq!(record.sha256, Sha256Digest::of(DATA));
}

fn test_clock() -> SharedClock {
    ManualClock::new(player_types::Timestamp::from_unix_seconds(1_000).expect("timestamp"))
}

#[derive(Debug)]
struct FixedSpace(u64);
impl SpaceProbe for FixedSpace {
    fn available_bytes(&self, _path: &std::path::Path) -> std::io::Result<u64> {
        Ok(self.0)
    }
}

/// A portable opener for tests. Production hosts supply their own adapter
/// with the platform's race-free primitive; tests never need it.
#[derive(Debug, Default)]
struct TestOpener;
impl player_cas::SecureOpener for TestOpener {
    fn open_regular(&self, path: &std::path::Path, max_bytes: u64) -> std::io::Result<player_cas::RegularOpen> {
        use player_cas::RegularOpen;
        let metadata = match std::fs::symlink_metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(RegularOpen::Missing);
            }
            Err(error) => return Err(error),
        };
        if metadata.file_type().is_symlink() {
            return Ok(RegularOpen::Refused);
        }
        let file = std::fs::File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > max_bytes {
            return Ok(RegularOpen::Refused);
        }
        Ok(RegularOpen::Opened(file, metadata.len()))
    }
}
