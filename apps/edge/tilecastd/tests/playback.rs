//! Manifest-to-playback behavior of a real `tilecastd` against an in-process
//! fake Tilecast Server (ordinary player API) and a scripted renderer over the
//! real IPC socket.
//!
//! The media capability channel binds a renderer by its process identity
//! (`/proc`), so these scenarios run on Linux, the Edge target, in
//! `ci/test-linux.sh`.
#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use edge_server::FileCredentialStore;
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU8, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use bytes::Bytes;
use edge_ipc::client::{ClientOptions, Incoming, IpcClient};
use edge_platform::systemd::Notifier;
use edge_protocol::bounded::{SafeText, ShortText, ShortToken};
use edge_protocol::ipc::Role;
use edge_protocol::ipc::event::{
    ActivationRef, Event, EvidenceKind, InteractionEndReason, InteractionSession, ItemError, PluginState,
    PresentationAccepted, PresentationActivate, PresentationRejected, RendererInfo, RendererKind, RendererPlatform,
    RendererProgress, RendererReady,
};
use edge_protocol::ipc::presentation::PresentationDocument;
use edge_protocol::{InstallationId, ScreenId, Sha256Digest, Timestamp};
use edge_server::DeviceCredential;
use edge_state::repo::binding::{self, CredentialState, ServerBinding};
use edge_state::repo::manifests::{self, Binding, Stage};
use edge_state::{OpenOptions, StateDb};
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt as _, Full, StreamBody};
use hyper::body::Incoming as Body;
use hyper::{Request, Response, StatusCode};
use serde_json::{Value, json};
use tilecastd::config::EdgeConfig;
use tilecastd::daemon::{Daemon, DaemonContext, Environment};

const CREDENTIAL: &str = "tc_device_01j8xk2m4n6p8q0r2s4t6v8w0y.ZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGRkZGQ";
const FEATURES: &[&str] =
    &["status-surfaces-v1", "image", "video", "render-tree-v1", "layout-v1", "synchronized-playback-v1"];

// ------------------------------------------------------------ fake server

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum AssetMode {
    Serve,
    Missing,
    Corrupt,
    Unavailable,
    /// Held until released: models a slow download.
    Held,
    /// Half the body, then the connection breaks: an interrupted download.
    Truncate,
    /// A resume is answered with a `Content-Range` that does not start at
    /// the requested offset.
    BadRange,
    /// Answered 200 to a Range request, as an origin that ignores ranges.
    IgnoreRange,
    /// A stream-backed video: serve any requested range of a virtual
    /// object of the claimed size, with deterministic bytes and the
    /// manifest digest's ETag. Stream bytes are never hash-verified
    /// (the hash covers the whole object), only range- and
    /// validator-checked, so pseudo-bytes are faithful.
    Stream(usize),
}

/// Deterministic stream bytes: positionally verifiable without storing
/// a multi-megabyte object in the test.
fn stream_bytes(start: usize, end: usize) -> Bytes {
    Bytes::from((start..=end).map(|i| (i % 251) as u8).collect::<Vec<_>>())
}

/// How the server's listener behaves, beyond answering 503 (`offline`).
const LINK_UP: u8 = 0;
/// Connections are closed as soon as they are made, and requests on kept
/// connections fail: the server is gone.
const LINK_REFUSED: u8 = 1;
/// Connections are accepted and never answered: a WAN outage.
const LINK_BLACKHOLE: u8 = 2;

type Out = Response<BoxBody<Bytes, std::io::Error>>;

fn body(bytes: impl Into<Bytes>) -> BoxBody<Bytes, std::io::Error> {
    Full::new(bytes.into()).map_err(|never: Infallible| match never {}).boxed()
}

/// `bytes=N-` or `bytes=N-M`, as the origin client sends it.
fn requested_range(request: &Request<Body>, len: usize) -> Option<(usize, usize)> {
    let value = request.headers().get("range")?.to_str().ok()?.strip_prefix("bytes=")?;
    let (start, end) = value.split_once('-')?;
    let start: usize = start.parse().ok()?;
    let end = if end.is_empty() { len.checked_sub(1)? } else { end.parse::<usize>().ok()?.min(len.checked_sub(1)?) };
    (start <= end).then_some((start, end))
}

fn partial(bytes: &[u8], end: usize, claimed_start: usize, mime: &str, digest_hex: &str) -> Out {
    let mut response = Response::new(body(bytes[claimed_start..=end].to_vec()));
    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    let headers = response.headers_mut();
    headers.insert("content-range", format!("bytes {claimed_start}-{end}/{}", bytes.len()).parse().unwrap());
    headers.insert("content-type", mime.parse().unwrap());
    headers.insert("etag", format!("\"sha256-{digest_hex}\"").parse().unwrap());
    response
}

/// Bytes, media type, behavior, and manifest digest of one served variant path.
type Served = (Vec<u8>, String, AssetMode, String);

struct FakeServer {
    installation: InstallationId,
    manifest: Mutex<Value>,
    manifest_raw: Mutex<Option<String>>,
    offline: AtomicBool,
    link: AtomicU8,
    /// Asset requests that carried a `Range` header.
    range_requests: AtomicUsize,
    /// Asset requests answered with a full body (no `Range` header).
    served_full: AtomicUsize,
    /// The player WebSocket: off by default, which the daemon treats like a
    /// server that refuses it and falls back to the HTTP heartbeat.
    socket_enabled: AtomicBool,
    socket_connections: AtomicUsize,
    /// `player.status` payloads received over the socket.
    socket_statuses: Mutex<Vec<Value>>,
    /// How far the server's clock is ahead of the host's, in its pings.
    server_clock_ahead_ms: AtomicI64,
    /// Bumped to drop every open socket without a close frame.
    socket_generation: AtomicUsize,
    assets: Mutex<HashMap<String, Served>>,
    release: tokio::sync::Notify,
    heartbeats: Mutex<Vec<Value>>,
    manifest_requests: AtomicUsize,
    /// The configuration document; `None` serves the server's revision 1.
    config: Mutex<Option<Value>>,
    config_requests: AtomicUsize,
    /// Offered command deliveries (`state` is the server state).
    commands: Mutex<Vec<Value>>,
    command_results: Mutex<Vec<(String, Value)>>,
    /// Keep offering a command after its result, as when a result report
    /// never reached the server.
    lose_results: AtomicBool,
    /// Activity events the server took, once each (deduplicated by `id`).
    activity: Mutex<Vec<Value>>,
    /// Batches that repeated an event the server already held.
    activity_duplicates: AtomicUsize,
    /// Refuse any batch holding an event of this type, as the server
    /// refuses an invalid event.
    refuse_event_type: Mutex<Option<String>>,
    telemetry: Mutex<Vec<Value>>,
    /// A Studio preview lease is open.
    preview_active: AtomicBool,
    /// Uploaded preview forms, as text (the JPEG bytes are replaced by their
    /// length).
    previews: Mutex<Vec<String>>,
    /// A Studio Watch Live lease is open for this session ID.
    live_active: AtomicBool,
    live_id: Mutex<String>,
    /// Seconds from now the served lease expires (negative: already expired).
    live_expires_in_secs: AtomicI64,
    /// Watch Live reconciliations, to prove a push woke the task.
    live_session_requests: AtomicUsize,
    /// Bumped to send `live_stream.session_changed` on open sockets.
    live_push_generation: AtomicUsize,
    /// Binary TCLS frames the player sent on its socket.
    live_frames: Mutex<Vec<LiveFrameRecord>>,
}

/// One binary TCLS frame the fake socket received.
#[derive(Debug)]
struct LiveFrameRecord {
    session_id: String,
    width: u32,
    height: u32,
    jpeg_len: usize,
    /// SOI-first, EOI-last, and within the 100 KiB bound.
    complete: bool,
}

impl FakeServer {
    fn new(installation: InstallationId) -> Arc<Self> {
        Arc::new(Self {
            installation,
            manifest: Mutex::new(Value::Null),
            manifest_raw: Mutex::new(None),
            offline: AtomicBool::new(false),
            link: AtomicU8::new(LINK_UP),
            range_requests: AtomicUsize::new(0),
            served_full: AtomicUsize::new(0),
            socket_enabled: AtomicBool::new(false),
            socket_connections: AtomicUsize::new(0),
            socket_statuses: Mutex::new(Vec::new()),
            server_clock_ahead_ms: AtomicI64::new(0),
            socket_generation: AtomicUsize::new(0),
            assets: Mutex::new(HashMap::new()),
            release: tokio::sync::Notify::new(),
            heartbeats: Mutex::new(Vec::new()),
            manifest_requests: AtomicUsize::new(0),
            config: Mutex::new(None),
            config_requests: AtomicUsize::new(0),
            commands: Mutex::new(Vec::new()),
            command_results: Mutex::new(Vec::new()),
            lose_results: AtomicBool::new(false),
            activity: Mutex::new(Vec::new()),
            activity_duplicates: AtomicUsize::new(0),
            refuse_event_type: Mutex::new(None),
            telemetry: Mutex::new(Vec::new()),
            preview_active: AtomicBool::new(false),
            previews: Mutex::new(Vec::new()),
            live_active: AtomicBool::new(false),
            live_id: Mutex::new(uuid::Uuid::nil().to_string()),
            live_expires_in_secs: AtomicI64::new(15),
            live_session_requests: AtomicUsize::new(0),
            live_push_generation: AtomicUsize::new(0),
            live_frames: Mutex::new(Vec::new()),
        })
    }

    fn events_of(&self, event_type: &str) -> Vec<Value> {
        self.activity.lock().unwrap().iter().filter(|e| e["eventType"] == event_type).cloned().collect()
    }

    fn set_config(&self, config: Value) {
        *self.config.lock().unwrap() = Some(config);
    }

    /// Offers a command; returns its delivery ID.
    fn offer(&self, command_type: &str, key: uuid::Uuid, payload: Value) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        self.commands.lock().unwrap().push(json!({"id": id, "type": command_type,
            "idempotencyKey": key.to_string(), "payload": payload, "state": "delivered"}));
        id
    }

    fn results_for(&self, id: &str) -> Vec<Value> {
        self.command_results.lock().unwrap().iter().filter(|(rid, _)| rid == id).map(|(_, r)| r.clone()).collect()
    }

    fn set_manifest(&self, manifest: Value) {
        *self.manifest_raw.lock().unwrap() = None;
        *self.manifest.lock().unwrap() = manifest;
    }

    fn set_raw_manifest(&self, raw: &str) {
        *self.manifest_raw.lock().unwrap() = Some(raw.to_owned());
    }

    fn add_asset(&self, asset: &Asset, mode: AssetMode) {
        self.assets
            .lock()
            .unwrap()
            .insert(asset.path(), (asset.bytes.clone(), asset.mime.clone(), mode, asset.digest().to_hex()));
    }

    /// Serves an external Plugin surface frame under its package download path.
    fn add_frame(&self, path: &str, bytes: &[u8], mode: AssetMode) {
        self.assets
            .lock()
            .unwrap()
            .insert(path.to_owned(), (bytes.to_vec(), "text/html".to_owned(), mode, Sha256Digest::of(bytes).to_hex()));
    }

    fn set_mode(&self, asset: &Asset, mode: AssetMode) {
        if let Some(entry) = self.assets.lock().unwrap().get_mut(&asset.path()) {
            entry.2 = mode;
        }
    }
}

fn data(value: Value) -> Out {
    let mut response = Response::new(body(Bytes::from(json!({ "data": value }).to_string())));
    response.headers_mut().insert("content-type", "application/json".parse().unwrap());
    response
}

fn status(code: StatusCode, error: &str) -> Out {
    let text = json!({"error": {"code": error, "message": error}}).to_string();
    let mut response = Response::new(body(Bytes::from(text)));
    *response.status_mut() = code;
    response
}

async fn handle(fake: Arc<FakeServer>, request: Request<Body>) -> Result<Out, std::io::Error> {
    match fake.link.load(Ordering::SeqCst) {
        LINK_REFUSED => return Err(std::io::Error::other("the server is gone")),
        LINK_BLACKHOLE => std::future::pending::<()>().await,
        _ => {}
    }
    if fake.offline.load(Ordering::SeqCst) {
        return Ok(status(StatusCode::SERVICE_UNAVAILABLE, "maintenance"));
    }
    let path = request.uri().path().to_owned();
    if path == "/api/v1/system/identity" {
        return Ok(data(json!({"product": "tilecast", "installationId": fake.installation.to_string(),
            "organizationName": "Playback Test", "apiVersion": "v1", "pairingEnabled": false})));
    }
    let authorized = request.headers().get("authorization").and_then(|v| v.to_str().ok())
        == Some(format!("Bearer {CREDENTIAL}").as_str());
    if !authorized {
        return Ok(status(StatusCode::UNAUTHORIZED, "device_credential_invalid"));
    }
    match path.as_str() {
        "/api/v1/player/activity-events" => {
            let bytes = request.into_body().collect().await.map_err(std::io::Error::other)?.to_bytes();
            let batch: Value = serde_json::from_slice(&bytes).map_err(std::io::Error::other)?;
            let events = batch["events"].as_array().cloned().unwrap_or_default();
            if events.is_empty() || events.len() > 200 {
                return Ok(status(StatusCode::UNPROCESSABLE_ENTITY, "player_activity_batch_invalid"));
            }
            let refused = fake.refuse_event_type.lock().unwrap().clone();
            for (index, event) in events.iter().enumerate() {
                let valid = event["id"].as_str().is_some_and(|id| id.parse::<uuid::Uuid>().is_ok())
                    && event["sequence"].as_i64().is_some_and(|s| s > 0)
                    && event["occurredAt"].is_string()
                    && event["eventType"].is_string()
                    && refused.as_deref() != event["eventType"].as_str();
                if !valid {
                    let text = json!({"error": {"code": "player_activity_event_invalid",
                        "message": format!("Event {}: eventType is invalid", index + 1)}});
                    let mut response = Response::new(body(Bytes::from(text.to_string())));
                    *response.status_mut() = StatusCode::UNPROCESSABLE_ENTITY;
                    return Ok(response);
                }
            }
            let mut held = fake.activity.lock().unwrap();
            let mut acknowledged = vec![];
            for event in events {
                acknowledged.push(event["id"].clone());
                if held.iter().any(|e| e["id"] == event["id"]) {
                    fake.activity_duplicates.fetch_add(1, Ordering::SeqCst);
                } else {
                    held.push(event);
                }
            }
            Ok(data(json!({"accepted": acknowledged.len(), "acknowledgedEventIds": acknowledged})))
        }
        "/api/v1/player/preview-session" => Ok(data(json!({
            "active": fake.preview_active.load(Ordering::SeqCst), "captureIntervalSeconds": 20, "captureNow": true,
        }))),
        "/api/v1/player/live-stream-session" => {
            fake.live_session_requests.fetch_add(1, Ordering::SeqCst);
            let expires =
                Timestamp::from_unix_millis(now_ms() + fake.live_expires_in_secs.load(Ordering::SeqCst) * 1000)
                    .unwrap()
                    .to_string();
            Ok(data(json!({
                "id": fake.live_id.lock().unwrap().clone(),
                "active": fake.live_active.load(Ordering::SeqCst),
                "expiresAt": expires,
                "frameIntervalMillis": 125,
                "maxWidth": 640, "maxHeight": 360, "maxFrameBytes": 102400,
            })))
        }
        "/api/v1/player/preview" => {
            let bytes = request.into_body().collect().await.map_err(std::io::Error::other)?.to_bytes();
            let text = String::from_utf8_lossy(&bytes).into_owned();
            fake.previews.lock().unwrap().push(text);
            let mut response = Response::new(body(Bytes::new()));
            *response.status_mut() = StatusCode::NO_CONTENT;
            Ok(response)
        }
        "/api/v1/player/telemetry" => {
            let bytes = request.into_body().collect().await.map_err(std::io::Error::other)?.to_bytes();
            let sample: Value = serde_json::from_slice(&bytes).map_err(std::io::Error::other)?;
            fake.telemetry.lock().unwrap().push(sample);
            Ok(data(json!({"accepted": true})))
        }
        "/api/v1/player/heartbeat" => {
            let body = request.into_body().collect().await.unwrap().to_bytes();
            fake.heartbeats.lock().unwrap().push(serde_json::from_slice(&body).unwrap());
            Ok(data(json!({"accepted": true})))
        }
        "/api/v1/player/manifest" => {
            fake.manifest_requests.fetch_add(1, Ordering::SeqCst);
            if let Some(raw) = fake.manifest_raw.lock().unwrap().clone() {
                let mut response = Response::new(body(Bytes::from(format!("{{\"data\":{raw}}}"))));
                response.headers_mut().insert("etag", "\"raw\"".parse().unwrap());
                return Ok(response);
            }
            let manifest = fake.manifest.lock().unwrap().clone();
            let etag = format!("\"{}\"", Sha256Digest::of(manifest.to_string().as_bytes()).to_hex());
            if request.headers().get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
                let mut response = Response::new(body(Bytes::new()));
                *response.status_mut() = StatusCode::NOT_MODIFIED;
                return Ok(response);
            }
            // The real server stamps `serverTime` per response; it is not part
            // of the manifest's identity.
            let mut manifest = manifest;
            if manifest.is_object() {
                let server_now = now_ms() + fake.server_clock_ahead_ms.load(Ordering::SeqCst);
                manifest["serverTime"] = json!(Timestamp::from_unix_millis(server_now).unwrap().to_string());
            }
            let mut response = data(manifest);
            response.headers_mut().insert("etag", etag.parse().unwrap());
            Ok(response)
        }
        "/api/v1/player/config" => {
            fake.config_requests.fetch_add(1, Ordering::SeqCst);
            let config =
                fake.config.lock().unwrap().clone().unwrap_or_else(|| json!({"schemaVersion": 1, "configRevision": 1}));
            // The real server's validator is derived from the revision alone.
            let etag = format!("\"config-{}\"", config["configRevision"]);
            if request.headers().get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
                let mut response = Response::new(body(Bytes::new()));
                *response.status_mut() = StatusCode::NOT_MODIFIED;
                return Ok(response);
            }
            let mut config = config;
            config["generatedAt"] = json!(Timestamp::from_unix_millis(now_ms()).unwrap().to_string());
            let mut response = data(config);
            response.headers_mut().insert("etag", etag.parse().unwrap());
            Ok(response)
        }
        "/api/v1/player/commands" => {
            let items: Vec<Value> = fake
                .commands
                .lock()
                .unwrap()
                .iter()
                .filter(|c| matches!(c["state"].as_str(), Some("delivered" | "acknowledged")))
                .cloned()
                .collect();
            Ok(data(json!({ "items": items })))
        }
        command if command.starts_with("/api/v1/player/commands/") => {
            let rest = command.trim_start_matches("/api/v1/player/commands/").to_owned();
            let (id, action) = rest.split_once('/').unwrap();
            let body = request.into_body().collect().await.unwrap().to_bytes();
            let mut commands = fake.commands.lock().unwrap();
            let Some(entry) = commands.iter_mut().find(|c| c["id"] == id) else {
                return Ok(status(StatusCode::CONFLICT, "command_expired"));
            };
            match action {
                "acknowledge" => {
                    if matches!(entry["state"].as_str(), Some("succeeded" | "failed")) {
                        return Ok(data(json!({"id": id, "state": entry["state"]})));
                    }
                    entry["state"] = json!("acknowledged");
                    Ok(data(json!({"id": id, "state": "acknowledged"})))
                }
                "result" => {
                    let result: Value = serde_json::from_slice(&body).unwrap();
                    if !fake.lose_results.load(Ordering::SeqCst) {
                        entry["state"] = json!(if result["success"] == true { "succeeded" } else { "failed" });
                    }
                    fake.command_results.lock().unwrap().push((id.to_owned(), result));
                    Ok(data(json!({"id": id, "state": entry["state"]})))
                }
                _ => Ok(status(StatusCode::NOT_FOUND, "not_found")),
            }
        }
        asset_path
            if asset_path.starts_with("/api/v1/player/assets/")
                || asset_path.starts_with("/api/v1/player/packages/") =>
        {
            let entry = fake.assets.lock().unwrap().get(asset_path).cloned();
            let Some((bytes, mime, mode, digest_hex)) = entry else {
                return Ok(status(StatusCode::NOT_FOUND, "media_variant_unavailable"));
            };
            if request.headers().get("range").is_none() {
                fake.served_full.fetch_add(1, Ordering::SeqCst);
            }
            match mode {
                AssetMode::Missing => Ok(status(StatusCode::NOT_FOUND, "media_variant_unavailable")),
                AssetMode::Unavailable => Ok(status(StatusCode::SERVICE_UNAVAILABLE, "maintenance")),
                AssetMode::Corrupt => {
                    let mut wrong = bytes.clone();
                    wrong[0] ^= 0xff;
                    Ok(Response::new(body(Bytes::from(wrong))))
                }
                AssetMode::IgnoreRange => {
                    let mut response = Response::new(body(Bytes::from(bytes)));
                    response.headers_mut().insert("content-type", mime.parse().unwrap());
                    Ok(response)
                }
                AssetMode::Stream(claimed) => {
                    let Some((start, end)) = requested_range(&request, claimed) else {
                        let mut response = Response::new(body(Bytes::new()));
                        *response.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
                        response.headers_mut().insert("content-range", format!("bytes */{claimed}").parse().unwrap());
                        return Ok(response);
                    };
                    fake.range_requests.fetch_add(1, Ordering::SeqCst);
                    let mut response = Response::new(body(stream_bytes(start, end)));
                    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
                    let headers = response.headers_mut();
                    headers.insert("content-type", mime.parse().unwrap());
                    headers.insert("content-range", format!("bytes {start}-{end}/{claimed}").parse().unwrap());
                    headers.insert("etag", format!("\"sha256-{digest_hex}\"").parse().unwrap());
                    Ok(response)
                }
                AssetMode::Held => {
                    fake.release.notified().await;
                    Ok(Response::new(body(Bytes::from(bytes))))
                }
                AssetMode::Truncate => {
                    let half = Bytes::from(bytes[..bytes.len() / 2].to_vec());
                    // The break comes after the first half is on the wire; an
                    // immediate error would abort before hyper flushed it.
                    let frames = futures_util::StreamExt::chain(
                        futures_util::stream::iter([Ok(hyper::body::Frame::data(half))]),
                        futures_util::stream::once(async {
                            tokio::time::sleep(Duration::from_millis(300)).await;
                            Err(std::io::Error::other("connection lost"))
                        }),
                    );
                    let mut response = Response::new(StreamBody::new(frames).boxed());
                    response.headers_mut().insert("content-length", bytes.len().to_string().parse().unwrap());
                    Ok(response)
                }
                AssetMode::BadRange | AssetMode::Serve => {
                    if let Some((start, end)) = requested_range(&request, bytes.len()) {
                        fake.range_requests.fetch_add(1, Ordering::SeqCst);
                        let claimed = if mode == AssetMode::BadRange { (start + 7).min(end) } else { start };
                        return Ok(partial(&bytes, end, claimed, &mime, &digest_hex));
                    }
                    let mut response = Response::new(body(Bytes::from(bytes)));
                    response.headers_mut().insert("content-type", mime.parse().unwrap());
                    response.headers_mut().insert("accept-ranges", "bytes".parse().unwrap());
                    Ok(response)
                }
            }
        }
        // The player WebSocket is not served: the daemon falls back to the
        // ordinary HTTP heartbeat, exactly as with a server that refuses it.
        _ => Ok(status(StatusCode::NOT_FOUND, "not_found")),
    }
}

async fn serve(fake: Arc<FakeServer>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            match fake.link.load(Ordering::SeqCst) {
                LINK_REFUSED => continue,
                LINK_BLACKHOLE => {
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(600)).await;
                        drop(stream);
                    });
                    continue;
                }
                _ => {}
            }
            let fake = Arc::clone(&fake);
            // Classify each connection in its own task: waiting here for a
            // connection's first bytes would stop the server accepting any
            // other connection until they arrived.
            tokio::spawn(async move {
                let mut head = [0_u8; 32];
                let upgrade = matches!(
                    tokio::time::timeout(Duration::from_secs(10), stream.peek(&mut head)).await,
                    Ok(Ok(n)) if head[..n].starts_with(b"GET /api/v1/player/socket")
                );
                if upgrade && fake.socket_enabled.load(Ordering::SeqCst) {
                    player_socket(fake, stream).await;
                    return;
                }
                let service = hyper::service::service_fn(move |request| handle(Arc::clone(&fake), request));
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
                    .await;
            });
        }
    });
    format!("http://{address}")
}

/// The ordinary player WebSocket: `server.hello`, then a `server.ping`
/// carrying the server's clock every 200 ms, recording `player.status`.
async fn player_socket(fake: Arc<FakeServer>, stream: tokio::net::TcpStream) {
    use futures_util::{SinkExt as _, StreamExt as _};
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request as Upgrade, Response as Accepted};
    // The error type is tungstenite's handshake callback contract.
    #[allow(clippy::result_large_err)]
    let authorize = |request: &Upgrade, response: Accepted| -> Result<Accepted, ErrorResponse> {
        let expected = format!("Bearer {CREDENTIAL}");
        if request.headers().get("authorization").and_then(|v| v.to_str().ok()) == Some(expected.as_str()) {
            Ok(response)
        } else {
            let mut refused = ErrorResponse::new(None);
            *refused.status_mut() = StatusCode::UNAUTHORIZED;
            Err(refused)
        }
    };
    let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(stream, authorize).await else { return };
    fake.socket_connections.fetch_add(1, Ordering::SeqCst);
    let generation = fake.socket_generation.load(Ordering::SeqCst);
    let hello = json!({"type": "server.hello", "protocolVersion": 1}).to_string();
    if socket.send(Message::Text(hello.into())).await.is_err() {
        return;
    }
    let mut ping = tokio::time::interval(Duration::from_millis(200));
    let mut push_seen = fake.live_push_generation.load(Ordering::SeqCst);
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if fake.socket_generation.load(Ordering::SeqCst) != generation {
                    // Dropped without a close frame, as a lost connection is.
                    return;
                }
                let push_now = fake.live_push_generation.load(Ordering::SeqCst);
                if push_now != push_seen {
                    push_seen = push_now;
                    let wake = json!({"type": "live_stream.session_changed"}).to_string();
                    if socket.send(Message::Text(wake.into())).await.is_err() {
                        return;
                    }
                }
                let server_now = now_ms() + fake.server_clock_ahead_ms.load(Ordering::SeqCst);
                let timestamp = Timestamp::from_unix_millis(server_now).unwrap().to_string();
                let message = json!({"type": "server.ping", "timestamp": timestamp}).to_string();
                if socket.send(Message::Text(message.into())).await.is_err() {
                    return;
                }
            }
            received = socket.next() => {
                match received {
                    Some(Ok(Message::Binary(frame))) => record_live_frame(&fake, &frame),
                    Some(Ok(Message::Text(text))) => {
                        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                        if value["type"] == "player.status" {
                            fake.socket_statuses.lock().unwrap().push(value["payload"].clone());
                        }
                    }
                    _ => return,
                }
            }
        }
    }
}

/// Records one binary TCLS frame the player sent, as the server's
/// `ParseBinaryFrame` would read it.
fn record_live_frame(fake: &FakeServer, frame: &[u8]) {
    let mut record =
        LiveFrameRecord { session_id: "malformed".to_owned(), width: 0, height: 0, jpeg_len: 0, complete: false };
    if frame.len() >= 37
        && &frame[0..4] == b"TCLS"
        && frame[4] == 1
        && let Ok(id) = uuid::Uuid::from_slice(&frame[5..21])
    {
        let width = u16::from_be_bytes([frame[29], frame[30]]) as u32;
        let height = u16::from_be_bytes([frame[31], frame[32]]) as u32;
        let jpeg = &frame[33..];
        record = LiveFrameRecord {
            session_id: id.to_string(),
            width,
            height,
            jpeg_len: jpeg.len(),
            complete: width > 0
                && width <= 640
                && height > 0
                && height <= 360
                && jpeg.len() <= 100 * 1024
                && jpeg.len() >= 4
                && jpeg[0] == 0xFF
                && jpeg[1] == 0xD8
                && jpeg[jpeg.len() - 2] == 0xFF
                && jpeg[jpeg.len() - 1] == 0xD9,
        };
    }
    fake.live_frames.lock().unwrap().push(record);
}

// ------------------------------------------------------------ content

static NEXT_SIZE: AtomicUsize = AtomicUsize::new(1);

#[derive(Clone, Debug)]
struct Asset {
    asset_id: uuid::Uuid,
    variant_id: uuid::Uuid,
    bytes: Vec<u8>,
    mime: String,
}

impl Asset {
    fn new(label: &str, mime: &str) -> Self {
        let mut bytes = format!("tilecast playback fixture {label} ").into_bytes();
        bytes.resize(1_000 + NEXT_SIZE.fetch_add(1, Ordering::SeqCst), b'#');
        Self {
            asset_id: uuid::Uuid::new_v4(),
            variant_id: uuid::Uuid::new_v4(),
            // A distinct size per fixture lets the harness tell grants apart
            // without the renderer ever seeing a digest.
            bytes,
            mime: mime.to_owned(),
        }
    }

    fn path(&self) -> String {
        format!("/api/v1/player/assets/{}/variants/{}", self.asset_id, self.variant_id)
    }

    fn digest(&self) -> Sha256Digest {
        Sha256Digest::of(&self.bytes)
    }

    fn manifest_asset(&self) -> Value {
        json!({"assetId": self.asset_id.to_string(), "variantId": self.variant_id.to_string(),
            "mimeType": self.mime, "sha256": self.digest().to_hex(), "fileSize": self.bytes.len(),
            "downloadPath": self.path()})
    }

    fn item(&self, id: uuid::Uuid) -> Value {
        let kind = if self.mime.starts_with("video/") { "video" } else { "image" };
        json!({"id": id.to_string(), "assetId": self.asset_id.to_string(), "variantId": self.variant_id.to_string(),
            "assetType": kind, "durationMs": 10000, "fitMode": "contain", "transition": "none",
            "audioEnabled": false, "volume": 0.5, "deliveryPolicy": "download"})
    }
}

/// A server manifest for `screen` whose direct assignment plays `assets` in
/// order. Grace defaults to an hour so only a boundary activates a
/// replacement unless a test says otherwise.
fn manifest(screen: ScreenId, version: i64, assets: &[&Asset]) -> Value {
    let items: Vec<Value> = assets.iter().map(|asset| asset.item(uuid::Uuid::new_v4())).collect();
    json!({
        "schemaVersion": 11, "manifestVersion": version, "screenId": screen.to_string(),
        "generatedAt": "2026-09-23T00:00:00Z", "serverTime": Timestamp::from_unix_millis(now_ms()).unwrap().to_string(),
        "mode": "presentation",
        "assets": assets.iter().map(|asset| asset.manifest_asset()).collect::<Vec<_>>(),
        "playlist": {"id": uuid::Uuid::new_v4().to_string(), "revision": 1, "name": "Lobby", "items": items},
        "playlists": [], "schedules": [], "websites": [], "widgets": [], "dataSources": [], "plugins": [], "layouts": [],
        "prefetchHorizonDays": 14, "activationGraceSeconds": 3600
    })
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

// ------------------------------------------------------------ fake renderer

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Evidence {
    /// Accept and report content evidence for every activation.
    Auto,
    /// Accept, but report nothing until the test asks.
    AcceptOnly,
    /// Neither accept nor report until the test asks.
    Silent,
}

#[derive(Default)]
struct RendererLog {
    activations: Vec<PresentationActivate>,
    plugins: Vec<PluginState>,
    identify: Vec<(String, u32)>,
    commands: Vec<edge_protocol::ipc::event::RendererCommandKind>,
    /// Answer captures as unavailable, as a failing renderer would.
    answer_unavailable: bool,
}

struct FakeRenderer {
    client: Arc<IpcClient>,
    log: Arc<Mutex<RendererLog>>,
    task: tokio::task::JoinHandle<()>,
}

impl FakeRenderer {
    async fn connect(socket: &Path, mode: Evidence) -> Self {
        Self::connect_with(socket, mode, &[]).await
    }

    /// A renderer that also negotiates session features, such as the
    /// external Plugin frame channel.
    async fn connect_with(socket: &Path, mode: Evidence, features: &[&str]) -> Self {
        let mut options = ClientOptions::new(Role::Renderer, "fake-renderer", "0.1.0");
        options.features = features.iter().map(|feature| ShortToken::new(*feature).unwrap()).collect();
        let airplay = features.contains(&edge_protocol::ipc::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO);
        let client = Arc::new(IpcClient::connect(socket, options).await.unwrap());
        let log = Arc::new(Mutex::new(RendererLog::default()));
        let task = tokio::spawn({
            let (client, log) = (Arc::clone(&client), Arc::clone(&log));
            async move {
                loop {
                    let incoming = match client.next_incoming(Duration::from_secs(120)).await {
                        Ok(incoming) => incoming,
                        Err(_) => return,
                    };
                    let Incoming::Event(_, event) = incoming else { return };
                    match event {
                        Event::RendererConfigure(_) => {
                            let _ = client.send_event(if airplay { airplay_ready() } else { ready() }).await;
                        }
                        Event::PresentationActivate(activation) => {
                            let reference = ActivationRef {
                                activation_id: activation.activation_id,
                                generation: activation.generation,
                            };
                            log.lock().unwrap().activations.push(*activation.clone());
                            if mode == Evidence::Silent {
                                continue;
                            }
                            let _ = client
                                .send_event(Event::PresentationAccepted(PresentationAccepted { activation: reference }))
                                .await;
                            if mode == Evidence::Auto {
                                report_content(&client, &activation).await;
                            }
                        }
                        Event::PluginState(state) => log.lock().unwrap().plugins.push(state),
                        Event::Identify(identify) => log
                            .lock()
                            .unwrap()
                            .identify
                            .push((identify.name.as_str().to_owned(), identify.duration_seconds)),
                        Event::RendererCommand(command) => log.lock().unwrap().commands.push(command.command),
                        Event::PreviewRequest(request) => {
                            let result = if log.lock().unwrap().answer_unavailable {
                                edge_protocol::ipc::event::PreviewOutcome::Unavailable {
                                    code: ShortToken::new("snapshot_failed").unwrap(),
                                }
                            } else {
                                // A tiny but complete JPEG: SOI, a few bytes, EOI.
                                let jpeg = base64::engine::general_purpose::STANDARD
                                    .encode([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0xFF, 0xD9]);
                                edge_protocol::ipc::event::PreviewOutcome::Captured {
                                    jpeg_base64: jpeg,
                                    width: request.max_width.min(640),
                                    height: request.max_height.min(360),
                                }
                            };
                            let _ = client
                                .send_event(Event::PreviewResult(edge_protocol::ipc::event::PreviewResult {
                                    request_id: request.request_id,
                                    result,
                                }))
                                .await;
                        }
                        _ => {}
                    }
                }
            }
        });
        Self { client, log, task }
    }

    fn last(&self) -> Option<PresentationActivate> {
        self.log.lock().unwrap().activations.last().cloned()
    }

    fn activation_count(&self) -> usize {
        self.log.lock().unwrap().activations.len()
    }

    async fn accept(&self, activation: &PresentationActivate) {
        let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        self.client
            .send_event(Event::PresentationAccepted(PresentationAccepted { activation: reference }))
            .await
            .unwrap();
    }

    async fn reject(&self, activation: &PresentationActivate) {
        let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        self.client
            .send_event(Event::PresentationRejected(PresentationRejected {
                activation: reference,
                code: ShortToken::new("render_failed").unwrap(),
                message: SafeText::new("render failed".to_owned()).unwrap(),
            }))
            .await
            .unwrap();
    }

    async fn visitor(&self, activation: &PresentationActivate, session: &str, active: bool) {
        let activation = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        let session_id = ShortToken::new(session.to_owned()).unwrap();
        let report = if active {
            InteractionSession::Active {
                activation,
                session_id,
                max_session_seconds: 300,
                private_input: false,
                away: false,
                pages: 1,
                actions: vec![],
            }
        } else {
            InteractionSession::Ended {
                activation,
                session_id,
                reason: InteractionEndReason::IdleTimeout,
                away: false,
                pages: 1,
                actions: vec![],
            }
        };
        self.client.send_event(Event::InteractionSession(report)).await.unwrap();
    }

    async fn item_error(&self, activation: &PresentationActivate, item: &str) {
        let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        self.client
            .send_event(Event::ItemError(ItemError {
                activation: reference,
                item_id: Some(SafeText::new(item.to_owned()).unwrap()),
                code: ShortToken::new("playback-error").unwrap(),
                message: SafeText::new("website failed: offline".to_owned()).unwrap(),
            }))
            .await
            .unwrap();
    }

    async fn evidence(&self, activation: &PresentationActivate, kind: EvidenceKind, item: Option<&str>) {
        let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        self.client
            .send_event(Event::RendererProgress(RendererProgress {
                activation: reference,
                item_id: item.map(|id| SafeText::new(id.to_owned()).unwrap()),
                kind,
                zone_id: None,
            }))
            .await
            .unwrap();
    }

    async fn zone_evidence(&self, activation: &PresentationActivate, kind: EvidenceKind, item: &str, zone: &str) {
        let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
        self.client
            .send_event(Event::RendererProgress(RendererProgress {
                activation: reference,
                item_id: Some(SafeText::new(item.to_owned()).unwrap()),
                kind,
                zone_id: Some(SafeText::new(zone.to_owned()).unwrap()),
            }))
            .await
            .unwrap();
    }

    fn stop(self) {
        self.task.abort();
    }

    fn set_answer_unavailable(&self, unavailable: bool) {
        self.log.lock().unwrap().answer_unavailable = unavailable;
    }
}

fn ready() -> Event {
    Event::RendererReady(RendererReady {
        renderer: RendererInfo {
            kind: RendererKind::Wpe,
            version: ShortText::new("0.1.0").unwrap(),
            engine_version: ShortText::new("2.54.0").unwrap(),
            gstreamer_version: None,
            platform: RendererPlatform::Headless,
        },
        features: FEATURES.iter().map(|f| ShortToken::new(*f).unwrap()).collect(),
        display: None,
        remote_web: None,
        support: Some(Box::new(edge_protocol::ipc::event::RuntimeSupport {
            presentation_schemas: vec![1, 2],
            declarative_capabilities: [("content.text", 1), ("web.remote", 1)]
                .into_iter()
                .map(|(name, version)| (ShortToken::new(name).unwrap(), version))
                .collect(),
            widget_components: [("widget.tilecast.clock", 2)]
                .into_iter()
                .map(|(name, version)| (ShortToken::new(name).unwrap(), version))
                .collect(),
        })),
        external_presentation: None,
    })
}

/// `renderer.ready` of a renderer that relays AirPlay streams.
fn airplay_ready() -> Event {
    let Event::RendererReady(mut ready) = ready() else { unreachable!() };
    ready.features.push(ShortToken::new(edge_protocol::ipc::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO).unwrap());
    ready.external_presentation = Some(edge_protocol::ipc::event::ExternalPresentationDecoder {
        decoder: ShortToken::new("avdec_h264").unwrap(),
        hardware_decode: false,
    });
    Event::RendererReady(ready)
}

fn first_item(activation: &PresentationActivate) -> Option<(String, edge_protocol::ipc::presentation::ItemKind)> {
    match &activation.presentation {
        PresentationDocument::Playing { items, .. } => {
            items.first().map(|item| (item.id.as_str().to_owned(), item.kind))
        }
        _ => None,
    }
}

async fn report_content(client: &IpcClient, activation: &PresentationActivate) {
    let Some((item, kind)) = first_item(activation) else { return };
    let reference = ActivationRef { activation_id: activation.activation_id, generation: activation.generation };
    let content = match kind {
        edge_protocol::ipc::presentation::ItemKind::Video => EvidenceKind::VideoProgress,
        edge_protocol::ipc::presentation::ItemKind::Widget => EvidenceKind::WidgetShown,
        edge_protocol::ipc::presentation::ItemKind::Layout => EvidenceKind::LayoutShown,
        _ => EvidenceKind::ImageShown,
    };
    for kind in [EvidenceKind::ItemStarted, content] {
        let _ = client
            .send_event(Event::RendererProgress(RendererProgress {
                activation: reference,
                item_id: Some(SafeText::new(item.clone()).unwrap()),
                kind,
                zone_id: None,
            }))
            .await;
    }
}

// ------------------------------------------------------------ harness

/// How many scenarios run at once. Each one is a whole daemon (its own
/// four-worker runtime and blocking pool), a fake server and a scripted
/// renderer, and many of them wait on 30 s deadlines. Run all 31 at once on
/// a 4-vCPU CI runner and CPU and fsync contention time out a different
/// handful on every run. One slot per available core keeps those deadlines
/// meaningful without serializing the suite.
fn scenario_slots() -> &'static Arc<tokio::sync::Semaphore> {
    static SLOTS: std::sync::OnceLock<Arc<tokio::sync::Semaphore>> = std::sync::OnceLock::new();
    SLOTS.get_or_init(|| {
        let cores = std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get);
        Arc::new(tokio::sync::Semaphore::new(cores.max(2)))
    })
}

/// Sends daemon logs to the test harness's captured output, so a failed
/// scenario shows what its daemon did. Runtime threads a test starts inherit
/// its capture.
fn capture_daemon_logs() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = tracing_subscriber::fmt()
            .with_test_writer()
            .with_env_filter(tracing_subscriber::EnvFilter::new("info"))
            .try_init();
    });
}

struct Harness {
    /// Held for the whole scenario (see [`scenario_slots`]).
    _slot: tokio::sync::OwnedSemaphorePermit,
    dir: tempfile::TempDir,
    fake: Arc<FakeServer>,
    url: String,
    screen: ScreenId,
    installation: InstallationId,
    /// The AirPlay qualification gate of the daemon under test (open by default,
    /// so the scenarios exercise AirPlay itself).
    airplay_qualified: bool,
}

struct Player {
    context: Arc<DaemonContext>,
    socket: PathBuf,
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
    /// A daemon on its own runtime can be killed: dropping the runtime stops
    /// every task where it stands, with no shutdown path.
    runtime: Option<tokio::runtime::Runtime>,
}

/// The real wall clock plus a step a test controls: an NTP correction or a
/// manual clock change, while monotonic time runs on.
#[derive(Debug, Default)]
struct SteppedClock(AtomicI64);

impl SteppedClock {
    fn step(&self, delta_ms: i64) {
        self.0.fetch_add(delta_ms, Ordering::SeqCst);
    }
}

impl edge_protocol::time::WallClock for SteppedClock {
    fn now(&self) -> Timestamp {
        Timestamp::from_unix_millis(now_ms() + self.0.load(Ordering::SeqCst)).unwrap()
    }
}

/// Free space a test controls.
#[derive(Debug)]
struct Space(AtomicU64);

impl edge_cas::space::SpaceProbe for Space {
    fn available_bytes(&self, _: &Path) -> std::io::Result<u64> {
        Ok(self.0.load(Ordering::SeqCst))
    }
}

impl Harness {
    async fn new() -> Self {
        capture_daemon_logs();
        let slot = Arc::clone(scenario_slots()).acquire_owned().await.unwrap();
        let installation = InstallationId::from_uuid(uuid::Uuid::new_v4());
        let fake = FakeServer::new(installation);
        let url = serve(Arc::clone(&fake)).await;
        let dir = tempfile::tempdir().unwrap();
        let screen = ScreenId::from_uuid(uuid::Uuid::new_v4());
        let state = dir.path().join("state");
        std::fs::create_dir_all(state.join("identity")).unwrap();
        let db = StateDb::open(state.join("state.db"), OpenOptions::default()).unwrap();
        let now = Timestamp::from_unix_millis(now_ms()).unwrap();
        let bound = ServerBinding {
            server_url: url.clone(),
            installation_id: installation,
            organization_name: Some("Playback Test".to_owned()),
            screen_id: Some(screen),
            screen_name: Some("Lobby".to_owned()),
            credential_state: CredentialState::Stored,
            identity_verified_at: None,
            bound_at: now,
        };
        db.run_blocking(move |c| binding::put(c, &bound, now)).unwrap();
        drop(db);
        FileCredentialStore::write_at(&DeviceCredential::parse(CREDENTIAL).unwrap(), &state.join("identity")).unwrap();
        Self { _slot: slot, dir, fake, url, screen, installation, airplay_qualified: true }
    }

    fn binding(&self) -> Binding {
        Binding { installation_id: self.installation, screen_id: self.screen, server_url: self.url.clone() }
    }

    fn config(&self) -> EdgeConfig {
        let dir = self.dir.path();
        let mut config = EdgeConfig::default();
        config.pairing.phone_setup = false;
        config.paths.state_dir = Some(dir.join("state"));
        config.paths.runtime_dir = Some(dir.join("run"));
        config.renderer.binary = dir.join("no-renderer");
        // Empty hardware roots: no test daemon may reach a real TV or monitor.
        config.dev.hardware_dev_dir = Some(dir.join("hardware/dev"));
        config.dev.hardware_sys_dir = Some(dir.join("hardware/sys"));
        config.dev.networkd_socket = Some(dir.join("hardware/networkd.sock"));
        config.dev.airplay_socket = Some(dir.join("airplay.sock"));
        config.dev.airplay_qualified = Some(self.airplay_qualified);
        config.dev.idle_inhibit = Some(false);
        config
    }

    async fn start(&self) -> Player {
        let daemon = Daemon::start(self.config(), Notifier::disabled()).await.unwrap();
        let socket = daemon.socket_path();
        let context = Arc::clone(daemon.context());
        let task = tokio::spawn(daemon.run());
        Player { context, socket, task, runtime: None }
    }

    /// A daemon on its own runtime, with this configuration and host, that
    /// the test can kill.
    async fn start_killable(&self, config: EdgeConfig, environment: Environment) -> Player {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let daemon = runtime
            .spawn(async move { Daemon::start_with(config, Notifier::disabled(), environment).await.unwrap() })
            .await
            .unwrap();
        let socket = daemon.socket_path();
        let context = Arc::clone(daemon.context());
        let task = runtime.spawn(daemon.run());
        Player { context, socket, task, runtime: Some(runtime) }
    }

    /// A playing presentation of `asset` committed as the active manifest.
    async fn committed(&self, asset: &Asset, version: i64) -> (Player, FakeRenderer) {
        self.fake.add_asset(asset, AssetMode::Serve);
        self.fake.set_manifest(manifest(self.screen, version, &[asset]));
        let player = self.start().await;
        let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
        wait_for("the committed presentation", || renderer.last().filter(|a| shows(a, asset))).await;
        let binding = self.binding();
        wait_until("promotion", || async {
            player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == version)
        })
        .await;
        (player, renderer)
    }
}

impl Player {
    async fn stop(self) {
        self.context.shutdown.cancel();
        self.task.await.unwrap().unwrap();
        if let Some(runtime) = self.runtime {
            runtime.shutdown_background();
        }
    }

    /// As SIGKILL or a power cut: no task runs another step and nothing is
    /// flushed or marked clean.
    fn kill(mut self) {
        self.runtime.take().expect("a killable player").shutdown_background();
    }

    /// Makes the server link reconcile now, as a WebSocket push would.
    fn push(&self) {
        self.context.server_wake.notify_one();
    }

    async fn stage(&self, binding: &Binding, stage: Stage) -> Option<manifests::StoredManifest> {
        let binding = binding.clone();
        self.context.db().unwrap().run(move |c| manifests::get_for(c, stage, &binding)).await.unwrap()
    }

    async fn target(&self, binding: &Binding) -> Option<manifests::Target> {
        let binding = binding.clone();
        self.context.db().unwrap().run(move |c| manifests::target(c, &binding)).await.unwrap()
    }

    /// Forgets the last preparation outcome so a test can wait for the next.
    fn preparation_reset(&self) {
        *self.context.preparation.lock().unwrap() = Default::default();
    }

    fn preparation(&self) -> (Option<Sha256Digest>, &'static str, Option<String>) {
        let status = self.context.preparation.lock().unwrap().clone();
        (status.target, status.state, status.reason)
    }

    /// Waits until preparation of the current target settles in `state`.
    async fn prepared_as(&self, binding: &Binding, state: &str) -> Option<String> {
        wait_until(state, || async {
            let target = self.target(binding).await.map(|t| t.digest);
            let (prepared, observed, _) = self.preparation();
            target.is_some() && prepared == target && observed == state
        })
        .await;
        self.preparation().2
    }
}

async fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    for _ in 0..300 {
        if let Some(value) = check() {
            return value;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

async fn wait_until<F: std::future::Future<Output = bool>>(what: &str, mut check: impl FnMut() -> F) {
    for _ in 0..300 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

/// A playing activation whose only granted media is `asset`, reached through
/// an opaque capability rather than a content address or path.
fn shows(activation: &PresentationActivate, asset: &Asset) -> bool {
    shows_sized(activation, asset, asset.bytes.len() as u64)
}

/// `shows`, but the grant carries a manifest-claimed size instead of the
/// origin's actual bytes: streamed assets are never fully present.
fn shows_sized(activation: &PresentationActivate, asset: &Asset, size_bytes: u64) -> bool {
    let PresentationDocument::Playing { items, .. } = &activation.presentation else { return false };
    items.first().is_some_and(|item| item.src.as_str().starts_with("tcmedia://cap/"))
        && activation.content.len() == 1
        && activation.content[0].size_bytes == size_bytes
        && activation.content[0].mime_type.as_str() == asset.mime
}

fn with(mut value: Value, mutate: impl FnOnce(&mut Value)) -> Value {
    mutate(&mut value);
    value
}

/// Reports an item boundary on what the renderer is showing.
async fn item_boundary(renderer: &FakeRenderer) {
    let current = renderer.last().unwrap();
    let (item, _) = first_item(&current).unwrap();
    renderer.evidence(&current, EvidenceKind::ItemTransition, Some(&item)).await;
}

/// The playback status fields the server validates before recording player
/// status (`playlists.Service.ReportStatus`); one unknown value discards the
/// whole status.
async fn heartbeat(context: &DaemonContext) -> Value {
    let heartbeat = tilecastd::server_link::build_heartbeat(context).await;
    if let Some(source) = heartbeat.get("selectionSource") {
        assert!(
            ["takeover", "quick_present", "schedule", "direct_fallback", "none"].contains(&source.as_str().unwrap()),
            "the server discards status with selectionSource {source}"
        );
    }
    if let Some(state) = heartbeat.get("takeoverState") {
        assert!(["pending", "preparing", "ready", "active", "failed", "expired"].contains(&state.as_str().unwrap()));
    }
    heartbeat
}

async fn settle() {
    tokio::time::sleep(Duration::from_millis(1500)).await;
}

// ------------------------------------------------------------ scenarios

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_only_revisions_preserve_playback_identity_and_grants() {
    plugin_revision_case(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_only_revisions_preserve_the_synchronized_video_timeline() {
    plugin_revision_case(true).await;
}

const PLUGIN_FRAME_PATH: &str = "/api/v1/player/packages/acme.surfaces/plugins/corner/frame";

fn plugin_frame(label: &str) -> Vec<u8> {
    format!("<!doctype html><title>{label}</title><p>{label}</p>").into_bytes()
}

/// The shared external Plugin manifest fixture, pointing at `frame`.
fn external_plugin_entry(frame: &[u8], state: Value) -> Value {
    let mut entry: Value =
        serde_json::from_str(include_str!("../../../../packages/manifest-schema/external-plugin-entry-fixture.json"))
            .unwrap();
    entry["package"]["frame"]["sha256"] = json!(Sha256Digest::of(frame).to_hex());
    entry["package"]["frame"]["fileSize"] = json!(frame.len());
    entry["package"]["frame"]["downloadPath"] = json!(PLUGIN_FRAME_PATH);
    entry["state"] = state;
    entry
}

fn plugin_frame_digests(renderer: &FakeRenderer) -> Vec<String> {
    let log = renderer.log.lock().unwrap();
    log.plugins
        .last()
        .map_or_else(Vec::new, |state| state.plugin_frames.iter().map(|frame| frame.frame_digest.to_hex()).collect())
}

/// A plugin-only change must leave presentation identity, the shared
/// timeline, the current item, evidence, and every media grant untouched.
async fn assert_presentation_untouched(
    player: &Player,
    renderer: &FakeRenderer,
    initial: &PresentationActivate,
    activations: usize,
    item: &Option<(String, Timestamp)>,
) {
    let engine = player.context.presentation.lock().await;
    assert_eq!(engine.current().unwrap().id, initial.activation_id);
    assert_eq!(engine.current().unwrap().generation, initial.generation);
    assert_eq!(&engine.current_item(), item, "the current video item is never restarted");
    assert!(engine.current_is_accepted() && engine.current_has_activation_evidence());
    drop(engine);
    assert_eq!(renderer.activation_count(), activations, "no presentation activation for a plugin change");
    let latest = renderer.last().unwrap();
    assert_eq!(latest.content, initial.content, "presentation media grants are never replaced");
    assert_eq!(latest.timing, initial.timing, "the synchronized timeline and anchor never move");
    assert!(latest.timing.is_some(), "the group anchor is present");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn external_plugin_surface_changes_leave_synchronized_video_playback_untouched() {
    let harness = Harness::new().await;
    let video = Asset::new("video", "video/mp4");
    harness.fake.add_asset(&video, AssetMode::Serve);
    let mut document = grouped(harness.screen, 3, &[&video], &[uuid::Uuid::new_v4()]);
    document["schemaVersion"] = json!(20);
    harness.fake.set_manifest(document.clone());
    let player = harness.start().await;
    let renderer = FakeRenderer::connect_with(
        &player.socket,
        Evidence::Auto,
        &[edge_protocol::ipc::RENDERER_FEATURE_PLUGIN_FRAMES],
    )
    .await;
    let binding = harness.binding();
    wait_until("initial synchronized video committed", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 3)
    })
    .await;
    let initial = renderer.last().unwrap();
    assert!(matches!(initial.presentation, PresentationDocument::Playing { synchronized: true, .. }));
    let activations = renderer.activation_count();
    let item = player.context.presentation.lock().await.current_item();
    assert!(plugin_frame_digests(&renderer).is_empty(), "no plugin surface before it is assigned");

    let revision = |version: i64, plugins: Value| {
        let mut next = document.clone();
        next["manifestVersion"] = json!(version);
        next["plugins"] = plugins;
        next
    };
    let promote = async |version: i64, plugins: Value| {
        harness.fake.set_manifest(revision(version, plugins));
        player.push();
        wait_until("plugin-only promotion", || async {
            player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == version)
        })
        .await;
        settle().await;
    };

    // Add: the surface arrives as an independent frame grant.
    let first = plugin_frame("first");
    harness.fake.add_frame(PLUGIN_FRAME_PATH, &first, AssetMode::Serve);
    promote(4, json!([external_plugin_entry(&first, json!({"label": "one"}))])).await;
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;
    let added = renderer.log.lock().unwrap().plugins.last().unwrap().clone();
    assert_eq!(added.plugin_frames.len(), 1);
    assert_eq!(added.plugin_frames[0].kind, edge_protocol::frames::FrameKind::ExternalPlugin);
    assert_eq!(added.plugin_frames[0].frame_digest, Sha256Digest::of(&first));
    assert!(
        added.content.iter().all(|media| media.uri != added.plugin_frames[0].uri),
        "a plugin frame grant is never a media grant"
    );
    assert!(
        initial.content.iter().all(|media| media.uri != added.plugin_frames[0].uri),
        "a plugin frame grant is never a presentation grant"
    );
    assert_eq!(added.plugins[0]["state"]["label"], "one");

    // Update: new state on the retained, already verified frame.
    promote(5, json!([external_plugin_entry(&first, json!({"label": "two"}))])).await;
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;
    let updated = renderer.log.lock().unwrap().plugins.last().unwrap().clone();
    assert_eq!(updated.plugins[0]["state"]["label"], "two");
    assert_eq!(plugin_frame_digests(&renderer), vec![Sha256Digest::of(&first).to_hex()]);

    // Replace: a different verified frame takes over.
    let second = plugin_frame("second");
    harness.fake.add_frame(PLUGIN_FRAME_PATH, &second, AssetMode::Serve);
    promote(6, json!([external_plugin_entry(&second, json!({"label": "three"}))])).await;
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;
    assert_eq!(plugin_frame_digests(&renderer), vec![Sha256Digest::of(&second).to_hex()]);
    let verified = renderer.log.lock().unwrap().plugins.len();

    // A replacement that fails verification never displaces the last
    // verified surface and never touches playback.
    let third = plugin_frame("third");
    harness.fake.add_frame(PLUGIN_FRAME_PATH, &third, AssetMode::Corrupt);
    harness.fake.set_manifest(revision(7, json!([external_plugin_entry(&third, json!({"label": "four"}))])));
    player.push();
    wait_until("the corrupt surface frame refused", || async {
        heartbeat(&player.context).await["lastSynchronizationError"] == "widget_frame_digest_invalid"
    })
    .await;
    settle().await;
    assert!(player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 6));
    assert_eq!(renderer.log.lock().unwrap().plugins.len(), verified, "nothing replaced the verified surface");
    assert_eq!(plugin_frame_digests(&renderer), vec![Sha256Digest::of(&second).to_hex()]);
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;

    // Restore the same server resource without publishing a new manifest.
    // Preparation must recover this exact target after its retry delay.
    harness.fake.add_frame(PLUGIN_FRAME_PATH, &third, AssetMode::Serve);
    wait_until("the same manifest recovers after its frame is restored", || async {
        player.push();
        player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 7)
    })
    .await;
    assert_eq!(plugin_frame_digests(&renderer), vec![Sha256Digest::of(&third).to_hex()]);
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;

    // Remove: only the plugin surface goes away.
    promote(8, json!([])).await;
    assert_presentation_untouched(&player, &renderer, &initial, activations, &item).await;
    let removed = renderer.log.lock().unwrap().plugins.last().unwrap().clone();
    assert!(removed.plugins.is_empty() && removed.plugin_frames.is_empty());
    renderer.stop();
    player.stop().await;
}

async fn plugin_revision_case(synchronized: bool) {
    let harness = Harness::new().await;
    let video = Asset::new("video", "video/mp4");
    harness.fake.add_asset(&video, AssetMode::Serve);
    let document = if synchronized {
        grouped(harness.screen, 3, &[&video], &[uuid::Uuid::new_v4()])
    } else {
        manifest(harness.screen, 3, &[&video])
    };
    harness.fake.set_manifest(document);
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let binding = harness.binding();
    wait_until("initial video committed", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 3)
    })
    .await;
    let initial = renderer.last().unwrap();
    let activations = renderer.activation_count();
    let current_item = player.context.presentation.lock().await.current_item();
    let mut document = player.stage(&binding, Stage::Active).await.unwrap().document;
    for version in 4..7 {
        document["manifestVersion"] = json!(version);
        document["plugins"] = json!([{"id":"badge", "type":"countdown_bar", "version":1,
            "config":{"label": format!("revision-{version}")}}]);
        harness.fake.set_manifest(document.clone());
        player.push();
        wait_until("plugin-only promotion", || async {
            player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == version)
        })
        .await;
        let engine = player.context.presentation.lock().await;
        assert_eq!(engine.current().unwrap().id, initial.activation_id);
        assert_eq!(engine.current().unwrap().generation, initial.generation);
        assert_eq!(engine.current_item(), current_item);
        assert!(engine.current_is_accepted() && engine.current_has_activation_evidence());
        drop(engine);
        settle().await;
        assert_eq!(renderer.activation_count(), activations, "no presentation activation for plugin state");
        let latest = renderer.log.lock().unwrap().plugins.last().unwrap().clone();
        assert_eq!(latest.plugins[0]["config"]["label"], format!("revision-{version}"));
        assert_eq!(renderer.last().unwrap().content, initial.content, "media capabilities remain unchanged");
        assert_eq!(renderer.last().unwrap().timing, initial.timing, "shared timeline remains unchanged");
    }
    document["manifestVersion"] = json!(7);
    document["plugins"] = json!([]);
    harness.fake.set_manifest(document.clone());
    player.push();
    wait_until("plugin removal promoted", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 7)
    })
    .await;
    assert!(renderer.log.lock().unwrap().plugins.last().unwrap().plugins.is_empty());
    assert_eq!(renderer.activation_count(), activations);
    document["manifestVersion"] = json!(8);
    document["playlist"]["items"][0]["durationMs"] = json!(20_000);
    harness.fake.set_manifest(document);
    player.push();
    wait_until("changed presentation prepared", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|pending| pending.version == 8)
    })
    .await;
    item_boundary(&renderer).await;
    wait_until("real timing change promoted", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|active| active.version == 8)
    })
    .await;
    assert!(renderer.activation_count() > activations);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn assignment_prepares_activates_and_promotes_only_after_evidence() {
    let harness = Harness::new().await;
    let image = Asset::new("image", "image/png");
    harness.fake.add_asset(&image, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&image]));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;

    let activation = wait_for("the assigned image activation", || renderer.last().filter(|a| shows(a, &image))).await;
    let binding = harness.binding();
    assert!(player.stage(&binding, Stage::Pending).await.is_some(), "prepared and waiting for evidence");
    assert!(player.stage(&binding, Stage::Active).await.is_none(), "acceptance alone never commits");
    let pending = heartbeat(&player.context).await;
    assert_eq!(pending["pendingManifestVersion"], 3);
    assert!(pending.get("activeManifestVersion").is_none());

    let (item, _) = first_item(&activation).unwrap();
    renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&item)).await;
    settle().await;
    assert!(player.stage(&binding, Stage::Active).await.is_none(), "item_started is not content evidence");
    renderer.evidence(&activation, EvidenceKind::ImageShown, Some(&item)).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some() }).await;
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    assert!(player.stage(&binding, Stage::Pending).await.is_none());

    // The ordinary heartbeat reports what is playing, with the reference
    // player's field meanings.
    assert!(!harness.fake.heartbeats.lock().unwrap().is_empty(), "the ordinary heartbeat was sent");
    let heartbeat = heartbeat(&player.context).await;
    assert_eq!(heartbeat["activeManifestVersion"], 3);
    assert!(heartbeat.get("pendingManifestVersion").is_none());
    assert_eq!(heartbeat["currentItemId"], item);
    // Not a heartbeat field: the server's strict HTTP decoding would refuse
    // the whole heartbeat. The start time travels in telemetry.
    assert!(heartbeat.get("currentItemStartedAt").is_none());
    assert_eq!(heartbeat["selectionSource"], "direct_fallback");
    assert_eq!(heartbeat["currentPlaylistId"], harness.fake.manifest.lock().unwrap()["playlist"]["id"]);
    assert!(heartbeat.get("lastMeaningfulProgressAt").is_none(), "a telemetry field, not a heartbeat one");
    assert!(heartbeat["lastHealthyPlaybackAt"].is_string());
    // Capabilities are what the ready Runtime proved, inside the installed
    // release: `web.remote` travels as `webRuntimeVersion` (zero here,
    // because the renderer reported no remote web helper), and the
    // release's other capabilities are not announced until a Runtime
    // proves them.
    assert_eq!(heartbeat["webRuntimeVersion"], 0);
    assert_eq!(heartbeat["presentationSchemaVersions"], json!([1, 2]));
    let native = heartbeat["nativePresentationCapabilities"].as_object().expect("capability table");
    assert_eq!(native["content.text"], 1);
    assert_eq!(native["widget.tilecast.clock"], 2);
    // Stream-backed video is the daemon's own facility.
    assert_eq!(native["media-streaming"], 1);
    for unproven in [
        "web.remote",
        "plugin.external-runtime",
        "plugin.host",
        "widget.external-runtime",
        "player.events",
        "interaction.session",
        "interaction.widget",
    ] {
        assert!(native.get(unproven).is_none(), "{unproven}");
    }
    // A renderer restart is routine recovery: the advertisement stays.
    renderer.stop();
    settle().await;
    let recovering = self::heartbeat(&player.context).await;
    assert_eq!(recovering["presentationSchemaVersions"], heartbeat["presentationSchemaVersions"]);
    assert_eq!(recovering["nativePresentationCapabilities"], heartbeat["nativePresentationCapabilities"]);
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replacement_waits_for_an_item_boundary_then_commits() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let second = Asset::new("second", "video/mp4");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&second]));
    player.push();
    wait_until("the replacement to be prepared", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    let shown = renderer.activation_count();
    settle().await;
    assert_eq!(renderer.activation_count(), shown, "a playing presentation is not interrupted mid-item");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);

    item_boundary(&renderer).await;
    wait_for("the replacement on screen", || renderer.last().filter(|a| shows(a, &second))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4) })
        .await;
    assert_eq!(player.stage(&binding, Stage::Previous).await.unwrap().version, 3);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_visitor_holds_a_replacement_past_the_item_boundary_until_the_session_ends() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let playing = renderer.last().unwrap();
    renderer.visitor(&playing, "visitor-1", true).await;
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&second]));
    player.push();
    wait_until("the replacement to be prepared", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    let shown = renderer.activation_count();
    item_boundary(&renderer).await;
    settle().await;
    assert_eq!(renderer.activation_count(), shown, "a visitor keeps what they are using");

    renderer.visitor(&playing, "visitor-1", false).await;
    wait_for("the replacement on screen", || renderer.last().filter(|a| shows(a, &second))).await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rejected_pending_trial_restores_active_and_holds_the_failed_version_back() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, initial_renderer) = harness.committed(&first, 3).await;
    initial_renderer.stop();
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    wait_for("the committed presentation after reconnect", || renderer.last().filter(|a| shows(a, &first))).await;

    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&second]));
    player.push();
    let binding = harness.binding();
    wait_until("the pending replacement", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    item_boundary(&renderer).await;
    let trial = wait_for("the replacement trial", || renderer.last().filter(|a| shows(a, &second))).await;
    renderer.reject(&trial).await;
    wait_for("the committed presentation restored", || renderer.last().filter(|a| shows(a, &first))).await;
    let count = renderer.activation_count();
    item_boundary(&renderer).await;
    settle().await;
    assert_eq!(renderer.activation_count(), count, "the failed version is held back, not retried at once");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    assert_eq!(player.stage(&binding, Stage::Pending).await.unwrap().version, 4);
    // The server sees the failure, not a manifest that is still preparing,
    // and the hold is durable: Core retries it on a bounded backoff.
    let heartbeat = heartbeat(&player.context).await;
    assert_eq!(heartbeat["activeManifestVersion"], 3);
    assert!(heartbeat.get("pendingManifestVersion").is_none(), "{heartbeat}");
    assert_eq!(heartbeat["lastSynchronizationError"], "activation_trial_failed:renderer_refused");
    let trial = player
        .context
        .db()
        .unwrap()
        .run(move |c| manifests::trial(c, &binding))
        .await
        .unwrap()
        .expect("a durable trial record");
    assert_eq!((trial.failures, trial.state), (1, manifests::TrialState::Failed));
    renderer.stop();
    player.stop().await;
}

/// The Runtime isolates a failed item and keeps rotating. That failure once
/// failed the whole trial, so a takeover whose first item could not load was
/// reverted to the superseded presentation until the daemon restarted.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_item_failure_during_a_takeover_trial_does_not_revert_the_takeover() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    renderer.stop();
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    wait_for("the committed presentation after reconnect", || renderer.last().filter(|a| shows(a, &first))).await;
    let binding = harness.binding();

    let broken = Asset::new("broken", "image/png");
    let urgent = Asset::new("urgent", "image/png");
    harness.fake.add_asset(&broken, AssetMode::Serve);
    harness.fake.add_asset(&urgent, AssetMode::Serve);
    let takeover_playlist = uuid::Uuid::new_v4().to_string();
    let (broken_item, urgent_item) = (uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
    harness.fake.set_manifest(with(manifest(harness.screen, 4, &[&first, &broken, &urgent]), |m| {
        m["playlist"]["items"] = json!([first.item(uuid::Uuid::new_v4())]);
        m["playlists"] = json!([{"id": takeover_playlist, "revision": 1, "name": "Alert",
            "items": [broken.item(broken_item), urgent.item(urgent_item)]}]);
        m["takeover"] = json!({"id": uuid::Uuid::new_v4().to_string(), "playlistId": takeover_playlist,
            "activatedAt": Timestamp::from_unix_millis(now_ms() - 60_000).unwrap().to_string(),
            "expiresAt": Timestamp::from_unix_millis(now_ms() + 3_600_000).unwrap().to_string()});
    }));
    player.push();
    let grants = |activation: &PresentationActivate, asset: &Asset| {
        activation.content.iter().any(|content| content.size_bytes == asset.bytes.len() as u64)
    };
    let trial = wait_for("the takeover trial", || {
        renderer.last().filter(|a| grants(a, &broken) && grants(a, &urgent) && !grants(a, &first))
    })
    .await;
    let count = renderer.activation_count();
    renderer.item_error(&trial, &broken_item.to_string()).await;
    settle().await;
    assert_eq!(renderer.activation_count(), count, "an isolated item failure does not revert the takeover");
    renderer.evidence(&trial, EvidenceKind::ItemStarted, Some(&urgent_item.to_string())).await;
    renderer.evidence(&trial, EvidenceKind::ImageShown, Some(&urgent_item.to_string())).await;
    wait_until("the takeover promotes", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4)
    })
    .await;
    assert_eq!(renderer.activation_count(), count);
    assert!(heartbeat(&player.context).await.get("lastSynchronizationError").is_none());
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn policy_gate_defers_a_pending_trial_until_playback_is_enabled() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, initial_renderer) = harness.committed(&first, 3).await;
    initial_renderer.stop();
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    wait_for("committed content", || renderer.last().filter(|a| shows(a, &first))).await;

    let disable = harness.fake.offer("disable_playback", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("disabled policy surface", || renderer.last().as_ref().and_then(disabled_title)).await;
    wait_for("disable result", || harness.fake.results_for(&disable).into_iter().next()).await;

    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&second]));
    player.push();
    let binding = harness.binding();
    wait_until("pending while gated", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    settle().await;
    assert!(!renderer.log.lock().unwrap().activations.iter().any(|a| shows(a, &second)));
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);

    let enable = harness.fake.offer("enable_playback", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("enable result", || harness.fake.results_for(&enable).into_iter().next()).await;
    let trial = wait_for("pending trial after gate lifts", || renderer.last().filter(|a| shows(a, &second))).await;
    renderer.reject(&trial).await;
    wait_for("committed content restored", || renderer.last().filter(|a| shows(a, &first))).await;
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replacement_activates_after_its_grace_period_or_at_once_for_a_takeover() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();

    let graced = Asset::new("graced", "image/png");
    harness.fake.add_asset(&graced, AssetMode::Serve);
    harness
        .fake
        .set_manifest(with(manifest(harness.screen, 4, &[&graced]), |m| m["activationGraceSeconds"] = json!(2)));
    player.push();
    wait_for("the grace-period activation", || renderer.last().filter(|a| shows(a, &graced))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4) })
        .await;

    let urgent = Asset::new("urgent", "image/png");
    harness.fake.add_asset(&urgent, AssetMode::Serve);
    let takeover_playlist = uuid::Uuid::new_v4().to_string();
    let takeover_id = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 5, &[&graced, &urgent]), |m| {
        m["playlist"]["items"] = json!([graced.item(uuid::Uuid::new_v4())]);
        m["playlists"] = json!([{"id": takeover_playlist, "revision": 1, "name": "Alert",
            "items": [urgent.item(uuid::Uuid::new_v4())]}]);
        m["takeover"] = json!({"id": takeover_id, "playlistId": takeover_playlist,
            "activatedAt": Timestamp::from_unix_millis(now_ms() - 60_000).unwrap().to_string(),
            "expiresAt": Timestamp::from_unix_millis(now_ms() + 3_600_000).unwrap().to_string()});
    }));
    player.push();
    wait_for("the takeover without waiting for a boundary", || renderer.last().filter(|a| shows(a, &urgent))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 5) })
        .await;
    let heartbeat = heartbeat(&player.context).await;
    assert_eq!(heartbeat["selectionSource"], "takeover");
    assert_eq!(heartbeat["activeTakeoverId"], takeover_id);
    assert_eq!(heartbeat["takeoverState"], "active");
    assert_eq!(heartbeat["currentPlaylistId"], takeover_playlist);
    assert!(heartbeat["nextTransitionAt"].is_string(), "the takeover's expiry is the next transition");
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_newer_manifest_supersedes_a_slow_preparation_and_a_stale_pending() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();

    // B is still downloading when C arrives: B is abandoned, C prepared.
    let slow = Asset::new("slow", "image/png");
    harness.fake.add_asset(&slow, AssetMode::Held);
    let b = manifest(harness.screen, 4, &[&slow]);
    harness.fake.set_manifest(b);
    player.push();
    wait_until("B to be preparing", || async { player.preparation().1 == "preparing" }).await;
    let b_digest = player.target(&binding).await.unwrap().digest;
    let quick = Asset::new("quick", "image/png");
    harness.fake.add_asset(&quick, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 5, &[&quick]));
    player.push();
    wait_until("C to be pending", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 5)
    })
    .await;
    harness.fake.set_mode(&slow, AssetMode::Serve);
    harness.fake.release.notify_waiters();
    settle().await;
    assert_eq!(player.stage(&binding, Stage::Pending).await.unwrap().version, 5, "abandoned B never becomes pending");
    assert_ne!(player.target(&binding).await.unwrap().digest, b_digest);

    // C is prepared but not yet shown when D arrives: C is discarded, the
    // committed presentation stays until D is ready.
    let later = Asset::new("later", "image/png");
    harness.fake.add_asset(&later, AssetMode::Held);
    harness.fake.set_manifest(manifest(harness.screen, 6, &[&later]));
    player.push();
    wait_until("the stale pending to be discarded", || async {
        player.target(&binding).await.is_some_and(|t| t.version == 6)
            && player.stage(&binding, Stage::Pending).await.is_none()
    })
    .await;
    item_boundary(&renderer).await;
    settle().await;
    assert!(shows(&renderer.last().unwrap(), &first), "a discarded preparation is never shown");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);

    harness.fake.set_mode(&later, AssetMode::Serve);
    harness.fake.release.notify_waiters();
    player.push();
    wait_until("D to be pending", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 6)
    })
    .await;
    item_boundary(&renderer).await;
    wait_for("D on screen", || renderer.last().filter(|a| shows(a, &later))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 6) })
        .await;
    for activation in renderer.log.lock().unwrap().activations.iter() {
        assert!(!shows(activation, &slow) && !shows(activation, &quick), "superseded content never reached the screen");
    }
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn invalid_manifests_never_replace_the_committed_presentation() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let committed_target = player.target(&binding).await.unwrap().digest;
    let other = Asset::new("other", "image/png");
    harness.fake.add_asset(&other, AssetMode::Serve);

    // Versions are labels; a restored server can validly report a lower one.
    let cases: Vec<(&str, Value)> = vec![
        ("another screen", manifest(ScreenId::from_uuid(uuid::Uuid::new_v4()), 4, &[&other])),
        ("an unknown schema", with(manifest(harness.screen, 4, &[&other]), |m| m["schemaVersion"] = json!(99))),
        (
            "a hash claim that is not SHA-256",
            with(manifest(harness.screen, 4, &[&other]), |m| m["assets"][0]["sha256"] = json!("abc")),
        ),
        (
            "a download path off the player API",
            with(manifest(harness.screen, 4, &[&other]), |m| {
                m["assets"][0]["downloadPath"] = json!("https://elsewhere.example/a.png");
            }),
        ),
    ];
    for (label, document) in cases {
        let requests = harness.fake.manifest_requests.load(Ordering::SeqCst);
        harness.fake.set_manifest(document);
        player.push();
        wait_until(label, || async { harness.fake.manifest_requests.load(Ordering::SeqCst) > requests }).await;
        settle().await;
        assert_eq!(player.target(&binding).await.unwrap().digest, committed_target, "{label} never becomes the target");
        assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3, "{label}");
        assert!(player.stage(&binding, Stage::Pending).await.is_none(), "{label}");
        assert!(shows(&renderer.last().unwrap(), &first), "{label}");
    }
    harness.fake.set_raw_manifest("{\"schemaVersion\": 11, \"assets\": \"not a list\"}");
    player.push();
    settle().await;
    assert_eq!(player.target(&binding).await.unwrap().digest, committed_target, "malformed JSON");
    assert_eq!(player.preparation().1, "invalid");
    assert!(shows(&renderer.last().unwrap(), &first));
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn failed_downloads_keep_the_committed_presentation_and_recover() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Missing);
    harness
        .fake
        .set_manifest(with(manifest(harness.screen, 4, &[&second]), |m| m["activationGraceSeconds"] = json!(1)));

    for mode in [AssetMode::Missing, AssetMode::Corrupt, AssetMode::Unavailable] {
        harness.fake.set_mode(&second, mode);
        player.preparation_reset();
        player.push();
        let reason = player.prepared_as(&binding, "failed").await;
        assert!(reason.is_some_and(|r| !r.is_empty()), "{mode:?} has a typed reason");
        assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3, "{mode:?}");
        assert!(player.stage(&binding, Stage::Pending).await.is_none(), "{mode:?}");
        assert!(shows(&renderer.last().unwrap(), &first), "{mode:?}");
        let heartbeat = heartbeat(&player.context).await;
        assert!(heartbeat["lastSynchronizationError"].is_string(), "{mode:?} is reported");
    }

    // Origin 503 for everything, then recovery: playback never waits.
    harness.fake.offline.store(true, Ordering::SeqCst);
    player.push();
    settle().await;
    assert!(shows(&renderer.last().unwrap(), &first));
    harness.fake.offline.store(false, Ordering::SeqCst);
    harness.fake.set_mode(&second, AssetMode::Serve);
    player.push();
    wait_for("the recovered replacement", || renderer.last().filter(|a| shows(a, &second))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4) })
        .await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn remote_web_without_a_helper_keeps_the_committed_presentation() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let website = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 4, &[&first]), |m| {
        m["websites"] = json!([{"assetId": website, "name": "Menu", "url": "https://menu.example/"}]);
    }));
    player.push();
    wait_until("the Website manifest to be prepared", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    let requests = harness.fake.manifest_requests.load(Ordering::SeqCst);
    player.push();
    wait_until("the next reconciliation", || async {
        harness.fake.manifest_requests.load(Ordering::SeqCst) > requests
    })
    .await;
    settle().await;
    assert_eq!(player.preparation().1, "pending", "the Website remains ready for a capable renderer");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    assert!(player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4));
    assert!(shows(&renderer.last().unwrap(), &first));
    let heartbeat = heartbeat(&player.context).await;
    assert_eq!(heartbeat["webRuntimeVersion"], 0);
    assert_eq!(heartbeat["pendingManifestVersion"], 4);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cached_presentation_plays_after_restart_without_the_server() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "video/mp4");
    let (player, renderer) = harness.committed(&first, 3).await;
    renderer.stop();
    player.stop().await;

    harness.fake.offline.store(true, Ordering::SeqCst);
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let shown = wait_for("the cached presentation", || renderer.last().filter(|a| shows(a, &first))).await;
    assert!(matches!(first_item(&shown), Some((_, edge_protocol::ipc::presentation::ItemKind::Video))));
    assert_eq!(player.stage(&harness.binding(), Stage::Active).await.unwrap().version, 3);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restart_during_a_trial_keeps_the_committed_manifest_until_evidence() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&second]));
    player.push();
    wait_until("the replacement to be pending", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 4)
    })
    .await;
    // Restart while pending: nothing was accepted yet.
    renderer.stop();
    player.stop().await;

    harness.fake.offline.store(true, Ordering::SeqCst);
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    // Nothing is playing after a restart, so the prepared target is tried.
    wait_for("the prepared replacement", || renderer.last().filter(|a| shows(a, &second))).await;
    settle().await;
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3, "accepted is not committed");
    // Restart after acceptance, before evidence.
    renderer.stop();
    player.stop().await;

    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the replacement again", || renderer.last().filter(|a| shows(a, &second))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4) })
        .await;
    assert_eq!(player.stage(&binding, Stage::Previous).await.unwrap().version, 3);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn evidence_counts_only_for_the_current_activation_of_the_current_renderer() {
    let harness = Harness::new().await;
    let image = Asset::new("image", "image/png");
    harness.fake.add_asset(&image, AssetMode::Held);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&image]));
    let player = harness.start().await;
    let binding = harness.binding();
    let first = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    // The waiting surface is shown while the content downloads.
    let surface = wait_for("the waiting surface", || first.last()).await;
    assert!(!matches!(surface.presentation, PresentationDocument::Playing { .. }));
    harness.fake.set_mode(&image, AssetMode::Serve);
    harness.fake.release.notify_waiters();
    player.push();
    let trial = wait_for("the trial", || first.last().filter(|a| shows(a, &image))).await;
    assert!(surface.generation < trial.generation);
    first.stop();

    // A reconnecting renderer starts from nothing: the old session's
    // acceptance does not carry over.
    let second = FakeRenderer::connect(&player.socket, Evidence::Silent).await;
    let current = wait_for("the trial again", || second.last().filter(|a| shows(a, &image))).await;
    assert_eq!(current.activation_id, trial.activation_id);
    assert_ne!(current.content[0].uri, trial.content[0].uri, "grants never outlive a renderer session");
    let (item, _) = first_item(&current).unwrap();

    // Evidence for an older activation (the waiting surface) never counts.
    second.evidence(&surface, EvidenceKind::ImageShown, Some(&item)).await;
    second.accept(&current).await;
    settle().await;
    assert!(player.stage(&binding, Stage::Active).await.is_none(), "stale evidence never commits");
    second.stop();

    // Nor does the new session's evidence without its own acceptance.
    let third = FakeRenderer::connect(&player.socket, Evidence::Silent).await;
    let current = wait_for("the trial once more", || third.last().filter(|a| shows(a, &image))).await;
    third.evidence(&current, EvidenceKind::ImageShown, Some(&item)).await;
    settle().await;
    assert!(player.stage(&binding, Stage::Active).await.is_none(), "evidence without this session's acceptance");
    third.accept(&current).await;
    third.evidence(&current, EvidenceKind::ImageShown, Some(&item)).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some() }).await;
    third.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn layouts_widgets_and_plugins_reach_the_renderer_as_projection_inputs() {
    let harness = Harness::new().await;
    let background = Asset::new("background", "image/png");
    let logo = Asset::new("logo", "image/png");
    harness.fake.add_asset(&background, AssetMode::Serve);
    harness.fake.add_asset(&logo, AssetMode::Serve);
    let layout = uuid::Uuid::new_v4().to_string();
    let widget = uuid::Uuid::new_v4().to_string();
    let item = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 3, &[&background, &logo]), |m| {
        m["schemaVersion"] = json!(21);
        m["layouts"] = json!([{"id": layout, "document": {"schemaVersion": 2,
            "canvas": {"width": 1920, "height": 1080, "backgroundAssetId": background.asset_id.to_string(),
                "backgroundVariantId": background.variant_id.to_string()},
            "placements": [{"id": "zone", "type": "widget", "widgetId": widget}]}}]);
        m["widgets"] = json!([{"assetId": widget, "name": "Clock", "provider": "clock",
            "presentation": {"schemaVersion": 1, "kind": "native", "requiredCapabilities": {"content.text": 1},
                "native": {"root": {"type": "text"}}}}]);
        m["playlist"]["items"] = json!([{"id": item, "assetId": layout, "layoutId": layout, "assetType": "layout",
            "deliveryPolicy": "stream", "durationMs": 5000, "fitMode": "contain", "transition": "none",
            "audioEnabled": false, "volume": 0}]);
        let mut state: Value =
            serde_json::from_str(include_str!("../../../../packages/manifest-schema/plugin-state-entry-fixture.json"))
                .unwrap();
        state["media"] = json!([{"assetId": logo.asset_id, "variantId": logo.variant_id}]);
        m["plugins"] = json!([{"type": "brand_bug", "version": 1, "config": {}}, state]);
    }));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let activation = wait_for("the layout activation", || {
        renderer.last().filter(|a| matches!(&a.presentation, PresentationDocument::Playing { .. }))
    })
    .await;
    let PresentationDocument::Playing { items, .. } = &activation.presentation else { unreachable!() };
    assert_eq!(items[0].kind, edge_protocol::ipc::presentation::ItemKind::Layout);
    assert_eq!(items[0].layout.as_ref().unwrap()["layoutId"], layout);
    let projection = activation.projection.as_ref().expect("projection inputs");
    assert!(projection.manifest["layouts"].is_array() && projection.manifest["widgets"].is_array());
    let alias = projection.media.iter().find(|m| m.asset_id == background.asset_id).expect("background alias");
    assert_eq!(alias.variant_id, background.variant_id);
    for alias in &projection.media {
        assert!(alias.uri.as_str().starts_with("tcmedia://cap/"), "aliases resolve to capabilities");
        assert!(activation.content.iter().any(|c| c.uri == alias.uri), "every alias is granted");
    }

    let plugins = wait_for("the plugin state", || {
        renderer.log.lock().unwrap().plugins.iter().rev().find(|p| !p.plugins.is_empty()).cloned()
    })
    .await;
    assert_eq!(plugins.plugins.len(), 1);
    assert_eq!(plugins.plugins[0]["type"], "plugin_state");
    assert_eq!(plugins.aliases.len(), 1);
    assert_eq!(plugins.aliases[0].asset_id, logo.asset_id);
    assert!(plugins.content.iter().any(|c| c.uri.as_str() == plugins.aliases[0].uri.as_str()));
    let binding = harness.binding();
    wait_until("promotion on layout evidence", || async { player.stage(&binding, Stage::Active).await.is_some() })
        .await;
    let heartbeat = heartbeat(&player.context).await;
    assert_eq!(heartbeat["currentItemId"], item);
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ M4: configuration and commands

fn branded_config(revision: i64) -> Value {
    json!({"schemaVersion": 1, "configRevision": revision,
        "branding": {"disabledTitle": "Closed today", "disabledMessage": "See the front desk.",
            "backgroundColor": "#112233", "textColor": "#FFEECC", "footerText": "Greenwood Library",
            "noContentTitle": "Nothing scheduled"},
        "playback": {"defaultImageDurationSeconds": 12, "identifyShowsLocation": true, "screenLocation": "Main · Lobby",
            "regionalFormat": {"locale": "es-US", "timezone": "America/Chicago", "dateFormat": "locale",
                "timeFormat": "12-hour", "firstDayOfWeek": "sunday"}},
        "sync": {"statusReportSeconds": 60, "manifestReconciliationSeconds": 300}})
}

async fn accepted_revision(player: &Player, binding: &Binding) -> Option<i64> {
    let binding = binding.clone();
    player
        .context
        .db()
        .unwrap()
        .run(move |c| edge_state::repo::config::get_for(c, edge_state::repo::config::ConfigStage::Current, &binding))
        .await
        .unwrap()
        .map(|stored| stored.revision)
}

fn disabled_title(activation: &PresentationActivate) -> Option<(String, Option<String>, Option<String>)> {
    match &activation.presentation {
        PresentationDocument::Disabled(surface) => Some((
            surface.title.as_str().to_owned(),
            surface.background_color.as_ref().map(|c| c.as_str().to_owned()),
            surface.footer_text.as_ref().map(|c| c.as_str().to_owned()),
        )),
        _ => None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn configuration_and_disable_playback_change_the_screen_live_and_after_an_offline_restart() {
    let harness = Harness::new().await;
    harness.fake.set_config(branded_config(5));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    let binding = harness.binding();
    wait_until("the configuration", || async { accepted_revision(&player, &binding).await == Some(5) }).await;
    // Playback defaults reach the items: the fixture authors 10 s, but a
    // delegating item takes the configured 12 s.
    let heartbeat_now = heartbeat(&player.context).await;
    assert_eq!(heartbeat_now["activeConfigRevision"], 5);
    assert!(heartbeat_now.get("configurationError").is_none());

    let key = uuid::Uuid::new_v4();
    let delivery = harness.fake.offer("disable_playback", key, json!({}));
    player.context.command_wake.notify_one();
    let surface = wait_for("the branded disabled surface", || renderer.last().as_ref().and_then(disabled_title)).await;
    assert_eq!(surface, ("Closed today".to_owned(), Some("#112233".to_owned()), Some("Greenwood Library".to_owned())));
    wait_for("the result", || harness.fake.results_for(&delivery).into_iter().next()).await;
    let result = harness.fake.results_for(&delivery).remove(0);
    assert_eq!((result["success"].clone(), result["code"].clone()), (json!(true), json!("playback_disabled")));
    let heartbeat_now = heartbeat(&player.context).await;
    assert_eq!(heartbeat_now["playbackDisabled"], true);
    assert_eq!(heartbeat_now["playbackState"], "disabled");
    renderer.stop();
    player.stop().await;

    // No server: the cached configuration and the persisted flag apply
    // before any network access.
    harness.fake.offline.store(true, Ordering::SeqCst);
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let surface = wait_for("the disabled surface offline", || renderer.last().as_ref().and_then(disabled_title)).await;
    assert_eq!(surface.0, "Closed today");
    assert_eq!(player.context.player_config.read().unwrap().as_ref().map(|c| c.native.revision), Some(5));

    harness.fake.offline.store(false, Ordering::SeqCst);
    let delivery = harness.fake.offer("enable_playback", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("content again", || renderer.last().filter(|a| shows(a, &asset))).await;
    wait_for("the result", || harness.fake.results_for(&delivery).into_iter().next()).await;
    assert_eq!(harness.fake.results_for(&delivery)[0]["code"], "playback_enabled");
    let PresentationDocument::Playing { items, .. } = &renderer.last().unwrap().presentation else { unreachable!() };
    assert_eq!(items[0].duration_ms, Some(10_000), "an authored duration stays authoritative");
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_invalid_or_unsupported_configuration_never_replaces_the_accepted_one() {
    let harness = Harness::new().await;
    harness.fake.set_config(branded_config(5));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    let binding = harness.binding();
    wait_until("revision 5", || async { accepted_revision(&player, &binding).await == Some(5) }).await;

    for (document, reason) in [
        (with(branded_config(6), |c| c["schemaVersion"] = json!(9)), "config_schema_unsupported"),
        (with(branded_config(7), |c| c["power"] = json!("always")), "config_section_invalid"),
    ] {
        harness.fake.set_config(document);
        let before = harness.fake.config_requests.load(Ordering::SeqCst);
        player.push();
        wait_until("a configuration fetch", || async { harness.fake.config_requests.load(Ordering::SeqCst) > before })
            .await;
        wait_until(reason, || async {
            heartbeat(&player.context).await.get("configurationError").and_then(Value::as_str) == Some(reason)
        })
        .await;
        assert_eq!(accepted_revision(&player, &binding).await, Some(5), "{reason}");
        assert_eq!(heartbeat(&player.context).await["activeConfigRevision"], 5);
    }

    // A Server restored from a backup answers with a lower revision.
    harness.fake.set_config(branded_config(4));
    player.push();
    wait_until("revision 4", || async { accepted_revision(&player, &binding).await == Some(4) }).await;
    wait_until("the error to clear", || async { heartbeat(&player.context).await.get("configurationError").is_none() })
        .await;
    assert_eq!(heartbeat(&player.context).await["activeConfigRevision"], 4);

    harness.fake.set_config(branded_config(8));
    player.push();
    wait_until("revision 8", || async { accepted_revision(&player, &binding).await == Some(8) }).await;
    let binding_previous = binding.clone();
    let previous = player
        .context
        .db()
        .unwrap()
        .run(move |c| {
            edge_state::repo::config::get_for(c, edge_state::repo::config::ConfigStage::Previous, &binding_previous)
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(previous.revision, 4, "the replaced document is kept for recovery");
    renderer.stop();
    player.stop().await;
}

/// `HH:MM` in UTC, `hours` from now.
fn utc_clock(hours: i64) -> String {
    let minutes = (now_ms() / 60_000 + hours * 60).rem_euclid(24 * 60);
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn outside_active_hours_the_screen_rests_until_a_takeover_outranks_it() {
    let harness = Harness::new().await;
    harness.fake.set_config(json!({"schemaVersion": 1, "configRevision": 3,
        "branding": {"textColor": "#AABBCC"},
        "power": {"activeHoursEnabled": true, "activeHoursTimezone": "UTC", "activeHoursDays": [1, 2, 3, 4, 5, 6, 7],
            "activeHoursStart": utc_clock(2), "activeHoursEnd": utc_clock(3),
            "outsideActiveHoursDisplay": "custom_text", "outsideActiveHoursText": "Closed for the night"}}));
    let asset = Asset::new("daytime", "image/png");
    harness.fake.add_asset(&asset, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&asset]));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let sleeping = wait_for("the rest surface", || {
        renderer.last().filter(|a| matches!(a.presentation, PresentationDocument::Sleep { .. }))
    })
    .await;
    let PresentationDocument::Sleep { display, text, text_color, wake_animation } = &sleeping.presentation else {
        unreachable!()
    };
    assert_eq!(display.as_ref().map(|d| d.as_str()), Some("custom_text"));
    assert_eq!(text.as_ref().map(|t| t.as_str()), Some("Closed for the night"));
    assert_eq!(text_color.as_ref().map(|t| t.as_str()), Some("#AABBCC"));
    assert_eq!(*wake_animation, Some(true), "the wake animation is on unless the policy turns it off");
    assert_eq!(heartbeat(&player.context).await["playbackState"], "sleep");
    // Content never reached the screen, so nothing was promoted on evidence.
    let binding = harness.binding();
    assert!(player.stage(&binding, Stage::Active).await.is_none());
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!renderer.log.lock().unwrap().activations.iter().any(|a| shows(a, &asset)));

    // Off-hours is an intentional policy surface, not stalled playback. Drive
    // synthetic supervision well past the complete recovery window and prove
    // it neither executes a recovery rung nor latches safe mode.
    {
        let mut engine = player.context.presentation.lock().await;
        let restart_count = engine.restart_count();
        let mut at = now_ms() + 10 * 60_000;
        for _ in 0..40 {
            assert_eq!(engine.tick(at), player_core::HealAction::None);
            at += 100_000;
        }
        assert!(!engine.is_safe_mode());
        assert_eq!(engine.restart_count(), restart_count);
        let snapshot = engine.recovery_report().snapshot;
        assert_eq!((snapshot.escalation_step, snapshot.ladder_runs, snapshot.last_action_at_ms), (0, 0, None));
    }
    assert_eq!(heartbeat(&player.context).await["safeMode"], false);
    assert!(matches!(renderer.last().unwrap().presentation, PresentationDocument::Sleep { .. }));

    let urgent = Asset::new("urgent", "image/png");
    harness.fake.add_asset(&urgent, AssetMode::Serve);
    let takeover_playlist = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 4, &[&asset, &urgent]), |m| {
        m["playlist"]["items"] = json!([asset.item(uuid::Uuid::new_v4())]);
        m["playlists"] = json!([{"id": takeover_playlist, "revision": 1, "name": "Alert",
            "items": [urgent.item(uuid::Uuid::new_v4())]}]);
        m["takeover"] = json!({"id": uuid::Uuid::new_v4().to_string(), "playlistId": takeover_playlist,
            "activatedAt": Timestamp::from_unix_millis(now_ms() - 60_000).unwrap().to_string(),
            "expiresAt": Timestamp::from_unix_millis(now_ms() + 3_600_000).unwrap().to_string()});
    }));
    player.push();
    wait_for("the takeover over the rest surface", || renderer.last().filter(|a| shows(a, &urgent))).await;
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 4) })
        .await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn commands_run_at_most_once_across_redelivery_and_restart() {
    let harness = Harness::new().await;
    harness.fake.set_config(branded_config(2));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    // Every result report is "lost": the server keeps offering the command.
    harness.fake.lose_results.store(true, Ordering::SeqCst);
    let key = uuid::Uuid::new_v4();
    let delivery = harness.fake.offer("identify_screen", key, json!({"durationSeconds": 30}));
    player.context.command_wake.notify_one();
    wait_for("identification", || renderer.log.lock().unwrap().identify.first().cloned()).await;
    for _ in 0..3 {
        player.context.command_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    assert!(harness.fake.results_for(&delivery).len() >= 2, "the stored result is resent to each redelivery");
    assert_eq!(renderer.log.lock().unwrap().identify.len(), 1, "never shown twice");
    assert_eq!(renderer.log.lock().unwrap().identify[0], ("Lobby · Main · Lobby".to_owned(), 30));
    renderer.stop();
    player.stop().await;

    // After a restart the same delivery, and a new delivery of the same key,
    // are answered from the stored result.
    let redelivered = harness.fake.offer("identify_screen", key, json!({"durationSeconds": 30}));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the stored result for the new delivery", || harness.fake.results_for(&redelivered).into_iter().next())
        .await;
    for id in [&delivery, &redelivered] {
        let results = harness.fake.results_for(id);
        assert!(results.iter().all(|r| r["code"] == "identified" && r["success"] == true), "{results:?}");
    }
    assert!(renderer.log.lock().unwrap().identify.is_empty(), "not shown again after the restart");

    // Ordinary commands keep working: reload issues a new generation and a
    // skip reaches the renderer.
    harness.fake.lose_results.store(false, Ordering::SeqCst);
    let generation = wait_for("content", || renderer.last().filter(|a| shows(a, &asset))).await.generation;
    let reload = harness.fake.offer("reload_playback", uuid::Uuid::new_v4(), json!({}));
    let skip = harness.fake.offer("skip_current_item", uuid::Uuid::new_v4(), json!({}));
    let unsupported = harness.fake.offer("power_assist_sleep", uuid::Uuid::new_v4(), json!({}));
    let display = harness.fake.offer("display_power_off", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("reload", || renderer.last().filter(|a| a.generation > generation && shows(a, &asset))).await;
    wait_for("all results", || {
        (harness.fake.results_for(&unsupported).len() == 1 && harness.fake.results_for(&display).len() == 1)
            .then_some(())
    })
    .await;
    assert_eq!(harness.fake.results_for(&reload)[0]["code"], "playback_reloaded");
    assert_eq!(harness.fake.results_for(&skip)[0]["code"], "skipped");
    assert_eq!(renderer.log.lock().unwrap().commands, vec![edge_protocol::ipc::event::RendererCommandKind::SkipItem]);
    let refused = &harness.fake.results_for(&unsupported)[0];
    assert_eq!((refused["success"].clone(), refused["code"].clone()), (json!(false), json!("unsupported_command")));
    // Display Control exists on Edge; without an adapter the refusal names why.
    let display = &harness.fake.results_for(&display)[0];
    assert_eq!((display["success"].clone(), display["code"].clone()), (json!(false), json!("display_unsupported")));
    assert!(display["message"].as_str().unwrap().contains("cec_adapter_absent"), "{display}");
    renderer.stop();
    player.stop().await;
}

async fn stored_safe_mode(player: &Player) -> bool {
    player.context.db().unwrap().run(|c| edge_state::repo::renderer::get(c)).await.unwrap().safe_mode
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn safe_mode_holds_its_surface_until_exit_safe_mode_and_sync_now_reconciles() {
    let harness = Harness::new().await;
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    // Drive the recovery ladder with synthetic time: no evidence is newer
    // than the real clock, so every rung is due.
    let mut at = now_ms() + 10 * 60_000;
    for _ in 0..40 {
        let mut engine = player.context.presentation.lock().await;
        engine.tick(at);
        if engine.is_safe_mode() {
            break;
        }
        drop(engine);
        at += 100_000;
    }
    assert!(player.context.presentation.lock().await.is_safe_mode());
    wait_for("the safe-mode surface", || {
        renderer.last().filter(|a| matches!(a.presentation, PresentationDocument::SafeMode { .. }))
    })
    .await;
    // Activation runs again and must not put content back over safe mode.
    for _ in 0..5 {
        player.context.manifest_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(matches!(renderer.last().unwrap().presentation, PresentationDocument::SafeMode { .. }));
    assert_eq!(heartbeat(&player.context).await["safeMode"], true);
    // Several overlapping persists, as the supervisor loop and commands issue,
    // all store the engine's state at their own turn.
    futures_util::future::join_all((0..8).map(|_| tilecastd::presentation::persist_supervision(&player.context))).await;
    assert!(stored_safe_mode(&player).await, "safe mode is durable once entered");

    let exit = harness.fake.offer("exit_safe_mode", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("content after safe mode", || renderer.last().filter(|a| shows(a, &asset))).await;
    wait_for("the result", || harness.fake.results_for(&exit).into_iter().next()).await;
    assert_eq!(harness.fake.results_for(&exit)[0]["code"], "safe_mode_cleared");
    assert!(!stored_safe_mode(&player).await, "exiting safe mode is durable, so a restart stays out of it");

    let before = harness.fake.manifest_requests.load(Ordering::SeqCst);
    let sync = harness.fake.offer("sync_now", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("the sync result", || harness.fake.results_for(&sync).into_iter().next()).await;
    assert_eq!(harness.fake.results_for(&sync)[0]["code"], "synchronized");
    assert!(harness.fake.manifest_requests.load(Ordering::SeqCst) > before, "sync_now reconciled the manifest");
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ playback health

/// A layout item with two zones, assigned and committed. The renderer accepts
/// but reports nothing until the test does, as a Runtime would.
async fn layout_player(harness: &Harness) -> (Player, FakeRenderer, PresentationActivate, String) {
    let background = Asset::new("background", "image/png");
    harness.fake.add_asset(&background, AssetMode::Serve);
    let layout = uuid::Uuid::new_v4().to_string();
    let item = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 3, &[&background]), |m| {
        m["schemaVersion"] = json!(13);
        m["layouts"] = json!([{"id": layout, "document": {"schemaVersion": 2,
            "canvas": {"width": 1920, "height": 1080, "backgroundAssetId": background.asset_id.to_string(),
                "backgroundVariantId": background.variant_id.to_string()},
            "placements": []}}]);
        m["playlist"]["items"] = json!([{"id": item, "assetId": layout, "layoutId": layout, "assetType": "layout",
            "deliveryPolicy": "stream", "durationMs": 5000, "fitMode": "contain", "transition": "none",
            "audioEnabled": false, "volume": 0}]);
    }));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    let activation = wait_for("the layout activation", || {
        renderer.last().filter(|a| matches!(&a.presentation, PresentationDocument::Playing { .. }))
    })
    .await;
    let (item_id, _) = first_item(&activation).unwrap();
    (player, renderer, activation, item_id)
}

/// What the Runtime reports as a layout starts: the item, the zones it
/// mounted, the layout and the zones that have rendered.
async fn start_layout(renderer: &FakeRenderer, activation: &PresentationActivate, item: &str, rendered: &[&str]) {
    renderer.evidence(activation, EvidenceKind::ItemStarted, Some(item)).await;
    for zone in ["clock", "banner"] {
        renderer.zone_evidence(activation, EvidenceKind::LayoutZoneDeclared, item, zone).await;
    }
    renderer.evidence(activation, EvidenceKind::LayoutShown, Some(item)).await;
    for zone in rendered {
        renderer.zone_evidence(activation, EvidenceKind::LayoutZoneRendered, item, zone).await;
    }
}

fn progress_report(
    engine: &tilecastd::presentation::PresentationEngine,
    kind: EvidenceKind,
    item: &str,
    zone: Option<&str>,
) -> RendererProgress {
    let current = engine.current().expect("an activation");
    RendererProgress {
        activation: ActivationRef { activation_id: current.id, generation: current.generation },
        item_id: Some(SafeText::new(item.to_owned()).unwrap()),
        kind,
        zone_id: zone.map(|zone| SafeText::new(zone.to_owned()).unwrap()),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_static_layout_with_periodic_liveness_stays_healthy_for_hours() {
    let harness = Harness::new().await;
    let (player, renderer, activation, item) = layout_player(&harness).await;
    start_layout(&renderer, &activation, &item, &["clock", "banner"]).await;
    let binding = harness.binding();
    wait_until("promotion on layout evidence", || async { player.stage(&binding, Stage::Active).await.is_some() })
        .await;

    // Eight hours in thirty-second steps: the Runtime reports `layout_alive`
    // and nothing else. Beta.4 treated the first three silent minutes as a
    // stall and walked the recovery ladder into Safe Mode from here.
    let mut engine = player.context.presentation.lock().await;
    let connection = engine.renderer_connection().expect("a connected renderer");
    let restarts = engine.restart_count();
    let started = now_ms();
    for step in 1..=(8 * 3600 / 30) {
        let at = started + step * 30_000;
        let report = progress_report(&engine, EvidenceKind::LayoutAlive, &item, None);
        engine.progress_for(connection, &report, Timestamp::from_unix_millis(at).unwrap());
        assert_eq!(engine.tick(at), player_core::HealAction::None, "step {step}");
    }
    assert!(!engine.is_safe_mode());
    assert_eq!(engine.restart_count(), restarts);
    assert!(engine.playback_health(started + 8 * 3_600_000).is_healthy());
    let snapshot = engine.recovery_report().snapshot;
    assert_eq!((snapshot.escalation_step, snapshot.ladder_runs, snapshot.last_action_at_ms), (0, 0, None));
    drop(engine);
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_zone_that_never_renders_still_reaches_safe_mode_and_previews_stay_protected() {
    use player_core::PreviewHost as _;
    let harness = Harness::new().await;
    let (player, renderer, activation, item) = layout_player(&harness).await;
    start_layout(&renderer, &activation, &item, &["clock"]).await;
    let binding = harness.binding();

    // Promotion needs a first render from every declared zone, so the pending
    // manifest is not promoted while the banner is silent. Playback health is
    // a separate judgment and still sees the stalled zone.
    settle().await;
    assert!(player.stage(&binding, Stage::Active).await.is_none(), "a silent zone must not promote the layout");

    // The Runtime keeps reporting `layout_alive`, so only the zone that owes
    // its first render is wrong. A reactivation restarts the Runtime's item,
    // which reports the same broken layout again.
    let mut actions = Vec::new();
    {
        let mut engine = player.context.presentation.lock().await;
        let connection = engine.renderer_connection().expect("a connected renderer");
        let started = now_ms();
        let mut generation = engine.current().expect("an activation").generation;
        for step in 1..=(6 * 3600 / 30) {
            let at = started + step * 30_000;
            let when = Timestamp::from_unix_millis(at).unwrap();
            let report = |engine: &_, kind, zone| progress_report(engine, kind, &item, zone);
            if engine.current().expect("an activation").generation != generation {
                generation = engine.current().unwrap().generation;
                for (kind, zone) in [
                    (EvidenceKind::ItemStarted, None),
                    (EvidenceKind::LayoutZoneDeclared, Some("clock")),
                    (EvidenceKind::LayoutZoneDeclared, Some("banner")),
                    (EvidenceKind::LayoutShown, None),
                    (EvidenceKind::LayoutZoneRendered, Some("clock")),
                ] {
                    let r = report(&engine, kind, zone);
                    engine.progress_for(connection, &r, when);
                }
            }
            let r = report(&engine, EvidenceKind::LayoutAlive, None);
            engine.progress_for(connection, &r, when);
            let action = engine.tick(at);
            if action != player_core::HealAction::None {
                actions.push((step * 30, action));
            }
            if engine.is_safe_mode() {
                break;
            }
        }
        assert!(engine.is_safe_mode(), "a zone that never renders is real: {actions:?}");
    }
    assert_eq!(actions[0].1, player_core::HealAction::Reactivate);
    assert!(actions[0].0 > 5 * 60, "liveness holds recovery off only until the zone's tolerance: {actions:?}");
    assert_eq!(actions.last().unwrap().1, player_core::HealAction::EnterSafeMode);
    wait_for("the safe-mode surface", || {
        renderer.last().filter(|a| matches!(a.presentation, PresentationDocument::SafeMode { .. }))
    })
    .await;
    // Fixing the trigger does not open the protected state to capture.
    assert_eq!(
        player.context.capture_preview(640, 360, 4096).await.unwrap_err(),
        player_core::CaptureError::ProtectedState
    );
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ M6: synchronized playback

fn grouped(screen: ScreenId, version: i64, assets: &[&Asset], items: &[uuid::Uuid]) -> Value {
    let mut value = manifest(screen, version, assets);
    value["playlist"]["items"] = Value::Array(assets.iter().zip(items).map(|(asset, id)| asset.item(*id)).collect());
    value["syncGroup"] = json!({"id": "lobby-wall", "playbackEpoch": "2026-09-01T00:00:00Z"});
    value
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_players_in_a_group_share_one_timeline_that_a_clock_correction_never_moves() {
    let first = Asset::new("wall-a", "image/png");
    let second = Asset::new("wall-b", "image/png");
    let items = [uuid::Uuid::new_v4(), uuid::Uuid::new_v4()];
    let mut timings = Vec::new();
    let mut running = Vec::new();
    for _ in 0..2 {
        let harness = Harness::new().await;
        harness.fake.add_asset(&first, AssetMode::Serve);
        harness.fake.add_asset(&second, AssetMode::Serve);
        harness.fake.set_manifest(grouped(harness.screen, 3, &[&first, &second], &items));
        let player = harness.start().await;
        let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
        let activation = wait_for("the synchronized activation", || {
            renderer
                .last()
                .filter(|a| matches!(a.presentation, PresentationDocument::Playing { synchronized: true, .. }))
        })
        .await;
        timings.push(activation.timing.clone().expect("group timing"));
        running.push((harness, player, renderer));
    }
    let (a, b) = (&timings[0], &timings[1]);
    assert_eq!((a.group_id.as_str(), a.anchor_unix_ms), (b.group_id.as_str(), b.anchor_unix_ms));
    assert_eq!(a.anchor_unix_ms, "2026-09-01T00:00:00Z".parse::<jiff::Timestamp>().unwrap().as_millisecond());
    assert_eq!(a.durations_ms, vec![10_000, 10_000]);
    assert_eq!(a.durations_ms, b.durations_ms);

    // A new server clock sample must not re-anchor or restart what plays.
    let (harness, player, renderer) = &running[0];
    let binding = harness.binding();
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some() }).await;
    let before = renderer.activation_count();
    let now = Timestamp::from_unix_millis(now_ms()).unwrap();
    player
        .context
        .db()
        .unwrap()
        .run(move |c| {
            let mut state = edge_state::repo::playback::get(c)?;
            state.server_clock_offset_ms = Some(4_321);
            state.server_clock_synchronized_at = Some(now);
            edge_state::repo::playback::put(c, &state, now)
        })
        .await
        .unwrap();
    for _ in 0..5 {
        player.context.manifest_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert_eq!(renderer.activation_count(), before, "a clock correction never restarts synchronized playback");

    // A renderer that rejoins (a crash, a restart) places itself with the
    // current offset on the unchanged anchor.
    let (harness, player, renderer) = running.remove(0);
    renderer.stop();
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let rejoined = wait_for("the rejoining activation", || {
        renderer.last().filter(|a| a.timing.as_ref().is_some_and(|t| t.clock_offset_ms == 4_321))
    })
    .await;
    let timing = rejoined.timing.expect("group timing");
    assert_eq!((timing.anchor_unix_ms, timing.durations_ms), (a.anchor_unix_ms, a.durations_ms.clone()));
    running.push((harness, player, renderer));
    for (_, player, renderer) in running {
        renderer.stop();
        player.stop().await;
    }
}

// ------------------------------------------------------------ M6: qualification
//
// docs/tilecast-edge-next.md §6 maps every qualification scenario to its
// test. The property throughout: a failure never replaces last-known-good
// playback, and offline playback never waits for the server.

async fn wait_long(what: &str, seconds: u64, mut check: impl AsyncFnMut() -> bool) {
    for _ in 0..seconds * 10 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

fn link_state(player: &Player) -> &'static str {
    player.context.link_state.lock().unwrap().state_token()
}

/// Every regular file under `root`.
fn files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
            } else {
                out.push(path);
            }
        }
    }
    out
}

fn cas_object(player: &Player, asset: &Asset) -> PathBuf {
    let hex = asset.digest().to_hex();
    files(&player.context.paths.cas_root())
        .into_iter()
        .find(|path| path.file_name().is_some_and(|name| name.to_string_lossy().contains(&hex)))
        .expect("the verified object")
}

async fn committed_killable(
    harness: &Harness,
    asset: &Asset,
    version: i64,
    environment: Environment,
) -> (Player, FakeRenderer) {
    harness.fake.add_asset(asset, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, version, &[asset]));
    let player = harness.start_killable(harness.config(), environment).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the committed presentation", || renderer.last().filter(|a| shows(a, asset))).await;
    let binding = harness.binding();
    wait_until("promotion", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == version)
    })
    .await;
    (player, renderer)
}

/// #1 (a server that never answers at boot), #2 (the server goes away while
/// playing) and #3 (a WAN outage that swallows traffic).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refused_or_blackholed_server_never_stalls_committed_playback() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let shown = renderer.activation_count();

    harness.fake.link.store(LINK_REFUSED, Ordering::SeqCst);
    player.push();
    wait_until("the link to notice", || async { link_state(&player) == "retrying" }).await;
    settle().await;
    assert_eq!(renderer.activation_count(), shown, "an outage never re-presents");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);

    // A WAN outage: requests hang. A renderer that restarts meanwhile gets
    // the committed presentation at once.
    harness.fake.link.store(LINK_BLACKHOLE, Ordering::SeqCst);
    player.push();
    settle().await;
    renderer.stop();
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the committed presentation during the outage", || renderer.last().filter(|a| shows(a, &first))).await;

    // A daemon restart while every request hangs: cached playback at once.
    player.stop().await;
    renderer.stop();
    let started = std::time::Instant::now();
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("cached playback at boot", || renderer.last().filter(|a| shows(a, &first))).await;
    assert!(started.elapsed() < Duration::from_secs(10), "boot waited for the server: {:?}", started.elapsed());

    // Recovery: the next assignment arrives and plays.
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness
        .fake
        .set_manifest(with(manifest(harness.screen, 4, &[&second]), |m| m["activationGraceSeconds"] = json!(1)));
    harness.fake.link.store(LINK_UP, Ordering::SeqCst);
    wait_long("recovery after the outage", 90, async || {
        player.push();
        tokio::time::sleep(Duration::from_millis(400)).await;
        renderer.last().is_some_and(|a| shows(&a, &second))
    })
    .await;
    renderer.stop();
    player.stop().await;
}

/// #5 (interrupted download), #6 (a resume answered with the wrong range)
/// and #7 (a partial file damaged on disk).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn interrupted_misranged_and_tampered_downloads_never_reach_the_screen() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let cas = player.context.cas.as_ref().unwrap().clone();
    let (mut committed, mut committed_version) = (first, 3);

    for (version, damage) in [(4, "tampered"), (5, "misranged")] {
        let next = Asset::new(damage, "image/png");
        harness.fake.add_asset(&next, AssetMode::Truncate);
        harness.fake.set_manifest(with(manifest(harness.screen, version, &[&next]), |m| {
            m["activationGraceSeconds"] = json!(1)
        }));
        player.preparation_reset();
        player.push();
        player.prepared_as(&binding, "failed").await;
        assert!(cas.usage().await.unwrap().partial_bytes > 0, "{damage}: the interrupted bytes are kept to resume");
        assert!(shows(&renderer.last().unwrap(), &committed), "{damage}");
        assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, committed_version, "{damage}");

        let ranges = harness.fake.range_requests.load(Ordering::SeqCst);
        if damage == "tampered" {
            for part in files(&player.context.paths.partial_dir()) {
                let mut bytes = std::fs::read(&part).unwrap();
                bytes[0] ^= 0xff;
                std::fs::write(&part, bytes).unwrap();
            }
            harness.fake.set_mode(&next, AssetMode::Serve);
        } else {
            harness.fake.set_mode(&next, AssetMode::BadRange);
        }
        player.preparation_reset();
        player.push();
        wait_until("the resume attempt", || async { harness.fake.range_requests.load(Ordering::SeqCst) > ranges })
            .await;
        settle().await;
        // Whatever the resume produced, damaged bytes never reach the screen.
        let last = renderer.last().unwrap();
        assert!(shows(&last, &committed) || shows(&last, &next), "{damage}");
        if !shows(&last, &next) {
            harness.fake.set_mode(&next, AssetMode::Serve);
        }
        wait_long("the verified replacement", 60, async || {
            player.push();
            tokio::time::sleep(Duration::from_millis(400)).await;
            renderer.last().is_some_and(|a| shows(&a, &next))
        })
        .await;
        let object = std::fs::read(cas_object(&player, &next)).unwrap();
        assert_eq!(Sha256Digest::of(&object), next.digest(), "{damage}: only verified bytes are stored");
        wait_until("promotion", || async {
            player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == version)
        })
        .await;
        (committed, committed_version) = (next, version);
    }
    renderer.stop();
    player.stop().await;
}

/// #11 (SIGKILL), #8 (a verified object damaged on disk) and #9 offline.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_killed_daemon_rehashes_its_store_and_resumes_cached_playback() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = committed_killable(&harness, &first, 3, Environment::default()).await;
    let object = cas_object(&player, &first);
    renderer.stop();
    player.kill();

    // Same-size damage, as a bad sector or a torn write leaves it.
    let mut bytes = std::fs::read(&object).unwrap();
    bytes[3] ^= 0xff;
    std::fs::write(&object, &bytes).unwrap();
    let player = harness.start_killable(harness.config(), Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the repaired presentation", || renderer.last().filter(|a| shows(a, &first))).await;
    wait_until("the object to be verified again", || async {
        std::fs::read(cas_object(&player, &first)).is_ok_and(|b| Sha256Digest::of(&b) == first.digest())
    })
    .await;
    assert_eq!(player.stage(&harness.binding(), Stage::Active).await.unwrap().version, 3);
    renderer.stop();
    player.kill();

    // Killed again, and restarted with the server gone.
    harness.fake.link.store(LINK_REFUSED, Ordering::SeqCst);
    let player = harness.start_killable(harness.config(), Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("cached playback after an unclean stop", || renderer.last().filter(|a| shows(a, &first))).await;
    renderer.stop();
    player.stop().await;
}

/// #13 (the wall clock moves forward and back) and #14 (a correction while
/// playing): schedule windows follow wall time; nothing else restarts.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn wall_clock_steps_move_schedule_windows_and_nothing_else() {
    let harness = Harness::new().await;
    let direct = Asset::new("direct", "image/png");
    let scheduled = Asset::new("scheduled", "image/png");
    harness.fake.add_asset(&scheduled, AssetMode::Serve);
    let clock = Arc::new(SteppedClock::default());
    let environment = Environment { clock: clock.clone(), ..Environment::default() };
    let playlist = uuid::Uuid::new_v4().to_string();
    let hour = 3_600_000;
    let at = |offset: i64| Timestamp::from_unix_millis(now_ms() + offset).unwrap().to_string();
    let mut value = manifest(harness.screen, 3, &[&direct]);
    value["assets"].as_array_mut().unwrap().push(scheduled.manifest_asset());
    value["playlists"] = json!([{"id": playlist, "items": [scheduled.item(uuid::Uuid::new_v4())]}]);
    value["schedules"] = json!([{"id": uuid::Uuid::new_v4().to_string(), "playlistId": playlist, "type": "one_time",
        "timezone": "UTC", "priority": 10, "specificity": 1, "oneTimeStart": at(hour), "oneTimeEnd": at(2 * hour)}]);
    harness.fake.add_asset(&direct, AssetMode::Serve);
    harness.fake.set_manifest(value);
    let player = harness.start_killable(harness.config(), environment).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the direct playlist", || renderer.last().filter(|a| shows(a, &direct))).await;

    // A small correction inside the same window changes nothing.
    let shown = renderer.activation_count();
    clock.step(5 * 60_000);
    player.context.manifest_wake.notify_one();
    settle().await;
    assert_eq!(renderer.activation_count(), shown, "a correction that crosses no boundary never re-presents");

    // Into the window, and back out: the daemon finds it within its bounded
    // sleep, without being woken.
    clock.step(hour);
    wait_long("the scheduled window", 45, async || renderer.last().is_some_and(|a| shows(&a, &scheduled))).await;
    clock.step(-hour);
    wait_long("the direct playlist again", 45, async || renderer.last().is_some_and(|a| shows(&a, &direct))).await;
    renderer.stop();
    player.stop().await;
}

/// #15: a stale persisted offset is used while there is nothing better, and
/// the first server sample replaces it; a fresh one within 250 ms is kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stale_persisted_server_offset_gives_way_to_the_next_sample() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let items = [uuid::Uuid::new_v4()];
    harness.fake.add_asset(&first, AssetMode::Serve);
    harness.fake.set_manifest(grouped(harness.screen, 3, &[&first], &items));
    let (player, renderer) = {
        let player = harness.start().await;
        let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
        wait_for("the grouped presentation", || renderer.last().filter(|a| a.timing.is_some())).await;
        (player, renderer)
    };
    renderer.stop();
    player.stop().await;

    // An hour-old sample 90 s off, as a player that sat offline keeps.
    let stale_at = Timestamp::from_unix_millis(now_ms() - 3_600_000).unwrap();
    let db = StateDb::open(harness.dir.path().join("state/state.db"), OpenOptions::default()).unwrap();
    db.run_blocking(move |c| {
        let mut state = edge_state::repo::playback::get(c)?;
        state.server_clock_offset_ms = Some(90_000);
        state.server_clock_synchronized_at = Some(stale_at);
        edge_state::repo::playback::put(c, &state, stale_at)
    })
    .unwrap();
    drop(db);

    harness.fake.link.store(LINK_REFUSED, Ordering::SeqCst);
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let offline = wait_for("offline playback", || renderer.last().filter(|a| a.timing.is_some())).await;
    assert_eq!(offline.timing.unwrap().clock_offset_ms, 90_000, "offline, the persisted offset is the best estimate");

    let offset = async || {
        let db = player.context.db().unwrap();
        db.run(|c| edge_state::repo::playback::get(c)).await.unwrap()
    };
    harness.fake.server_clock_ahead_ms.store(1_500, Ordering::SeqCst);
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    harness.fake.link.store(LINK_UP, Ordering::SeqCst);
    player.push();
    wait_long("the first server sample", 60, async || {
        offset().await.server_clock_offset_ms.is_some_and(|ms| (ms - 1_500).abs() < 500)
    })
    .await;
    let sampled = offset().await;
    assert!(sampled.server_clock_synchronized_at.unwrap().unix_millis() > now_ms() - 60_000);

    // The transport can process several samples between database reads.
    // Nonadjacent offsets need not differ by 250 ms, even if every write
    // obeys that rule. The deterministic server_link tests cover adjacent
    // sample suppression; here verify the corrected clock stays usable.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let later = offset().await;
    assert!(later.server_clock_offset_ms.is_some_and(|ms| (ms - 1_500).abs() < 500));
    assert!(later.server_clock_synchronized_at >= sampled.server_clock_synchronized_at);
    renderer.stop();
    player.stop().await;
}

/// #4: status goes over the WebSocket; when the socket is lost it falls back
/// to the HTTP heartbeat and playback never notices.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn losing_the_player_socket_falls_back_to_the_heartbeat() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    harness.fake.set_config(json!({"schemaVersion": 1, "configRevision": 2, "sync": {"statusReportSeconds": 15}}));
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    wait_long("status over the socket", 60, async || !harness.fake.socket_statuses.lock().unwrap().is_empty()).await;
    let shown = renderer.activation_count();
    let heartbeats = harness.fake.heartbeats.lock().unwrap().len();

    harness.fake.socket_enabled.store(false, Ordering::SeqCst);
    harness.fake.socket_generation.fetch_add(1, Ordering::SeqCst);
    wait_long("the fallback heartbeat", 60, async || {
        player.push();
        tokio::time::sleep(Duration::from_millis(500)).await;
        harness.fake.heartbeats.lock().unwrap().len() > heartbeats
    })
    .await;
    assert_eq!(renderer.activation_count(), shown, "losing the socket never re-presents");
    assert_eq!(link_state(&player), "connected");

    let connections = harness.fake.socket_connections.load(Ordering::SeqCst);
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    wait_long("the socket to return", 90, async || {
        player.push();
        tokio::time::sleep(Duration::from_millis(500)).await;
        harness.fake.socket_connections.load(Ordering::SeqCst) > connections
    })
    .await;
    renderer.stop();
    player.stop().await;
}

/// #16 (free space at the reserve floor) and #17 (the store at its limit):
/// typed failures, and the committed presentation stays.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_full_disk_or_store_fails_preparation_and_keeps_playing() {
    let harness = Harness::new().await;
    let space = Arc::new(Space(AtomicU64::new(u64::MAX / 4)));
    let environment = Environment { space: space.clone(), ..Environment::default() };
    let first = Asset::new("first", "image/png");
    let (player, renderer) = committed_killable(&harness, &first, 3, environment).await;
    let binding = harness.binding();

    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness
        .fake
        .set_manifest(with(manifest(harness.screen, 4, &[&second]), |m| m["activationGraceSeconds"] = json!(1)));
    space.0.store(player.context.config.cas.reserved_free_bytes, Ordering::SeqCst);
    player.preparation_reset();
    player.push();
    let reason = player.prepared_as(&binding, "failed").await;
    assert!(reason.is_some_and(|r| !r.is_empty()), "the reserve floor is a typed failure");
    assert!(shows(&renderer.last().unwrap(), &first));
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    // Check storage and the typed failure on the same heartbeat snapshot.
    // A retry can transition preparation to running between two reads.
    wait_until("the preparation failure reaches the heartbeat", || async {
        let report = heartbeat(&player.context).await;
        if !report["lastSynchronizationError"].is_string() {
            return false;
        }
        assert_eq!(report["availableStorageBytes"], json!(player.context.config.cas.reserved_free_bytes));
        true
    })
    .await;
    renderer.stop();
    player.stop().await;

    // The store's own limit, with the active content pinned.
    let mut config = harness.config();
    config.cas.limit_bytes = first.bytes.len() as u64 + second.bytes.len() as u64 - 1;
    let player = harness.start_killable(config, Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    player.preparation_reset();
    player.push();
    let reason = player.prepared_as(&binding, "failed").await;
    assert!(reason.is_some_and(|r| !r.is_empty()), "the store limit is a typed failure");
    assert!(shows(&renderer.last().unwrap(), &first), "the pinned active content is never evicted");
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 3);
    renderer.stop();
    player.stop().await;
}

/// #19: a database from a newer release is refused and left exactly as it
/// was: the daemon enters recovery mode and writes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_newer_state_schema_is_refused_without_being_touched() {
    let harness = Harness::new().await;
    let path = harness.dir.path().join("state/state.db");
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute("INSERT INTO schema_migrations (version, name, applied_at_ms) VALUES (99, 'future', 0)", [])
            .unwrap();
    }
    let before = std::fs::read(&path).unwrap();
    let player = harness.start().await;
    let status = tilecastd::ipc_handler::DaemonIpc::new(Arc::clone(&player.context)).status().await;
    assert_eq!(status.mode, edge_protocol::ipc::status::DaemonMode::Recovery);
    player.stop().await;
    assert!(std::fs::read(&path).unwrap() == before, "the newer database was modified");
    let wal = harness.dir.path().join("state/state.db-wal");
    assert!(std::fs::metadata(&wal).map_or(true, |m| m.len() == 0), "the refusal wrote to the log");
}

/// #23: a takeover that arrives while a replacement is still downloading
/// shows at once; a takeover whose content cannot be prepared changes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_takeover_during_preparation_outranks_it() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let binding = harness.binding();
    let slow = Asset::new("slow", "image/png");
    harness.fake.add_asset(&slow, AssetMode::Held);
    harness.fake.set_manifest(manifest(harness.screen, 4, &[&slow]));
    player.push();
    wait_until("the slow preparation", || async { player.preparation().1 == "preparing" }).await;

    let takeover = |version: i64, asset: &Asset| {
        let playlist = uuid::Uuid::new_v4().to_string();
        let mut value = manifest(harness.screen, version, &[&first]);
        value["assets"].as_array_mut().unwrap().push(asset.manifest_asset());
        value["playlists"] = json!([{"id": playlist, "items": [asset.item(uuid::Uuid::new_v4())]}]);
        value["takeover"] = json!({"id": uuid::Uuid::new_v4().to_string(), "playlistId": playlist,
            "activatedAt": Timestamp::from_unix_millis(now_ms() - 1_000).unwrap().to_string(),
            "expiresAt": Timestamp::from_unix_millis(now_ms() + 3_600_000).unwrap().to_string()});
        value
    };
    let broken = Asset::new("broken", "image/png");
    harness.fake.add_asset(&broken, AssetMode::Missing);
    harness.fake.set_manifest(takeover(5, &broken));
    player.preparation_reset();
    player.push();
    player.prepared_as(&binding, "failed").await;
    assert!(shows(&renderer.last().unwrap(), &first), "a takeover that cannot be prepared changes nothing");

    let alert = Asset::new("alert", "image/png");
    harness.fake.add_asset(&alert, AssetMode::Serve);
    harness.fake.set_manifest(takeover(6, &alert));
    player.push();
    wait_for("the takeover", || renderer.last().filter(|a| shows(a, &alert))).await;
    let PresentationDocument::Playing { takeover, .. } = renderer.last().unwrap().presentation else { panic!() };
    assert!(takeover);
    harness.fake.release.notify_waiters();
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 6) })
        .await;
    renderer.stop();
    player.stop().await;
}

/// #24: Quick Present shows at once, without waiting for an item boundary,
/// and the assigned content returns when it expires, with no new manifest.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn quick_present_replaces_and_then_restores_the_assignment() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    let presented = Asset::new("presented", "image/png");
    harness.fake.add_asset(&presented, AssetMode::Serve);
    let playlist = uuid::Uuid::new_v4().to_string();
    let mut value = manifest(harness.screen, 4, &[&first]);
    value["assets"].as_array_mut().unwrap().push(presented.manifest_asset());
    value["playlists"] = json!([{"id": playlist, "items": [presented.item(uuid::Uuid::new_v4())]}]);
    value["presentationOverride"] = json!({"id": uuid::Uuid::new_v4().to_string(), "contentType": "playlist",
        "contentId": playlist, "contentName": "Show now",
        "startedAt": Timestamp::from_unix_millis(now_ms() - 1_000).unwrap().to_string(),
        "expiresAt": Timestamp::from_unix_millis(now_ms() + 6_000).unwrap().to_string()});
    harness.fake.set_manifest(value);
    player.push();
    wait_for("Quick Present", || renderer.last().filter(|a| shows(a, &presented))).await;
    assert_eq!(heartbeat(&player.context).await["selectionSource"], "quick_present");
    wait_long("the assignment to return", 30, async || renderer.last().is_some_and(|a| shows(&a, &first))).await;
    assert_eq!(heartbeat(&player.context).await["selectionSource"], "direct_fallback");
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ M8 activity

/// Flushes the outbox until `check` holds.
async fn reported(player: &Player, what: &str, check: impl Fn() -> bool) {
    wait_long(what, 30, async || {
        player.context.report_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(150)).await;
        check()
    })
    .await;
}

async fn outbox(player: &Player) -> edge_protocol::ipc::status::OutboxStatus {
    tilecastd::ipc_handler::DaemonIpc::new(Arc::clone(&player.context)).status().await.outbox.expect("outbox status")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn proof_of_play_is_queued_through_an_outage_and_sent_once() {
    let harness = Harness::new().await;
    let image = Asset::new("pop", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    let fake = &harness.fake;
    reported(&player, "the presentation and item starts", || {
        !fake.events_of("presentation.started").is_empty() && !fake.events_of("content.started").is_empty()
    })
    .await;
    let started = &fake.events_of("presentation.started")[0];
    assert_eq!(started["sessionType"], "presentation");
    assert_eq!(started["trigger"], "direct");
    assert_eq!(started["manifestVersion"], 3);
    assert_eq!(started["presentationType"], "playlist");
    let content = &fake.events_of("content.started")[0];
    assert_eq!(content["parentActivitySessionId"], started["activitySessionId"]);
    assert_eq!(content["contentType"], "image");
    assert!(content["occurredAt"].is_string() && content["playerTimezone"].is_string());

    // An outage: the item boundary and the next start wait in the outbox.
    fake.link.store(LINK_REFUSED, Ordering::SeqCst);
    let activation = renderer.last().unwrap();
    let (item, _) = first_item(&activation).unwrap();
    renderer.evidence(&activation, EvidenceKind::ItemTransition, Some(&item)).await;
    renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&item)).await;
    let before = fake.activity.lock().unwrap().len();
    wait_long("the outbox to hold the boundary", 10, async || {
        player.context.report_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(150)).await;
        outbox(&player).await.queued_activity >= 2
    })
    .await;
    assert_eq!(fake.activity.lock().unwrap().len(), before, "nothing reached the server");

    // The server comes back: the queued events arrive once, in order.
    fake.link.store(LINK_UP, Ordering::SeqCst);
    reported(&player, "the queued boundary", || {
        fake.events_of("content.completed").iter().any(|e| e["terminalReason"] == "expected_item_boundary")
    })
    .await;
    let events = fake.activity.lock().unwrap().clone();
    let sequences: Vec<i64> = events.iter().map(|e| e["sequence"].as_i64().unwrap()).collect();
    assert!(sequences.windows(2).all(|w| w[0] < w[1]), "sequences ascend: {sequences:?}");
    let completed = fake.events_of("content.completed");
    assert_eq!(completed[0]["activitySessionId"], content["activitySessionId"], "the end repeats the start's session");
    assert_eq!(outbox(&player).await.queued_activity, 0);

    // An event the server refuses is dropped and counted; the rest still
    // arrive, so one bad event can never block the outbox.
    *fake.refuse_event_type.lock().unwrap() = Some("content.started".into());
    renderer.evidence(&activation, EvidenceKind::ItemTransition, Some(&item)).await;
    renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&item)).await;
    renderer.evidence(&activation, EvidenceKind::WidgetEmpty, Some(&item)).await;
    reported(&player, "the events around a refused one", || fake.events_of("content.skipped").len() == 1).await;
    assert_eq!(outbox(&player).await.rejected, 1);
    *fake.refuse_event_type.lock().unwrap() = None;

    // A clean stop closes what is on screen and flushes.
    renderer.stop();
    player.stop().await;
    let stopped = fake.events_of("presentation.stopped");
    assert_eq!(stopped.last().unwrap()["terminalReason"], "process_exit");
    assert_eq!(fake.activity_duplicates.load(Ordering::SeqCst), 0, "no event was sent twice");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sessions_open_at_a_crash_are_closed_as_player_restart_at_the_next_start() {
    let harness = Harness::new().await;
    let image = Asset::new("crash", "image/png");
    let (player, renderer) = committed_killable(&harness, &image, 5, Environment::default()).await;
    let fake = &harness.fake;
    reported(&player, "the open sessions", || !fake.events_of("content.started").is_empty()).await;
    let root = fake.events_of("presentation.started")[0]["activitySessionId"].clone();
    // Let the activity task record that the daemon is alive, then crash.
    tokio::time::sleep(Duration::from_millis(300)).await;
    renderer.stop();
    player.kill();

    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    reported(&player, "the sessions the crash left open", || {
        fake.events_of("presentation.stopped").iter().any(|e| e["activitySessionId"] == root)
    })
    .await;
    let closed = fake.events_of("presentation.stopped");
    let closed = closed.iter().find(|e| e["activitySessionId"] == root).unwrap();
    assert_eq!(closed["terminalReason"], "player_restart");
    assert!(closed["durationMs"].as_i64().unwrap() >= 0);
    assert!(fake.events_of("content.completed").iter().any(|e| e["terminalReason"] == "player_restart"));
    // Playback resumes with a new root session.
    reported(&player, "the new root session", || fake.events_of("presentation.started").len() >= 2).await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_outage_keeps_the_newest_500_events_and_reports_the_dropped_count() {
    let harness = Harness::new().await;
    let image = Asset::new("bound", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    let fake = &harness.fake;
    reported(&player, "the first events", || !fake.events_of("content.started").is_empty()).await;
    fake.link.store(LINK_REFUSED, Ordering::SeqCst);
    let activation = renderer.last().unwrap();
    let (item, _) = first_item(&activation).unwrap();
    // Each lap of the looping item ends one session and opens the next: two
    // events apiece, 700 in all. A lap reports its boundary first; a second
    // start with no boundary is a remount, not another play.
    for _ in 0..350 {
        renderer.evidence(&activation, EvidenceKind::ItemTransition, Some(&item)).await;
        renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&item)).await;
    }
    wait_long("the outbox to reach its bound", 30, async || {
        let status = outbox(&player).await;
        status.queued_activity == 500 && status.dropped_activity >= 200
    })
    .await;
    let dropped = outbox(&player).await.dropped_activity;

    fake.link.store(LINK_UP, Ordering::SeqCst);
    reported(&player, "the overflow report", || !fake.events_of("outbox.overflow").is_empty()).await;
    let overflow = &fake.events_of("outbox.overflow")[0];
    assert_eq!(overflow["metadata"]["droppedEvents"], dropped, "the server learns exactly how many were lost");
    assert_eq!(overflow["category"], "system");
    wait_long("the kept events", 30, async || {
        player.context.report_wake.notify_one();
        tokio::time::sleep(Duration::from_millis(150)).await;
        outbox(&player).await.queued_activity == 0
    })
    .await;
    // What arrived is the newest part, in order, with no gap after the drop.
    let events = fake.activity.lock().unwrap().clone();
    let sequences: Vec<i64> = events.iter().map(|e| e["sequence"].as_i64().unwrap()).collect();
    assert!(sequences.windows(2).all(|w| w[0] < w[1]));
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_studio_preview_lease_uploads_the_renderer_capture() {
    let harness = Harness::new().await;
    let image = Asset::new("preview", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    harness.fake.preview_active.store(true, Ordering::SeqCst);
    wait_long("a preview upload", 40, async || !harness.fake.previews.lock().unwrap().is_empty()).await;
    let form = harness.fake.previews.lock().unwrap()[0].clone();
    assert!(form.contains("name=\"preview\"; filename=\"preview.jpg\""), "{form}");
    assert!(form.contains("name=\"width\"\r\n\r\n640\r\n") && form.contains("name=\"height\"\r\n\r\n360\r\n"));
    assert!(!form.contains("unavailable"));
    renderer.stop();
    player.stop().await;
}

fn live_frames_for(fake: &FakeServer, session: &str) -> usize {
    fake.live_frames.lock().unwrap().iter().filter(|f| f.session_id == session).count()
}

fn open_live_session_with_expiry(fake: &FakeServer, expires_in_secs: i64) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    *fake.live_id.lock().unwrap() = id.clone();
    fake.live_expires_in_secs.store(expires_in_secs, Ordering::SeqCst);
    fake.live_active.store(true, Ordering::SeqCst);
    fake.live_push_generation.fetch_add(1, Ordering::SeqCst);
    id
}

fn open_live_session(fake: &FakeServer) -> String {
    open_live_session_with_expiry(fake, 15)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_streams_bounded_frames_while_preview_still_captures() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    // A periodic preview lease is open at the same time: both callers share
    // the capture broker without starving each other.
    harness.fake.preview_active.store(true, Ordering::SeqCst);
    let session = open_live_session(&harness.fake);
    wait_long("repeated live frames", 60, async || live_frames_for(&harness.fake, &session) >= 3).await;
    for frame in harness.fake.live_frames.lock().unwrap().iter() {
        assert_eq!(frame.session_id, session);
        assert!(frame.complete, "every frame is a bounded complete JPEG: {frame:?}");
        assert!(frame.width <= 640 && frame.height <= 360);
        assert!(frame.jpeg_len <= 100 * 1024);
    }
    wait_long("a preview upload beside the stream", 60, async || {
        harness.fake.previews.lock().unwrap().iter().any(|form| form.contains("filename=\"preview.jpg\""))
    })
    .await;
    // Ending the lease stops captures: no frame buildup, no late video. The
    // request counter proves the reconciler saw the end before stability is
    // asserted, so a slow final poll cannot flake the comparison.
    harness.fake.live_active.store(false, Ordering::SeqCst);
    let reconciled = harness.fake.live_session_requests.load(Ordering::SeqCst);
    wait_long("the end-of-lease reconcile", 15, async || {
        harness.fake.live_session_requests.load(Ordering::SeqCst) > reconciled
    })
    .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let frames = harness.fake.live_frames.lock().unwrap().len();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(harness.fake.live_frames.lock().unwrap().len(), frames, "no frames after the session ended");
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_replacement_discards_the_old_session_and_expiry_stops_captures() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-replace", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    let first = open_live_session(&harness.fake);
    wait_long("frames for the first session", 60, async || live_frames_for(&harness.fake, &first) >= 2).await;
    // Studio replaces the lease: only the new session may produce frames.
    let second = open_live_session(&harness.fake);
    wait_long("frames for the replacement", 60, async || live_frames_for(&harness.fake, &second) >= 2).await;
    let first_count = live_frames_for(&harness.fake, &first);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(live_frames_for(&harness.fake, &first), first_count, "the replaced session emits nothing more");
    // An expired lease fails closed to no streaming.
    harness.fake.live_expires_in_secs.store(-15, Ordering::SeqCst);
    let reconciled = harness.fake.live_session_requests.load(Ordering::SeqCst);
    wait_long("the expiry reconcile", 15, async || {
        harness.fake.live_session_requests.load(Ordering::SeqCst) > reconciled
    })
    .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let total = harness.fake.live_frames.lock().unwrap().len();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(harness.fake.live_frames.lock().unwrap().len(), total, "an expired lease emits nothing");
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_same_id_renewal_restarts_a_finished_capture_task() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-renew", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;

    // The first observed lease expires before the normal five-second active
    // reconciliation. The capture worker exits while the reconciler still
    // remembers this session ID.
    let session = open_live_session_with_expiry(&harness.fake, 1);
    wait_long("a frame before the short lease expires", 30, async || live_frames_for(&harness.fake, &session) >= 1)
        .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let before = live_frames_for(&harness.fake, &session);

    // Studio renewed the same server session. A finished worker must restart
    // even though the UUID did not change.
    harness.fake.live_expires_in_secs.store(15, Ordering::SeqCst);
    harness.fake.live_push_generation.fetch_add(1, Ordering::SeqCst);
    wait_long("frames after the same-ID renewal", 30, async || live_frames_for(&harness.fake, &session) > before).await;

    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_push_wakes_reconciliation() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-push", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    // The push only arrives on an open socket; a new connection never replays
    // an older generation.
    wait_long("the player socket", 60, async || harness.fake.socket_connections.load(Ordering::SeqCst) >= 1).await;
    // Two idle reconciliations pass with no lease: the next natural poll is
    // then ~15 s out, so a quick follow-up proves the push woke the task.
    wait_long("idle live reconciliations", 60, async || harness.fake.live_session_requests.load(Ordering::SeqCst) >= 2)
        .await;
    let before = harness.fake.live_session_requests.load(Ordering::SeqCst);
    open_live_session(&harness.fake);
    wait_long("the push-triggered reconcile", 8, async || {
        harness.fake.live_session_requests.load(Ordering::SeqCst) > before
    })
    .await;
    wait_long("frames after the push", 60, async || !harness.fake.live_frames.lock().unwrap().is_empty()).await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_renderer_outage_drops_frames_without_suspending_preview() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-outage", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    renderer.set_answer_unavailable(true);
    harness.fake.preview_active.store(true, Ordering::SeqCst);
    open_live_session(&harness.fake);
    wait_long("the unavailable preview upload", 60, async || {
        harness.fake.previews.lock().unwrap().iter().any(|form| form.contains("unavailable"))
    })
    .await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(harness.fake.live_frames.lock().unwrap().is_empty(), "a failed capture drops its frame");
    let capability =
        player.context.preview_health.lock().unwrap().capability(player.context.now()).expect("preview capability");
    assert_ne!(
        capability.state,
        edge_protocol::capability::CapabilityState::Blocked,
        "a Watch Live failure never suspends periodic preview"
    );
    // Recovery serves both callers again.
    renderer.set_answer_unavailable(false);
    wait_long("live frames after recovery", 60, async || !harness.fake.live_frames.lock().unwrap().is_empty()).await;
    wait_long("a preview image after recovery", 60, async || {
        harness.fake.previews.lock().unwrap().iter().any(|form| form.contains("filename=\"preview.jpg\""))
    })
    .await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_drops_queued_frames_across_a_protected_reconnect() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-protected-reconnect", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    let session = open_live_session(&harness.fake);
    wait_long("live frames before disconnect", 60, async || live_frames_for(&harness.fake, &session) >= 2).await;

    // Drop the socket and refuse reconnects while the producer keeps running,
    // so a latest frame can remain pending in the outbox.
    let connections = harness.fake.socket_connections.load(Ordering::SeqCst);
    harness.fake.socket_enabled.store(false, Ordering::SeqCst);
    harness.fake.socket_generation.fetch_add(1, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(1)).await;

    // Enter safe mode while disconnected. The producer must remove any frame
    // captured before the privacy boundary became active.
    let mut at = now_ms() + 10 * 60_000;
    for _ in 0..40 {
        let mut engine = player.context.presentation.lock().await;
        engine.tick(at);
        if engine.is_safe_mode() {
            break;
        }
        drop(engine);
        at += 100_000;
    }
    wait_for("the safe-mode surface", || {
        renderer.last().filter(|a| matches!(a.presentation, PresentationDocument::SafeMode { .. }))
    })
    .await;
    wait_long("the pending live frame to be cleared", 10, async || player.context.live_outbox.is_empty()).await;
    let before_reconnect = live_frames_for(&harness.fake, &session);

    // Reconnect while still protected. The socket owner checks the current
    // presentation again at the send boundary, so no old frame may leak.
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    player.context.server_wake.notify_one();
    wait_long("the player socket to reconnect", 30, async || {
        harness.fake.socket_connections.load(Ordering::SeqCst) > connections
    })
    .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(
        live_frames_for(&harness.fake, &session),
        before_reconnect,
        "reconnecting in a protected state must not flush an older queued frame"
    );

    let exit = harness.fake.offer("exit_safe_mode", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("the result", || harness.fake.results_for(&exit).into_iter().next()).await;
    wait_long("live frames after leaving safe mode", 60, async || {
        live_frames_for(&harness.fake, &session) > before_reconnect
    })
    .await;

    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watch_live_safe_mode_emits_no_frames() {
    let harness = Harness::new().await;
    harness.fake.socket_enabled.store(true, Ordering::SeqCst);
    let image = Asset::new("live-safe", "image/png");
    let (player, renderer) = harness.committed(&image, 3).await;
    let session = open_live_session(&harness.fake);
    wait_long("live frames before safe mode", 60, async || live_frames_for(&harness.fake, &session) >= 2).await;
    // Drive the recovery ladder into safe mode with synthetic time.
    let mut at = now_ms() + 10 * 60_000;
    for _ in 0..40 {
        let mut engine = player.context.presentation.lock().await;
        engine.tick(at);
        if engine.is_safe_mode() {
            break;
        }
        drop(engine);
        at += 100_000;
    }
    wait_for("the safe-mode surface", || {
        renderer.last().filter(|a| matches!(a.presentation, PresentationDocument::SafeMode { .. }))
    })
    .await;
    let frames = live_frames_for(&harness.fake, &session);
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(live_frames_for(&harness.fake, &session), frames, "safe mode emits no frames");
    let exit = harness.fake.offer("exit_safe_mode", uuid::Uuid::new_v4(), json!({}));
    player.context.command_wake.notify_one();
    wait_for("the result", || harness.fake.results_for(&exit).into_iter().next()).await;
    wait_long("live frames after safe mode", 60, async || live_frames_for(&harness.fake, &session) > frames).await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn heartbeat_reports_recovery_position_and_last_restart() {
    let harness = Harness::new().await;
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    // A healthy player reports its ladder position and omits every unknown
    // renderer fact rather than zeroing it.
    let fresh = heartbeat(&player.context).await;
    assert_eq!(fresh["recoveryLevel"], 0);
    assert_eq!(fresh["recoveryCount"], 0);
    assert_eq!(fresh["rendererRestartCount"], 0);
    assert!(fresh.get("lastRendererFailure").is_none());
    assert!(fresh.get("lastRendererRestartAt").is_none());
    assert!(fresh.get("lastRendererRestartReason").is_none());
    assert!(fresh.get("safeModeReason").is_none());
    // An explicit restart is reported with its reason and time.
    let at = player.context.now().unix_millis();
    assert!(player.context.presentation.lock().await.restart_renderer("command", at));
    let restarted = heartbeat(&player.context).await;
    assert_eq!(restarted["rendererRestartCount"], 1);
    assert_eq!(restarted["lastRendererRestartReason"], "command");
    assert!(restarted.get("lastRendererRestartAt").is_some());
    renderer.stop();
    player.stop().await;
}

fn playing_order(activation: &PresentationActivate) -> Vec<String> {
    let PresentationDocument::Playing { items, .. } = &activation.presentation else { return Vec::new() };
    items.iter().map(|item| item.id.as_str().to_owned()).collect()
}

async fn read_checkpoint(player: &Player) -> Option<edge_state::repo::playback_checkpoint::PlaybackCheckpoint> {
    player.context.db().unwrap().run(|c| edge_state::repo::playback_checkpoint::get(c)).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn accepted_item_evidence_writes_the_resume_checkpoint() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&first, AssetMode::Serve);
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&first, &second]));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    let activation =
        wait_for("the playlist activation", || renderer.last().filter(|a| playing_order(a).len() == 2)).await;
    let order = playing_order(&activation);
    // Raw progress is not a checkpoint: only accepted item evidence writes.
    renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&order[1])).await;
    wait_until("the checkpoint write", || async { read_checkpoint(&player).await.is_some() }).await;
    let checkpoint = read_checkpoint(&player).await.unwrap();
    assert_eq!(checkpoint.item_id, order[1]);
    assert_eq!(checkpoint.manifest_version, 3);
    assert!(!checkpoint.manifest_digest.is_empty());
    assert_eq!(checkpoint.screen_id, harness.screen.to_string());
    assert_eq!(checkpoint.installation_id, harness.installation.to_string());
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cold_start_resumes_the_checkpointed_item() {
    let harness = Harness::new().await;
    let first = Asset::new("first", "image/png");
    let second = Asset::new("second", "image/png");
    harness.fake.add_asset(&first, AssetMode::Serve);
    harness.fake.add_asset(&second, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&first, &second]));
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    let activation =
        wait_for("the playlist activation", || renderer.last().filter(|a| playing_order(a).len() == 2)).await;
    let order = playing_order(&activation);
    renderer.evidence(&activation, EvidenceKind::ItemStarted, Some(&order[1])).await;
    renderer.evidence(&activation, EvidenceKind::ImageShown, Some(&order[1])).await;
    let binding = harness.binding();
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some() }).await;
    wait_until("the checkpoint write", || async { read_checkpoint(&player).await.is_some() }).await;
    renderer.stop();
    player.stop().await;

    // A cold start on the same state resumes at the checkpointed item, and
    // the resumed order sticks: no later activation reorders to the head.
    let player = harness.start().await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    let resumed = wait_for("the resumed activation", || renderer.last().filter(|a| playing_order(a).len() == 2)).await;
    assert_eq!(playing_order(&resumed)[0], order[1]);
    settle().await;
    // Renderer readiness can deliver the startup idle surface before the
    // cached manifest is projected. Only playlist activations indicate churn.
    let playlist_orders: Vec<_> =
        renderer.log.lock().unwrap().activations.iter().map(playing_order).filter(|order| !order.is_empty()).collect();
    assert_eq!(playlist_orders, vec![vec![order[1].clone(), order[0].clone()]], "the resumed order sticks");
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ PR4: authenticated large-video streaming

/// A manifest whose video claims `file_size` bytes under `policy`. The
/// origin serves `mode` for its download path; the claim and the bytes
/// only meet for ranges the test reads back.
fn stream_manifest(screen: ScreenId, version: i64, asset: &Asset, file_size: usize, policy: &str) -> Value {
    let mut document = manifest(screen, version, &[asset]);
    document["assets"][0]["fileSize"] = json!(file_size);
    document["playlist"]["items"][0]["deliveryPolicy"] = json!(policy);
    document
}

/// One media-socket request from the test process. The fake renderer
/// connected from this same process, so lineage accepts the peer.
async fn media_ask(player: &Player, request: Value) -> (Value, Vec<u8>) {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let path = tilecastd::media_channel::socket_path(&player.context.paths.runtime_dir);
    let mut stream = tokio::net::UnixStream::connect(&path).await.unwrap();
    let body = serde_json::to_vec(&request).unwrap();
    stream.write_all(&(body.len() as u32).to_be_bytes()).await.unwrap();
    stream.write_all(&body).await.unwrap();
    let mut header = [0u8; 4];
    stream.read_exact(&mut header).await.unwrap();
    let mut reply = vec![0u8; u32::from_be_bytes(header) as usize];
    stream.read_exact(&mut reply).await.unwrap();
    let mut payload = Vec::new();
    stream.read_to_end(&mut payload).await.unwrap();
    (serde_json::from_slice(&reply).unwrap(), payload)
}

fn activation_capability(activation: &PresentationActivate) -> String {
    activation.content[0].uri.as_str().trim_start_matches("tcmedia://cap/").to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn oversize_automatic_video_streams_without_downloading() {
    let harness = Harness::new().await;
    let video = Asset::new("big.mp4", "video/mp4");
    const CLAIMED: usize = 200_000;
    harness.fake.add_asset(&video, AssetMode::Stream(CLAIMED));
    harness.fake.set_manifest(stream_manifest(harness.screen, 1, &video, CLAIMED, "automatic"));
    // Threshold 4_000: the 200 KB claim streams, a download would fail.
    let mut config = harness.config();
    config.cas.limit_bytes = 8_000;
    let player = harness.start_killable(config, Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    wait_for("the stream activation", || renderer.last().filter(|a| shows_sized(a, &video, CLAIMED as u64))).await;
    assert_eq!(harness.fake.served_full.load(Ordering::SeqCst), 0, "preparation never downloads a stream claim");
    // The heartbeat reports the capability and the uncached content.
    let beat = heartbeat(&player.context).await;
    assert_eq!(beat["streamBackedAssetCount"], 1);
    assert_eq!(beat["nativePresentationCapabilities"]["media-streaming"], 1);
    // The renderer's opaque capability reads origin ranges with the
    // manifest's size, and the reply leaks no path or credential.
    let activation = renderer.last().unwrap();
    assert!(!serde_json::to_string(&activation).unwrap().contains("api/v1"));
    let token = activation_capability(&activation);
    let socket = tilecastd::media_channel::socket_path(&player.context.paths.runtime_dir);
    assert!(socket.exists(), "the media socket is bound");
    let (head, _) = media_ask(&player, json!({"op": "head", "capability": token})).await;
    assert_eq!(head, json!({"status": "ok", "sizeBytes": CLAIMED, "mimeType": "video/mp4"}));
    let (reply, payload) =
        media_ask(&player, json!({"op": "read", "capability": token, "offset": 1000, "length": 64})).await;
    assert_eq!(reply, json!({"status": "ok", "length": 64}));
    assert_eq!(payload, stream_bytes(1000, 1063).to_vec());
    // Seeking backwards re-reads an earlier range, not a replayed prefix.
    let (reply, payload) =
        media_ask(&player, json!({"op": "read", "capability": token, "offset": 8, "length": 4})).await;
    assert_eq!(reply, json!({"status": "ok", "length": 4}));
    assert_eq!(payload, stream_bytes(8, 11).to_vec());
    // Positive renderer evidence still promotes the stream manifest.
    let binding = harness.binding();
    wait_until("promotion", || async { player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 1) })
        .await;
    assert_eq!(harness.fake.served_full.load(Ordering::SeqCst), 0, "promotion fetches nothing either");
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn explicit_download_beyond_cache_fails_preparation_visibly() {
    let harness = Harness::new().await;
    let video = Asset::new("huge.mp4", "video/mp4");
    harness.fake.add_asset(&video, AssetMode::Serve);
    harness.fake.set_manifest(stream_manifest(harness.screen, 1, &video, 200_000, "download"));
    let mut config = harness.config();
    config.cas.limit_bytes = 8_000;
    let player = harness.start_killable(config, Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::AcceptOnly).await;
    let binding = harness.binding();
    // Explicit `download` never falls back to streaming: preparation fails
    // with a typed reason, and nothing becomes pending.
    let reason = player.prepared_as(&binding, "failed").await;
    assert_eq!(reason.as_deref(), Some("media_cache_too_small"));
    assert!(player.stage(&binding, Stage::Pending).await.is_none());
    assert!(player.stage(&binding, Stage::Active).await.is_none());
    wait_until("cache capacity error in the heartbeat", || async {
        heartbeat(&player.context).await["lastSynchronizationError"] == "media_cache_too_small"
    })
    .await;
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn origin_that_ignores_ranges_is_rejected_not_replayed() {
    let harness = Harness::new().await;
    let video = Asset::new("flat.mp4", "video/mp4");
    const CLAIMED: usize = 200_000;
    harness.fake.add_asset(&video, AssetMode::IgnoreRange);
    harness.fake.set_manifest(stream_manifest(harness.screen, 1, &video, CLAIMED, "automatic"));
    let mut config = harness.config();
    config.cas.limit_bytes = 8_000;
    let player = harness.start_killable(config, Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    // Preparation still succeeds (streams never fetch); the read fails
    // because a 200 is not the exact 206 the grant requires.
    wait_for("the stream activation", || renderer.last().filter(|a| shows_sized(a, &video, CLAIMED as u64))).await;
    let token = activation_capability(&renderer.last().unwrap());
    let (reply, payload) =
        media_ask(&player, json!({"op": "read", "capability": token, "offset": 0, "length": 16})).await;
    assert_eq!(reply, json!({"status": "denied", "reason": "range_rejected"}));
    assert!(payload.is_empty());
    renderer.stop();
    player.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unavailable_stream_keeps_the_committed_manifest() {
    let harness = Harness::new().await;
    let image = Asset::new("stable.png", "image/png");
    let video = Asset::new("fragile.mp4", "video/mp4");
    const CLAIMED: usize = 200_000;
    let mut config = harness.config();
    config.cas.limit_bytes = 8_000;
    // v1 commits an ordinary cached image first.
    harness.fake.add_asset(&image, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 1, &[&image]));
    let player = harness.start_killable(config, Environment::default()).await;
    let renderer = FakeRenderer::connect(&player.socket, Evidence::Auto).await;
    let binding = harness.binding();
    wait_until("v1 promotion", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 1)
    })
    .await;
    // v2 streams; it activates and promotes without downloading.
    harness.fake.add_asset(&video, AssetMode::Stream(CLAIMED));
    harness.fake.set_manifest(stream_manifest(harness.screen, 2, &video, CLAIMED, "automatic"));
    player.push();
    wait_until("the pending v2", || async {
        player.stage(&binding, Stage::Pending).await.is_some_and(|m| m.version == 2)
    })
    .await;
    item_boundary(&renderer).await;
    wait_for("the v2 activation", || renderer.last().filter(|a| shows_sized(a, &video, CLAIMED as u64))).await;
    wait_until("v2 promotion", || async {
        player.stage(&binding, Stage::Active).await.is_some_and(|m| m.version == 2)
    })
    .await;
    let full_before = harness.fake.served_full.load(Ordering::SeqCst);
    let activations = renderer.activation_count();
    // The origin loses the variant mid-playback: reads fail typed, and
    // the committed manifest stands — no rollback, no repair loop, no
    // re-activation.
    harness.fake.set_mode(&video, AssetMode::Missing);
    let token = activation_capability(&renderer.last().unwrap());
    let (reply, payload) =
        media_ask(&player, json!({"op": "read", "capability": token, "offset": 0, "length": 16})).await;
    assert_eq!(reply, json!({"status": "denied", "reason": "origin_not_found"}));
    assert!(payload.is_empty());
    settle().await;
    assert_eq!(player.stage(&binding, Stage::Active).await.unwrap().version, 2);
    assert_eq!(harness.fake.served_full.load(Ordering::SeqCst), full_before, "no repair download is attempted");
    assert_eq!(renderer.activation_count(), activations, "the renderer is not re-driven");
    renderer.stop();
    player.stop().await;
}

// ------------------------------------------------------------ AirPlay Present (docs/tilecast-edge-airplay.md)

use edge_protocol::airplay::{ControlEvent, ControlRequest, SessionId as AirplaySession, encode_line};
use edge_state::repo::external_presentation::{self as airplay_store, ExternalPresentation, SessionState};

const AIRPLAY_SESSION: &str = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

/// The `tilecast-airplay` supervisor over its real control socket and line
/// protocol, with UxPlay faked: `probe`, `start` (answered `advertising`
/// unless `refuse_start`), and `stop`. The test sends sender events.
struct FakeSupervisor {
    requests: Arc<Mutex<Vec<ControlRequest>>>,
    current: Arc<Mutex<Option<tokio::sync::mpsc::UnboundedSender<ControlEvent>>>>,
    refuse_start: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

impl FakeSupervisor {
    fn start(path: &Path) -> Self {
        let _ = std::fs::remove_file(path);
        let listener = tokio::net::UnixListener::bind(path).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let current = Arc::new(Mutex::new(None));
        let refuse_start = Arc::new(AtomicBool::new(false));
        let task = tokio::spawn({
            let (requests, current, refuse_start) = (requests.clone(), current.clone(), refuse_start.clone());
            async move {
                loop {
                    let Ok((stream, _)) = listener.accept().await else { return };
                    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<ControlEvent>();
                    *current.lock().unwrap() = Some(tx.clone());
                    let (read, mut write) = stream.into_split();
                    let (requests, refuse_start) = (requests.clone(), refuse_start.clone());
                    tokio::spawn(async move {
                        use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _};
                        let mut lines = tokio::io::BufReader::new(read).lines();
                        loop {
                            tokio::select! {
                                line = lines.next_line() => {
                                    let Ok(Some(line)) = line else { return };
                                    let request = ControlRequest::decode(line.as_bytes()).unwrap();
                                    requests.lock().unwrap().push(request.clone());
                                    let answer = match request {
                                        ControlRequest::Probe {} => ControlEvent::ProbeResult {
                                            uxplay_version: Some(SafeText::new("1.73.7").unwrap()),
                                            avahi_available: true,
                                            limitation: None,
                                        },
                                        ControlRequest::Start { session_id, .. } if refuse_start.load(Ordering::SeqCst) => {
                                            ControlEvent::Failed { session_id, code: ShortToken::new("uxplay_start_failed").unwrap() }
                                        }
                                        ControlRequest::Start { session_id, .. } => ControlEvent::Advertising { session_id },
                                        ControlRequest::Stop { session_id } => ControlEvent::Stopped { session_id },
                                    };
                                    let _ = tx.send(answer);
                                }
                                event = rx.recv() => {
                                    let Some(event) = event else { return };
                                    if write.write_all(&encode_line(&event).unwrap()).await.is_err() {
                                        return;
                                    }
                                }
                            }
                        }
                    });
                }
            }
        });
        Self { requests, current, refuse_start, task }
    }

    fn count(&self, kind: &str) -> usize {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| match request {
                ControlRequest::Start { .. } => kind == "start",
                ControlRequest::Stop { .. } => kind == "stop",
                ControlRequest::Probe {} => kind == "probe",
            })
            .count()
    }

    fn send(&self, event: ControlEvent) {
        let _ = self.current.lock().unwrap().as_ref().unwrap().send(event);
    }

    fn session() -> AirplaySession {
        AirplaySession::new(AIRPLAY_SESSION).unwrap()
    }
}

impl Drop for FakeSupervisor {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn airplay_payload(expires_in_ms: i64) -> Value {
    json!({
        "provider": "airplay", "sessionId": AIRPLAY_SESSION, "role": "single", "phase": "start",
        "targetType": "screen", "targetId": uuid::Uuid::new_v4().to_string(),
        "gatewayScreenId": uuid::Uuid::new_v4().to_string(), "audioScreenId": "",
        "receiverName": "-Lobby \"North\" 'A'", "pin": "7319", "deviceId": "02:5a:00:00:00:01",
        "expiresAt": Timestamp::from_unix_millis(now_ms() + expires_in_ms).unwrap().to_string(),
        "transport": "unicast", "videoPort": 42000, "audioPort": 42002, "destinations": [],
        "multicastAddress": "", "profile": "720p30", "audioMode": "gateway_only"
    })
}

fn external(activation: &PresentationActivate) -> Option<(bool, Option<String>)> {
    match &activation.presentation {
        PresentationDocument::ExternalPresentation { connected, source_id, session_id, receiver_name, .. } => {
            assert_eq!(session_id.as_str(), AIRPLAY_SESSION);
            assert_eq!(receiver_name.as_str(), "Lobby \"North\" 'A'", "normalized for the -n argument");
            Some((*connected, source_id.as_ref().map(|id| id.as_str().to_owned())))
        }
        _ => None,
    }
}

async fn command_result(harness: &Harness, id: &str) -> Value {
    wait_for("the command result", || harness.fake.results_for(id).into_iter().next()).await
}

async fn airplay_row(player: &Player) -> Option<ExternalPresentation> {
    player.context.db().unwrap().run(|c| airplay_store::get(c)).await.unwrap()
}

/// A renderer that relays AirPlay streams, after the committed presentation.
async fn airplay_renderer(player: &Player, asset: &Asset) -> FakeRenderer {
    let renderer = FakeRenderer::connect_with(
        &player.socket,
        Evidence::Auto,
        &[edge_protocol::ipc::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO],
    )
    .await;
    wait_for("the committed presentation", || renderer.last().filter(|a| shows(a, asset))).await;
    renderer
}

/// Prepare, sender connect and disconnect, redelivery, and stop: the session
/// outranks signage, holds a revocable stream grant, keeps its secrets out of
/// the heartbeat, and a stop returns to the current signage.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn airplay_present_outranks_signage_and_a_stop_returns_to_it() {
    let harness = Harness::new().await;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    renderer.stop();
    let renderer = airplay_renderer(&player, &asset).await;

    let group = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), {
        let mut payload = airplay_payload(3_600_000);
        payload["role"] = json!("gateway");
        payload
    });
    assert_eq!(command_result(&harness, &group).await["code"], "airplay_group_unsupported");

    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    let result = command_result(&harness, &prepare).await;
    assert_eq!((result["success"].as_bool(), result["code"].as_str()), (Some(true), Some("airplay_started")));
    let ready = wait_for("the ready page", || renderer.last().filter(|a| external(a).is_some())).await;
    let (connected, source) = external(&ready).unwrap();
    assert!(!connected);
    let source = source.expect("a stream grant for a renderer with the feature");
    assert!(player.context.media_registry.lock().unwrap().present_active());
    assert_eq!(supervisor.count("start"), 1);
    assert_eq!(airplay_row(&player).await.unwrap().state, SessionState::Started);
    let beat = heartbeat(&player.context).await;
    assert_eq!(beat["externalPresentationState"], "waiting");
    assert_eq!(beat["airplaySupported"], true);
    assert_eq!(beat["airplayGroupSupported"], false);
    assert_eq!(beat["airplayDecoder"], "avdec_h264");
    assert_eq!(beat["airplayMaxProfile"], "720p30");
    let text = beat.to_string();
    assert!(!text.contains("7319") && !text.contains("02:5a:00"), "no secret in the heartbeat");

    supervisor.send(ControlEvent::ClientConnected { session_id: FakeSupervisor::session() });
    wait_for("the mirrored stream", || renderer.last().filter(|a| external(a) == Some((true, Some(source.clone())))))
        .await;
    supervisor.send(ControlEvent::ClientDisconnected { session_id: FakeSupervisor::session() });
    wait_for("the ready page again", || renderer.last().filter(|a| external(a).is_some_and(|(c, _)| !c))).await;

    // A redelivered prepare (a new delivery of the same session) changes nothing.
    let again = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &again).await["code"], "airplay_started");
    assert_eq!(supervisor.count("start"), 1, "no second UxPlay start");

    let stop = harness.fake.offer("stop_airplay_session", uuid::Uuid::new_v4(), json!({"sessionId": AIRPLAY_SESSION}));
    assert_eq!(command_result(&harness, &stop).await["code"], "airplay_stopped");
    wait_for("signage again", || renderer.last().filter(|a| shows(a, &asset))).await;
    assert!(!player.context.media_registry.lock().unwrap().present_active(), "the grant is revoked");
    assert!(airplay_row(&player).await.is_none(), "the PIN and device ID are deleted with the row");
    assert_eq!(supervisor.count("stop"), 1);
    let beat = heartbeat(&player.context).await;
    assert_eq!(beat["externalPresentationState"], "none");
    assert_eq!(beat["externalPresentationSessionId"], AIRPLAY_SESSION);
    let stop = harness.fake.offer("stop_airplay_session", uuid::Uuid::new_v4(), json!({"sessionId": AIRPLAY_SESSION}));
    assert_eq!(command_result(&harness, &stop).await["code"], "airplay_already_stopped");
    renderer.stop();
    player.stop().await;
}

/// The renderer reports that its relay failed: mirrored video can no longer
/// reach the screen, so the session ends with a stable reason and signage
/// returns. A healthy tick, or another degraded reason, changes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_airplay_session_ends_when_the_renderer_reports_a_failed_relay() {
    use edge_protocol::ipc::event::{HealthState, RendererHealth};
    let health = |state, reason: Option<&str>| {
        Event::RendererHealth(RendererHealth {
            state,
            reason_code: reason.map(|reason| ShortToken::new(reason).unwrap()),
            web_process_terminations: 0,
            resident_bytes: None,
        })
    };
    let harness = Harness::new().await;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    renderer.stop();
    let renderer = airplay_renderer(&player, &asset).await;
    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &prepare).await["code"], "airplay_started");
    wait_for("the ready page", || renderer.last().filter(|a| external(a).is_some_and(|(_, source)| source.is_some())))
        .await;

    // Nothing that is not a relay fault ends the session.
    renderer.client.send_event(health(HealthState::Healthy, None)).await.unwrap();
    renderer.client.send_event(health(HealthState::Degraded, Some("web_process_terminated"))).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(airplay_row(&player).await.unwrap().state, SessionState::Started);
    assert_eq!(supervisor.count("stop"), 0);

    renderer
        .client
        .send_event(health(HealthState::Degraded, Some(edge_protocol::ipc::HEALTH_EXTERNAL_PRESENTATION_UNAVAILABLE)))
        .await
        .unwrap();
    wait_for("signage again", || renderer.last().filter(|a| shows(a, &asset))).await;
    wait_for("the stop", || (supervisor.count("stop") == 1).then_some(())).await;
    assert!(airplay_row(&player).await.is_none(), "the row goes with the session");
    assert!(!player.context.media_registry.lock().unwrap().present_active(), "the grant is revoked");
    assert_eq!(heartbeat(&player.context).await["externalPresentationState"], "none");
    renderer.stop();
    player.stop().await;
}

/// AirPlay is a per-screen beta: healthy dependencies stay blocked by default,
/// a Player-config revision enables it without a restart, and disabling it
/// again stops an active receiver.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_airplay_beta_switch_applies_live_and_stops_an_active_session_when_disabled() {
    let mut harness = Harness::new().await;
    harness.airplay_qualified = false;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    renderer.stop();
    let _renderer = airplay_renderer(&player, &asset).await;
    let binding = harness.binding();

    let blocked = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    let result = command_result(&harness, &blocked).await;
    assert_eq!(result["code"], "airplay_not_ready");
    assert!(result["message"].as_str().unwrap().contains("beta feature"), "{result}");
    assert_eq!(supervisor.count("start"), 0, "the receiver stays off until this screen opts into the beta");

    let beat = heartbeat(&player.context).await;
    assert_eq!(beat["airplaySupported"], false);
    assert_eq!(beat["airplayBetaEnabled"], false);
    assert!(beat["airplayLimitation"].as_str().unwrap().contains("beta feature"), "{beat}");
    assert_eq!(beat["airplayUxPlayInstalled"], true, "the probe's diagnostics stay visible");
    assert_eq!(beat["airplayAvahiAvailable"], true);
    assert_eq!(beat["airplayDecoder"], "avdec_h264");

    let capability = tilecastd::airplay::capability(&player.context).await.unwrap();
    assert_eq!(capability.state, edge_protocol::capability::CapabilityState::Blocked);
    assert_eq!(capability.reason_code.as_ref().map(|code| code.as_str()), Some("beta_disabled"));

    harness.fake.set_config(json!({
        "schemaVersion": 1,
        "configRevision": 2,
        "features": {"airplayBetaEnabled": true}
    }));
    player.push();
    wait_until("the AirPlay beta setting", || async { accepted_revision(&player, &binding).await == Some(2) }).await;
    wait_until("AirPlay offered", || async { heartbeat(&player.context).await["airplaySupported"] == true }).await;
    assert_eq!(heartbeat(&player.context).await["airplayBetaEnabled"], true);

    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    let started = command_result(&harness, &prepare).await;
    assert_eq!(started["code"], "airplay_started", "{started}");
    assert_eq!(supervisor.count("start"), 1);

    harness.fake.set_config(json!({
        "schemaVersion": 1,
        "configRevision": 3,
        "features": {"airplayBetaEnabled": false}
    }));
    player.push();
    wait_until("the disabled AirPlay beta setting", || async { accepted_revision(&player, &binding).await == Some(3) })
        .await;
    wait_for("AirPlay stopped after the beta was disabled", || (supervisor.count("stop") == 1).then_some(())).await;
    let beat = heartbeat(&player.context).await;
    assert_eq!(beat["airplaySupported"], false);
    assert_eq!(beat["airplayBetaEnabled"], false);
    // The Stop is recorded before the actor deletes the row, so wait for the delete.
    wait_until("the AirPlay session row removed", || async { airplay_row(&player).await.is_none() }).await;
    player.stop().await;
}

/// A receiver that cannot start ends the session and leaves no row.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_airplay_receiver_that_fails_to_start_leaves_nothing_behind() {
    let harness = Harness::new().await;
    let asset = Asset::new("lobby", "image/png");
    let (player, renderer) = harness.committed(&asset, 3).await;
    renderer.stop();
    let renderer = airplay_renderer(&player, &asset).await;
    // No supervisor is listening.
    let missing = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    let result = command_result(&harness, &missing).await;
    assert_eq!(result["code"], "airplay_not_ready");
    assert_eq!(result["message"], "The Tilecast Edge AirPlay receiver service is unavailable.");
    assert_eq!(heartbeat(&player.context).await["airplaySupported"], false);

    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    supervisor.refuse_start.store(true, Ordering::SeqCst);
    let refused = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &refused).await["code"], "uxplay_start_failed");
    assert!(airplay_row(&player).await.is_none());
    assert!(!player.context.media_registry.lock().unwrap().present_active());
    wait_for("signage", || renderer.last().filter(|a| shows(a, &asset))).await;
    renderer.stop();
    player.stop().await;
}

fn stored(state: SessionState, expires_in_ms: i64) -> ExternalPresentation {
    ExternalPresentation {
        session_id: AIRPLAY_SESSION.into(),
        receiver_name: "Lobby \"North\" 'A'".into(),
        pin: "7319".into(),
        device_id: "02:5a:00:00:00:01".into(),
        profile: "720p30".into(),
        audio_mode: "none".into(),
        presentation_network_id: None,
        expires_at_ms: now_ms() + expires_in_ms,
        state,
        stop_reason: matches!(state, SessionState::Stopping).then(|| "remote_stop".to_owned()),
    }
}

/// Review rule 6: every durable transition, interrupted by a crash. A row
/// written by prepare or start resumes; a stop that began finishes; an
/// expired row is deleted; a killed daemon resumes its running session.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn airplay_sessions_resume_finish_or_expire_after_a_crash() {
    for (state, expires_in_ms, resumes) in [
        (SessionState::Prepared, 3_600_000, true),
        (SessionState::Started, 3_600_000, true),
        (SessionState::Stopping, 3_600_000, false),
        (SessionState::Started, -1_000, false),
    ] {
        let harness = Harness::new().await;
        let asset = Asset::new("lobby", "image/png");
        let (player, renderer) = harness.committed(&asset, 3).await;
        renderer.stop();
        player.stop().await;
        let row = stored(state, expires_in_ms);
        let db = StateDb::open(harness.dir.path().join("state/state.db"), OpenOptions::default()).unwrap();
        db.run_blocking(move |c| airplay_store::put(c, &row, now_ms())).unwrap();
        drop(db);

        let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
        let player = harness.start().await;
        let renderer = FakeRenderer::connect_with(
            &player.socket,
            Evidence::Auto,
            &[edge_protocol::ipc::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO],
        )
        .await;
        if resumes {
            wait_for("the resumed session", || renderer.last().filter(|a| external(a).is_some())).await;
            assert_eq!(supervisor.count("start"), 1, "{state:?}");
            wait_until("the resumed row", || async {
                airplay_row(&player).await.is_some_and(|row| row.state == SessionState::Started)
            })
            .await;
        } else {
            wait_for("signage", || renderer.last().filter(|a| shows(a, &asset))).await;
            wait_until("the row is gone", || async { airplay_row(&player).await.is_none() }).await;
            assert_eq!(supervisor.count("start"), 0, "{state:?}");
            assert!(renderer.last().is_some_and(|a| external(&a).is_none()));
        }
        renderer.stop();
        player.stop().await;
    }

    // A daemon killed during a session resumes it from the row alone.
    let harness = Harness::new().await;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let asset = Asset::new("lobby", "image/png");
    harness.fake.add_asset(&asset, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&asset]));
    let player = harness.start_killable(harness.config(), Environment::default()).await;
    let renderer = airplay_renderer(&player, &asset).await;
    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &prepare).await["code"], "airplay_started");
    renderer.stop();
    player.kill();
    let player = harness.start().await;
    let renderer = airplay_renderer_after_crash(&player).await;
    wait_for("the resumed session", || renderer.last().filter(|a| external(a).is_some())).await;
    assert_eq!(supervisor.count("start"), 2, "UxPlay starts again after the crash");
    renderer.stop();
    player.stop().await;
}

async fn airplay_renderer_after_crash(player: &Player) -> FakeRenderer {
    FakeRenderer::connect_with(
        &player.socket,
        Evidence::Auto,
        &[edge_protocol::ipc::RENDERER_FEATURE_EXTERNAL_PRESENTATION_VIDEO],
    )
    .await
}

/// A takeover outranks AirPlay: it ends the session (UxPlay stopped, grant
/// revoked, row deleted) and shows, and no new session starts under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_takeover_ends_an_airplay_session_and_refuses_a_new_one() {
    let harness = Harness::new().await;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let first = Asset::new("first", "image/png");
    let (player, renderer) = harness.committed(&first, 3).await;
    renderer.stop();
    let renderer = airplay_renderer(&player, &first).await;
    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &prepare).await["code"], "airplay_started");
    wait_for("the ready page", || renderer.last().filter(|a| external(a).is_some())).await;

    let urgent = Asset::new("urgent", "image/png");
    harness.fake.add_asset(&urgent, AssetMode::Serve);
    let takeover_playlist = uuid::Uuid::new_v4().to_string();
    harness.fake.set_manifest(with(manifest(harness.screen, 4, &[&first, &urgent]), |m| {
        m["playlist"]["items"] = json!([first.item(uuid::Uuid::new_v4())]);
        m["playlists"] = json!([{"id": takeover_playlist, "revision": 1, "name": "Alert",
            "items": [urgent.item(uuid::Uuid::new_v4())]}]);
        m["takeover"] = json!({"id": uuid::Uuid::new_v4().to_string(), "playlistId": takeover_playlist,
            "activatedAt": Timestamp::from_unix_millis(now_ms() - 60_000).unwrap().to_string(),
            "expiresAt": Timestamp::from_unix_millis(now_ms() + 3_600_000).unwrap().to_string()});
    }));
    player.push();
    wait_for("the takeover", || renderer.last().filter(|a| shows(a, &urgent))).await;
    wait_until("the session ended", || async { airplay_row(&player).await.is_none() }).await;
    wait_until("UxPlay stopped", || async { supervisor.count("stop") == 1 }).await;
    assert!(!player.context.media_registry.lock().unwrap().present_active());

    let refused = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &refused).await["code"], "emergency_takeover_active");
    assert_eq!(supervisor.count("start"), 1);
    renderer.stop();
    player.stop().await;
}

/// Expiry is enforced on the wall clock as well as the monotonic one: a
/// clock correction past `expiresAt` ends the session at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_airplay_session_ends_when_the_wall_clock_passes_its_expiry() {
    let harness = Harness::new().await;
    let supervisor = FakeSupervisor::start(&harness.dir.path().join("airplay.sock"));
    let asset = Asset::new("lobby", "image/png");
    harness.fake.add_asset(&asset, AssetMode::Serve);
    harness.fake.set_manifest(manifest(harness.screen, 3, &[&asset]));
    let clock = Arc::new(SteppedClock::default());
    let environment = Environment { clock: clock.clone(), ..Environment::default() };
    let player = harness.start_killable(harness.config(), environment).await;
    let renderer = airplay_renderer(&player, &asset).await;
    let prepare = harness.fake.offer("prepare_airplay_session", uuid::Uuid::new_v4(), airplay_payload(3_600_000));
    assert_eq!(command_result(&harness, &prepare).await["code"], "airplay_started");
    wait_for("the ready page", || renderer.last().filter(|a| external(a).is_some())).await;
    clock.step(2 * 3_600_000);
    wait_for("signage after expiry", || renderer.last().filter(|a| shows(a, &asset))).await;
    wait_until("the session ended", || async { airplay_row(&player).await.is_none() }).await;
    assert_eq!(supervisor.count("stop"), 1);
    renderer.stop();
    player.stop().await;
}
