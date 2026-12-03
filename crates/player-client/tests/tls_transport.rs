//! Exercise the production HTTP and WebSocket connectors against a TLS peer.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures_util::{SinkExt as _, StreamExt as _};
use http_body_util::{BodyExt as _, Full};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use player_client::client::PlayerSocketEvent;
use player_client::download::PlayerDownloadPath;
use player_client::live_stream::encode_live_stream_frame;
use player_client::player_api::PreviewUpload;
use player_client::{DeviceCredential, ServerClient, ServerError};
use player_types::InstallationId;
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use rustls::{NamedGroup, ProtocolVersion, ServerConfig};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::create_response_with_body;
use tokio_tungstenite::tungstenite::protocol::Role;

const JPEG: &[u8] = b"\xff\xd8\xff\xd9";
const MEDIA_PATH: &str = "/api/v1/player/assets/test";

fn identity_body(id: InstallationId) -> String {
    serde_json::json!({"data": {
        "product": "Tilecast", "installationId": id, "organizationName": "TLS test",
        "apiVersion": "v1", "pairingEnabled": true
    }})
    .to_string()
}

async fn serve_request(
    mut request: Request<Incoming>,
    identity: InstallationId,
    credential: DeviceCredential,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let response = match request.uri().path() {
        "/api/v1/system/identity" => {
            assert!(!request.headers().contains_key("authorization"));
            Response::new(Full::new(identity_body(identity).into()))
        }
        path => {
            assert!(request.headers()["authorization"] == credential.authorization_header());
            match path {
                MEDIA_PATH => Response::new(Full::new(Bytes::from_static(JPEG))),
                "/api/v1/player/preview" => {
                    let body = request.into_body().collect().await.expect("preview body").to_bytes();
                    assert!(body.windows(JPEG.len()).any(|part| part == JPEG));
                    Response::new(Full::default())
                }
                "/api/v1/player/socket" => {
                    let response = create_response_with_body(&request, Full::default).expect("WebSocket response");
                    let upgrade = hyper::upgrade::on(&mut request);
                    tokio::spawn(async move {
                        let stream = TokioIo::new(upgrade.await.expect("WebSocket upgrade"));
                        let mut socket = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
                        let hello = socket.next().await.expect("player hello").expect("read hello");
                        let hello: serde_json::Value =
                            serde_json::from_str(hello.to_text().expect("text")).expect("JSON");
                        assert_eq!(hello["type"], "player.hello");
                        let frame = socket.next().await.expect("live frame").expect("read frame");
                        assert!(matches!(frame, Message::Binary(frame) if frame.ends_with(JPEG)));
                        socket.send(Message::Text(r#"{"type":"server.hello"}"#.into())).await.expect("send hello");
                    });
                    response
                }
                _ => panic!("unexpected request path {path}"),
            }
        }
    };
    Ok(response)
}

async fn serve_tls(
    san: &str,
    version: ProtocolVersion,
    group: NamedGroup,
    identity: InstallationId,
    credential: DeviceCredential,
) -> (String, CertificateDer<'static>) {
    let cert = rcgen::generate_simple_self_signed(vec![san.to_owned()]).expect("test certificate");
    let key = PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let root = cert.cert.der().clone();
    let mut provider = rustls::crypto::aws_lc_rs::default_provider();
    if group == NamedGroup::X25519 {
        provider.kx_groups.retain(|candidate| candidate.name() == NamedGroup::X25519);
    }
    let versions =
        if version == ProtocolVersion::TLSv1_3 { &[&rustls::version::TLS13] } else { &[&rustls::version::TLS12] };
    let config = ServerConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(versions)
        .expect("test TLS versions")
        .with_no_client_auth()
        .with_single_cert(vec![root.clone()], key.into())
        .expect("server config");
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let origin = format!("https://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            let credential = credential.clone();
            tokio::spawn(async move {
                let Ok(stream) = acceptor.accept(stream).await else { return };
                let (_, tls) = stream.get_ref();
                assert_eq!(tls.protocol_version(), Some(version));
                assert_eq!(tls.negotiated_key_exchange_group().map(|kx| kx.name()), Some(group));
                let service = service_fn(|request| serve_request(request, identity, credential.clone()));
                let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), service).with_upgrades().await;
            });
        }
    });
    (origin, root)
}

fn test_credential() -> DeviceCredential {
    DeviceCredential::parse(&format!("tc_device_{}.{}", "0".repeat(26), "a".repeat(43))).expect("test credential")
}

#[tokio::test]
async fn https_and_wss_prefer_hybrid_and_work_with_classical_peers() {
    for (version, group) in [
        (ProtocolVersion::TLSv1_3, NamedGroup::X25519MLKEM768),
        (ProtocolVersion::TLSv1_3, NamedGroup::X25519),
        (ProtocolVersion::TLSv1_2, NamedGroup::X25519),
    ] {
        let identity = InstallationId::from_uuid(uuid::Uuid::new_v4());
        let credential = test_credential();
        let (origin, root) = serve_tls("127.0.0.1", version, group, identity, credential.clone()).await;
        let client = ServerClient::with_trust_roots(&origin, &[root], "test-player").expect("client");
        let server = client.verify_installation(identity, credential).await.expect("verify over HTTPS");
        let path = PlayerDownloadPath::parse(MEDIA_PATH).expect("asset path");
        let response = server.get_range(&path, 0, None).await.expect("download over HTTPS");
        assert_eq!(response.bytes().await.expect("media body"), JPEG);
        server
            .post_preview(&PreviewUpload::Image {
                jpeg: JPEG,
                width: 1,
                height: 1,
                captured_at: "2026-01-01T00:00:00Z",
                player_version: "1.0.0",
            })
            .await
            .expect("upload over HTTPS");
        for _ in 0..2 {
            let mut socket = server.player_socket("1.0.0").await.expect("connect over WSS");
            let session = uuid::Uuid::new_v4();
            let frame = encode_live_stream_frame(&session, 1, 1, 1, JPEG).expect("encode frame");
            socket.send_live_stream_frame(frame).await.expect("send live frame over WSS");
            let event =
                tokio::time::timeout(Duration::from_secs(5), socket.next_event()).await.expect("reply deadline");
            assert_eq!(event, Ok(PlayerSocketEvent::Hello));
        }
    }
}

#[tokio::test]
async fn untrusted_and_mismatched_certificates_fail() {
    let identity = InstallationId::from_uuid(uuid::Uuid::new_v4());
    let (origin, _) =
        serve_tls("127.0.0.1", ProtocolVersion::TLSv1_3, NamedGroup::X25519MLKEM768, identity, test_credential()).await;
    let client = ServerClient::new(&origin, "test-player").expect("client");
    assert_eq!(client.identity().await, Err(ServerError::Network));

    let (origin, root) = serve_tls(
        "other.example.test",
        ProtocolVersion::TLSv1_3,
        NamedGroup::X25519MLKEM768,
        identity,
        test_credential(),
    )
    .await;
    let client = ServerClient::with_trust_roots(&origin, &[root], "test-player").expect("client");
    assert_eq!(client.identity().await, Err(ServerError::Network));
}
