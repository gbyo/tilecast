//! `feeds.publish@1`: publish the records of a feed that the package
//! manifest declares (manifest version 6). A feed is one Data Source of the
//! organization, which operators show in their own Widgets and Layouts.
//!
//! A publication replaces every record of the feed. It stops being valid at
//! most 72 hours after it, and a Player shows no expired record even while it
//! is offline, so publish again well before then.
use crate::{CallError, DomainError, MAX_OUTPUT_BYTES, call_envelope, call_json, host_io, parse_envelope};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::string::String;
use time::{Duration, OffsetDateTime, format_description::well_known::Rfc3339};

pub const PUBLISH: &str = "feeds.publish@1/publish";
pub const REVISION: &str = "feeds.publish@1/revision";

/// The largest publish input. It equals the Server's
/// `FeedPublishMaxInputBytes`.
pub const MAX_PUBLISH_BYTES: usize = 640 * 1024;
/// The longest time a publication stays valid.
pub const MAX_VALID_SECONDS: u32 = 72 * 60 * 60;
/// The code of a publication that another one preceded.
pub const CONFLICT: &str = "revision_conflict";

/// One record. The ID is stable for the thing the record describes, and the
/// values use the declared field keys.
#[derive(Debug, Clone, Serialize)]
pub struct Record {
    pub id: String,
    pub values: Map<String, Value>,
}

impl Record {
    pub fn new(id: impl Into<String>) -> Self {
        Record { id: id.into(), values: Map::new() }
    }

    /// Sets one field.
    pub fn set(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.values.insert(key.into(), value.into());
        self
    }
}

/// What the host stored.
#[derive(Debug, Clone, Deserialize)]
pub struct Published {
    /// The revision that the next publication replaces.
    pub revision: i64,
    pub records: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Publish<'a> {
    feed: &'a str,
    replaces: i64,
    records: &'a [Record],
    valid_until: &'a str,
}

#[derive(Serialize)]
struct Feed<'a> {
    feed: &'a str,
}

#[derive(Deserialize)]
struct Revision {
    revision: i64,
}

/// Reads the current revision of a feed. 0 means it has no publication.
pub fn revision(feed: &str) -> Result<i64, CallError> {
    call_json::<_, Revision>(REVISION, &Feed { feed }).map(|answer| answer.revision)
}

/// Publishes the complete record set of a feed, valid for `valid_seconds`
/// from now. A publication that runs at the same time answers [`CONFLICT`];
/// the next run publishes again.
pub fn publish(feed: &str, records: &[Record], valid_seconds: u32) -> Result<Published, CallError> {
    publish_replacing(feed, revision(feed)?, records, valid_seconds)
}

/// Publishes over one exact revision. Read the revision before the data it
/// publishes, so that a slow run never replaces a newer one.
pub fn publish_replacing(
    feed: &str,
    replaces: i64,
    records: &[Record],
    valid_seconds: u32,
) -> Result<Published, CallError> {
    let valid_until = valid_until(host_io::wall_now_ms(), valid_seconds).ok_or_else(invalid_time)?;
    let input = serde_json::to_vec(&Publish { feed, replaces, records, valid_until: &valid_until })
        .map_err(|_| CallError::Envelope)?;
    parse_envelope(&call_envelope(PUBLISH, &input, MAX_PUBLISH_BYTES, MAX_OUTPUT_BYTES)?)
}

fn invalid_time() -> CallError {
    CallError::Domain(DomainError { code: "invalid_input".into(), message: "the validity is not a valid time".into() })
}

/// The time `seconds` after a Unix time in milliseconds, as RFC 3339.
fn valid_until(now_ms: u64, seconds: u32) -> Option<String> {
    let now = OffsetDateTime::from_unix_timestamp(i64::try_from(now_ms / 1000).ok()?).ok()?;
    now.checked_add(Duration::seconds(seconds.min(MAX_VALID_SECONDS).into()))?.format(&Rfc3339).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_publication_names_its_absolute_expiry() {
        assert_eq!(valid_until(1_700_000_000_999, 900).as_deref(), Some("2023-11-14T22:28:20Z"));
        assert_eq!(valid_until(1_700_000_000_000, u32::MAX).as_deref(), Some("2023-11-17T22:13:20Z"));
        assert_eq!(valid_until(u64::MAX, 900), None);
    }

    #[test]
    fn the_input_holds_no_owner_or_instance() {
        let records = [Record::new("lobby").set("name", "Lobby").set("online", true)];
        let input = Publish { feed: "screens", replaces: 3, records: &records, valid_until: "2023-11-14T22:28:20Z" };
        assert_eq!(
            serde_json::to_string(&input).unwrap(),
            r#"{"feed":"screens","replaces":3,"records":[{"id":"lobby","values":{"name":"Lobby","online":true}}],"validUntil":"2023-11-14T22:28:20Z"}"#
        );
    }
}
