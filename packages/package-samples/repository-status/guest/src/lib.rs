//! Repository Status: a sample Package API v5 guest.
//!
//! The `refresh` background job reads the package's organization settings,
//! asks the GitHub REST API about each selected repository through the
//! host-owned `github` connection, and writes one row per repository into
//! the package's managed presentation: a Data Source, a Table widget, and
//! a playlist that plays on every Player.
//!
//! The guest never holds the access token. A request names the `token`
//! secret field and the host adds the `Authorization` header. Each answer
//! is kept with its ETag in `storage.kv@1`, so the next refresh sends a
//! conditional request and an unchanged repository costs no rate limit.

use std::slice;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilecast_package_guest::{CallError, DomainError, HostError, host_io, http, managed, settings, storage};

const JOB: &[u8] = b"refresh";
/// The package's own Data Source contribution, qualified with the package ID.
const DATA_SOURCE: &str = "example.repository-status.repositories";
const MAX_REPOSITORIES: usize = 6;
/// A job has 30 seconds. Rows not refreshed within this budget keep their
/// last answer.
const BUDGET_MS: u64 = 20_000;
const API_VERSION: &str = "2026-03-10";

#[unsafe(no_mangle)]
pub extern "C" fn run_job(in_ptr: u32, in_len: u32) -> i32 {
    // SAFETY: the host framed exactly in_len input bytes at in_ptr for this
    // call. Copy them before anything else runs.
    let job = unsafe { slice::from_raw_parts(in_ptr as *const u8, in_len as usize) }.to_vec();
    if job != JOB {
        return -1;
    }
    match refresh() {
        Ok(()) => 0,
        Err(_) => -1,
    }
}

/// The package ships no Studio UI; the host never calls this export.
#[unsafe(no_mangle)]
pub extern "C" fn handle_ui_request(_in_ptr: u32, _in_len: u32, _out_ptr: u32, _out_cap: u32) -> i32 {
    -1
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Row {
    repository: String,
    build: String,
    release: String,
    issues: i64,
}

fn refresh() -> Result<(), CallError> {
    let config = settings::organization()?;
    // Until an operator chooses a connection and repositories, there is
    // nothing to do. The job succeeds so the scheduler does not back off.
    let Some(connection) = config.string("github") else {
        return Ok(());
    };
    let repositories: Vec<&str> = config
        .strings("repositories")
        .into_iter()
        .filter(|name| valid_repository(name))
        .take(MAX_REPOSITORIES)
        .collect();
    if repositories.is_empty() {
        return Ok(());
    }
    let client = Client { connection, authenticated: config.secret_is_set("token") };
    let started = host_io::wall_now_ms();
    let mut rows = Vec::with_capacity(repositories.len());
    for repository in repositories {
        let fresh = host_io::wall_now_ms().saturating_sub(started) < BUDGET_MS;
        rows.push(client.status(repository, fresh)?);
    }
    publish(&rows)
}

/// owner/name with the characters GitHub allows.
fn valid_repository(name: &str) -> bool {
    let mut parts = name.split('/');
    let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let allowed = |part: &str| {
        !part.is_empty()
            && part.len() <= 100
            && part != "."
            && part != ".."
            && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };
    name.len() <= 100 && allowed(owner) && allowed(repo)
}

struct Client<'a> {
    connection: &'a str,
    authenticated: bool,
}

/// One cached answer: the provider's ETag and the fields the job reads.
#[derive(Serialize, Deserialize)]
struct Cached {
    etag: String,
    data: Value,
}

enum Answer {
    Found(Value),
    Missing,
}

impl Client<'_> {
    fn status(&self, repository: &str, fresh: bool) -> Result<Row, CallError> {
        let mut row =
            Row { repository: repository.to_string(), build: String::new(), release: String::new(), issues: 0 };
        let details = match self.read(&format!("r/{repository}"), &format!("/repos/{repository}"), fresh, |body| {
            json!({
                "defaultBranch": body["default_branch"],
                "openIssues": body["open_issues_count"],
                "archived": body["archived"],
            })
        }) {
            Ok(Answer::Found(details)) => details,
            Ok(Answer::Missing) => {
                row.build = "not found".into();
                return Ok(row);
            }
            Err(error) => return unavailable(row, error),
        };
        row.issues = details["openIssues"].as_i64().unwrap_or(0);
        if details["archived"].as_bool() == Some(true) {
            row.build = "archived".into();
        } else if let Some(branch) = details["defaultBranch"].as_str() {
            let path = format!("/repos/{repository}/actions/runs?branch={}&per_page=1", query_escape(branch));
            row.build = match self.read(&format!("a/{repository}"), &path, fresh, |body| {
                let run = &body["workflow_runs"][0];
                json!({"status": run["status"], "conclusion": run["conclusion"]})
            }) {
                Ok(Answer::Found(run)) => build_label(&run),
                Ok(Answer::Missing) => "none".into(),
                Err(error) => return unavailable(row, error),
            };
        }
        row.release = match self.read(
            &format!("l/{repository}"),
            &format!("/repos/{repository}/releases/latest"),
            fresh,
            |body| json!({"tag": body["tag_name"]}),
        ) {
            Ok(Answer::Found(release)) => release["tag"].as_str().unwrap_or_default().to_string(),
            Ok(Answer::Missing) => "none".into(),
            Err(error) => return unavailable(row, error),
        };
        Ok(row)
    }

    /// Reads one resource. With `fresh`, it sends a conditional request when
    /// a cached answer exists; without, it answers the cached data alone.
    fn read(&self, key: &str, path: &str, fresh: bool, keep: impl Fn(&Value) -> Value) -> Result<Answer, CallError> {
        let cached: Option<Cached> = storage::get(key)?.and_then(|bytes| serde_json::from_slice(&bytes).ok());
        if !fresh {
            return Ok(cached.map(|item| Answer::Found(item.data)).unwrap_or(Answer::Missing));
        }
        let mut request = http::Request::get(self.connection, path)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", API_VERSION)
            .header("User-Agent", "tilecast-repository-status");
        if self.authenticated {
            request = request.secret_header("Authorization", "token", "Bearer ");
        }
        if let Some(item) = &cached {
            request = request.header("If-None-Match", &item.etag);
        }
        let response = http::send(&request)?;
        match response.status {
            304 => Ok(cached.map(|item| Answer::Found(item.data)).unwrap_or(Answer::Missing)),
            200 => {
                let body: Value = serde_json::from_slice(&response.body).map_err(|_| provider("invalid_body"))?;
                let data = keep(&body);
                if let Some(etag) = response.header("ETag") {
                    let item = Cached { etag: etag.to_string(), data: data.clone() };
                    if let Ok(bytes) = serde_json::to_vec(&item) {
                        storage::set(key, &bytes)?;
                    }
                }
                Ok(Answer::Found(data))
            }
            404 => Ok(Answer::Missing),
            401 => Err(provider("unauthorized")),
            403 | 429 => Err(provider("rate_limited")),
            _ => Err(provider("provider_error")),
        }
    }
}

fn provider(code: &str) -> CallError {
    CallError::Domain(DomainError { code: code.to_string(), message: String::new() })
}

/// A provider failure marks the row and keeps the job running. A host
/// refusal (the package was removed or changed) stops the job.
fn unavailable(mut row: Row, error: CallError) -> Result<Row, CallError> {
    match error {
        CallError::Host(HostError::NoGrant | HostError::NoOperation) => Err(error),
        CallError::Domain(error) if error.code == "unauthorized" => {
            row.build = "check access token".into();
            Ok(row)
        }
        CallError::Domain(error) if error.code == "rate_limited" => {
            row.build = "rate limited".into();
            Ok(row)
        }
        _ => {
            row.build = "unavailable".into();
            Ok(row)
        }
    }
}

fn build_label(run: &Value) -> String {
    match (run["status"].as_str(), run["conclusion"].as_str()) {
        (None, _) => "none".into(),
        (Some("completed"), Some("success")) => "passing".into(),
        (Some("completed"), Some("failure" | "timed_out" | "startup_failure")) => "failing".into(),
        (Some("completed"), Some(other)) => other.replace('_', " "),
        (Some("completed"), None) => "completed".into(),
        (Some(_), _) => "running".into(),
    }
}

fn query_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn publish(rows: &[Row]) -> Result<(), CallError> {
    let configuration = json!({ "records": rows }).to_string();
    let update = managed::UpdateDataInput {
        configuration: configuration.clone(),
        cached_payload: configuration.clone(),
        cache_category: "repository_status".into(),
        cache_expires_at: String::new(),
    };
    match managed::update_data(&update) {
        Ok(_) => Ok(()),
        // The first refresh creates the presentation.
        Err(CallError::Domain(error)) if error.code == "conflict" => {
            let widget = json!({
                "heading": "Repository status",
                "showHeader": true,
                "maximumRows": MAX_REPOSITORIES,
                "columns": [
                    {"field": "repository", "label": "Repository", "align": "left"},
                    {"field": "build", "label": "Build", "align": "left"},
                    {"field": "release", "label": "Latest release", "align": "left"},
                    {"field": "issues", "label": "Open issues", "align": "right"}
                ]
            });
            managed::ensure(&managed::EnsureInput {
                name: "Repository status".into(),
                description: "GitHub repository status from the Repository Status package.".into(),
                data_source_provider: DATA_SOURCE.into(),
                data_source_configuration: configuration.clone(),
                cached_payload: configuration,
                cache_category: "repository_status".into(),
                cache_expires_at: String::new(),
                widget_provider: "table".into(),
                widget_configuration: widget.to_string(),
            })
            .map(|_| ())
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_names_are_owner_and_name() {
        assert!(valid_repository("gbyo/tilecast"));
        assert!(valid_repository("a-b_c.d/e.f"));
        for bad in ["gbyo", "gbyo/tilecast/x", "../x", "a/..", "a/b?c", "a/b c", "/x", "x/"] {
            assert!(!valid_repository(bad), "{bad}");
        }
    }

    #[test]
    fn build_labels_read_the_latest_run() {
        assert_eq!(build_label(&json!({"status": "completed", "conclusion": "success"})), "passing");
        assert_eq!(build_label(&json!({"status": "completed", "conclusion": "failure"})), "failing");
        assert_eq!(build_label(&json!({"status": "completed", "conclusion": "action_required"})), "action required");
        assert_eq!(build_label(&json!({"status": "in_progress", "conclusion": null})), "running");
        assert_eq!(build_label(&json!({"status": null})), "none");
    }

    #[test]
    fn branch_names_are_escaped() {
        assert_eq!(query_escape("main"), "main");
        assert_eq!(query_escape("release/1.x"), "release%2F1.x");
        assert_eq!(query_escape("a&b=c"), "a%26b%3Dc");
    }
}
