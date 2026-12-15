//! Conformance package guest for installed parity.
//!
//! The `conformance` job runs `sequence.json`: the `shared` steps, which
//! the Server suite also runs for a bundled plugin, and then the `package`
//! steps, which prove that `storage.kv@1` and the legacy `kv_get` and
//! `kv_set` imports use one namespace. Each step compares the whole answer.
//! The job answers 0 when every step matches, 100 + the index of the
//! first step that does not match, or -1 for an unknown job or a sequence
//! it cannot read.

use std::slice;

use serde_json::Value;
use tilecast_package_guest::{MAX_INPUT_BYTES, call_envelope, host_io, storage};

const SEQUENCE: &str = include_str!("../../sequence.json");

#[unsafe(no_mangle)]
pub extern "C" fn run_job(in_ptr: u32, in_len: u32) -> i32 {
    // SAFETY: the host framed exactly in_len input bytes at in_ptr for
    // this call. Copy out immediately; nothing else runs first.
    let job = unsafe { slice::from_raw_parts(in_ptr as *const u8, in_len as usize) }.to_vec();
    if job != b"conformance" {
        return -1;
    }
    let Ok(sequence) = serde_json::from_str::<Value>(SEQUENCE) else {
        return -1;
    };
    let steps = ["shared", "package"].iter().filter_map(|part| sequence[*part].as_array()).flatten();
    for (index, step) in steps.enumerate() {
        if !run(step) {
            return 100 + index as i32;
        }
    }
    0
}

fn run(step: &Value) -> bool {
    let key = step["key"].as_str().unwrap_or_default();
    if let Some(operation) = step["operation"].as_str() {
        let Ok(input) = serde_json::to_vec(&step["input"]) else {
            return false;
        };
        let max_input = match operation {
            storage::SET => storage::MAX_VALUE_TRANSPORT_BYTES,
            storage::COMPARE_AND_SET => storage::MAX_COMPARE_TRANSPORT_BYTES,
            _ => MAX_INPUT_BYTES,
        };
        let Ok(envelope) = call_envelope(operation, &input, max_input, storage::MAX_VALUE_TRANSPORT_BYTES) else {
            return false;
        };
        return serde_json::from_slice::<Value>(&envelope).is_ok_and(|answer| answer == step["expect"]);
    }
    match (step["import"].as_str(), step["client"].as_str()) {
        (Some("kv_get"), _) => {
            let expected = step["text"].as_str().map(str::as_bytes);
            host_io::get(key).is_ok_and(|value| value.as_deref() == expected)
        }
        (Some("kv_set"), _) => step["text"].as_str().is_some_and(|text| host_io::set(key, text.as_bytes()).is_ok()),
        (_, Some("roundtrip")) => {
            let size = step["bytes"].as_u64().unwrap_or_default() as usize;
            let value = vec![0xa5u8; size];
            storage::set(key, &value).is_ok()
                && host_io::get(key).is_ok_and(|read| read.as_deref() == Some(value.as_slice()))
                && storage::get(key).is_ok_and(|read| read.as_deref() == Some(value.as_slice()))
                && storage::compare_and_set(key, Some(&value), &value) == Ok(true)
                && storage::delete(key) == Ok(true)
                && storage::get(key) == Ok(None)
        }
        _ => false,
    }
}

/// The package ships no Studio UI.
#[unsafe(no_mangle)]
pub extern "C" fn handle_ui_request(_in_ptr: u32, _in_len: u32, _out_ptr: u32, _out_cap: u32) -> i32 {
    -1
}
