//! Phone setup sessions (docs/phone-setup.md).
//!
//! While a Player has no server, Core shows a setup QR code and waits on
//! the setup relay for an envelope from Studio. A delivered address goes
//! through the URL policy and an installation identity check, then into the
//! ordinary [`PairingCoordinator::begin`]. A session stops after
//! [`SESSION_LIMIT`] so a screen left on the setup screen does not keep the
//! public relay busy; the host resumes it on a button press.
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use player_client::phone_setup::{
    PhoneSetupError, RelayAddress, RelayOutcome, SetupKey, SetupPayload, wait_for_envelope,
};
use player_client::url_policy::normalize_server_url;
use tokio::time::Instant;

use super::{PairingCoordinator, PairingHost, PairingStatus};

/// How long one setup session waits for a phone before it pauses.
pub const SESSION_LIMIT: Duration = Duration::from_secs(30 * 60);
const FIRST_BACKOFF: Duration = Duration::from_secs(15);
const MAX_BACKOFF: Duration = Duration::from_secs(5 * 60);

/// What the setup screen shows for phone setup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PhoneSetupView {
    /// Show `url` as a QR code. `rejected` is true after the last address
    /// from a phone could not be used.
    Ready { url: String, rejected: bool, code: Option<String> },
    /// Code entry (unlike a QR scan) needs local approval before contacting the server.
    Confirm { url: String, code: String },
    /// The session reached its limit. Offer a control that resumes it.
    Paused,
    /// The relay cannot be reached. Show no QR code.
    Unavailable,
}

/// The setup relay. Production uses [`SetupRelay`]; tests script it.
#[async_trait]
pub trait PhoneRelay: Send + Sync + std::fmt::Debug {
    fn address(&self) -> &RelayAddress;
    async fn register_code(&self, _key: &SetupKey, _user_agent: &str) -> Result<(), PhoneSetupError> {
        Err(PhoneSetupError::Network)
    }
    async fn revoke_code(&self, _key: &SetupKey, _user_agent: &str) {}
    async fn wait(&self, key: &SetupKey, user_agent: &str) -> Result<RelayOutcome, PhoneSetupError>;
}

#[derive(Debug, Clone, Default)]
pub struct SetupRelay(pub RelayAddress);

impl SetupRelay {
    /// The relay at `origin`, or the public relay when `origin` is `None`.
    /// Returns `None` for an address the server URL policy rejects.
    pub fn at(origin: Option<&str>) -> Option<Self> {
        match origin {
            None => Some(Self::default()),
            Some(origin) => RelayAddress::new(origin).ok().map(Self),
        }
    }
}

#[async_trait]
impl PhoneRelay for SetupRelay {
    fn address(&self) -> &RelayAddress {
        &self.0
    }
    async fn register_code(&self, key: &SetupKey, user_agent: &str) -> Result<(), PhoneSetupError> {
        key.register_code(&self.0, user_agent).await
    }
    async fn revoke_code(&self, key: &SetupKey, user_agent: &str) {
        let _ = key.revoke_code(&self.0, user_agent).await;
    }
    async fn wait(&self, key: &SetupKey, user_agent: &str) -> Result<RelayOutcome, PhoneSetupError> {
        wait_for_envelope(&self.0, key, user_agent).await
    }
}

enum Ended {
    /// Pairing started; the setup surface is no longer current.
    Paired,
    /// The Player left the setup state for another reason.
    Inactive,
    Paused,
}

impl PairingCoordinator {
    /// Enables phone setup with `relay`. Without it the setup surface shows
    /// discovery and manual entry only.
    pub fn with_phone_setup(mut self, relay: Arc<dyn PhoneRelay>) -> Self {
        self.phone = Some(relay);
        self
    }

    /// Starts a new session after [`PhoneSetupView::Paused`].
    pub fn resume_phone_setup(&self) {
        self.control.phone_resume.notify_waiters();
    }

    /// Only a response to the current visible confirmation can advance setup.
    /// A stale or duplicated response never contacts a server.
    pub fn respond_phone_setup(&self, code: &str, accept: bool) -> bool {
        let mut pending = self.control.phone_confirmation.lock().unwrap_or_else(|error| error.into_inner());
        if !pending.as_ref().is_some_and(|(current, _)| current == code) {
            return false;
        }
        pending.take().is_some_and(|(_, response)| response.send(accept).is_ok())
    }

    pub(super) fn phone_view(&self) -> Option<PhoneSetupView> {
        self.control.phone_view.lock().unwrap_or_else(|error| error.into_inner()).clone()
    }

    pub(super) fn set_phone_active(&self, active: bool) {
        self.control.phone_active.send_if_modified(|current| std::mem::replace(current, active) != active);
    }

    pub(super) fn phone_active(&self) -> bool {
        *self.control.phone_active.borrow()
    }

    async fn show_phone(&self, host: &impl PairingHost, view: Option<PhoneSetupView>) {
        *self.control.phone_view.lock().unwrap_or_else(|error| error.into_inner()) = view.clone();
        if self.phone_active() {
            host.show_pairing(PairingStatus::Setup { phone: view }).await;
        }
    }

    async fn until_inactive(&self) {
        let mut active = self.control.phone_active.subscribe();
        let _ = active.wait_for(|active| !active).await;
    }

    /// Runs beside the pairing loop for the life of the host.
    pub(super) async fn run_phone_setup(&self, user_agent: &str, host: &impl PairingHost, wake: &tokio::sync::Notify) {
        let Some(relay) = self.phone.clone() else { return std::future::pending().await };
        let mut active = self.control.phone_active.subscribe();
        loop {
            if active.wait_for(|active| *active).await.is_err() {
                return;
            }
            tracing::info!(component = "phone_setup", event = "session_started");
            match self.session(relay.as_ref(), user_agent, host).await {
                Ended::Paired => {
                    self.set_phone_active(false);
                    *self.control.phone_view.lock().unwrap_or_else(|error| error.into_inner()) = None;
                    wake.notify_one();
                }
                Ended::Inactive => {
                    *self.control.phone_view.lock().unwrap_or_else(|error| error.into_inner()) = None;
                }
                Ended::Paused => {
                    tracing::info!(component = "phone_setup", event = "paused");
                    // Notify::notify_waiters reaches a Notified created before publication,
                    // even if the host handles Resume before we first poll it.
                    let resume = self.control.phone_resume.notified();
                    self.show_phone(host, Some(PhoneSetupView::Paused)).await;
                    tokio::select! {
                        () = resume => {}
                        () = self.until_inactive() => {
                            *self.control.phone_view.lock().unwrap_or_else(|error| error.into_inner()) = None;
                        }
                    }
                }
            }
        }
    }

    async fn session(&self, relay: &dyn PhoneRelay, user_agent: &str, host: &impl PairingHost) -> Ended {
        let deadline = Instant::now() + SESSION_LIMIT;
        let mut backoff = FIRST_BACKOFF;
        let mut rejected = false;
        loop {
            let Ok(key) = SetupKey::generate() else {
                self.show_phone(host, Some(PhoneSetupView::Unavailable)).await;
                return Ended::Paused;
            };
            let resume = self.control.phone_resume.notified();
            tokio::pin!(resume);
            let url = key.qr_url(relay.address());
            let code_key = key.code_entry_key();
            self.show_phone(host, Some(PhoneSetupView::Ready { url: url.clone(), rejected, code: None })).await;
            let registered = tokio::select! {
                () = self.until_inactive() => return Ended::Inactive,
                () = tokio::time::sleep_until(deadline) => return Ended::Paused,
                () = &mut resume => continue,
                result = relay.register_code(&code_key, user_agent) => result.is_ok(),
            };
            let code = registered.then(|| code_key.short_code());
            if registered {
                self.show_phone(host, Some(PhoneSetupView::Ready { url, rejected, code: code.clone() })).await;
            }
            let outcome = tokio::select! {
                () = self.until_inactive() => {
                    if registered { relay.revoke_code(&code_key, user_agent).await; }
                    return Ended::Inactive;
                }
                () = tokio::time::sleep_until(deadline) => {
                    if registered { relay.revoke_code(&code_key, user_agent).await; }
                    return Ended::Paused;
                }
                () = &mut resume => {
                    if registered { relay.revoke_code(&code_key, user_agent).await; }
                    continue;
                }
                outcome = relay.wait(&key, user_agent) => outcome,
            };
            if registered {
                relay.revoke_code(&code_key, user_agent).await;
            }
            if !self.phone_active() {
                return Ended::Inactive;
            }
            match outcome {
                Ok(RelayOutcome::Envelope(envelope)) => {
                    backoff = FIRST_BACKOFF;
                    let result = match key.open(&envelope) {
                        Ok(payload) => self.accept(payload, user_agent, host).await,
                        Err(_) if registered => match code_key.open(&envelope) {
                            Ok(payload) => {
                                let Ok(url) = normalize_server_url(&payload.server_url) else {
                                    rejected = true;
                                    continue;
                                };
                                if !url.starts_with("https://") {
                                    rejected = true;
                                    continue;
                                }
                                let code = code.expect("a registered code");
                                let (response, decision) = tokio::sync::oneshot::channel();
                                *self.control.phone_confirmation.lock().unwrap_or_else(|error| error.into_inner()) =
                                    Some((code.clone(), response));
                                self.show_phone(host, Some(PhoneSetupView::Confirm { url, code })).await;
                                let decision = tokio::select! {
                                    () = self.until_inactive() => None,
                                    () = tokio::time::sleep_until(deadline) => None,
                                    result = decision => result.ok(),
                                };
                                self.control
                                    .phone_confirmation
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner())
                                    .take();
                                match decision {
                                    Some(true) if self.phone_active() => self.accept(payload, user_agent, host).await,
                                    Some(false) => {
                                        rejected = false;
                                        continue;
                                    }
                                    _ => return if self.phone_active() { Ended::Paused } else { Ended::Inactive },
                                }
                            }
                            Err(_) => Err("envelope_unopened"),
                        },
                        Err(_) => Err("envelope_unopened"),
                    };
                    match result {
                        Ok(()) => return Ended::Paired,
                        Err(reason) => {
                            tracing::warn!(component = "phone_setup", event = "address_rejected", reason);
                            rejected = true;
                        }
                    }
                }
                Ok(RelayOutcome::Expired | RelayOutcome::Replaced | RelayOutcome::Closed) => {
                    backoff = FIRST_BACKOFF;
                }
                Err(PhoneSetupError::Envelope) => {
                    tracing::warn!(component = "phone_setup", event = "envelope_invalid");
                }
                Err(error) => {
                    tracing::warn!(component = "phone_setup", event = "relay_unavailable", error = %error);
                    self.show_phone(host, Some(PhoneSetupView::Unavailable)).await;
                    tokio::select! {
                        () = self.until_inactive() => return Ended::Inactive,
                        () = tokio::time::sleep_until(deadline) => return Ended::Paused,
                        () = tokio::time::sleep(backoff) => {}
                    }
                    backoff = (backoff * 2).min(MAX_BACKOFF);
                }
            }
        }
    }

    /// Opens the envelope and starts pairing with the address only when the
    /// server answers as the installation Studio named.
    async fn accept(
        &self,
        payload: SetupPayload,
        user_agent: &str,
        host: &impl PairingHost,
    ) -> Result<(), &'static str> {
        let url = normalize_server_url(&payload.server_url).map_err(|_| "server_url_rejected")?;
        self.begin_with_identity(&url, Some(payload.installation_id), user_agent, host)
            .await
            .map_err(|_| "pairing_not_started")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use player_client::pairing::{DeviceMetadata, PairingFileError};
    use player_client::phone_setup::Envelope;
    use player_client::{CredentialError, CredentialStore, DeviceCredential, PairingSession, PairingStore};
    use player_state::{OpenOptions, StateDb};
    use player_types::{InstallationId, PlayerId, Timestamp, time::ManualClock};
    use std::sync::Mutex;
    use tokio::sync::mpsc;

    use crate::{Dependencies, PairingMetadataProvider, PlayerCore};

    #[derive(Debug, Default)]
    struct Stores {
        credential: Mutex<Option<DeviceCredential>>,
        session: Mutex<Option<PairingSession>>,
    }
    impl CredentialStore for Stores {
        fn load(&self) -> Result<Option<DeviceCredential>, CredentialError> {
            Ok(self.credential.lock().unwrap().clone())
        }
        fn save(&self, credential: &DeviceCredential) -> Result<(), CredentialError> {
            *self.credential.lock().unwrap() = Some(credential.clone());
            Ok(())
        }
        fn remove(&self) -> Result<(), CredentialError> {
            self.credential.lock().unwrap().take();
            Ok(())
        }
    }
    impl PairingStore for Stores {
        fn load(&self) -> Result<Option<PairingSession>, PairingFileError> {
            Ok(self.session.lock().unwrap().clone())
        }
        fn save(&self, session: &PairingSession) -> Result<(), PairingFileError> {
            *self.session.lock().unwrap() = Some(session.clone());
            Ok(())
        }
        fn remove(&self) -> Result<(), PairingFileError> {
            self.session.lock().unwrap().take();
            Ok(())
        }
    }

    #[derive(Debug, Default)]
    struct Host {
        statuses: Mutex<Vec<PairingStatus>>,
        resume_on_pause: Mutex<Option<PairingCoordinator>>,
    }
    #[async_trait]
    impl PairingMetadataProvider for Host {
        fn new_player_id(&self) -> PlayerId {
            PlayerId::from_uuid(uuid::Uuid::from_u128(41))
        }
        async fn metadata(&self, player: PlayerId) -> DeviceMetadata {
            DeviceMetadata::new(*player.as_uuid(), "test", "Test", "TV", "1", "1.0.0", (1920, 1080), "en-US", "UTC")
        }
    }
    #[async_trait]
    impl PairingHost for Host {
        async fn show_pairing(&self, status: PairingStatus) {
            if matches!(status, PairingStatus::Setup { phone: Some(PhoneSetupView::Paused) })
                && let Some(core) = self.resume_on_pause.lock().unwrap().take()
            {
                core.resume_phone_setup();
            }
            self.statuses.lock().unwrap().push(status);
        }
    }
    impl Host {
        fn statuses(&self) -> Vec<PairingStatus> {
            self.statuses.lock().unwrap().clone()
        }
        fn last_phone(&self) -> Option<PhoneSetupView> {
            self.statuses().into_iter().rev().find_map(|status| match status {
                PairingStatus::Setup { phone } => phone,
                _ => None,
            })
        }
    }

    /// Hands out scripted outcomes, one per wait, and records each setup code.
    #[derive(Debug)]
    struct ScriptedRelay {
        address: RelayAddress,
        outcomes: tokio::sync::Mutex<mpsc::UnboundedReceiver<Result<RelayOutcome, PhoneSetupError>>>,
        codes: Mutex<Vec<String>>,
        code_urls: Mutex<Option<Vec<String>>>,
    }
    #[async_trait]
    impl PhoneRelay for ScriptedRelay {
        fn address(&self) -> &RelayAddress {
            &self.address
        }
        async fn register_code(&self, key: &SetupKey, _: &str) -> Result<(), PhoneSetupError> {
            let mut urls = self.code_urls.lock().unwrap();
            let Some(urls) = urls.as_mut() else { return Err(PhoneSetupError::Network) };
            urls.push(key.qr_url(&self.address));
            Ok(())
        }
        async fn wait(&self, key: &SetupKey, _: &str) -> Result<RelayOutcome, PhoneSetupError> {
            self.codes.lock().unwrap().push(key.code().to_owned());
            match self.outcomes.lock().await.recv().await {
                Some(outcome) => outcome,
                None => std::future::pending().await,
            }
        }
    }

    fn installation() -> InstallationId {
        InstallationId::from_uuid(uuid::Uuid::from_u128(1))
    }

    /// Public identity and one pairing session, as a Tilecast Server serves them.
    async fn server_with_creation_status(status: hyper::StatusCode) -> String {
        async fn handle(
            request: hyper::Request<hyper::body::Incoming>,
            status: hyper::StatusCode,
        ) -> Result<hyper::Response<http_body_util::Full<bytes::Bytes>>, std::convert::Infallible> {
            let mut response_status = hyper::StatusCode::OK;
            let body = match (request.method().as_str(), request.uri().path()) {
                ("GET", "/api/v1/system/identity") => serde_json::json!({"data": {
                    "product": "tilecast", "installationId": installation().to_string(),
                    "organizationName": "Library", "apiVersion": "v1", "pairingEnabled": true}}),
                ("POST", "/api/v1/player/pairing-sessions") if !status.is_success() => {
                    response_status = status;
                    serde_json::json!({"error": {"code": "rate_limited", "message": "Try again later."}})
                }
                ("POST", "/api/v1/player/pairing-sessions") => serde_json::json!({"data": {
                    "id": uuid::Uuid::from_u128(9), "code": "ABC123", "pollSecret": "p".repeat(43),
                    "expiresAt": "2027-01-15T08:10:00Z", "serverTime": "2027-01-15T08:00:00Z",
                    "pollingIntervalSeconds": 3, "approvalUrl": "/screens/pair/ABC123", "organizationName": "Library"}}),
                _ => serde_json::json!({"error": {"code": "not_found", "message": "Not found."}}),
            };
            Ok(hyper::Response::builder()
                .status(response_status)
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(body.to_string())))
                .unwrap())
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let service = hyper::service::service_fn(move |request| handle(request, status));
                tokio::spawn(
                    hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(stream), service),
                );
            }
        });
        format!("http://{address}")
    }

    async fn server() -> String {
        server_with_creation_status(hyper::StatusCode::OK).await
    }

    /// Studio's half: seals `payload` for the key in a QR code URL.
    fn seal(qr_url: &str, payload: serde_json::Value) -> Envelope {
        let fragment = qr_url.split_once('#').unwrap().1;
        let params: std::collections::HashMap<&str, &str> =
            fragment.split('&').map(|pair| pair.split_once('=').unwrap()).collect();
        let code = params["r"];
        let player = URL_SAFE_NO_PAD.decode(params["k"]).unwrap();
        use hpke::{Deserializable, Kem, Serializable, aead::AesGcm256, kdf::HkdfSha256, kem::XWing};
        let player = <XWing as Kem>::PublicKey::from_bytes(&player).unwrap();
        let (enc, mut sender) =
            hpke::setup_sender::<AesGcm256, HkdfSha256, XWing>(&hpke::OpModeS::Base, &player, b"tilecast-setup-v2")
                .unwrap();
        let ct = sender.seal(payload.to_string().as_bytes(), code.as_bytes()).unwrap();
        let envelope = serde_json::json!({"v": 2, "enc": URL_SAFE_NO_PAD.encode(enc.to_bytes()), "ct": URL_SAFE_NO_PAD.encode(ct)});
        Envelope::parse(&envelope.to_string()).unwrap()
    }

    struct Running {
        _dir: tempfile::TempDir,
        core: PairingCoordinator,
        stores: Arc<Stores>,
        host: Arc<Host>,
        relay: Arc<ScriptedRelay>,
        script: mpsc::UnboundedSender<Result<RelayOutcome, PhoneSetupError>>,
        shutdown: tokio_util::sync::CancellationToken,
    }

    impl Drop for Running {
        fn drop(&mut self) {
            self.shutdown.cancel();
        }
    }

    fn start() -> Running {
        start_with_code(false)
    }

    fn start_with_code(code: bool) -> Running {
        let dir = tempfile::tempdir().unwrap();
        let state = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
        let clock = ManualClock::new(Timestamp::from_unix_millis(1_800_000_000_000).unwrap());
        let stores = Arc::new(Stores::default());
        let (script, outcomes) = mpsc::unbounded_channel();
        let relay = Arc::new(ScriptedRelay {
            address: RelayAddress::default(),
            outcomes: tokio::sync::Mutex::new(outcomes),
            codes: Mutex::default(),
            code_urls: Mutex::new(code.then(Vec::new)),
        });
        let core = PlayerCore::new(Dependencies { state, clock })
            .pairing(stores.clone(), stores.clone())
            .with_phone_setup(relay.clone());
        let host = Arc::new(Host::default());
        let shutdown = tokio_util::sync::CancellationToken::new();
        let (task_core, task_host, task_shutdown) = (core.clone(), host.clone(), shutdown.clone());
        tokio::spawn(async move {
            let wake = tokio::sync::Notify::new();
            task_core.run("test", &*task_host, &wake, &task_shutdown).await;
        });
        Running { _dir: dir, core, stores, host, relay, script, shutdown }
    }

    async fn until<T>(host: &Host, mut found: impl FnMut(&Host) -> Option<T>) -> T {
        for _ in 0..2000 {
            if let Some(value) = found(host) {
                return value;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("timed out; statuses: {:?}", host.statuses());
    }

    fn ready_url(host: &Host) -> Option<(String, bool)> {
        match host.last_phone() {
            Some(PhoneSetupView::Ready { url, rejected, .. }) => Some((url, rejected)),
            _ => None,
        }
    }

    #[tokio::test]
    async fn a_delivered_address_starts_pairing() {
        let running = start();
        let server = server().await;
        let (url, rejected) = until(&running.host, ready_url).await;
        assert!(!rejected);
        assert!(url.starts_with("https://setup.tilecast.org/#v=2&r="));
        let envelope = seal(&url, serde_json::json!({"serverUrl": server, "installationId": installation()}));
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        until(&running.host, |host| {
            matches!(host.statuses().last(), Some(PairingStatus::Waiting { .. })).then_some(())
        })
        .await;
        assert_eq!(running.stores.session.lock().unwrap().as_ref().map(|s| s.code.clone()), Some("ABC123".into()));
        assert!(!running.core.phone_active());
    }

    #[tokio::test]
    async fn a_code_entry_requires_local_confirmation_and_decline_rotates_it() {
        let running = start_with_code(true);
        let (qr, code) = until(&running.host, |host| match host.last_phone() {
            Some(PhoneSetupView::Ready { url, code: Some(code), .. }) => Some((url, code)),
            _ => None,
        })
        .await;
        let code_url = running.relay.code_urls.lock().unwrap().as_ref().unwrap()[0].clone();
        assert_ne!(code_url, qr);
        let envelope = seal(
            &code_url,
            serde_json::json!({
                "serverUrl": "https://studio.example.org", "installationId": installation()
            }),
        );
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        until(&running.host, |host| match host.last_phone() {
            Some(PhoneSetupView::Confirm { url, code: current }) => {
                assert_eq!(url, "https://studio.example.org");
                assert_eq!(current, code);
                Some(())
            }
            _ => None,
        })
        .await;
        assert!(running.stores.session.lock().unwrap().is_none());
        assert!(!running.core.respond_phone_setup("ZZZZZZZZ", true));
        assert!(running.core.respond_phone_setup(&code, false));
        assert!(!running.core.respond_phone_setup(&code, true));
        until(&running.host, |host| match host.last_phone() {
            Some(PhoneSetupView::Ready { code: Some(next), .. }) if next != code => Some(()),
            _ => None,
        })
        .await;
        assert!(running.stores.session.lock().unwrap().is_none());
    }

    #[tokio::test]
    async fn a_rate_limited_handoff_replaces_the_consumed_code_and_can_retry() {
        let running = start();
        let rate_limited = server_with_creation_status(hyper::StatusCode::TOO_MANY_REQUESTS).await;
        let (first, _) = until(&running.host, ready_url).await;
        let envelope = seal(&first, serde_json::json!({"serverUrl": rate_limited, "installationId": installation()}));
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        let (next, rejected) = until(&running.host, |host| ready_url(host).filter(|(url, _)| *url != first)).await;
        assert!(rejected);
        assert!(running.core.phone_active());
        assert!(running.stores.session.lock().unwrap().is_none());

        let server = server().await;
        let envelope = seal(&next, serde_json::json!({"serverUrl": server, "installationId": installation()}));
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        until(&running.host, |host| {
            matches!(host.statuses().last(), Some(PairingStatus::Waiting { .. })).then_some(())
        })
        .await;
        assert!(!running.core.phone_active());
        assert!(running.stores.session.lock().unwrap().is_some());
    }

    #[tokio::test]
    async fn a_rate_limited_manual_address_keeps_phone_setup_available() {
        let running = start();
        let rate_limited = server_with_creation_status(hyper::StatusCode::TOO_MANY_REQUESTS).await;
        let (first, _) = until(&running.host, ready_url).await;
        assert!(running.core.begin(&rate_limited, "test", &*running.host).await.is_err());
        assert!(running.core.phone_active());
        assert!(running.stores.session.lock().unwrap().is_none());

        let (url, _) = until(&running.host, |host| ready_url(host).filter(|(url, _)| *url != first)).await;
        let server = server().await;
        let envelope = seal(&url, serde_json::json!({"serverUrl": server, "installationId": installation()}));
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        until(&running.host, |host| {
            matches!(host.statuses().last(), Some(PairingStatus::Waiting { .. })).then_some(())
        })
        .await;
        assert!(!running.core.phone_active());
    }

    #[tokio::test]
    async fn an_address_for_another_installation_is_rejected_with_a_new_code() {
        let running = start();
        let server = server().await;
        let (url, _) = until(&running.host, ready_url).await;
        let other = InstallationId::from_uuid(uuid::Uuid::from_u128(2));
        let envelope = seal(&url, serde_json::json!({"serverUrl": server, "installationId": other}));
        running.script.send(Ok(RelayOutcome::Envelope(envelope))).unwrap();
        let (next, rejected) = until(&running.host, |host| ready_url(host).filter(|(next, _)| *next != url)).await;
        assert!(rejected);
        assert_ne!(next, url);
        assert!(running.stores.session.lock().unwrap().is_none());
    }

    #[tokio::test]
    async fn an_expired_code_is_replaced() {
        let running = start();
        let (url, _) = until(&running.host, ready_url).await;
        running.script.send(Ok(RelayOutcome::Expired)).unwrap();
        let (next, rejected) = until(&running.host, |host| ready_url(host).filter(|(next, _)| *next != url)).await;
        assert!(!rejected);
        assert_ne!(next, url);
        let codes = running.relay.codes.lock().unwrap().clone();
        assert_eq!(codes.len(), 2);
        assert_ne!(codes[0], codes[1]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_unreachable_relay_hides_the_code_and_retries() {
        let running = start();
        until(&running.host, ready_url).await;
        running.script.send(Err(PhoneSetupError::Network)).unwrap();
        until(&running.host, |host| (host.last_phone() == Some(PhoneSetupView::Unavailable)).then_some(())).await;
        tokio::time::sleep(FIRST_BACKOFF).await;
        until(&running.host, ready_url).await;
        assert_eq!(running.relay.codes.lock().unwrap().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_resume_during_paused_publication_starts_a_new_session() {
        let running = start();
        let (first, _) = until(&running.host, ready_url).await;
        *running.host.resume_on_pause.lock().unwrap() = Some(running.core.clone());
        tokio::time::sleep(SESSION_LIMIT).await;
        until(&running.host, |host| ready_url(host).filter(|(next, _)| *next != first)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_pauses_after_its_limit_and_resumes_on_request() {
        let running = start();
        let (first, _) = until(&running.host, ready_url).await;
        tokio::time::sleep(SESSION_LIMIT).await;
        until(&running.host, |host| (host.last_phone() == Some(PhoneSetupView::Paused)).then_some(())).await;
        let codes = running.relay.codes.lock().unwrap().len();
        tokio::time::sleep(Duration::from_secs(4 * 3600)).await;
        assert_eq!(running.relay.codes.lock().unwrap().len(), codes, "a paused session leaves the relay alone");
        running.core.resume_phone_setup();
        let (next, _) = until(&running.host, |host| ready_url(host).filter(|(next, _)| *next != first)).await;
        assert_ne!(next, first);
    }

    #[tokio::test]
    async fn a_typed_address_ends_the_phone_session() {
        let running = start();
        let server = server().await;
        until(&running.host, ready_url).await;
        running.core.begin(&server, "test", &*running.host).await.unwrap();
        let shown = running.host.statuses().len();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let after = running.host.statuses();
        assert!(matches!(after[shown - 1], PairingStatus::Waiting { .. }));
        assert!(
            after[shown..].iter().all(|status| !matches!(status, PairingStatus::Setup { .. })),
            "the setup surface must not return over the pairing code: {after:?}"
        );
        assert!(!running.core.phone_active());
    }
}
