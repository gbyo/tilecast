//! `http.fetch@1`: requests through a connection the package declares
//! (manifest version 5). The host owns the destination, the credentials,
//! and every network rule: the request goes only to the connection's
//! declared HTTPS hosts, with a declared method and no body, and the
//! response body is bounded by the declaration. A header may name a secret
//! settings field; the host reads the secret and adds the header, so the
//! value never enters guest memory.
use crate::{CallError, call_envelope, parse_envelope};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;
use std::string::String;
use std::vec::Vec;

pub const REQUEST: &str = "http.fetch@1/request";

/// The largest response body a package connection may declare.
pub const MAX_PACKAGE_RESPONSE_BYTES: usize = 1 << 20;
const ENCODED_BODY_BYTES: usize = MAX_PACKAGE_RESPONSE_BYTES.div_ceil(3) * 4;
// JSON may escape one header byte as six; responses carry at most 64 KiB of
// headers. The room equals the Server's http.fetch answer room.
const ANSWER_ROOM: usize = 6 * (64 << 10) + (8 << 10);
/// The answer buffer for a package request.
pub const MAX_ANSWER_BYTES: usize = ENCODED_BODY_BYTES + ANSWER_ROOM;
/// The input bound for a package request: a URL and headers, no body.
pub const MAX_REQUEST_BYTES: usize = 6 * ((16 << 10) + (8 << 10)) + (8 << 10);

/// A reference to one secret settings field. The host formats the header
/// value as `prefix + secret + suffix`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SecretRef {
    pub scope: String,
    pub key: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub prefix: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub suffix: String,
}

/// One request header: a plain value or a secret reference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Header {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret: Option<SecretRef>,
}

/// One request. `connection` is the ID of a connection record, which an
/// operator chose in a `connection` settings field.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Request {
    pub connection: String,
    pub method: String,
    /// A path and query joined to the connection's origin, or an absolute
    /// URL on one of its declared hosts.
    pub url: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub headers: Vec<Header>,
}

impl Request {
    /// A GET request.
    pub fn get(connection: &str, url: &str) -> Self {
        Request { connection: connection.into(), method: "GET".into(), url: url.into(), headers: Vec::new() }
    }

    /// Adds a plain header.
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push(Header { name: name.into(), value: Some(value.into()), secret: None });
        self
    }

    /// Adds a header whose value the host builds from an organization
    /// secret field: `prefix + secret`.
    pub fn secret_header(mut self, name: &str, key: &str, prefix: &str) -> Self {
        self.headers.push(Header {
            name: name.into(),
            value: None,
            secret: Some(SecretRef {
                scope: "organization".into(),
                key: key.into(),
                prefix: prefix.into(),
                suffix: String::new(),
            }),
        });
        self
    }
}

/// One response.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct Response {
    pub status: u16,
    /// Safe response headers by canonical name.
    #[serde(default)]
    pub headers: BTreeMap<String, Vec<String>>,
    #[serde(default, deserialize_with = "base64_body")]
    pub body: Vec<u8>,
}

impl Response {
    /// Whether the status is 2xx.
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// The first value of a header, matched without case.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .and_then(|(_, values)| values.first())
            .map(String::as_str)
    }
}

fn base64_body<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
    let encoded: Option<String> = Option::deserialize(deserializer)?;
    match encoded {
        None => Ok(Vec::new()),
        Some(text) => STANDARD.decode(text).map_err(serde::de::Error::custom),
    }
}

/// Encodes a request. Pure: unit-tested on the host.
pub fn encode(request: &Request) -> Result<Vec<u8>, CallError> {
    serde_json::to_vec(request).map_err(|_| CallError::Envelope)
}

/// Parses an answer envelope. Pure: unit-tested on the host.
pub fn decode(envelope: &[u8]) -> Result<Response, CallError> {
    parse_envelope(envelope)
}

/// Sends one request. A refusal is a domain error with a stable code, such
/// as `origin_not_allowed`, `method_not_declared`, `secret_unavailable`,
/// `connection_unavailable`, `timeout`, or `response_too_large`. A response
/// with any HTTP status is `Ok`.
pub fn send(request: &Request) -> Result<Response, CallError> {
    let input = encode(request)?;
    decode(&call_envelope(REQUEST, &input, MAX_REQUEST_BYTES, MAX_ANSWER_BYTES)?)
}
