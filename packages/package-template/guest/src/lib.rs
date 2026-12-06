//! Notice Board: the starter Tilecast package guest.
//!
//! The `publish` background job reads the notices an operator types in the
//! package's settings and writes them as rows into the package's managed
//! presentation: a Data Source of the package's own `notices` definition, a
//! Table widget, and a playlist that plays on every Player.
//!
//! The guest asks the host for everything. It holds no credentials, opens no
//! sockets, and touches no database; each service it calls is granted in
//! `tilecast.package.json`.

use std::slice;

use serde::Serialize;
use serde_json::json;
use tilecast_package_guest::{CallError, managed, settings};

const JOB: &[u8] = b"publish";
/// The package's own Data Source contribution, qualified with the package ID.
const DATA_SOURCE: &str = "example.notice-board.notices";
const MAX_NOTICES: usize = 10;

#[unsafe(no_mangle)]
pub extern "C" fn run_job(in_ptr: u32, in_len: u32) -> i32 {
    // SAFETY: the host framed exactly in_len input bytes at in_ptr for this
    // call. Copy them before anything else runs.
    let job = unsafe { slice::from_raw_parts(in_ptr as *const u8, in_len as usize) }.to_vec();
    if job != JOB {
        return -1;
    }
    match publish() {
        Ok(()) => 0,
        Err(_) => -1,
    }
}

/// The package ships no Studio UI; the host never calls this export.
#[unsafe(no_mangle)]
pub extern "C" fn handle_ui_request(_in_ptr: u32, _in_len: u32, _out_ptr: u32, _out_cap: u32) -> i32 {
    -1
}

#[derive(Debug, PartialEq, Serialize)]
struct Row {
    notice: String,
}

/// The rows for the configured notices: trimmed, without blanks, at most ten.
fn rows(notices: &[&str]) -> Vec<Row> {
    notices
        .iter()
        .map(|notice| notice.trim())
        .filter(|notice| !notice.is_empty())
        .take(MAX_NOTICES)
        .map(|notice| Row { notice: notice.to_string() })
        .collect()
}

fn publish() -> Result<(), CallError> {
    let config = settings::organization()?;
    let rows = rows(&config.strings("notices"));
    let configuration = json!({ "records": rows }).to_string();
    let update = managed::UpdateDataInput {
        configuration: configuration.clone(),
        cached_payload: configuration.clone(),
        cache_category: "notice_board".into(),
        cache_expires_at: String::new(),
    };
    match managed::update_data(&update) {
        Ok(_) => Ok(()),
        // Until the first run there is no presentation: create it.
        Err(CallError::Domain(error)) if error.code == "conflict" => managed::ensure(&managed::EnsureInput {
            name: "Notice board".into(),
            description: "Notices from the Notice Board package.".into(),
            data_source_provider: DATA_SOURCE.into(),
            data_source_configuration: configuration.clone(),
            cached_payload: configuration,
            cache_category: "notice_board".into(),
            cache_expires_at: String::new(),
            widget_provider: "table".into(),
            widget_configuration: json!({
                "heading": "Notices",
                "showHeader": false,
                "maximumRows": MAX_NOTICES,
                "columns": [{"field": "notice", "label": "Notice", "align": "left"}]
            })
            .to_string(),
        })
        .map(|_| ()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_skip_blank_notices_and_keep_ten() {
        let notices: Vec<String> = (0..12).map(|index| format!("Notice {index}")).collect();
        let mut input: Vec<&str> = vec!["  ", " Library closes at 5 "];
        input.extend(notices.iter().map(String::as_str));
        let rows = rows(&input);
        assert_eq!(rows.len(), MAX_NOTICES);
        assert_eq!(rows[0], Row { notice: "Library closes at 5".into() });
        assert_eq!(rows[9], Row { notice: "Notice 8".into() });
    }

    #[test]
    fn no_notices_publish_an_empty_table() {
        assert!(rows(&[]).is_empty());
    }
}
