//! Native pairing policy. Hosts own private stores, device facts, and surfaces.
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Duration;

use async_trait::async_trait;
use player_client::pairing::{DeviceMetadata, Enrolled, PollStatus};
use player_client::{CredentialStore, PairingSession, PairingStore, ServerClient, ServerError, ServerIdentity};
use player_state::repo::{
    binding::{self, CredentialState, ServerBinding},
    daemon,
};
use player_types::{InstallationId, PlayerId};

use crate::Dependencies;

mod phone_setup;
pub use phone_setup::{PhoneRelay, PhoneSetupView, SESSION_LIMIT as PHONE_SETUP_SESSION_LIMIT, SetupRelay};

pub const PAIRING_RETRY: Duration = Duration::from_secs(5);
const ENROLL_ATTEMPTS: u32 = 10;

#[derive(Debug, thiserror::Error)]
pub enum PairingError {
    #[error("local state is unavailable")]
    LocalStateUnavailable,
    #[error("the Player is already paired")]
    AlreadyPaired,
    #[error("setup was cancelled")]
    Cancelled,
    #[error("pairing is disabled")]
    PairingDisabled,
    #[error("the pairing session could not be stored")]
    SessionNotStored,
    #[error(transparent)]
    Server(#[from] ServerError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingOutcome {
    Enrolled,
    Replace(String),
    Retry,
}

/// Device facts are collected only after public installation identity answers.
#[async_trait]
pub trait PairingMetadataProvider: Send + Sync {
    fn new_player_id(&self) -> PlayerId;
    async fn metadata(&self, player: PlayerId) -> DeviceMetadata;
}

/// Semantic pairing state. Hosts construct their own Runtime status payloads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingStatus {
    Paired,
    Enrolled,
    /// No server. `phone` is the phone setup state while it is enabled.
    Setup {
        phone: Option<PhoneSetupView>,
    },
    AddressRejected,
    Reset,
    Waiting {
        /// The server this session pairs with. A host that did not start
        /// the session itself (phone setup, a resumed session) learns it here.
        server_url: String,
        code: String,
        approval_url: String,
        organization_name: Option<String>,
        expires_at: player_types::Timestamp,
        server_time: Option<String>,
    },
    Renewing {
        reason: String,
    },
}

#[async_trait]
pub trait PairingHost: PairingMetadataProvider {
    async fn show_pairing(&self, status: PairingStatus);
}

#[derive(Debug)]
struct Control {
    suppressed: AtomicBool,
    /// Advanced by every reset. Work that began under an older value belongs
    /// to a cancelled session and must not save, enroll, or bind.
    epoch: AtomicU64,
    renewal: Mutex<Option<String>>,
    /// True while the screen shows the setup surface for a Player without a
    /// server. Phone setup runs only then.
    phone_active: tokio::sync::watch::Sender<bool>,
    phone_view: Mutex<Option<PhoneSetupView>>,
    phone_resume: tokio::sync::Notify,
    begin_lock: tokio::sync::Mutex<()>,
    phone_confirmation: Mutex<Option<(String, tokio::sync::oneshot::Sender<bool>)>>,
}

impl Default for Control {
    fn default() -> Self {
        Self {
            suppressed: AtomicBool::default(),
            epoch: AtomicU64::default(),
            renewal: Mutex::default(),
            phone_active: tokio::sync::watch::Sender::new(false),
            phone_view: Mutex::default(),
            phone_resume: tokio::sync::Notify::new(),
            begin_lock: tokio::sync::Mutex::new(()),
            phone_confirmation: Mutex::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PairingCoordinator {
    dependencies: Dependencies,
    credentials: Arc<dyn CredentialStore>,
    sessions: Arc<dyn PairingStore>,
    control: Arc<Control>,
    phone: Option<Arc<dyn PhoneRelay>>,
}

impl PairingCoordinator {
    pub fn new(
        dependencies: Dependencies,
        credentials: Arc<dyn CredentialStore>,
        sessions: Arc<dyn PairingStore>,
    ) -> Self {
        Self { dependencies, credentials, sessions, control: Arc::new(Control::default()), phone: None }
    }

    pub async fn begin(&self, url: &str, user_agent: &str, host: &impl PairingHost) -> Result<(), PairingError> {
        self.begin_with_identity(url, None, user_agent, host).await
    }

    async fn begin_with_identity(
        &self,
        url: &str,
        expected: Option<InstallationId>,
        user_agent: &str,
        host: &impl PairingHost,
    ) -> Result<(), PairingError> {
        // Explicit local entry cancels any phone handoff already in flight.
        // A phone handoff itself stays active until its session is created,
        // so rejection can rotate the consumed rendezvous.
        let (epoch, was_phone_active) = if expected.is_none() {
            let epoch = self.control.epoch.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
            let was_active = self.control.phone_active.send_if_modified(|active| std::mem::replace(active, false));
            (epoch, was_active)
        } else {
            (self.control.epoch.load(Ordering::Acquire), false)
        };
        let _begin = self.control.begin_lock.lock().await;
        if self.cancelled_since(epoch) || (expected.is_some() && !self.phone_active()) {
            return Err(PairingError::Cancelled);
        }
        let result: Result<(), PairingError> = async {
            self.may_pair().await?;
            if self.cancelled_since(epoch) {
                return Err(PairingError::Cancelled);
            }
            // An explicit repair attempt resumes automatic repair, even if
            // this address is rejected. A failed phone handoff does not.
            if expected.is_none() {
                self.control.suppressed.store(false, Ordering::Release);
            }
            let client = ServerClient::new(url, user_agent)?;
            let session = self.create_with_identity(&client, host, expected, Some(epoch)).await?;
            self.set_phone_active(false);
            self.control.suppressed.store(false, Ordering::Release);
            tracing::info!(component = "pairing", event = "session_created", server = %client.base_url());
            self.show_session(host, &session).await;
            Ok(())
        }
        .await;
        // Restore phone setup after a failed local attempt, but never over a
        // newer attempt, a reset, or an existing saved pairing session.
        if result.is_err()
            && was_phone_active
            && self.may_pair().await.is_ok()
            && matches!(self.sessions.load(), Ok(None))
            && !self.cancelled_since(epoch)
        {
            self.set_phone_active(true);
        }
        result
    }

    pub async fn reset(&self, host: &impl PairingHost) {
        self.control.suppressed.store(true, Ordering::Release);
        self.control.epoch.fetch_add(1, Ordering::AcqRel);
        self.set_phone_active(false);
        let _begin = self.control.begin_lock.lock().await;
        self.take_renewal();
        let _ = self.sessions.remove();
        host.show_pairing(PairingStatus::Reset).await;
    }

    async fn show_session(&self, host: &impl PairingHost, session: &PairingSession) {
        host.show_pairing(PairingStatus::Waiting {
            server_url: session.server_url.clone(),
            code: session.code.clone(),
            approval_url: session.approval_url.clone(),
            organization_name: session.organization_name.clone(),
            expires_at: session.expires_at,
            server_time: session.server_time.clone(),
        })
        .await;
    }

    fn renew_later(&self, url: &str) {
        *self.control.renewal.lock().unwrap_or_else(|error| error.into_inner()) = Some(url.to_owned());
    }

    fn take_renewal(&self) -> Option<String> {
        self.control.renewal.lock().unwrap_or_else(|error| error.into_inner()).take()
    }

    /// Run one reconciliation pass; return the existing protocol's next delay.
    pub async fn reconcile(&self, user_agent: &str, host: &impl PairingHost) -> Duration {
        let mut delay = None;
        let mut phone_active = false;
        match self.may_pair().await {
            Err(_) => host.show_pairing(PairingStatus::Paired).await,
            Ok(bound) => match self.sessions.load() {
                Ok(Some(session)) => {
                    self.show_session(host, &session).await;
                    let interval = Duration::from_secs(u64::from(session.polling_interval_seconds));
                    let server_url = session.server_url.clone();
                    let outcome = match ServerClient::new(&server_url, user_agent) {
                        Ok(client) => self.step(&client, session).await,
                        Err(_) => PairingOutcome::Replace("server_url_rejected".to_owned()),
                    };
                    match outcome {
                        PairingOutcome::Enrolled => host.show_pairing(PairingStatus::Enrolled).await,
                        PairingOutcome::Retry => delay = Some(interval),
                        PairingOutcome::Replace(reason) => {
                            tracing::info!(component = "pairing", event = "session_ended", reason = reason.as_str());
                            let _ = self.sessions.remove();
                            host.show_pairing(PairingStatus::Renewing { reason }).await;
                            match ServerClient::new(&server_url, user_agent) {
                                Ok(client) => {
                                    delay = Some(Duration::ZERO);
                                    if self.create_session(&client, host).await.is_err() {
                                        tracing::warn!(
                                            component = "pairing",
                                            event = "renewal_failed",
                                            reason = "session_creation_failed"
                                        );
                                        delay = Some(PAIRING_RETRY);
                                        self.renew_later(&server_url);
                                    }
                                }
                                Err(_) => host.show_pairing(PairingStatus::AddressRejected).await,
                            }
                        }
                    }
                }
                // A session Core begins by itself is polled at once, as an
                // explicit begin is: the next pass loads and steps it.
                // Phone setup is for a Player without a server: no binding,
                // or one the operator reset away from.
                Ok(None) => match bound.filter(|record| record.credential_state != CredentialState::Stored) {
                    Some(record) if !self.control.suppressed.load(Ordering::Acquire) => {
                        if self.begin(&record.server_url, user_agent, host).await.is_err() {
                            host.show_pairing(PairingStatus::Setup { phone: None }).await;
                            delay = Some(PAIRING_RETRY * 6);
                        } else {
                            delay = Some(Duration::ZERO);
                        }
                    }
                    _ => {
                        if let Some(url) = self.take_renewal() {
                            if self.begin(&url, user_agent, host).await.is_err() {
                                self.renew_later(&url);
                                delay = Some(PAIRING_RETRY);
                            } else {
                                delay = Some(Duration::ZERO);
                            }
                        } else {
                            phone_active = self.phone.is_some();
                            self.set_phone_active(phone_active);
                            let phone = if phone_active { self.phone_view() } else { None };
                            host.show_pairing(PairingStatus::Setup { phone }).await;
                        }
                    }
                },
                Err(error) => {
                    tracing::error!(component = "pairing", event = "session_unreadable", error = %error);
                    let _ = self.sessions.remove();
                    delay = Some(PAIRING_RETRY);
                }
            },
        }
        self.set_phone_active(phone_active);
        delay.unwrap_or(Duration::from_secs(3600))
    }

    pub async fn run(
        &self,
        user_agent: &str,
        host: &impl PairingHost,
        wake: &tokio::sync::Notify,
        shutdown: &tokio_util::sync::CancellationToken,
    ) {
        let pairing = async {
            loop {
                let wait = self.reconcile(user_agent, host).await;
                tokio::select! {
                    () = shutdown.cancelled() => return,
                    () = wake.notified() => {}
                    () = tokio::time::sleep(wait) => {}
                }
            }
        };
        tokio::select! {
            () = pairing => {}
            () = self.run_phone_setup(user_agent, host, wake) => {}
            () = shutdown.cancelled() => {}
        }
        self.set_phone_active(false);
    }

    /// A binding alone is insufficient: there must also be a usable credential.
    pub async fn may_pair(&self) -> Result<Option<ServerBinding>, PairingError> {
        let bound = self
            .dependencies
            .state
            .run(|connection| binding::get(connection))
            .await
            .map_err(|_| PairingError::LocalStateUnavailable)?;
        let present = self.credentials.load().ok().flatten().is_some();
        match &bound {
            Some(record) if record.credential_state == CredentialState::Stored && present => {
                Err(PairingError::AlreadyPaired)
            }
            _ => Ok(bound),
        }
    }

    async fn player_id(&self, candidate: PlayerId) -> Result<PlayerId, PairingError> {
        let now = self.dependencies.clock.now();
        self.dependencies
            .state
            .run(move |connection| {
                if let Some(identity) = daemon::player_identity(connection)? {
                    return Ok(identity.player_id);
                }
                let id = candidate;
                daemon::set_player_identity(connection, id, daemon::PlayerIdentitySource::Generated, now)?;
                Ok(id)
            })
            .await
            .map_err(|_| PairingError::LocalStateUnavailable)
    }

    pub async fn create_session(
        &self,
        client: &ServerClient,
        metadata: &impl PairingMetadataProvider,
    ) -> Result<PairingSession, PairingError> {
        self.create_with(client, metadata).await
    }

    async fn create_with(
        &self,
        client: &impl PairingApi,
        metadata: &impl PairingMetadataProvider,
    ) -> Result<PairingSession, PairingError> {
        self.create_with_identity(client, metadata, None, None).await
    }

    async fn create_with_identity(
        &self,
        client: &impl PairingApi,
        metadata: &impl PairingMetadataProvider,
        expected: Option<InstallationId>,
        epoch: Option<u64>,
    ) -> Result<PairingSession, PairingError> {
        let identity = client.identity().await?;
        if epoch.is_some_and(|epoch| self.cancelled_since(epoch)) {
            return Err(PairingError::Cancelled);
        }
        if let Some(expected) = expected
            && identity.installation_id != expected
        {
            return Err(ServerError::IdentityMismatch { expected, actual: identity.installation_id }.into());
        }
        if !identity.pairing_enabled {
            return Err(PairingError::PairingDisabled);
        }
        let player = self.player_id(metadata.new_player_id()).await?;
        let metadata = metadata.metadata(player).await;
        if epoch.is_some_and(|epoch| self.cancelled_since(epoch)) {
            return Err(PairingError::Cancelled);
        }
        let session =
            client.create(identity.installation_id, &metadata).await?.received_at(self.dependencies.clock.now());
        if epoch.is_some_and(|epoch| self.cancelled_since(epoch)) {
            return Err(PairingError::Cancelled);
        }
        self.sessions.save(&session).map_err(|_| PairingError::SessionNotStored)?;
        Ok(session)
    }

    pub async fn step(&self, client: &ServerClient, session: PairingSession) -> PairingOutcome {
        self.step_with(client, session).await
    }

    fn cancelled_since(&self, epoch: u64) -> bool {
        let cancelled = self.control.epoch.load(Ordering::Acquire) != epoch;
        if cancelled {
            tracing::info!(component = "pairing", event = "cancelled_work_discarded");
        }
        cancelled
    }

    async fn step_with(&self, client: &impl PairingApi, session: PairingSession) -> PairingOutcome {
        let epoch = self.control.epoch.load(Ordering::Acquire);
        let session = if session.has_enrollment_token() {
            session
        } else {
            if session.is_expired(self.dependencies.clock.now()) {
                return PairingOutcome::Replace("expired".to_owned());
            }
            match client.poll(&session).await {
                Ok(PollStatus::Waiting) => return PairingOutcome::Retry,
                Ok(PollStatus::Claimed(_)) if self.cancelled_since(epoch) => return PairingOutcome::Retry,
                Ok(PollStatus::Claimed(token)) => {
                    let claimed = session.with_enrollment_token(token);
                    // Preserve the existing enrollment policy, including logging
                    // a failed token write before trying the claimed token.
                    if self.sessions.save(&claimed).is_err() {
                        tracing::error!(component = "pairing", event = "token_not_stored");
                    }
                    claimed
                }
                Ok(PollStatus::TokenLost) => return PairingOutcome::Replace("enrollment_token_lost".to_owned()),
                Ok(PollStatus::Ended(reason)) => return PairingOutcome::Replace(reason),
                Err(error) => {
                    tracing::warn!(component = "pairing", event = "poll_failed", reason = error.reason_code());
                    return PairingOutcome::Retry;
                }
            }
        };
        for attempt in 0..ENROLL_ATTEMPTS {
            if self.cancelled_since(epoch) {
                return PairingOutcome::Retry;
            }
            match client.enroll(&session).await {
                Ok(_) if self.cancelled_since(epoch) => return PairingOutcome::Retry,
                Ok(enrolled) => {
                    if self.credentials.save(&enrolled.credential).is_err() {
                        tracing::error!(component = "pairing", event = "credential_not_stored");
                        return PairingOutcome::Retry;
                    }
                    let now = self.dependencies.clock.now();
                    let record = ServerBinding {
                        server_url: session.server_url.clone(),
                        installation_id: session.installation_id,
                        organization_name: session.organization_name.clone(),
                        screen_id: Some(enrolled.screen_id),
                        screen_name: Some(enrolled.screen_name.clone()),
                        credential_state: CredentialState::Stored,
                        identity_verified_at: Some(now),
                        bound_at: now,
                    };
                    if self
                        .dependencies
                        .state
                        .run(move |connection| binding::put(connection, &record, now))
                        .await
                        .is_err()
                    {
                        return PairingOutcome::Retry;
                    }
                    let _ = self.sessions.remove();
                    tracing::info!(component = "pairing", event = "enrolled", screen = %enrolled.screen_id);
                    return PairingOutcome::Enrolled;
                }
                Err(ServerError::Network) if attempt + 1 < ENROLL_ATTEMPTS => tokio::time::sleep(PAIRING_RETRY).await,
                Err(error) => {
                    tracing::warn!(component = "pairing", event = "enrollment_refused", reason = error.reason_code());
                    return PairingOutcome::Replace("enrollment_failed".to_owned());
                }
            }
        }
        PairingOutcome::Replace("enrollment_failed".to_owned())
    }
}

#[async_trait]
trait PairingApi: Send + Sync {
    async fn identity(&self) -> Result<ServerIdentity, ServerError>;
    async fn create(
        &self,
        installation: player_types::InstallationId,
        metadata: &DeviceMetadata,
    ) -> Result<PairingSession, ServerError>;
    async fn poll(&self, session: &PairingSession) -> Result<PollStatus, ServerError>;
    async fn enroll(&self, session: &PairingSession) -> Result<Enrolled, ServerError>;
}

#[async_trait]
impl PairingApi for ServerClient {
    async fn identity(&self) -> Result<ServerIdentity, ServerError> {
        ServerClient::identity(self).await
    }
    async fn create(
        &self,
        installation: player_types::InstallationId,
        metadata: &DeviceMetadata,
    ) -> Result<PairingSession, ServerError> {
        self.create_pairing_session(installation, metadata).await
    }
    async fn poll(&self, session: &PairingSession) -> Result<PollStatus, ServerError> {
        self.poll_pairing(session).await
    }
    async fn enroll(&self, session: &PairingSession) -> Result<Enrolled, ServerError> {
        ServerClient::enroll(self, session).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use player_client::pairing::PairingFileError;
    use player_client::{CredentialError, DeviceCredential};
    use player_state::{OpenOptions, StateDb};
    use player_types::{InstallationId, ScreenId, Timestamp, time::ManualClock};
    use std::collections::VecDeque;
    use std::sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    };

    #[derive(Debug)]
    struct Stores {
        state: StateDb,
        events: Mutex<Vec<&'static str>>,
        credential: Mutex<Option<DeviceCredential>>,
        session: Mutex<Option<PairingSession>>,
        fail_credential: AtomicBool,
        fail_session: AtomicBool,
    }
    impl CredentialStore for Stores {
        fn load(&self) -> Result<Option<DeviceCredential>, CredentialError> {
            Ok(self.credential.lock().unwrap().clone())
        }
        fn save(&self, credential: &DeviceCredential) -> Result<(), CredentialError> {
            self.events.lock().unwrap().push("credential");
            if self.fail_credential.load(Ordering::Relaxed) {
                return Err(CredentialError::Permissions);
            }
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
            self.events.lock().unwrap().push(if session.has_enrollment_token() { "token" } else { "session" });
            if self.fail_session.load(Ordering::Relaxed) {
                return Err(PairingFileError::Permissions);
            }
            *self.session.lock().unwrap() = Some(session.clone());
            Ok(())
        }
        fn remove(&self) -> Result<(), PairingFileError> {
            // The session is never retired before credential and binding persist.
            assert!(self.credential.lock().unwrap().is_some());
            let bound = self.state.run_blocking(|c| binding::get(c)).unwrap().unwrap();
            assert_eq!(bound.credential_state, CredentialState::Stored);
            self.events.lock().unwrap().push("remove");
            self.session.lock().unwrap().take();
            Ok(())
        }
    }
    #[async_trait]
    impl PairingMetadataProvider for Stores {
        fn new_player_id(&self) -> PlayerId {
            PlayerId::from_uuid(uuid::Uuid::from_u128(41))
        }
        async fn metadata(&self, player: PlayerId) -> DeviceMetadata {
            self.events.lock().unwrap().push("metadata");
            let stored = self.state.run_blocking(|c| daemon::player_identity(c)).unwrap().unwrap();
            assert_eq!(stored.player_id, player);
            DeviceMetadata::new(*player.as_uuid(), "test", "test", "test", "test", "test", (1920, 1080), "en-US", "UTC")
        }
    }
    struct Api {
        stores: Arc<Stores>,
        enabled: AtomicBool,
        polls: Mutex<VecDeque<Result<PollStatus, ServerError>>>,
        enrollments: Mutex<VecDeque<Result<Enrolled, ServerError>>>,
        created: Mutex<Option<PairingSession>>,
    }
    #[async_trait]
    impl PairingApi for Api {
        async fn identity(&self) -> Result<ServerIdentity, ServerError> {
            self.stores.events.lock().unwrap().push("identity");
            Ok(ServerIdentity {
                product: "tilecast".into(),
                installation_id: installation(),
                organization_name: "Library".into(),
                api_version: "v1".into(),
                pairing_enabled: self.enabled.load(Ordering::Relaxed),
            })
        }
        async fn create(&self, id: InstallationId, _: &DeviceMetadata) -> Result<PairingSession, ServerError> {
            assert_eq!(id, installation());
            self.stores.events.lock().unwrap().push("create");
            Ok(self.created.lock().unwrap().clone().unwrap_or_else(session))
        }
        async fn poll(&self, _: &PairingSession) -> Result<PollStatus, ServerError> {
            self.stores.events.lock().unwrap().push("poll");
            self.polls.lock().unwrap().pop_front().unwrap_or(Ok(PollStatus::Waiting))
        }
        async fn enroll(&self, session: &PairingSession) -> Result<Enrolled, ServerError> {
            assert!(session.has_enrollment_token());
            self.stores.events.lock().unwrap().push("enroll");
            self.enrollments.lock().unwrap().pop_front().unwrap_or_else(|| {
                Ok(Enrolled {
                    screen_id: ScreenId::from_uuid(uuid::Uuid::from_u128(2)),
                    screen_name: "Lobby".into(),
                    credential: DeviceCredential::parse(&format!("tc_device_{}.{}", "0".repeat(26), "s".repeat(43)))
                        .unwrap(),
                })
            })
        }
    }
    fn installation() -> InstallationId {
        InstallationId::from_uuid(uuid::Uuid::from_u128(1))
    }
    fn session() -> PairingSession {
        serde_json::from_value(serde_json::json!({
            "serverUrl":"https://signs.example.org", "installationId":installation(),
            "sessionId":uuid::Uuid::from_u128(3), "pollSecret":"p".repeat(43), "code":"ABC123",
            "approvalUrl":"https://signs.example.org/screens/pair", "organizationName":"Library",
            "expiresAt":Timestamp::from_unix_millis(1_800_000_010_000).unwrap(), "pollingIntervalSeconds":2
        }))
        .unwrap()
    }
    fn fixture() -> (tempfile::TempDir, PairingCoordinator, Arc<Stores>, Api) {
        let dir = tempfile::tempdir().unwrap();
        let state = StateDb::open(dir.path().join("state.db"), OpenOptions::default()).unwrap();
        let stores = Arc::new(Stores {
            state: state.clone(),
            events: Mutex::new(vec![]),
            credential: Mutex::new(None),
            session: Mutex::new(Some(session())),
            fail_credential: AtomicBool::new(false),
            fail_session: AtomicBool::new(false),
        });
        let core = PlayerCoreForTest::new(Dependencies {
            state,
            clock: ManualClock::new(Timestamp::from_unix_millis(1_800_000_000_000).unwrap()),
        });
        let pairing = core.pairing(stores.clone(), stores.clone());
        let api = Api {
            stores: stores.clone(),
            enabled: AtomicBool::new(true),
            polls: Mutex::new(VecDeque::new()),
            enrollments: Mutex::new(VecDeque::new()),
            created: Mutex::new(None),
        };
        (dir, pairing, stores, api)
    }
    use crate::PlayerCore as PlayerCoreForTest;

    #[tokio::test]
    async fn host_generated_identity_is_persisted_and_never_replaced_by_a_new_candidate() {
        let (_dir, core, _, _) = fixture();
        let first = PlayerId::from_uuid(uuid::Uuid::from_u128(41));
        let next = PlayerId::from_uuid(uuid::Uuid::from_u128(42));
        assert_eq!(core.player_id(first).await.unwrap(), first);
        assert_eq!(core.player_id(next).await.unwrap(), first);
        let stored = core.dependencies.state.run(|c| daemon::player_identity(c)).await.unwrap().unwrap();
        assert_eq!(stored.player_id, first);
    }

    #[derive(Debug, Default)]
    struct Sessions(Mutex<Option<PairingSession>>);

    impl PairingStore for Sessions {
        fn load(&self) -> Result<Option<PairingSession>, PairingFileError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn save(&self, session: &PairingSession) -> Result<(), PairingFileError> {
            *self.0.lock().unwrap() = Some(session.clone());
            Ok(())
        }
        fn remove(&self) -> Result<(), PairingFileError> {
            self.0.lock().unwrap().take();
            Ok(())
        }
    }

    #[derive(Default)]
    struct Host(Mutex<Vec<PairingStatus>>);

    #[async_trait]
    impl PairingMetadataProvider for Host {
        fn new_player_id(&self) -> PlayerId {
            PlayerId::from_uuid(uuid::Uuid::from_u128(41))
        }
        async fn metadata(&self, _: PlayerId) -> DeviceMetadata {
            panic!("a rejected address must not collect device metadata")
        }
    }

    #[async_trait]
    impl PairingHost for Host {
        async fn show_pairing(&self, status: PairingStatus) {
            self.0.lock().unwrap().push(status);
        }
    }

    #[tokio::test]
    async fn reset_suppresses_repair_until_an_explicit_pairing_attempt() {
        let (_dir, core, stores, _) = fixture();
        let sessions = Arc::new(Sessions(Mutex::new(Some(session()))));
        let core = PairingCoordinator::new(core.dependencies, stores.clone(), sessions.clone());
        let now = core.dependencies.clock.now();
        stores
            .state
            .run(move |connection| {
                binding::put(
                    connection,
                    &ServerBinding {
                        server_url: "http://public.example.org".to_owned(),
                        installation_id: installation(),
                        organization_name: None,
                        screen_id: None,
                        screen_name: None,
                        credential_state: CredentialState::Rejected,
                        identity_verified_at: None,
                        bound_at: now,
                    },
                    now,
                )
            })
            .await
            .unwrap();
        let host = Host::default();
        core.renew_later("https://unused.example.org");
        core.reset(&host).await;
        assert!(sessions.load().unwrap().is_none());
        assert!(core.take_renewal().is_none());
        assert_eq!(core.reconcile("test", &host).await, Duration::from_secs(3600));
        assert_eq!(*host.0.lock().unwrap(), vec![PairingStatus::Reset, PairingStatus::Setup { phone: None }]);
        assert!(matches!(
            core.begin("http://public.example.org", "test", &host).await,
            Err(PairingError::Server(ServerError::Url(_)))
        ));
        assert_eq!(core.reconcile("test", &host).await, Duration::from_secs(30));
        assert_eq!(
            *host.0.lock().unwrap(),
            vec![PairingStatus::Reset, PairingStatus::Setup { phone: None }, PairingStatus::Setup { phone: None }],
            "a failed repair leaves no stale surface behind"
        );
        assert!(stores.state.run(|connection| daemon::player_identity(connection)).await.unwrap().is_none());
    }

    /// Serves the public identity and one pairing session, as a server
    /// would to a Player that lost its credential.
    async fn pairing_server() -> (String, tokio::task::JoinHandle<()>) {
        async fn handle(
            request: hyper::Request<hyper::body::Incoming>,
        ) -> Result<hyper::Response<http_body_util::Full<bytes::Bytes>>, std::convert::Infallible> {
            let body = match (request.method().as_str(), request.uri().path()) {
                ("GET", "/api/v1/system/identity") => serde_json::json!({"data": {
                    "product": "tilecast", "installationId": installation().to_string(),
                    "organizationName": "Org", "apiVersion": "v1", "pairingEnabled": true}}),
                ("POST", "/api/v1/player/pairing-sessions") => serde_json::json!({"data": {
                    "id": uuid::Uuid::from_u128(9), "code": "ABC123", "pollSecret": "p".repeat(43),
                    "expiresAt": "2027-01-15T08:10:00Z", "serverTime": "2027-01-15T08:00:00Z",
                    "pollingIntervalSeconds": 3, "approvalUrl": "/screens/pair/ABC123", "organizationName": "Org"}}),
                _ => serde_json::json!({"error": {"code": "not_found", "message": "Not found."}}),
            };
            Ok(hyper::Response::builder()
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(body.to_string())))
                .unwrap())
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(hyper_util::rt::TokioIo::new(stream), hyper::service::service_fn(handle))
                    .await;
            }
        });
        (format!("http://{address}"), task)
    }

    /// A host that supplies device metadata, for pairing that reaches the server.
    #[derive(Default)]
    struct RepairHost(Mutex<Vec<PairingStatus>>);

    #[async_trait]
    impl PairingMetadataProvider for RepairHost {
        fn new_player_id(&self) -> PlayerId {
            PlayerId::from_uuid(uuid::Uuid::from_u128(41))
        }
        async fn metadata(&self, player: PlayerId) -> DeviceMetadata {
            DeviceMetadata::new(
                *player.as_uuid(),
                "android-tv",
                "Test",
                "TV",
                "14",
                "1.0.0",
                (1920, 1080),
                "en-US",
                "UTC",
            )
        }
    }

    #[async_trait]
    impl PairingHost for RepairHost {
        async fn show_pairing(&self, status: PairingStatus) {
            self.0.lock().unwrap().push(status);
        }
    }

    #[tokio::test]
    async fn a_revoked_binding_repairs_and_polls_at_once() {
        let (_dir, core, stores, _) = fixture();
        let sessions = Arc::new(Sessions(Mutex::new(None)));
        let core = PairingCoordinator::new(core.dependencies, stores.clone(), sessions.clone());
        let (url, server) = pairing_server().await;
        let now = core.dependencies.clock.now();
        let bound_url = url.clone();
        stores
            .state
            .run(move |connection| {
                binding::put(
                    connection,
                    &ServerBinding {
                        server_url: bound_url,
                        installation_id: installation(),
                        organization_name: None,
                        screen_id: None,
                        screen_name: None,
                        credential_state: CredentialState::Rejected,
                        identity_verified_at: None,
                        bound_at: now,
                    },
                    now,
                )
            })
            .await
            .unwrap();
        let host = RepairHost::default();
        // Without an immediate next pass the new code would not be polled
        // for an hour, and approval in Studio would never reach the Player.
        assert_eq!(core.reconcile("test", &host).await, Duration::ZERO);
        assert_eq!(sessions.load().unwrap().expect("session saved").code, "ABC123");
        assert!(matches!(host.0.lock().unwrap().last(), Some(PairingStatus::Waiting { .. })));
        server.abort();
    }

    #[tokio::test]
    async fn public_identity_precedes_metadata_and_persistent_player_identity() {
        let (_dir, core, stores, api) = fixture();
        api.enabled.store(false, Ordering::Relaxed);
        assert!(matches!(core.create_with(&api, stores.as_ref()).await, Err(PairingError::PairingDisabled)));
        assert_eq!(*stores.events.lock().unwrap(), vec!["identity"]);
        assert!(stores.state.run(|c| daemon::player_identity(c)).await.unwrap().is_none());
        api.enabled.store(true, Ordering::Relaxed);
        stores.events.lock().unwrap().clear();
        core.create_with(&api, stores.as_ref()).await.unwrap();
        assert_eq!(*stores.events.lock().unwrap(), vec!["identity", "metadata", "create", "session"]);
        let first = stores.state.run(|c| daemon::player_identity(c)).await.unwrap().unwrap();
        core.create_with(&api, stores.as_ref()).await.unwrap();
        assert_eq!(stores.state.run(|c| daemon::player_identity(c)).await.unwrap().unwrap(), first);
        stores.fail_session.store(true, Ordering::Relaxed);
        assert!(matches!(core.create_with(&api, stores.as_ref()).await, Err(PairingError::SessionNotStored)));
    }

    #[tokio::test]
    async fn a_fresh_session_is_not_expired_by_a_fast_device_clock() {
        let (_dir, core, stores, api) = fixture();
        // The fixture's device clock reads 1_800_000_000_000 ms. The server
        // issued this session an hour earlier by its own clock, so its
        // `expiresAt` is already past on the device clock.
        let device_now = core.dependencies.clock.now().unix_millis();
        let server_now = device_now - 3_600_000;
        let mut skewed = session();
        skewed.server_time = Some(Timestamp::from_unix_millis(server_now).unwrap().to_string());
        skewed.expires_at = Timestamp::from_unix_millis(server_now + 600_000).unwrap();
        assert!(skewed.is_expired(core.dependencies.clock.now()), "the absolute comparison is the bug");
        *api.created.lock().unwrap() = Some(skewed);
        core.create_with(&api, stores.as_ref()).await.unwrap();
        let saved = stores.session.lock().unwrap().clone().expect("session saved");
        assert_eq!(core.step_with(&api, saved).await, PairingOutcome::Retry);
        assert_eq!(stores.events.lock().unwrap().last(), Some(&"poll"));
    }

    #[tokio::test]
    async fn enrollment_retires_session_only_after_credential_and_binding() {
        let (_dir, core, stores, api) = fixture();
        api.polls.lock().unwrap().push_back(Ok(PollStatus::Claimed("t".repeat(43))));
        assert_eq!(core.step_with(&api, session()).await, PairingOutcome::Enrolled);
        assert_eq!(*stores.events.lock().unwrap(), vec!["poll", "token", "enroll", "credential", "remove"]);
        assert!(stores.session.lock().unwrap().is_none());
        let bound = stores.state.run(|c| binding::get(c)).await.unwrap().unwrap();
        assert_eq!(bound.installation_id, installation());
        assert_eq!(bound.screen_name.as_deref(), Some("Lobby"));
        assert!(matches!(core.may_pair().await, Err(PairingError::AlreadyPaired)));
        stores.credential.lock().unwrap().take();
        assert!(core.may_pair().await.unwrap().is_some());
    }

    #[tokio::test]
    async fn saved_token_resumes_after_expiry_without_polling_again() {
        let (_dir, core, stores, api) = fixture();
        let mut expired = session();
        expired.expires_at = Timestamp::from_unix_millis(1_799_999_999_999).unwrap();
        assert_eq!(core.step_with(&api, expired.clone()).await, PairingOutcome::Replace("expired".into()));
        assert!(stores.events.lock().unwrap().is_empty());
        let claimed = expired.with_enrollment_token("t".repeat(43));
        *stores.session.lock().unwrap() = Some(claimed.clone());
        assert_eq!(core.step_with(&api, claimed).await, PairingOutcome::Enrolled);
        assert_eq!(*stores.events.lock().unwrap(), vec!["enroll", "credential", "remove"]);
    }

    #[tokio::test]
    async fn credential_write_failure_keeps_the_claim_and_does_not_bind() {
        let (_dir, core, stores, api) = fixture();
        stores.fail_credential.store(true, Ordering::Relaxed);
        api.polls.lock().unwrap().push_back(Ok(PollStatus::Claimed("t".repeat(43))));
        assert_eq!(core.step_with(&api, session()).await, PairingOutcome::Retry);
        assert!(stores.session.lock().unwrap().as_ref().unwrap().has_enrollment_token());
        assert!(stores.credential.lock().unwrap().is_none());
        assert!(stores.state.run(|c| binding::get(c)).await.unwrap().is_none());
        assert_eq!(*stores.events.lock().unwrap(), vec!["poll", "token", "enroll", "credential"]);
    }

    #[tokio::test(start_paused = true)]
    async fn enrollment_retries_only_network_failures_with_the_existing_budget() {
        let (_dir, core, stores, api) = fixture();
        api.enrollments.lock().unwrap().extend((0..ENROLL_ATTEMPTS).map(|_| Err(ServerError::Network)));
        let claimed = session().with_enrollment_token("t".repeat(43));
        let start = tokio::time::Instant::now();
        assert_eq!(core.step_with(&api, claimed.clone()).await, PairingOutcome::Replace("enrollment_failed".into()));
        assert_eq!(start.elapsed(), PAIRING_RETRY * (ENROLL_ATTEMPTS - 1));
        assert_eq!(stores.events.lock().unwrap().iter().filter(|&&e| e == "enroll").count(), ENROLL_ATTEMPTS as usize);
        stores.events.lock().unwrap().clear();
        api.enrollments.lock().unwrap().push_back(Err(ServerError::Api {
            status: 500,
            code: "server_error".into(),
            message: "".into(),
        }));
        assert_eq!(core.step_with(&api, claimed).await, PairingOutcome::Replace("enrollment_failed".into()));
        assert_eq!(*stores.events.lock().unwrap(), vec!["enroll"]);
    }

    #[tokio::test]
    async fn polling_waits_and_server_verdicts_do_not_attempt_enrollment() {
        let (_dir, core, stores, api) = fixture();
        for (reply, outcome) in [
            (Ok(PollStatus::Waiting), PairingOutcome::Retry),
            (Err(ServerError::Network), PairingOutcome::Retry),
            (Ok(PollStatus::TokenLost), PairingOutcome::Replace("enrollment_token_lost".into())),
            (Ok(PollStatus::Ended("rejected".into())), PairingOutcome::Replace("rejected".into())),
        ] {
            stores.events.lock().unwrap().clear();
            api.polls.lock().unwrap().push_back(reply);
            assert_eq!(core.step_with(&api, session()).await, outcome);
            assert_eq!(*stores.events.lock().unwrap(), vec!["poll"]);
        }
    }
}
