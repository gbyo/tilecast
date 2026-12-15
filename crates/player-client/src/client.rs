//! Tilecast Server REST client.
//!
//! The identity gate is enforced by types: [`ServerClient`] can only call
//! unauthenticated endpoints; an [`AuthenticatedServer`], which is the only
//! thing that can send the device credential, is obtained exclusively from
//! [`ServerClient::verify_installation`] after `/api/v1/system/identity`
//! reports the installation ID this node is bound to (AGENTS.md: "The
//! player's saved installation ID must match before it sends a stored
//! credential").
//!
//! Responses use the server's `{"data": …}` / `{"error": {code, message}}`
//! envelope. A credential is treated as dead only on
//! `device_credential_invalid` or `device_credential_revoked`, never on
//! network errors, 5xx or `screen_disabled`, matching the Linux player.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt as _, StreamExt as _};
use player_types::InstallationId;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::protocol::{Message, WebSocketConfig};
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};

use crate::credential::DeviceCredential;
use crate::url_policy::normalize_server_url;

pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
pub const PLAYER_SOCKET_ACTIVITY_TIMEOUT: Duration = Duration::from_secs(95);
const LIVE_STREAM_FRAME_SEND_TIMEOUT: Duration = Duration::from_secs(1);

// Response body bounds (docs/tilecast-edge.md §17.5: every network read is
// bounded). Each is far above what its endpoint legitimately returns and far
// below anything that could exhaust the daemon. A body is read in chunks and
// abandoned as soon as it passes its bound; `Content-Length` never sizes an
// allocation.
/// The server's own manifest bound (five MiB) plus envelope overhead.
pub const MAX_MANIFEST_BYTES: usize = 6 * 1024 * 1024;
/// Small JSON answers: identity, heartbeat, command acknowledgement and result.
pub const MAX_SMALL_JSON_BYTES: usize = 64 * 1024;
/// Error envelopes. Only a bounded code and message are kept from them.
pub const MAX_ERROR_BYTES: usize = 16 * 1024;
/// A player configuration document is a few KiB.
pub const MAX_CONFIG_BYTES: usize = crate::player_api::MAX_CONFIG_BYTES;
/// The pending command list: 8 KiB is the largest single payload the server
/// accepts, so this holds well over a hundred of the largest commands.
pub const MAX_COMMANDS_BYTES: usize = 1024 * 1024;

struct TelemetryRequestParts {
    body: String,
    release: Option<(reqwest::header::HeaderValue, reqwest::header::HeaderValue)>,
}

/// Strip queued release metadata before transport; an old queued sample
/// must not be stamped with the version of the process delivering it.
/// Keep malformed and old payloads unchanged so the server can still
/// acknowledge or refuse them rather than blocking the outbox.
fn telemetry_request_parts(raw: &str) -> TelemetryRequestParts {
    let unchanged = || TelemetryRequestParts { body: raw.to_owned(), release: None };
    let Ok(mut sample) = serde_json::from_str::<serde_json::Value>(raw) else {
        return unchanged();
    };
    let Some(object) = sample.as_object_mut() else {
        return unchanged();
    };
    if !object.contains_key("playerFamily") && !object.contains_key("playerVersion") {
        return unchanged();
    }
    let mut take_header = |key| {
        object
            .remove(key)
            .and_then(|value| value.as_str().filter(|raw| raw.len() <= 120).and_then(|raw| raw.parse().ok()))
    };
    let family = take_header("playerFamily");
    let version = take_header("playerVersion");
    let Ok(body) = serde_json::to_string(&sample) else {
        return unchanged();
    };
    TelemetryRequestParts { body, release: family.zip(version) }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ServerError {
    #[error("the server address is not allowed: {0}")]
    Url(String),
    #[error("the server could not be reached")]
    Network,
    #[error("the server answered {status} {code}")]
    Api { status: u16, code: String, message: String },
    #[error("the server belongs to installation {actual}, not {expected}")]
    IdentityMismatch { expected: InstallationId, actual: InstallationId },
    #[error("the server rejected the device credential")]
    CredentialRejected,
    #[error("the server response could not be read")]
    Decode,
    #[error("the server response exceeded its size bound")]
    ResponseTooLarge,
}

impl ServerError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            Self::Url(_) => "server_url_rejected",
            Self::Network => "server_unreachable",
            Self::Api { .. } => "server_error",
            Self::IdentityMismatch { .. } => "installation_identity_mismatch",
            Self::CredentialRejected => "device_credential_rejected",
            Self::Decode => "server_response_invalid",
            Self::ResponseTooLarge => "server_response_too_large",
        }
    }

    /// Worth retrying later without operator action.
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Network | Self::Decode | Self::ResponseTooLarge => true,
            Self::Api { status, .. } => *status >= 500 || *status == 429,
            _ => false,
        }
    }
}

/// Public installation identity (`GET /api/v1/system/identity`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerIdentity {
    pub product: String,
    pub installation_id: InstallationId,
    pub organization_name: String,
    pub api_version: String,
    pub pairing_enabled: bool,
}

#[derive(Deserialize)]
struct Envelope<T> {
    data: T,
}

#[derive(Deserialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Deserialize)]
struct ErrorBody {
    code: String,
    #[serde(default)]
    message: String,
}

pub(crate) fn tls_config(
    additional_roots: &[rustls::pki_types::CertificateDer<'static>],
) -> Result<rustls::ClientConfig, ServerError> {
    let builder = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| ServerError::Url(e.to_string()))?;

    // Operator-supplied CAs keep the static configuration on every platform:
    // the platform verifier cannot take extra roots, and an operator CA must
    // keep working (still hostname-checked) rather than being dropped.
    #[cfg(target_os = "android")]
    if additional_roots.is_empty() {
        // The Android host initializes TrustManager during application bootstrap.
        use rustls_platform_verifier::BuilderVerifierExt as _;
        return Ok(builder
            .with_platform_verifier()
            .map_err(|e| ServerError::Url(e.to_string()))?
            .with_no_client_auth());
    }
    let mut roots = rustls::RootCertStore::empty();
    let loaded = rustls_native_certs::load_native_certs();
    for certificate in loaded.certs {
        let _ = roots.add(certificate);
    }
    for certificate in additional_roots {
        roots.add(certificate.clone()).map_err(|_| ServerError::Url("invalid trusted CA certificate".to_owned()))?;
    }
    Ok(builder.with_root_certificates(roots).with_no_client_auth())
}

#[derive(Debug, Clone)]
pub struct ServerClient {
    base_url: String,
    http: reqwest::Client,
    tls_roots: Vec<rustls::pki_types::CertificateDer<'static>>,
}

impl ServerClient {
    /// Builds a client for a normalized server origin.
    pub fn new(server_url: &str, user_agent: &str) -> Result<Self, ServerError> {
        Self::with_trust_roots(server_url, &[], user_agent)
    }

    /// Adds operator-provided CA certificates while retaining normal hostname validation.
    pub fn with_trust_roots(
        server_url: &str,
        additional_roots: &[rustls::pki_types::CertificateDer<'static>],
        user_agent: &str,
    ) -> Result<Self, ServerError> {
        let base_url = normalize_server_url(server_url).map_err(|e| ServerError::Url(e.to_string()))?;
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(tls_config(additional_roots)?)
            // An idle bound for every request (large downloads included);
            // JSON calls add a total timeout on top.
            .read_timeout(REQUEST_TIMEOUT)
            .connect_timeout(Duration::from_secs(10))
            // Never follow a redirect with the credential attached.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(user_agent)
            .build()
            .map_err(|_| ServerError::Network)?;
        Ok(Self { base_url, http, tls_roots: additional_roots.to_vec() })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub(crate) fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    /// The unauthenticated HTTP client (identity and pairing only).
    pub(crate) fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn identity(&self) -> Result<ServerIdentity, ServerError> {
        let response =
            self.http.get(self.url("/api/v1/system/identity")).timeout(REQUEST_TIMEOUT).send().await.map_err(
                |error| {
                    tracing::warn!(component = "server", event = "identity_request_failed", error = ?error);
                    ServerError::Network
                },
            )?;
        decode(response, MAX_SMALL_JSON_BYTES).await
    }

    /// The only way to obtain an [`AuthenticatedServer`].
    pub async fn verify_installation(
        &self,
        expected: InstallationId,
        credential: DeviceCredential,
    ) -> Result<AuthenticatedServer, ServerError> {
        let identity = self.identity().await?;
        if identity.installation_id != expected {
            return Err(ServerError::IdentityMismatch { expected, actual: identity.installation_id });
        }
        Ok(AuthenticatedServer {
            client: self.clone(),
            credential,
            installation_id: expected,
            identity,
            gate: Arc::new(IdentityGate::new(IDENTITY_FRESHNESS)),
        })
    }
}

/// Reads at most `limit` body bytes. A declared or actual length beyond the
/// bound ends the read with [`ServerError::ResponseTooLarge`] without
/// reading further.
pub(crate) async fn read_bounded(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, ServerError> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(ServerError::ResponseTooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ServerError::Network)? {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err(ServerError::ResponseTooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Maps a non-success answer to a bounded error. An error body beyond
/// [`MAX_ERROR_BYTES`] or without the error envelope keeps only its status:
/// the credential is judged rejected only from a readable envelope.
pub(crate) async fn error_from(response: reqwest::Response) -> ServerError {
    let status = response.status();
    let error = match read_bounded(response, MAX_ERROR_BYTES).await {
        Ok(bytes) => serde_json::from_slice::<ErrorEnvelope>(&bytes).map(|e| e.error).ok(),
        Err(_) => None,
    }
    .unwrap_or(ErrorBody { code: format!("http_{}", status.as_u16()), message: String::new() });
    if error.code == "device_credential_invalid" || error.code == "device_credential_revoked" {
        return ServerError::CredentialRejected;
    }
    ServerError::Api {
        status: status.as_u16(),
        code: error.code.chars().take(64).collect(),
        message: error.message.chars().take(240).collect(),
    }
}

pub(crate) async fn decode_bounded<T: DeserializeOwned>(
    response: reqwest::Response,
    limit: usize,
) -> Result<T, ServerError> {
    decode(response, limit).await
}

async fn decode<T: DeserializeOwned>(response: reqwest::Response, limit: usize) -> Result<T, ServerError> {
    if !response.status().is_success() {
        return Err(error_from(response).await);
    }
    let bytes = read_bounded(response, limit).await?;
    serde_json::from_slice::<Envelope<T>>(&bytes).map(|e| e.data).map_err(|_| ServerError::Decode)
}

/// A server whose installation identity matched; can send the credential.
#[derive(Clone)]
pub struct AuthenticatedServer {
    client: ServerClient,
    credential: DeviceCredential,
    installation_id: InstallationId,
    identity: ServerIdentity,
    /// Shared by every clone: all consumers of one verified server see the
    /// same identity checks.
    gate: Arc<IdentityGate>,
}

/// How long one successful identity check authorizes credentialed requests.
/// Requests inside a burst share a check; a request after a quiet interval,
/// such as the seven-second command poll, makes its own.
pub const IDENTITY_FRESHNESS: Duration = Duration::from_secs(5);

/// Tracks when the installation behind the address last proved its identity.
/// The server at an address can change after [`ServerClient::verify_installation`]
/// returned (a reset database, a replaced host, a reused address), so the
/// proof is time-bounded and dropped by any sign of trouble.
#[derive(Debug)]
struct IdentityGate {
    freshness: Duration,
    verified_at: std::sync::Mutex<Option<Instant>>,
    /// Serializes identity reads so concurrent requests share one check.
    checking: tokio::sync::Mutex<()>,
}

impl IdentityGate {
    fn new(freshness: Duration) -> Self {
        Self {
            freshness,
            verified_at: std::sync::Mutex::new(Some(Instant::now())),
            checking: tokio::sync::Mutex::new(()),
        }
    }

    fn is_fresh(&self) -> bool {
        let verified = self.verified_at.lock().unwrap_or_else(|error| error.into_inner());
        verified.is_some_and(|at| at.elapsed() < self.freshness)
    }

    fn set(&self, at: Option<Instant>) {
        *self.verified_at.lock().unwrap_or_else(|error| error.into_inner()) = at;
    }
}

impl std::fmt::Debug for AuthenticatedServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthenticatedServer")
            .field("base_url", &self.client.base_url)
            .field("installation_id", &self.installation_id)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ManifestFetch {
    NotModified,
    Modified { document: serde_json::Value, etag: String },
}

/// Events from the existing Tilecast Player socket protocol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlayerSocketEvent {
    Hello,
    Ping(String),
    ManifestChanged,
    ConfigChanged,
    CommandsAvailable,
    /// A preview lease/capture request changed; GET remains authoritative.
    PreviewSessionChanged,
    /// A live-stream lease changed. This is only a wake-up: the
    /// authenticated `GET /api/v1/player/live-stream-session` endpoint stays
    /// authoritative.
    LiveStreamSessionChanged,
    Closed,
    Other,
}

/// A live socket obtained only from an identity-verified server.
pub struct PlayerSocket {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    last_activity: Instant,
}

impl std::fmt::Debug for PlayerSocket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PlayerSocket").finish_non_exhaustive()
    }
}

/// Classifies one inbound text message. A live-stream lease change is only a
/// wake-up; the HTTP session endpoint stays authoritative.
fn classify_socket_text(text: &str) -> Result<PlayerSocketEvent, ServerError> {
    if text.len() > 64 * 1024 {
        return Err(ServerError::Decode);
    }
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| ServerError::Decode)?;
    Ok(match value.get("type").and_then(serde_json::Value::as_str) {
        Some("server.hello") => PlayerSocketEvent::Hello,
        Some("server.ping") => PlayerSocketEvent::Ping(
            value.get("timestamp").and_then(serde_json::Value::as_str).unwrap_or("").chars().take(40).collect(),
        ),
        Some("manifest.changed") => PlayerSocketEvent::ManifestChanged,
        Some("config.changed") => PlayerSocketEvent::ConfigChanged,
        Some("commands.available") => PlayerSocketEvent::CommandsAvailable,
        Some("preview.session_changed") => PlayerSocketEvent::PreviewSessionChanged,
        Some("live_stream.session_changed") => PlayerSocketEvent::LiveStreamSessionChanged,
        _ => PlayerSocketEvent::Other,
    })
}

async fn bounded_live_stream_send<F>(remaining: Duration, send: F) -> Result<(), ServerError>
where
    F: Future<Output = Result<(), tokio_tungstenite::tungstenite::Error>>,
{
    let timeout = remaining.min(LIVE_STREAM_FRAME_SEND_TIMEOUT);
    tokio::time::timeout(timeout, send).await.map_err(|_| ServerError::Network)?.map_err(|_| ServerError::Network)
}

impl PlayerSocket {
    pub async fn next_event(&mut self) -> Result<PlayerSocketEvent, ServerError> {
        let Some(message) = self.stream.next().await else { return Ok(PlayerSocketEvent::Closed) };
        let event = match message.map_err(|_| ServerError::Network)? {
            Message::Text(text) => classify_socket_text(&text),
            Message::Close(_) => Ok(PlayerSocketEvent::Closed),
            _ => Ok(PlayerSocketEvent::Other),
        }?;
        if event != PlayerSocketEvent::Closed {
            self.last_activity = Instant::now();
        }
        Ok(event)
    }

    pub async fn send_pong(&mut self, timestamp: &str) -> Result<(), ServerError> {
        let value = serde_json::json!({"type": "player.pong", "timestamp": timestamp});
        self.send_json(value).await
    }

    pub async fn send_status(&mut self, heartbeat: &serde_json::Value, version: &str) -> Result<(), ServerError> {
        self.send_json(serde_json::json!({
            "type": "player.status", "protocolVersion": 1, "playerVersion": version, "payload": heartbeat,
        }))
        .await
    }

    /// Sends one encoded TCLS live-stream message (a version 1 JPEG frame or
    /// a version 2 H.264 access unit) on this socket. The socket stays
    /// single-owner in Core's server link: producers hand messages to it
    /// through the bounded Watch Live outbox and never touch the socket.
    /// The existing inbound message limits are unchanged: they bound what
    /// the server may send, not what the player may emit.
    pub async fn send_live_stream_frame(&mut self, frame: Vec<u8>) -> Result<(), ServerError> {
        let limit = match frame.get(4) {
            Some(&crate::live_stream::TCLS_VERSION_H264) => {
                crate::live_stream::TCLS_V2_HEADER_LEN + crate::live_stream::MAX_ACCESS_UNIT_BYTES
            }
            _ => crate::live_stream::TCLS_HEADER_LEN + crate::live_stream::MAX_FRAME_BYTES,
        };
        if frame.len() > limit {
            return Err(ServerError::Decode);
        }
        let remaining = PLAYER_SOCKET_ACTIVITY_TIMEOUT.saturating_sub(self.last_activity.elapsed());
        bounded_live_stream_send(remaining, self.stream.send(Message::Binary(frame.into()))).await
    }

    async fn send_json(&mut self, value: serde_json::Value) -> Result<(), ServerError> {
        let remaining = PLAYER_SOCKET_ACTIVITY_TIMEOUT.saturating_sub(self.last_activity.elapsed());
        tokio::time::timeout(remaining, self.stream.send(Message::Text(value.to_string().into())))
            .await
            .map_err(|_| ServerError::Network)?
            .map_err(|_| ServerError::Network)
    }
}

impl AuthenticatedServer {
    pub fn installation_id(&self) -> InstallationId {
        self.installation_id
    }

    pub fn identity(&self) -> &ServerIdentity {
        &self.identity
    }

    pub fn base_url(&self) -> &str {
        self.client.base_url()
    }

    /// The ordinary authenticated player WebSocket. It follows the server
    /// address's scheme: `wss` for HTTPS, `ws` only where the URL policy
    /// already allowed plain HTTP (private LAN addresses).
    pub async fn player_socket(&self, version: &str) -> Result<PlayerSocket, ServerError> {
        let (scheme, origin) = self.client.base_url.split_once("://").ok_or(ServerError::Decode)?;
        let ws_scheme = if scheme == "https" { "wss" } else { "ws" };
        let address = format!("{ws_scheme}://{origin}/api/v1/player/socket");
        let mut request =
            address.into_client_request().map_err(|_| ServerError::Url("invalid socket address".to_owned()))?;
        request
            .headers_mut()
            .insert("authorization", self.credential.authorization_header().parse().map_err(|_| ServerError::Decode)?);
        self.confirm_identity(false).await?;
        let tls = Connector::Rustls(Arc::new(tls_config(&self.client.tls_roots)?));
        let config = WebSocketConfig::default().max_message_size(Some(64 * 1024)).max_frame_size(Some(64 * 1024));
        let (stream, _) = tokio::time::timeout(
            Duration::from_secs(15),
            connect_async_tls_with_config(request, Some(config), false, Some(tls)),
        )
        .await
        .map_err(|_| ServerError::Network)?
        .map_err(|_| {
            self.gate.set(None);
            ServerError::Network
        })?;
        let mut socket = PlayerSocket { stream, last_activity: Instant::now() };
        socket
            .send_json(serde_json::json!({"type": "player.hello", "protocolVersion": 1, "playerVersion": version}))
            .await?;
        Ok(socket)
    }

    /// Replaces the identity freshness window for this server and its clones
    /// made afterwards. A zero window checks identity before every request.
    #[must_use]
    pub fn with_identity_freshness(mut self, freshness: Duration) -> Self {
        self.gate = Arc::new(IdentityGate::new(freshness));
        self
    }

    /// Reads the public identity and compares it with the bound installation,
    /// unless a check inside the freshness window already did. Sends no
    /// credential. A failed read is an error too: the credential then stays
    /// unsent, which the failed request would have meant anyway.
    async fn confirm_identity(&self, force: bool) -> Result<(), ServerError> {
        if !force && self.gate.is_fresh() {
            return Ok(());
        }
        let _checking = self.gate.checking.lock().await;
        if !force && self.gate.is_fresh() {
            return Ok(());
        }
        self.gate.set(None);
        let identity = self.client.identity().await?;
        if identity.installation_id != self.installation_id {
            tracing::error!(component = "server", event = "identity_changed_in_session");
            return Err(ServerError::IdentityMismatch {
                expected: self.installation_id,
                actual: identity.installation_id,
            });
        }
        self.gate.set(Some(Instant::now()));
        Ok(())
    }

    /// The only place a credentialed HTTP request leaves this client.
    ///
    /// Identity is confirmed before the credential is attached to a
    /// connection. A transport failure drops the proof, so the next request
    /// reads identity again. A 401 or 403 is confirmed against a fresh
    /// identity read before the caller sees it: a different installation that
    /// took over the address would answer `device_credential_invalid`, and the
    /// caller must not delete the credential because of another server's answer.
    async fn send(&self, request: reqwest::RequestBuilder) -> Result<reqwest::Response, ServerError> {
        self.confirm_identity(false).await?;
        let response = match request.send().await {
            Ok(response) => response,
            Err(_) => {
                self.gate.set(None);
                return Err(ServerError::Network);
            }
        };
        if matches!(response.status(), reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN) {
            self.confirm_identity(true).await?;
        }
        Ok(response)
    }

    fn raw_request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .http
            .request(method, self.client.url(path))
            .header(reqwest::header::AUTHORIZATION, self.credential.authorization_header())
    }

    /// A bounded JSON API request.
    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.raw_request(method, path).timeout(REQUEST_TIMEOUT)
    }

    /// The normal player contact path. The answer is decoded within its
    /// bounds and then ignored: the retired Noise Meter history is gone, so
    /// there is nothing to acknowledge.
    pub async fn player_heartbeat(&self, heartbeat: &serde_json::Value) -> Result<(), ServerError> {
        let response =
            self.send(self.request(reqwest::Method::POST, "/api/v1/player/heartbeat").json(heartbeat)).await?;
        let _data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(())
    }

    /// The background liveness ping: proves the credential is still valid
    /// without sending status. Background workers call this while the
    /// player UI is dead; a rejection means the credential must go.
    pub async fn player_liveness(&self) -> Result<(), ServerError> {
        let response = self
            .send(self.request(reqwest::Method::POST, "/api/v1/player/liveness").json(&serde_json::json!({})))
            .await?;
        let _data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(())
    }

    /// `GET /player/presentation-network`: the assigned Wi-Fi profile with
    /// its secret, for one helper install call. The caller must not keep,
    /// log or forward the secret.
    pub async fn presentation_network_provisioning(
        &self,
    ) -> Result<crate::player_api::NetworkProvisioning, ServerError> {
        let response = self.send(self.request(reqwest::Method::GET, "/api/v1/player/presentation-network")).await?;
        let data: serde_json::Value = decode(response, crate::player_api::MAX_PROVISIONING_BYTES).await?;
        crate::player_api::network_provisioning(&data).ok_or(ServerError::Decode)
    }

    /// Reads the existing server compiler's manifest without introducing an Edge compiler.
    pub async fn player_manifest(&self, etag: Option<&str>) -> Result<ManifestFetch, ServerError> {
        let mut request = self.request(reqwest::Method::GET, "/api/v1/player/manifest");
        if let Some(etag) = etag {
            if etag.len() > 200 {
                return Err(ServerError::Decode);
            }
            let header = reqwest::header::HeaderValue::from_str(etag).map_err(|_| ServerError::Decode)?;
            request = request.header(reqwest::header::IF_NONE_MATCH, header);
        }
        let response = self.send(request).await?;
        if response.status() == reqwest::StatusCode::NOT_MODIFIED {
            return Ok(ManifestFetch::NotModified);
        }
        if !response.status().is_success() {
            return Err(error_from(response).await);
        }
        let etag = response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= 200)
            .ok_or(ServerError::Decode)?
            .to_owned();
        let bytes = read_bounded(response, MAX_MANIFEST_BYTES).await?;
        let envelope: Envelope<serde_json::Value> = serde_json::from_slice(&bytes).map_err(|_| ServerError::Decode)?;
        if !envelope.data.is_object() {
            return Err(ServerError::Decode);
        }
        Ok(ManifestFetch::Modified { document: envelope.data, etag })
    }

    /// The ordinary player configuration endpoint, conditional on the
    /// validator of the configuration already accepted.
    pub async fn player_config(&self, etag: Option<&str>) -> Result<crate::player_api::ConfigFetch, ServerError> {
        let mut request = self.request(reqwest::Method::GET, "/api/v1/player/config");
        if let Some(etag) = etag {
            if etag.len() > 200 {
                return Err(ServerError::Decode);
            }
            let header = reqwest::header::HeaderValue::from_str(etag).map_err(|_| ServerError::Decode)?;
            request = request.header(reqwest::header::IF_NONE_MATCH, header);
        }
        let response = self.send(request).await?;
        if response.status() == reqwest::StatusCode::NOT_MODIFIED {
            return Ok(crate::player_api::ConfigFetch::NotModified);
        }
        if !response.status().is_success() {
            return Err(error_from(response).await);
        }
        let etag = response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= 200)
            .map(str::to_owned);
        let bytes = read_bounded(response, MAX_CONFIG_BYTES).await?;
        let envelope: Envelope<serde_json::Value> = serde_json::from_slice(&bytes).map_err(|_| ServerError::Decode)?;
        if !envelope.data.is_object() {
            return Err(ServerError::Decode);
        }
        Ok(crate::player_api::ConfigFetch::Modified { document: envelope.data, etag })
    }

    /// Pending commands (`GET /player/commands`). Each item is validated on
    /// its own: a malformed item is returned as rejected, never as runnable.
    pub async fn player_commands(&self) -> Result<crate::player_api::CommandBatch, ServerError> {
        let response = self.send(self.request(reqwest::Method::GET, "/api/v1/player/commands")).await?;
        let data: serde_json::Value = decode(response, MAX_COMMANDS_BYTES).await?;
        crate::player_api::parse_command_batch(&data).ok_or(ServerError::Decode)
    }

    /// `POST /player/commands/{id}/acknowledge`.
    pub async fn acknowledge_command(
        &self,
        command_id: uuid::Uuid,
    ) -> Result<crate::player_api::AcknowledgeOutcome, ServerError> {
        let path = format!("/api/v1/player/commands/{command_id}/acknowledge");
        let response = self.send(self.request(reqwest::Method::POST, &path)).await?;
        if response.status() == reqwest::StatusCode::CONFLICT {
            let _ = error_from(response).await;
            return Ok(crate::player_api::AcknowledgeOutcome::NotActionable);
        }
        let data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(crate::player_api::acknowledge_outcome(&data))
    }

    /// `POST /player/commands/{id}/result`. The server treats a repeated
    /// terminal report as success, so resending a stored result is safe.
    pub async fn report_command_result(
        &self,
        command_id: uuid::Uuid,
        success: bool,
        code: &str,
        message: &str,
    ) -> Result<crate::player_api::ReportOutcome, ServerError> {
        let path = format!("/api/v1/player/commands/{command_id}/result");
        let body = serde_json::json!({ "success": success, "code": code, "message": message });
        let response = self.send(self.request(reqwest::Method::POST, &path).json(&body)).await?;
        match response.status() {
            reqwest::StatusCode::CONFLICT
            | reqwest::StatusCode::UNPROCESSABLE_ENTITY
            | reqwest::StatusCode::BAD_REQUEST => {
                let _ = error_from(response).await;
                Ok(crate::player_api::ReportOutcome::NotAccepted)
            }
            _ => {
                let _: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
                Ok(crate::player_api::ReportOutcome::Accepted)
            }
        }
    }

    /// `GET /player/updates/{releaseId}`: the metadata of a release this
    /// screen is targeted with, including the exact signed Edge envelope.
    pub async fn player_update_metadata(
        &self,
        release: uuid::Uuid,
    ) -> Result<crate::updates::UpdateMetadata, ServerError> {
        let path = format!("/api/v1/player/updates/{release}");
        let response = self.send(self.request(reqwest::Method::GET, &path)).await?;
        let data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        crate::updates::update_metadata(&data).ok_or(ServerError::Decode)
    }

    /// `POST /player/update-deployments/{id}/status`.
    pub async fn report_update_status(
        &self,
        deployment: uuid::Uuid,
        report: &crate::updates::UpdateReport,
    ) -> Result<crate::updates::UpdateReportOutcome, ServerError> {
        let path = format!("/api/v1/player/update-deployments/{deployment}/status");
        let response = self.send(self.request(reqwest::Method::POST, &path).json(&report.body())).await?;
        if response.status() == reqwest::StatusCode::CONFLICT {
            let _ = error_from(response).await;
            return Ok(crate::updates::UpdateReportOutcome::Closed);
        }
        let _: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(crate::updates::UpdateReportOutcome::Accepted)
    }

    /// `POST /player/activity-events` with at most
    /// [`crate::player_api::MAX_ACTIVITY_BATCH`] events, each an already
    /// serialized event object from the outbox.
    pub async fn post_activity_events(
        &self,
        events: &[&str],
    ) -> Result<crate::player_api::ActivityBatchOutcome, ServerError> {
        if events.is_empty() || events.len() > crate::player_api::MAX_ACTIVITY_BATCH {
            return Err(ServerError::Decode);
        }
        let body = format!("{{\"events\":[{}]}}", events.join(","));
        let response = self
            .send(
                self.request(reqwest::Method::POST, "/api/v1/player/activity-events")
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(body),
            )
            .await?;
        let status = response.status();
        if status == reqwest::StatusCode::UNPROCESSABLE_ENTITY || status == reqwest::StatusCode::BAD_REQUEST {
            return Ok(crate::player_api::activity_refusal(&error_from(response).await));
        }
        let data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        crate::player_api::activity_acknowledgement(&data).ok_or(ServerError::Decode)
    }

    /// `POST /player/telemetry` with one serialized sample.
    pub async fn post_telemetry(&self, sample: &str) -> Result<crate::player_api::TelemetryOutcome, ServerError> {
        let TelemetryRequestParts { body, release } = telemetry_request_parts(sample);
        let mut request = self
            .request(reqwest::Method::POST, "/api/v1/player/telemetry")
            .header(reqwest::header::CONTENT_TYPE, "application/json");
        // Older Servers strictly decode the JSON body. Optional headers keep
        // the sample compatible while retaining its observation-time release.
        if let Some((family, version)) = release {
            request = request.header("Tilecast-Player-Family", family).header("Tilecast-Player-Version", version);
        }
        let response = self.send(request.body(body)).await?;
        let status = response.status();
        if status == reqwest::StatusCode::UNPROCESSABLE_ENTITY || status == reqwest::StatusCode::BAD_REQUEST {
            let _ = error_from(response).await;
            return Ok(crate::player_api::TelemetryOutcome::Refused);
        }
        let _: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(crate::player_api::TelemetryOutcome::Accepted)
    }

    /// `GET /player/live-stream-session`: whether Studio holds a Watch Live
    /// lease. An inactive, expired, malformed, or incomplete session fails
    /// closed to no streaming rather than affecting playback.
    /// `capabilities` names the profiles this Player can produce now; the
    /// server selects one and never a profile outside the list.
    /// `degraded` names a session this Player degraded out of a profile; the
    /// server then selects a lower profile for that session only.
    pub async fn live_stream_session(
        &self,
        capabilities: &crate::live_stream::WatchLiveCapabilities,
        degraded: Option<(uuid::Uuid, crate::live_stream::WatchLiveProfile)>,
    ) -> Result<crate::live_stream::LiveStreamSession, ServerError> {
        let mut path = format!("/api/v1/player/live-stream-session?{}", capabilities.query());
        if let Some((session_id, profile)) = degraded {
            path.push_str(&format!("&degradedSession={session_id}&degradedProfile={}", profile.id()));
        }
        let response = self.send(self.request(reqwest::Method::GET, &path)).await?;
        let data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(crate::live_stream::live_stream_session(&data))
    }

    /// `GET /player/preview-session`: whether Studio holds a preview lease.
    pub async fn preview_session(&self) -> Result<crate::player_api::PreviewSession, ServerError> {
        let response = self.send(self.request(reqwest::Method::GET, "/api/v1/player/preview-session")).await?;
        let data: serde_json::Value = decode(response, MAX_SMALL_JSON_BYTES).await?;
        Ok(crate::player_api::preview_session(&data))
    }

    /// `POST /player/preview`: one bounded JPEG, or an unavailable status
    /// (a protected state or a failed capture), as multipart form data.
    pub async fn post_preview(&self, upload: &crate::player_api::PreviewUpload<'_>) -> Result<(), ServerError> {
        let boundary = format!("tilecast-{}", uuid::Uuid::new_v4().simple());
        let body = crate::player_api::preview_form(&boundary, upload).ok_or(ServerError::Decode)?;
        let request = self
            .request(reqwest::Method::POST, "/api/v1/player/preview")
            .header(reqwest::header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
            .body(body);
        let response = self.send(request).await?;
        if response.status().is_success() {
            return Ok(());
        }
        Err(error_from(response).await)
    }

    /// Opens an authenticated download (for the origin blob source).
    pub async fn get_range(
        &self,
        path: &crate::download::PlayerDownloadPath,
        offset: u64,
        validator: Option<&str>,
    ) -> Result<reqwest::Response, ServerError> {
        let mut request = self.raw_request(reqwest::Method::GET, path.as_str());
        if offset > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={offset}-"));
            if let Some(validator) = validator {
                request = request.header(reqwest::header::IF_RANGE, validator);
            }
        }
        self.send(request).await
    }

    /// Fetches exactly `bytes=offset..=end` of an authenticated download,
    /// always guarded by `If-Range` (for stream-backed media reads). Unlike
    /// [`Self::get_range`], the range is sent even at offset zero: the
    /// caller rejects anything but an exact 206 answer.
    pub async fn get_bounded_range(
        &self,
        path: &crate::download::PlayerDownloadPath,
        offset: u64,
        end: u64,
        validator: &str,
    ) -> Result<reqwest::Response, ServerError> {
        self.send(
            self.raw_request(reqwest::Method::GET, path.as_str())
                .header(reqwest::header::RANGE, format!("bytes={offset}-{end}"))
                .header(reqwest::header::IF_RANGE, validator),
        )
        .await
    }
}

#[cfg(test)]
mod socket_tests {
    use super::*;

    #[tokio::test]
    async fn a_blocked_live_stream_write_is_dropped_quickly() {
        assert_eq!(LIVE_STREAM_FRAME_SEND_TIMEOUT, Duration::from_secs(1));
        let blocked = std::future::pending::<Result<(), tokio_tungstenite::tungstenite::Error>>();
        let result = tokio::time::timeout(
            Duration::from_millis(250),
            bounded_live_stream_send(Duration::from_millis(5), blocked),
        )
        .await
        .expect("the dedicated live-frame deadline must finish before the outer test bound");
        assert_eq!(result, Err(ServerError::Network));
    }

    #[test]
    fn a_live_stream_lease_change_is_a_wake_up_not_a_session() {
        assert_eq!(
            classify_socket_text(r#"{"type":"live_stream.session_changed"}"#),
            Ok(PlayerSocketEvent::LiveStreamSessionChanged)
        );
        assert_eq!(classify_socket_text(r#"{"type":"manifest.changed"}"#), Ok(PlayerSocketEvent::ManifestChanged));
        assert_eq!(classify_socket_text(r#"{"type":"config.changed"}"#), Ok(PlayerSocketEvent::ConfigChanged));
        assert_eq!(classify_socket_text(r#"{"type":"commands.available"}"#), Ok(PlayerSocketEvent::CommandsAvailable));
        assert_eq!(
            classify_socket_text(r#"{"type":"preview.session_changed"}"#),
            Ok(PlayerSocketEvent::PreviewSessionChanged)
        );
        assert_eq!(classify_socket_text(r#"{"type":"future.unknown"}"#), Ok(PlayerSocketEvent::Other));
        assert_eq!(classify_socket_text(r#"{}"#), Ok(PlayerSocketEvent::Other));
        assert!(classify_socket_text("not json").is_err());
    }
}

#[cfg(test)]
mod telemetry_release_tests {
    use super::*;

    #[test]
    fn queued_release_is_transferred_without_changing_the_legacy_json_contract() {
        let parts = telemetry_request_parts(
            r#"{"observedAt":"2026-12-01T12:00:00Z","playerFamily":"edge","playerVersion":"1.5.0","interval":{"seconds":60}}"#,
        );
        let (family, version) = parts.release.unwrap();
        assert_eq!(family, "edge");
        assert_eq!(version, "1.5.0");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&parts.body).unwrap(),
            serde_json::json!({"observedAt":"2026-12-01T12:00:00Z","interval":{"seconds":60}})
        );
        let legacy = r#"{"interval":{"seconds":60}}"#;
        let parts = telemetry_request_parts(legacy);
        assert!(parts.release.is_none());
        assert_eq!(parts.body, legacy);
        let parts = telemetry_request_parts(r#"{"playerFamily":"edge","playerVersion":"invalid\nheader"}"#);
        assert!(parts.release.is_none());
        assert_eq!(parts.body, "{}");
        let parts = telemetry_request_parts("malformed sample");
        assert!(parts.release.is_none());
        assert_eq!(parts.body, "malformed sample");
    }
}
