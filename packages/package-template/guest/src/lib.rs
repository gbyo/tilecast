//! Notice Board: the starter Tilecast package guest.
//!
//! The `publish` background job reads the notices an operator types in the
//! package's settings and publishes them as the records of the package's
//! `notices` feed. Operators show the feed in their own table Widgets.
//!
//! The guest asks the host for everything. It holds no credentials, opens no
//! sockets, and touches no database; each service it calls is granted in
//! `tilecast.package.json`.

use std::slice;

use tilecast_package_guest::{CallError, feeds, settings};

const JOB: &[u8] = b"publish";
/// The feed that `tilecast.package.json` declares.
const FEED: &str = "notices";
const MAX_NOTICES: usize = 10;
/// A publication stays valid for one day. The job publishes every five
/// minutes, so a screen shows no notice only after the Server stops
/// publishing for that long.
const VALID_SECONDS: u32 = 24 * 60 * 60;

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

/// The notices to publish: trimmed, without blanks, at most ten.
fn notices<'a>(configured: &[&'a str]) -> Vec<&'a str> {
    configured.iter().map(|notice| notice.trim()).filter(|notice| !notice.is_empty()).take(MAX_NOTICES).collect()
}

/// One record for each notice. The ID names its position, so a changed
/// notice replaces the record in the same place.
fn records(notices: &[&str]) -> Vec<feeds::Record> {
    notices
        .iter()
        .enumerate()
        .map(|(index, notice)| feeds::Record::new(format!("notice-{:02}", index + 1)).set("notice", *notice))
        .collect()
}

/// Publishes every notice. A publication that another run preceded answers a
/// conflict; the next run publishes again.
fn publish() -> Result<(), CallError> {
    let config = settings::organization()?;
    let records = records(&notices(&config.strings("notices")));
    match feeds::publish(FEED, &records, VALID_SECONDS) {
        Err(CallError::Domain(error)) if error.code == feeds::CONFLICT => Ok(()),
        other => other.map(|_| ()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_skip_blanks_and_keep_ten() {
        let configured: Vec<String> = (0..12).map(|index| format!("Notice {index}")).collect();
        let mut input: Vec<&str> = vec!["  ", " Library closes at 5 "];
        input.extend(configured.iter().map(String::as_str));
        let notices = notices(&input);
        assert_eq!(notices.len(), MAX_NOTICES);
        assert_eq!(notices[0], "Library closes at 5");
        assert_eq!(notices[9], "Notice 8");
    }

    #[test]
    fn records_are_numbered_by_position() {
        let records = records(&["Open late", "Quiet floor"]);
        assert_eq!(records.len(), 2);
        assert_eq!(records[1].id, "notice-02");
        assert_eq!(records[1].values["notice"], "Quiet floor");
    }

    #[test]
    fn no_notices_publish_an_empty_feed() {
        assert!(records(&notices(&[])).is_empty());
    }
}
