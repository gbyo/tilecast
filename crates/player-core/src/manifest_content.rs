//! Verified manifest content preparation and pin identities.
use crate::{AssetPolicy, ManifestAsset, ManifestBundle, NativeManifest, OriginBlobSource, StreamClaim, StreamReason};
use futures_util::stream::{self, StreamExt, TryStreamExt};
use player_cas::{BlobSource, CasError, ContentStore, FetchError, FetchObserver, FetchRequest, Fetcher, IngestMeta};
use player_client::AuthenticatedServer;
use player_state::repo::cas::{Domain, SourceKind};
use player_types::Sha256Digest;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// What preparation settled on: verified CAS digests to pin, plus videos
/// the renderer reads through bounded authenticated range fetches.
/// Stream claims are never pinned and never written to the store.
#[derive(Debug)]
pub struct PreparedContent {
    pub verified: Vec<Sha256Digest>,
    pub streams: Vec<StreamClaim>,
    // Retained until the caller has committed durable manifest pins.
    pub(crate) lease: player_cas::ContentLease,
}

fn is_video(asset: &ManifestAsset) -> bool {
    asset.mime_type.starts_with("video/")
}

/// The deterministic delivery partition, shared by prepare, verify, and
/// host diagnostics: the same (manifest, threshold) always settles the
/// same way. Only videos stream: `download` assets and every non-video
/// must be verified before activation, and a mid-fetch quota failure
/// fails preparation visibly instead of silently changing guarantees.
fn stream_claim(asset: &ManifestAsset, threshold: u64) -> Option<StreamClaim> {
    if !is_video(asset) {
        return None;
    }
    let reason = match asset.policy {
        AssetPolicy::Download => return None,
        AssetPolicy::Stream => StreamReason::Explicit,
        AssetPolicy::Automatic if asset.size_bytes > threshold => StreamReason::Oversize,
        AssetPolicy::Automatic => return None,
    };
    Some(StreamClaim {
        digest: asset.digest,
        size_bytes: asset.size_bytes,
        mime_type: asset.mime_type.clone(),
        download_path: asset.download_path.clone(),
        reason,
    })
}

/// The manifest's stream-backed videos at this store's threshold, for
/// host diagnostics and media-grant backends. Pure: preparation settles
/// identically, one claim per digest.
pub fn stream_claims(candidate: &NativeManifest, threshold: u64) -> Vec<StreamClaim> {
    let mut seen = BTreeSet::new();
    candidate
        .required_downloads
        .iter()
        .filter_map(|asset| stream_claim(asset, threshold))
        .filter(|claim| seen.insert(claim.digest))
        .collect()
}

pub(crate) async fn verify_content(
    store: &ContentStore,
    candidate: &NativeManifest,
) -> Result<Vec<Sha256Digest>, ManifestPreparationError> {
    let threshold = store.download_threshold_bytes();
    let mut digests = BTreeSet::new();
    for asset in &candidate.required_downloads {
        if stream_claim(asset, threshold).is_some() {
            continue;
        }
        let Some((_, record)) = store.open_verified(&asset.digest).await? else {
            return Err(ManifestPreparationError::Missing);
        };
        if record.size_bytes != asset.size_bytes {
            return Err(ManifestPreparationError::SizeMismatch);
        }
        digests.insert(asset.digest);
    }
    for bundle in &candidate.required_bundles {
        let Some((_, record)) = store.open_verified(&bundle.digest).await? else {
            return Err(ManifestPreparationError::Missing);
        };
        if record.size_bytes != bundle.size_bytes {
            return Err(ManifestPreparationError::SizeMismatch);
        }
        digests.insert(bundle.digest);
    }
    for frame in &candidate.required_frames {
        let Some((_, record)) = store.open_verified(&frame.digest).await? else {
            return Err(ManifestPreparationError::Missing);
        };
        if record.size_bytes != frame.size_bytes {
            return Err(ManifestPreparationError::SizeMismatch);
        }
        digests.insert(frame.digest);
    }
    Ok(digests.into_iter().collect())
}

pub fn manifest_pin_holder(manifest: &Sha256Digest) -> String {
    format!("{MANIFEST_PIN_PREFIX}{}", manifest.to_hex())
}

pub const MANIFEST_PIN_PREFIX: &str = "manifest-";

#[derive(Debug, thiserror::Error)]
pub enum ManifestPreparationError {
    #[error("local state failed")]
    State,
    #[error("the content store is unavailable")]
    StoreUnavailable,
    #[error("a manifest download path is invalid")]
    InvalidDownloadPath,
    #[error("the content store failed: {0}")]
    Store(#[from] CasError),
    #[error("a required object could not be fetched: {0}")]
    Fetch(#[from] FetchError),
    #[error("a cached object has the wrong size")]
    SizeMismatch,
    #[error("a required object is not in the content store")]
    Missing,
    /// A download the partition requires does not fit the store's
    /// cache/free-space policy. Explicit `download` never falls back to
    /// streaming; the operator raises the cache limit or picks `stream`.
    #[error("a required download does not fit the content store policy")]
    CacheTooSmall,
    /// The origin has no frame document for the claim: every source
    /// answered not-found for these exact bytes.
    #[error("a required Widget frame is not on the origin")]
    FrameMissing,
    /// A Widget frame source served bytes that failed verification, or
    /// the cached bytes disagree with the claim. The bytes are never
    /// used; the committed presentation stays.
    #[error("a required Widget frame failed digest verification")]
    FrameDigestInvalid,
    /// A Widget frame fetch failed in transport (unauthorized, stalled,
    /// or unreachable origin). All frame resource failures may clear when
    /// the origin recovers, so preparation retries them.
    #[error("a required Widget frame could not be fetched")]
    FrameFetchFailed,
}

impl ManifestPreparationError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::State => "state_error",
            Self::StoreUnavailable => "content_store_unavailable",
            Self::InvalidDownloadPath => "download_path_invalid",
            Self::Store(_) => "content_store_failed",
            Self::Fetch(_) => "media_fetch_failed",
            Self::SizeMismatch => "media_size_mismatch",
            Self::Missing => "media_missing",
            Self::CacheTooSmall => "media_cache_too_small",
            Self::FrameMissing => "widget_frame_missing",
            Self::FrameDigestInvalid => "widget_frame_digest_invalid",
            Self::FrameFetchFailed => "widget_frame_fetch_failed",
        }
    }
}

/// Where preparation obtains verified bytes. Production uses the
/// authenticated origin (docs/tilecast-edge.md §9.2); tests substitute
/// failing or corrupt sources. Every source feeds the same `Fetcher`, and the
/// content store verifies every byte.
pub trait ManifestSourcePlan: Send + Sync {
    fn sources(
        &self,
        digest: Sha256Digest,
        size: u64,
        origin_path: &str,
    ) -> impl std::future::Future<Output = Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError>> + Send;
    fn observer(&self, digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>>;
}

/// The authenticated Tilecast Server origin.
#[derive(Debug)]
pub struct ManifestOriginSources<'a> {
    pub server: &'a AuthenticatedServer,
}

impl ManifestSourcePlan for ManifestOriginSources<'_> {
    async fn sources(
        &self,
        _digest: Sha256Digest,
        _size: u64,
        origin_path: &str,
    ) -> Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError> {
        let origin = OriginBlobSource::new(self.server.clone(), origin_path)
            .map_err(|_| ManifestPreparationError::InvalidDownloadPath)?;
        Ok(vec![Arc::new(origin) as Arc<dyn BlobSource>])
    }

    fn observer(&self, _digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>> {
        None
    }
}

/// Fetches one object into the CAS through the verified `Fetcher`.
async fn fetch_object<P: ManifestSourcePlan>(
    store: &ContentStore,
    plan: &P,
    digest: Sha256Digest,
    size_bytes: u64,
    origin_path: &str,
    meta: IngestMeta,
) -> Result<(), ManifestPreparationError> {
    if let Some((_, record)) = store.open_verified(&digest).await? {
        if record.size_bytes != size_bytes {
            return Err(ManifestPreparationError::SizeMismatch);
        }
        return Ok(());
    }
    let request = FetchRequest { digest, size_bytes, meta };
    let sources = plan.sources(digest, size_bytes, origin_path).await?;
    let observer = plan.observer(digest);
    let record = Fetcher::new(store.clone(), 2).fetch(&request, &sources, observer.as_deref()).await?;
    if record.size_bytes != size_bytes {
        return Err(ManifestPreparationError::SizeMismatch);
    }
    Ok(())
}

/// Records per-attempt outcomes for failure attribution. The fetch
/// decision never consults this: preparation already failed by the
/// time the outcomes are read, so naming the reason cannot weaken
/// verification.
#[derive(Debug, Default)]
struct OutcomeRecorder {
    outcomes: std::sync::Mutex<Vec<player_cas::fetch::AttemptOutcome>>,
}

impl FetchObserver for OutcomeRecorder {
    fn attempt(
        &self,
        _source: &dyn BlobSource,
        outcome: player_cas::fetch::AttemptOutcome,
        _bytes: u64,
        _elapsed: std::time::Duration,
    ) {
        self.outcomes.lock().expect("observer lock").push(outcome);
    }
}

/// The attribution recorder plus the plan observer when the plan has
/// one, so hosts keep their byte counters while frame failures gain
/// their reason either way.
struct Observed<'a> {
    inner: Option<Box<dyn FetchObserver + 'a>>,
    recorder: &'a OutcomeRecorder,
}

impl FetchObserver for Observed<'_> {
    fn attempt(
        &self,
        source: &dyn BlobSource,
        outcome: player_cas::fetch::AttemptOutcome,
        bytes: u64,
        elapsed: std::time::Duration,
    ) {
        if let Some(inner) = &self.inner {
            inner.attempt(source, outcome, bytes, elapsed);
        }
        self.recorder.attempt(source, outcome, bytes, elapsed);
    }
}

/// Fetches one Widget frame with attributed failures: a missing origin
/// object, corrupt bytes, and transport trouble each name themselves,
/// so the operator can tell a bad publish from a bad network.
async fn fetch_frame_object<P: ManifestSourcePlan>(
    store: &ContentStore,
    plan: &P,
    digest: Sha256Digest,
    size_bytes: u64,
    origin_path: &str,
    meta: IngestMeta,
) -> Result<(), ManifestPreparationError> {
    use player_cas::fetch::AttemptOutcome;
    if let Some((_, record)) = store.open_verified(&digest).await? {
        if record.size_bytes != size_bytes {
            return Err(ManifestPreparationError::FrameDigestInvalid);
        }
        return Ok(());
    }
    let recorder = OutcomeRecorder::default();
    let observed = Observed { inner: plan.observer(digest), recorder: &recorder };
    let request = FetchRequest { digest, size_bytes, meta };
    let sources = plan.sources(digest, size_bytes, origin_path).await?;
    let outcome = Fetcher::new(store.clone(), 2).fetch(&request, &sources, Some(&observed)).await;
    match outcome {
        Ok(record) if record.size_bytes == size_bytes => Ok(()),
        Ok(_) => Err(ManifestPreparationError::FrameDigestInvalid),
        Err(FetchError::Exhausted) => {
            let outcomes = recorder.outcomes.lock().expect("observer lock");
            if outcomes.contains(&AttemptOutcome::IntegrityFailure) {
                Err(ManifestPreparationError::FrameDigestInvalid)
            } else if !outcomes.is_empty() && outcomes.iter().all(|outcome| *outcome == AttemptOutcome::NotFound) {
                Err(ManifestPreparationError::FrameMissing)
            } else {
                Err(ManifestPreparationError::FrameFetchFailed)
            }
        }
        Err(error) => Err(ManifestPreparationError::Fetch(error)),
    }
}

/// Fetches one required media download. A download the store cannot fit
/// fails visibly as `CacheTooSmall`; it never streams silently.
async fn fetch_required_download<P: ManifestSourcePlan>(
    store: &ContentStore,
    plan: &P,
    asset: &ManifestAsset,
) -> Result<(), ManifestPreparationError> {
    let meta =
        IngestMeta { domain: Domain::Media, content_type: Some(asset.mime_type.clone()), source: SourceKind::Origin };
    fetch_object(store, plan, asset.digest, asset.size_bytes, &asset.download_path, meta).await.map_err(|error| {
        match &error {
            ManifestPreparationError::Fetch(FetchError::Store(
                CasError::OverLimit | CasError::InsufficientSpace { .. },
            ))
            | ManifestPreparationError::Store(CasError::OverLimit | CasError::InsufficientSpace { .. }) => {
                ManifestPreparationError::CacheTooSmall
            }
            _ => error,
        }
    })
}

async fn fetch_required_bundle<P: ManifestSourcePlan>(
    store: &ContentStore,
    plan: &P,
    bundle: &ManifestBundle,
) -> Result<(), ManifestPreparationError> {
    let meta = IngestMeta {
        domain: Domain::WidgetBundle,
        content_type: Some("text/javascript".to_owned()),
        source: SourceKind::Origin,
    };
    fetch_object(store, plan, bundle.digest, bundle.size_bytes, &bundle.download_path, meta).await
}

/// One unified queue avoids delaying Widget bundles behind long media downloads.
enum RequiredObject {
    Media(ManifestAsset),
    Bundle(ManifestBundle),
}

/// Fetches every variant, Widget bundle, and Widget frame the candidate
/// needs. The caller persists and pins a candidate only after this
/// succeeds, so a manifest whose bundle or frame cannot be fetched
/// never activates: the Player keeps its last known playable
/// presentation.
pub(crate) async fn prepare_content<P: ManifestSourcePlan>(
    store: &ContentStore,
    plan: &P,
    candidate: &NativeManifest,
) -> Result<PreparedContent, ManifestPreparationError> {
    let threshold = store.download_threshold_bytes();
    let required = candidate
        .required_downloads
        .iter()
        .filter(|asset| stream_claim(asset, threshold).is_none())
        .map(|asset| asset.digest)
        .chain(candidate.required_bundles.iter().map(|bundle| bundle.digest))
        .chain(candidate.required_frames.iter().map(|frame| frame.digest))
        .collect();
    let lease = store.protect(required).await;
    let mut sizes = BTreeMap::new();
    let mut seen_stream = BTreeSet::new();
    let mut streams = Vec::new();
    let mut downloads = Vec::new();
    for asset in &candidate.required_downloads {
        if let Some(claim) = stream_claim(asset, threshold) {
            if seen_stream.insert(claim.digest) {
                streams.push(claim);
            }
            continue;
        }
        match sizes.insert(asset.digest, asset.size_bytes) {
            Some(size) if size != asset.size_bytes => return Err(ManifestPreparationError::SizeMismatch),
            Some(_) => {}
            None => downloads.push(RequiredObject::Media(asset.clone())),
        }
    }
    for bundle in &candidate.required_bundles {
        match sizes.insert(bundle.digest, bundle.size_bytes) {
            Some(size) if size != bundle.size_bytes => return Err(ManifestPreparationError::SizeMismatch),
            Some(_) => {}
            None => downloads.push(RequiredObject::Bundle(bundle.clone())),
        }
    }
    // The media and bundles share one bounded queue. Ordered buffering still
    // runs up to the configured limit concurrently, but propagates errors in
    // manifest order rather than depending on network completion order.
    // Items are owned so the futures remain `Send` for spawned workers.
    stream::iter(downloads.into_iter().map(|object| async move {
        match object {
            RequiredObject::Media(asset) => fetch_required_download(store, plan, &asset).await,
            RequiredObject::Bundle(bundle) => fetch_required_bundle(store, plan, &bundle).await,
        }
    }))
    .buffered(store.download_concurrency())
    .try_collect::<Vec<()>>()
    .await?;
    for frame in &candidate.required_frames {
        let meta = IngestMeta {
            domain: Domain::WidgetFrame,
            content_type: Some("text/html".to_owned()),
            source: SourceKind::Origin,
        };
        fetch_frame_object(store, plan, frame.digest, frame.size_bytes, &frame.download_path, meta).await?;
        sizes.insert(frame.digest, frame.size_bytes);
    }
    for digest in sizes.keys() {
        if store.verified_path(digest).await?.is_none() {
            return Err(ManifestPreparationError::Missing);
        }
    }
    Ok(PreparedContent { verified: sizes.into_keys().collect(), streams, lease })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::Mutex;

    #[derive(Debug)]
    struct UnlimitedSpace;

    impl player_cas::space::SpaceProbe for UnlimitedSpace {
        fn available_bytes(&self, _path: &Path) -> std::io::Result<u64> {
            Ok(u64::MAX)
        }
    }

    #[derive(Debug)]
    struct TestOpener;

    impl player_cas::SecureOpener for TestOpener {
        fn open_regular(&self, path: &Path, max_bytes: u64) -> std::io::Result<player_cas::RegularOpen> {
            use player_cas::RegularOpen;
            if path.symlink_metadata().is_ok_and(|meta| meta.file_type().is_symlink()) {
                return Ok(RegularOpen::Refused);
            }
            match std::fs::File::open(path) {
                Ok(file) => {
                    let meta = file.metadata()?;
                    if !meta.is_file() || meta.len() > max_bytes {
                        Ok(RegularOpen::Refused)
                    } else {
                        Ok(RegularOpen::Opened(file, meta.len()))
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(RegularOpen::Missing),
                Err(error) => Err(error),
            }
        }
    }

    async fn test_store(dir: &Path, limit_bytes: u64) -> ContentStore {
        let db = player_state::StateDb::open(dir.join("state.db"), player_state::OpenOptions::default()).unwrap();
        let clock = player_types::time::ManualClock::new(player_types::Timestamp::from_unix_millis(0).unwrap());
        ContentStore::open(
            dir.join("cas"),
            dir.join("partial"),
            db,
            clock,
            std::sync::Arc::new(UnlimitedSpace),
            std::sync::Arc::new(TestOpener),
            player_cas::StorePolicy { limit_bytes, reserved_free_bytes: 0 },
            std::sync::Arc::new(player_cas::LruByDomain),
        )
        .await
        .unwrap()
    }

    #[derive(Debug)]
    struct StaticSource {
        bytes: Vec<u8>,
    }

    #[async_trait::async_trait]
    impl BlobSource for StaticSource {
        fn kind(&self) -> player_cas::SourceKind {
            player_cas::SourceKind::Local
        }

        fn label(&self) -> String {
            "test".into()
        }

        async fn open(
            &self,
            _digest: &Sha256Digest,
            size: u64,
            _offset: u64,
        ) -> Result<player_cas::SourceStream, player_cas::SourceError> {
            use futures_util::stream::StreamExt as _;
            let body = futures_util::stream::iter([Ok::<bytes::Bytes, player_cas::SourceError>(bytes::Bytes::from(
                self.bytes.clone(),
            ))])
            .boxed();
            Ok(player_cas::SourceStream { start: 0, total_length: Some(size), body })
        }
    }

    struct StaticPlan {
        files: HashMap<Sha256Digest, Vec<u8>>,
        calls: Mutex<Vec<Sha256Digest>>,
    }

    impl ManifestSourcePlan for StaticPlan {
        async fn sources(
            &self,
            digest: Sha256Digest,
            _size: u64,
            _origin_path: &str,
        ) -> Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError> {
            self.calls.lock().unwrap().push(digest);
            let bytes = self.files.get(&digest).cloned().ok_or(ManifestPreparationError::Missing)?;
            Ok(vec![Arc::new(StaticSource { bytes }) as Arc<dyn BlobSource>])
        }

        fn observer(&self, _digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>> {
            None
        }
    }

    /// Counts actual in-flight source opens instead of just inspecting policy.
    #[derive(Debug)]
    struct TransferCount {
        active: std::sync::atomic::AtomicUsize,
        peak: std::sync::atomic::AtomicUsize,
        wave: tokio::sync::Barrier,
    }

    #[derive(Debug)]
    struct CountedSource {
        bytes: Vec<u8>,
        count: Arc<TransferCount>,
    }

    #[async_trait::async_trait]
    impl BlobSource for CountedSource {
        fn kind(&self) -> player_cas::SourceKind {
            player_cas::SourceKind::Local
        }

        fn label(&self) -> String {
            "counted".into()
        }

        async fn open(
            &self,
            _digest: &Sha256Digest,
            size: u64,
            _offset: u64,
        ) -> Result<player_cas::SourceStream, player_cas::SourceError> {
            use std::sync::atomic::Ordering;
            let active = self.count.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.count.peak.fetch_max(active, Ordering::SeqCst);
            // Hold each wave until every expected transfer has arrived, even on slow filesystems.
            tokio::time::timeout(std::time::Duration::from_secs(30), self.count.wave.wait())
                .await
                .expect("configured concurrent transfers did not reach the source");
            self.count.active.fetch_sub(1, Ordering::SeqCst);
            use futures_util::stream::StreamExt as _;
            let body =
                futures_util::stream::iter([Ok::<_, player_cas::SourceError>(bytes::Bytes::from(self.bytes.clone()))])
                    .boxed();
            Ok(player_cas::SourceStream { start: 0, total_length: Some(size), body })
        }
    }

    struct CountedPlan {
        files: HashMap<Sha256Digest, Vec<u8>>,
        count: Arc<TransferCount>,
    }

    impl ManifestSourcePlan for CountedPlan {
        async fn sources(
            &self,
            digest: Sha256Digest,
            _size: u64,
            _origin_path: &str,
        ) -> Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError> {
            let bytes = self.files.get(&digest).cloned().ok_or(ManifestPreparationError::Missing)?;
            Ok(vec![Arc::new(CountedSource { bytes, count: self.count.clone() })])
        }

        fn observer(&self, _digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>> {
            None
        }
    }

    fn video_asset(asset: uuid::Uuid, variant: uuid::Uuid, digest: Sha256Digest, size: u64) -> serde_json::Value {
        serde_json::json!({
            "assetId": asset, "variantId": variant, "sha256": digest.to_hex(),
            "fileSize": size, "mimeType": "video/mp4",
            "downloadPath": format!("/api/v1/player/assets/{asset}/variants/{variant}"),
        })
    }

    fn image_asset(asset: uuid::Uuid, variant: uuid::Uuid, digest: Sha256Digest, size: u64) -> serde_json::Value {
        let mut value = video_asset(asset, variant, digest, size);
        value["mimeType"] = serde_json::json!("image/png");
        value
    }

    fn item(asset: uuid::Uuid, variant: uuid::Uuid, policy: &str) -> serde_json::Value {
        serde_json::json!({
            "id": uuid::Uuid::new_v4(), "assetId": asset, "variantId": variant,
            "assetType": "video", "deliveryPolicy": policy,
        })
    }

    fn candidate(assets: Vec<serde_json::Value>, items: Vec<serde_json::Value>) -> NativeManifest {
        let screen = player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let document = serde_json::json!({
            "schemaVersion": 11, "manifestVersion": 1, "screenId": screen, "mode": "presentation",
            "assets": assets,
            "playlist": {"id": uuid::Uuid::from_u128(5), "items": items},
            "playlists": [], "schedules": [], "widgets": [], "dataSources": [], "plugins": [],
        });
        let digest = crate::manifest_digest(&document);
        NativeManifest::parse(document, screen, digest).unwrap()
    }

    fn asset_ids(n: u128) -> (uuid::Uuid, uuid::Uuid) {
        (uuid::Uuid::from_u128(n), uuid::Uuid::from_u128(n + 1))
    }

    #[tokio::test]
    async fn preparation_keeps_its_own_media_under_cache_pressure() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 100).await;
        let update = vec![9u8; 60];
        let update_digest = Sha256Digest::of(&update);
        let path = dir.path().join("update");
        std::fs::write(&path, &update).unwrap();
        store
            .import_file(
                &path,
                update_digest,
                60,
                IngestMeta { domain: Domain::Update, content_type: None, source: SourceKind::Local },
            )
            .await
            .unwrap();
        let a = vec![1u8; 40];
        let b = vec![2u8; 40];
        let ad = Sha256Digest::of(&a);
        let bd = Sha256Digest::of(&b);
        let (aa, av) = asset_ids(100);
        let (ba, bv) = asset_ids(200);
        let manifest = candidate(
            vec![video_asset(aa, av, ad, 40), video_asset(ba, bv, bd, 40)],
            vec![item(aa, av, "download"), item(ba, bv, "download")],
        );
        let plan = StaticPlan { files: [(ad, a), (bd, b)].into_iter().collect(), calls: Mutex::new(vec![]) };
        let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
        assert_eq!(prepared.verified.len(), 2);
        assert_eq!(plan.calls.lock().unwrap().len(), 2);
        assert!(store.open_verified(&update_digest).await.unwrap().is_none());
        assert_eq!(store.evict(u64::MAX).await.unwrap(), 0, "lease survives until durable pin handoff");
        assert_eq!(manifest.verify_content(&store).await.unwrap().len(), 2);
        drop(prepared);
        assert_eq!(store.evict(u64::MAX).await.unwrap(), 80);
    }

    #[tokio::test]
    async fn prepare_partitions_downloads_and_streams() {
        let dir = tempfile::tempdir().unwrap();
        // Threshold 1000: the 100-byte video downloads, the 2000-byte one streams.
        let store = test_store(dir.path(), 2000).await;
        assert_eq!(store.download_threshold_bytes(), 1000);
        let small_bytes = vec![7u8; 100];
        let small_digest = Sha256Digest::of(&small_bytes);
        let big_digest = Sha256Digest::of(b"a video far too large to cache");
        let (sa, sv) = asset_ids(100);
        let (ba, bv) = asset_ids(200);
        let manifest = candidate(
            vec![video_asset(sa, sv, small_digest, 100), video_asset(ba, bv, big_digest, 2000)],
            vec![item(sa, sv, "automatic"), item(ba, bv, "automatic")],
        );
        let plan = StaticPlan { files: [(small_digest, small_bytes)].into_iter().collect(), calls: Mutex::new(vec![]) };
        let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
        assert_eq!(prepared.verified, vec![small_digest]);
        assert_eq!(prepared.streams.len(), 1);
        assert_eq!(prepared.streams[0].digest, big_digest);
        assert_eq!(prepared.streams[0].reason, crate::StreamReason::Oversize);
        // The oversize video was never fetched; verify accepts the partition.
        assert_eq!(*plan.calls.lock().unwrap(), vec![small_digest]);
        assert!(store.open_verified(&small_digest).await.unwrap().is_some());
        assert!(store.open_verified(&big_digest).await.unwrap().is_none());
        assert_eq!(manifest.verify_content(&store).await.unwrap(), vec![small_digest]);
    }

    #[tokio::test]
    async fn explicit_stream_never_fetches() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let digest = Sha256Digest::of(b"a small explicit stream");
        let (asset, variant) = asset_ids(300);
        let manifest = candidate(vec![video_asset(asset, variant, digest, 24)], vec![item(asset, variant, "stream")]);
        struct Refuse;
        impl ManifestSourcePlan for Refuse {
            async fn sources(
                &self,
                _digest: Sha256Digest,
                _size: u64,
                _origin_path: &str,
            ) -> Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError> {
                panic!("stream claims must not fetch")
            }

            fn observer(&self, _digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>> {
                None
            }
        }
        let prepared = manifest.prepare_content(&store, &Refuse).await.unwrap();
        assert!(prepared.verified.is_empty());
        assert_eq!(prepared.streams.len(), 1);
        assert_eq!(prepared.streams[0].reason, crate::StreamReason::Explicit);
        assert!(manifest.verify_content(&store).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn explicit_download_beyond_cache_fails_visibly() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 100).await;
        let bytes = vec![9u8; 2000];
        let digest = Sha256Digest::of(&bytes);
        let (asset, variant) = asset_ids(400);
        let manifest =
            candidate(vec![video_asset(asset, variant, digest, 2000)], vec![item(asset, variant, "download")]);
        let plan = StaticPlan { files: [(digest, bytes)].into_iter().collect(), calls: Mutex::new(vec![]) };
        let error = manifest.prepare_content(&store, &plan).await.unwrap_err();
        assert!(matches!(error, ManifestPreparationError::CacheTooSmall));
        assert_eq!(error.reason_code(), "media_cache_too_small");
    }

    #[tokio::test]
    async fn stream_policy_images_still_download() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let bytes = vec![3u8; 64];
        let digest = Sha256Digest::of(&bytes);
        let (asset, variant) = asset_ids(500);
        let manifest = candidate(vec![image_asset(asset, variant, digest, 64)], vec![item(asset, variant, "stream")]);
        let plan = StaticPlan { files: [(digest, bytes)].into_iter().collect(), calls: Mutex::new(vec![]) };
        let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
        assert_eq!(prepared.verified, vec![digest]);
        assert!(prepared.streams.is_empty());
    }

    #[tokio::test]
    async fn verify_reports_missing_downloads() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let digest = Sha256Digest::of(b"never fetched");
        let (asset, variant) = asset_ids(600);
        let manifest = candidate(vec![video_asset(asset, variant, digest, 13)], vec![item(asset, variant, "download")]);
        assert!(matches!(manifest.verify_content(&store).await.unwrap_err(), ManifestPreparationError::Missing));
    }

    #[tokio::test]
    async fn prepare_checks_sizes_before_deduplicating_downloads() {
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let bytes = b"shared object".to_vec();
        let digest = Sha256Digest::of(&bytes);
        let size = bytes.len() as u64;
        let (asset, variant) = asset_ids(700);
        let mut manifest =
            candidate(vec![video_asset(asset, variant, digest, size)], vec![item(asset, variant, "download")]);
        let plan = StaticPlan { files: [(digest, bytes)].into_iter().collect(), calls: Mutex::new(vec![]) };

        let mut duplicate = manifest.required_downloads[0].clone();
        duplicate.size_bytes += 1;
        manifest.required_downloads.push(duplicate);
        assert!(matches!(manifest.prepare_content(&store, &plan).await, Err(ManifestPreparationError::SizeMismatch)));
        manifest.required_downloads.pop();

        manifest.required_bundles.push(ManifestBundle {
            package_id: "acme.athletics".into(),
            package_digest: Sha256Digest::of(b"package"),
            digest,
            size_bytes: size + 1,
            download_path: "/api/v1/player/packages/acme.athletics/widgets/scoreboard".into(),
        });
        assert!(matches!(manifest.prepare_content(&store, &plan).await, Err(ManifestPreparationError::SizeMismatch)));
        assert!(plan.calls.lock().unwrap().is_empty());

        manifest.required_bundles[0].size_bytes = size;
        let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
        assert_eq!(prepared.verified, vec![digest]);
        assert_eq!(*plan.calls.lock().unwrap(), vec![digest]);
        assert_eq!(manifest.verify_content(&store).await.unwrap(), prepared.verified);
    }

    #[tokio::test]
    async fn concurrent_limit_applies_to_media_and_bundles_together() {
        use std::sync::atomic::Ordering;
        for (limit, expected_peak) in [(1u8, 1usize), (2, 2), (8, 8)] {
            let dir = tempfile::tempdir().unwrap();
            let store = test_store(dir.path(), 1 << 20).await;
            store.set_download_concurrency(Some(limit));
            let mut assets = Vec::new();
            let mut items = Vec::new();
            let mut files = HashMap::new();
            for n in 0..7u128 {
                let bytes = format!("media-{n}").into_bytes();
                let digest = Sha256Digest::of(&bytes);
                files.insert(digest, bytes.clone());
                let (asset, variant) = asset_ids(1000 + n * 2);
                assets.push(video_asset(asset, variant, digest, bytes.len() as u64));
                items.push(item(asset, variant, "download"));
            }
            let mut manifest = candidate(assets, items);
            let bundle_bytes = b"widget-bundle".to_vec();
            let bundle_digest = Sha256Digest::of(&bundle_bytes);
            manifest.required_bundles.push(ManifestBundle {
                package_id: "acme.example".into(),
                package_digest: Sha256Digest::of(b"package"),
                digest: bundle_digest,
                size_bytes: bundle_bytes.len() as u64,
                download_path: "/api/v1/player/packages/acme.example/widgets/test".into(),
            });
            files.insert(bundle_digest, bundle_bytes);
            let count = Arc::new(TransferCount {
                active: std::sync::atomic::AtomicUsize::new(0),
                peak: std::sync::atomic::AtomicUsize::new(0),
                wave: tokio::sync::Barrier::new(expected_peak),
            });
            let plan = CountedPlan { files, count: count.clone() };
            let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
            assert_eq!(prepared.verified.len(), 8);
            assert_eq!(count.peak.load(Ordering::SeqCst), expected_peak, "limit {limit}");
        }
    }

    fn frame_candidate(frame: &Sha256Digest, package: &Sha256Digest, size: u64) -> NativeManifest {
        let screen = player_types::ScreenId::from_uuid(uuid::Uuid::from_u128(1));
        let widget = uuid::Uuid::from_u128(10);
        let document = serde_json::json!({
            "schemaVersion": 19, "manifestVersion": 3, "screenId": screen, "mode": "presentation",
            "assets": [],
            "playlist": {"id": uuid::Uuid::from_u128(5), "items": [{"id": uuid::Uuid::from_u128(6),
                "assetId": widget, "assetType": "widget", "deliveryPolicy": "download"}]},
            "playlists": [], "schedules": [], "dataSources": [], "plugins": [],
            "widgets": [{"assetId": widget, "name": "Scores", "provider": "acme.athletics.scoreboard",
                "presentation": {"schemaVersion": 3, "kind": "component",
                    "requiredCapabilities": {"widget.external-runtime": 2},
                    "component": {"type": "acme.athletics.scoreboard", "version": 2,
                        "config": {}, "dataSources": [], "media": [], "empty": "render",
                        "package": {"packageId": "acme.athletics",
                            "digest": format!("sha256:{}", package.to_hex()),
                            "frame": {"sha256": frame.to_hex(), "fileSize": size,
                                "downloadPath": "/api/v1/player/packages/acme.athletics/widgets/scoreboard/frame"}}}}}],
        });
        let digest = crate::manifest_digest(&document);
        let manifest = NativeManifest::parse(document, screen, digest).unwrap();
        assert_eq!(manifest.required_frames.len(), 1);
        manifest
    }

    #[derive(Debug)]
    struct FailingSource {
        error: &'static str,
    }

    #[async_trait::async_trait]
    impl BlobSource for FailingSource {
        fn kind(&self) -> player_cas::SourceKind {
            player_cas::SourceKind::Origin
        }

        fn label(&self) -> String {
            "failing".into()
        }

        async fn open(
            &self,
            _digest: &Sha256Digest,
            _size: u64,
            _offset: u64,
        ) -> Result<player_cas::SourceStream, player_cas::SourceError> {
            Err(match self.error {
                "missing" => player_cas::SourceError::NotFound,
                _ => player_cas::SourceError::Retryable("unreachable".into()),
            })
        }
    }

    struct FailingPlan {
        error: &'static str,
    }

    impl ManifestSourcePlan for FailingPlan {
        async fn sources(
            &self,
            _digest: Sha256Digest,
            _size: u64,
            _origin_path: &str,
        ) -> Result<Vec<Arc<dyn BlobSource>>, ManifestPreparationError> {
            Ok(vec![Arc::new(FailingSource { error: self.error }) as Arc<dyn BlobSource>])
        }

        fn observer(&self, _digest: Sha256Digest) -> Option<Box<dyn FetchObserver + '_>> {
            None
        }
    }

    #[tokio::test]
    async fn frame_failures_name_themselves() {
        let frame = Sha256Digest::of(b"frame document");
        let package = Sha256Digest::of(b"package");
        // Exact bytes verify and pin like any other object.
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let manifest = frame_candidate(&frame, &package, 14);
        let plan = StaticPlan {
            files: [(frame, b"frame document".to_vec())].into_iter().collect(),
            calls: Mutex::new(vec![]),
        };
        let prepared = manifest.prepare_content(&store, &plan).await.unwrap();
        assert_eq!(prepared.verified, vec![frame]);
        // A source that lacks the object names the missing frame.
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let error = manifest.prepare_content(&store, &FailingPlan { error: "missing" }).await.unwrap_err();
        assert!(matches!(error, ManifestPreparationError::FrameMissing), "{error:?}");
        assert_eq!(error.reason_code(), "widget_frame_missing");
        // A stalled origin names the transport failure, which retries.
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let error = manifest.prepare_content(&store, &FailingPlan { error: "stalled" }).await.unwrap_err();
        assert!(matches!(error, ManifestPreparationError::FrameFetchFailed), "{error:?}");
        assert_eq!(error.reason_code(), "widget_frame_fetch_failed");
        // Wrong bytes fail verification and are never used.
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let plan = StaticPlan {
            files: [(frame, b"tampered bytes".to_vec())].into_iter().collect(),
            calls: Mutex::new(vec![]),
        };
        let error = manifest.prepare_content(&store, &plan).await.unwrap_err();
        assert!(matches!(error, ManifestPreparationError::FrameDigestInvalid), "{error:?}");
        assert_eq!(error.reason_code(), "widget_frame_digest_invalid");
        assert!(store.open_verified(&frame).await.unwrap().is_none());
        // A cached object that disagrees with the claim fails the same way.
        let dir = tempfile::tempdir().unwrap();
        let store = test_store(dir.path(), 1 << 20).await;
        let plan = StaticPlan {
            files: [(frame, b"frame document".to_vec())].into_iter().collect(),
            calls: Mutex::new(vec![]),
        };
        manifest.prepare_content(&store, &plan).await.unwrap();
        let drifted = frame_candidate(&frame, &package, 15);
        let error = drifted.prepare_content(&store, &plan).await.unwrap_err();
        assert!(matches!(error, ManifestPreparationError::FrameDigestInvalid), "{error:?}");
    }
}
