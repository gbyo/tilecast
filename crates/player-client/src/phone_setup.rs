//! The Player half of phone setup (docs/phone-setup.md).
//!
//! A Player with no server makes a hybrid X-Wing key pair and a setup code, shows
//! them in a QR code, and waits on the setup relay. Studio seals the server
//! address for that key; the relay only carries the envelope. The private
//! key lives in memory for one setup code and is consumed by the one
//! attempt to open an envelope.
//!
//! The setup code travels in the `Authorization` header, never in a URL.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt as _, StreamExt as _};
use hpke::{Deserializable, Kem, OpModeR, Serializable, aead::AesGcm256, kdf::HkdfSha256, kem::XWing};
use player_types::InstallationId;
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom as _, SystemRandom};
use serde::Deserialize;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{Message, WebSocketConfig};
use tokio_tungstenite::{Connector, connect_async_tls_with_config};

use crate::client::tls_config;
use crate::url_policy::normalize_server_url;

/// The public relay. It also serves the setup page the QR code opens.
pub const DEFAULT_RELAY_URL: &str = "https://setup.tilecast.org";
/// The relay answers ping frames without waking its Durable Object, and
/// Cloudflare closes a WebSocket that carries nothing for 100 seconds.
pub const PING_INTERVAL: Duration = Duration::from_secs(25);
const ACTIVITY_TIMEOUT: Duration = Duration::from_secs(60);
const INFO: &[u8] = b"tilecast-setup-v2";
const MAX_ENVELOPE_BYTES: usize = 4096;
const MAX_PLAINTEXT_BYTES: usize = 1024;
const CODE_BYTES: usize = 16;
const ENCAPSULATED_KEY_BYTES: usize = 1120;
/// Proves to the relay which Player owns the slot. The setup code cannot,
/// because it is on the screen.
const OWNER_HEADER: &str = "tilecast-setup-owner";
const TAG_BYTES: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PhoneSetupError {
    #[error("the relay address is not allowed")]
    RelayUrl,
    #[error("the setup relay could not be reached")]
    Network,
    #[error("the setup relay is limiting requests")]
    RateLimited,
    #[error("a setup key could not be made")]
    Key,
    #[error("the envelope is not valid")]
    Envelope,
    #[error("the envelope could not be opened")]
    Open,
    #[error("the setup payload is not valid")]
    Payload,
}

/// One setup code and the key it is shown with.
pub struct SetupKey {
    private: <XWing as Kem>::PrivateKey,
    public: Vec<u8>,
    code: String,
    owner: String,
}

impl std::fmt::Debug for SetupKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SetupKey").finish_non_exhaustive()
    }
}

impl SetupKey {
    pub fn generate() -> Result<Self, PhoneSetupError> {
        let rng = SystemRandom::new();
        let (private, public) = XWing::gen_keypair();
        let public = public.to_bytes().to_vec();
        let random = || {
            let mut bytes = [0u8; CODE_BYTES];
            rng.fill(&mut bytes).map_err(|_| PhoneSetupError::Key)?;
            Ok(URL_SAFE_NO_PAD.encode(bytes))
        };
        Ok(Self { private, public, code: random()?, owner: random()? })
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    /// The token that keeps the relay slot for this Player. Never show it.
    pub fn owner(&self) -> &str {
        &self.owner
    }

    /// Code entry uses a different recipient key in the same rendezvous
    /// slot. Never publish the QR recipient key to the relay.
    pub fn code_entry_key(&self) -> Self {
        let (private, public) = XWing::gen_keypair();
        Self { private, public: public.to_bytes().to_vec(), code: self.code.clone(), owner: self.owner.clone() }
    }

    /// A human-readable commitment to the code-entry key and slot (40 bits).
    /// This is a locator, not proof of authorization; manual deliveries must
    /// be confirmed on the display before any server connection.
    pub fn short_code(&self) -> String {
        const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        let input = format!("tilecast-setup-code-v2\0{}\0{}", self.code, URL_SAFE_NO_PAD.encode(&self.public));
        let hash = digest(&SHA256, input.as_bytes());
        let bits = hash.as_ref()[..5].iter().fold(0u64, |bits, &byte| (bits << 8) | u64::from(byte));
        (0..8).rev().map(|index| char::from(ALPHABET[((bits >> (index * 5)) & 31) as usize])).collect()
    }

    /// The separate recipient key can be looked up with the short code.
    /// Older relays simply refuse POST; the QR remains usable.
    pub async fn register_code(&self, relay: &RelayAddress, user_agent: &str) -> Result<(), PhoneSetupError> {
        self.code_request(relay, user_agent, false).await
    }

    pub async fn revoke_code(&self, relay: &RelayAddress, user_agent: &str) -> Result<(), PhoneSetupError> {
        self.code_request(relay, user_agent, true).await
    }

    async fn code_request(&self, relay: &RelayAddress, user_agent: &str, revoke: bool) -> Result<(), PhoneSetupError> {
        let client = reqwest::Client::builder()
            .use_preconfigured_tls(tls_config(&[]).map_err(|_| PhoneSetupError::RelayUrl)?)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(if revoke { 2 } else { 6 }))
            .user_agent(user_agent)
            .build()
            .map_err(|_| PhoneSetupError::Network)?;
        let k = URL_SAFE_NO_PAD.encode(&self.public);
        let body = if revoke { serde_json::json!({"k": k, "revoke": true}) } else { serde_json::json!({"k": k}) };
        let response = client
            .post(format!("{}/v2/rendezvous", relay.origin))
            .header("Authorization", format!("Rendezvous {}", self.code))
            .header(OWNER_HEADER, &self.owner)
            .json(&body)
            .send()
            .await
            .map_err(|_| PhoneSetupError::Network)?;
        match response.status().as_u16() {
            201 if !revoke => Ok(()),
            204 if revoke => Ok(()),
            429 => Err(PhoneSetupError::RateLimited),
            _ => Err(PhoneSetupError::Network),
        }
    }

    /// The setup page address the QR code carries. The values are in the
    /// fragment, which a browser never sends to a server.
    pub fn qr_url(&self, relay: &RelayAddress) -> String {
        format!("{}/#v=2&r={}&k={}", relay.origin, self.code, URL_SAFE_NO_PAD.encode(&self.public))
    }

    /// Opens an envelope sealed for this key and setup code. The key is
    /// spent either way: a Player makes a new one after any envelope.
    pub fn open(self, envelope: &Envelope) -> Result<SetupPayload, PhoneSetupError> {
        let enc = <XWing as Kem>::EncappedKey::from_bytes(&envelope.enc).map_err(|_| PhoneSetupError::Envelope)?;
        let mut receiver =
            hpke::setup_receiver::<AesGcm256, HkdfSha256, XWing>(&OpModeR::Base, &self.private, &enc, INFO)
                .map_err(|_| PhoneSetupError::Open)?;
        let plaintext = receiver.open(&envelope.ct, self.code.as_bytes()).map_err(|_| PhoneSetupError::Open)?;
        SetupPayload::parse(&plaintext)
    }
}

/// A sealed envelope as the relay delivers it.
#[derive(Clone, PartialEq, Eq)]
pub struct Envelope {
    enc: Vec<u8>,
    ct: Vec<u8>,
}

impl std::fmt::Debug for Envelope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Envelope").finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnvelopeWire {
    v: u8,
    enc: String,
    ct: String,
}

impl Envelope {
    pub fn parse(text: &str) -> Result<Self, PhoneSetupError> {
        if text.len() > MAX_ENVELOPE_BYTES {
            return Err(PhoneSetupError::Envelope);
        }
        let wire: EnvelopeWire = serde_json::from_str(text).map_err(|_| PhoneSetupError::Envelope)?;
        let bytes = |value: &str| URL_SAFE_NO_PAD.decode(value).map_err(|_| PhoneSetupError::Envelope);
        let envelope = Self { enc: bytes(&wire.enc)?, ct: bytes(&wire.ct)? };
        let valid = wire.v == 2
            && envelope.enc.len() == ENCAPSULATED_KEY_BYTES
            && envelope.ct.len() > TAG_BYTES
            && envelope.ct.len() <= MAX_PLAINTEXT_BYTES + TAG_BYTES;
        if valid { Ok(envelope) } else { Err(PhoneSetupError::Envelope) }
    }
}

/// What Studio sends: its own address and installation.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SetupPayload {
    pub server_url: String,
    pub installation_id: InstallationId,
}

impl SetupPayload {
    fn parse(plaintext: &[u8]) -> Result<Self, PhoneSetupError> {
        let payload: Self = serde_json::from_slice(plaintext).map_err(|_| PhoneSetupError::Payload)?;
        if payload.server_url.len() > 512 {
            return Err(PhoneSetupError::Payload);
        }
        Ok(payload)
    }
}

/// A validated relay origin. The relay follows the server URL policy, so a
/// test relay on the loopback address may use plain HTTP.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayAddress {
    origin: String,
}

impl RelayAddress {
    pub fn new(origin: &str) -> Result<Self, PhoneSetupError> {
        normalize_server_url(origin).map_err(|_| PhoneSetupError::RelayUrl).and_then(|origin| {
            if origin.len() > 384 {
                return Err(PhoneSetupError::RelayUrl);
            }
            Ok(Self { origin })
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    fn socket_url(&self) -> Result<String, PhoneSetupError> {
        let (scheme, rest) = self.origin.split_once("://").ok_or(PhoneSetupError::RelayUrl)?;
        let scheme = if scheme == "https" { "wss" } else { "ws" };
        Ok(format!("{scheme}://{rest}/v2/rendezvous"))
    }
}

impl Default for RelayAddress {
    fn default() -> Self {
        Self { origin: DEFAULT_RELAY_URL.to_owned() }
    }
}

/// How one wait on the relay ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayOutcome {
    Envelope(Envelope),
    /// The setup code expired (close code 4408).
    Expired,
    /// Another connection has this setup code (close code 4409 or status 409).
    Replaced,
    /// The relay refused the setup code: it expired or was already used.
    Closed,
}

/// Waits on the relay for one envelope. Cancel the future to stop waiting.
pub async fn wait_for_envelope(
    relay: &RelayAddress,
    key: &SetupKey,
    user_agent: &str,
) -> Result<RelayOutcome, PhoneSetupError> {
    wait_with_ping_interval(relay, key.code(), key.owner(), user_agent, PING_INTERVAL).await
}

#[doc(hidden)]
pub async fn wait_with_ping_interval(
    relay: &RelayAddress,
    code: &str,
    owner: &str,
    user_agent: &str,
    ping_interval: Duration,
) -> Result<RelayOutcome, PhoneSetupError> {
    use tokio_tungstenite::tungstenite::Error;

    let mut request = relay.socket_url()?.into_client_request().map_err(|_| PhoneSetupError::RelayUrl)?;
    let headers = request.headers_mut();
    headers.insert("authorization", format!("Rendezvous {code}").parse().map_err(|_| PhoneSetupError::Key)?);
    headers.insert(OWNER_HEADER, owner.parse().map_err(|_| PhoneSetupError::Key)?);
    headers.insert("user-agent", user_agent.parse().map_err(|_| PhoneSetupError::RelayUrl)?);
    let tls = Connector::Rustls(Arc::new(tls_config(&[]).map_err(|_| PhoneSetupError::RelayUrl)?));
    let config =
        WebSocketConfig::default().max_message_size(Some(MAX_ENVELOPE_BYTES)).max_frame_size(Some(MAX_ENVELOPE_BYTES));
    let connected = tokio::time::timeout(
        Duration::from_secs(15),
        connect_async_tls_with_config(request, Some(config), false, Some(tls)),
    )
    .await
    .map_err(|_| PhoneSetupError::Network)?;
    let mut stream = match connected {
        Ok((stream, _)) => stream,
        Err(Error::Http(response)) => {
            return match response.status().as_u16() {
                409 => Ok(RelayOutcome::Replaced),
                410 => Ok(RelayOutcome::Closed),
                429 => Err(PhoneSetupError::RateLimited),
                _ => Err(PhoneSetupError::Network),
            };
        }
        Err(_) => return Err(PhoneSetupError::Network),
    };

    let mut ping = tokio::time::interval(ping_interval);
    ping.tick().await;
    let mut last_activity = tokio::time::Instant::now();
    loop {
        tokio::select! {
            message = stream.next() => {
                let Some(message) = message else { return Err(PhoneSetupError::Network) };
                last_activity = tokio::time::Instant::now();
                match message.map_err(|_| PhoneSetupError::Network)? {
                    Message::Text(text) => {
                        let envelope = Envelope::parse(&text)?;
                        let _ = stream.close(None).await;
                        return Ok(RelayOutcome::Envelope(envelope));
                    }
                    Message::Close(frame) => {
                        return match frame.map(|frame| frame.code) {
                            Some(CloseCode::Library(4408)) => Ok(RelayOutcome::Expired),
                            Some(CloseCode::Library(4409)) => Ok(RelayOutcome::Replaced),
                            _ => Err(PhoneSetupError::Network),
                        };
                    }
                    _ => {}
                }
            }
            _ = ping.tick() => {
                if last_activity.elapsed() > ACTIVITY_TIMEOUT.max(ping_interval * 2) {
                    return Err(PhoneSetupError::Network);
                }
                stream.send(Message::Ping(Vec::new().into())).await.map_err(|_| PhoneSetupError::Network)?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../../packages/player-contracts/fixtures/phone-setup-envelope.json");

    fn decode(value: &serde_json::Value) -> Vec<u8> {
        URL_SAFE_NO_PAD.decode(value.as_str().expect("string")).expect("base64url")
    }

    /// Studio's half, using the same draft HPKE suite for test messages.
    fn seal(code: &str, player_public: &[u8], plaintext: &[u8]) -> String {
        let player = <XWing as Kem>::PublicKey::from_bytes(player_public).expect("public key");
        let (enc, mut sender) =
            hpke::setup_sender::<AesGcm256, HkdfSha256, XWing>(&hpke::OpModeS::Base, &player, INFO).expect("sender");
        let ct = sender.seal(plaintext, code.as_bytes()).expect("seal");
        serde_json::json!({"v": 2, "enc": URL_SAFE_NO_PAD.encode(enc.to_bytes()), "ct": URL_SAFE_NO_PAD.encode(ct)})
            .to_string()
    }

    #[test]
    fn shared_fixture_opens_only_the_valid_case() {
        let fixture: serde_json::Value = serde_json::from_str(FIXTURE).expect("fixture");
        let private =
            <XWing as Kem>::PrivateKey::from_bytes(&decode(&fixture["player"]["privateKey"])).expect("private key");
        let public = decode(&fixture["player"]["publicKey"]);
        let code = fixture["player"]["setupCode"].as_str().expect("code");
        let envelope = Envelope::parse(&fixture["envelope"].to_string()).expect("envelope");
        let key = SetupKey { private, public, code: code.into(), owner: String::new() };
        assert_eq!(key.short_code(), "VCPGYHV2");
        let secondary = key.code_entry_key();
        assert_eq!(key.code(), secondary.code());
        assert_ne!(key.public, secondary.public);
        assert_eq!(secondary.open(&envelope), Err(PhoneSetupError::Open));
        let payload = key.open(&envelope).expect("JavaScript envelope opens in Rust");
        assert_eq!(payload.server_url, fixture["payload"]["serverUrl"].as_str().unwrap());
        assert_eq!(payload.installation_id.to_string(), fixture["payload"]["installationId"].as_str().unwrap());
    }

    #[test]
    fn round_trip_with_a_generated_key() {
        let key = SetupKey::generate().expect("key");
        let code = key.code().to_owned();
        let text = seal(
            &code,
            &key.public,
            br#"{"serverUrl":"https://signage.example.org","installationId":"0b0f4a52-9f1e-4f43-a0a4-6d3f7c1d2e11"}"#,
        );
        let payload = key.open(&Envelope::parse(&text).expect("envelope")).expect("open");
        assert_eq!(payload.server_url, "https://signage.example.org");
    }

    #[test]
    fn an_envelope_for_another_code_does_not_open() {
        let key = SetupKey::generate().expect("key");
        let text = seal(
            "another-setup-code-0000",
            &key.public,
            br#"{"serverUrl":"https://a.example","installationId":"0b0f4a52-9f1e-4f43-a0a4-6d3f7c1d2e11"}"#,
        );
        assert_eq!(key.open(&Envelope::parse(&text).expect("envelope")), Err(PhoneSetupError::Open));
    }

    #[test]
    fn wrong_key_and_modified_ciphertext_fail() {
        let key = SetupKey::generate().expect("key");
        let text = seal(key.code(), &key.public, b"test");
        let mut envelope = Envelope::parse(&text).unwrap();
        envelope.ct[0] ^= 1;
        assert_eq!(key.open(&envelope), Err(PhoneSetupError::Open));
        let key = SetupKey::generate().expect("key");
        let other = SetupKey::generate().expect("other key");
        let text = seal(key.code(), &other.public, b"test");
        assert_eq!(key.open(&Envelope::parse(&text).unwrap()), Err(PhoneSetupError::Open));
    }

    #[test]
    fn envelope_shape_is_strict() {
        let valid = serde_json::json!({"v": 2, "enc": "A".repeat(1494), "ct": "A".repeat(40)});
        assert!(Envelope::parse(&valid.to_string()).is_ok());
        for (field, value) in [
            ("v", serde_json::json!(1)),
            ("enc", serde_json::json!("A".repeat(87))),
            ("ct", serde_json::json!("A".repeat(20))),
        ] {
            let mut bad = valid.clone();
            bad[field] = value;
            assert_eq!(Envelope::parse(&bad.to_string()), Err(PhoneSetupError::Envelope), "{field}");
        }
        let mut extra = valid;
        extra["extra"] = serde_json::json!(1);
        assert_eq!(Envelope::parse(&extra.to_string()), Err(PhoneSetupError::Envelope));
    }

    #[test]
    fn qr_url_carries_the_code_and_key_in_the_fragment() {
        let key = SetupKey::generate().expect("key");
        let url = key.qr_url(&RelayAddress::default());
        let fragment = url.strip_prefix("https://setup.tilecast.org/#v=2&r=").expect("prefix");
        let (code, public) = fragment.split_once("&k=").expect("key");
        assert_eq!(code.len(), 22);
        assert_eq!(public.len(), 1622);
    }

    #[test]
    fn the_owner_token_is_never_in_the_qr_code() {
        let key = SetupKey::generate().expect("key");
        assert_eq!(key.owner().len(), 22);
        assert_ne!(key.owner(), key.code());
        assert!(!key.qr_url(&RelayAddress::default()).contains(key.owner()));
        assert_eq!(key.code_entry_key().owner(), key.owner());
    }

    #[test]
    fn relay_address_follows_the_server_url_policy() {
        assert_eq!(
            RelayAddress::new("http://127.0.0.1:8787").expect("loopback").socket_url().expect("url"),
            "ws://127.0.0.1:8787/v2/rendezvous"
        );
        assert_eq!(RelayAddress::default().socket_url().expect("url"), "wss://setup.tilecast.org/v2/rendezvous");
        assert_eq!(RelayAddress::new("http://relay.example.org"), Err(PhoneSetupError::RelayUrl));
    }
}
