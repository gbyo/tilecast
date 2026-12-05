//! `settings.read@1`: the package's own organization settings (manifest
//! version 5). The answer holds non-secret values and the state of each
//! secret field. A secret value never reaches package code: name it in an
//! [`crate::http`] request and the host adds it.
use crate::{CallError, call_json};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::string::String;
use std::vec::Vec;

pub const GET: &str = "settings.read@1/get";

/// The secret state that means an operator has stored a value.
pub const SECRET_SET: &str = "set";

#[derive(Serialize)]
pub(crate) struct Scope<'a> {
    pub(crate) scope: &'a str,
}

/// One settings document.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Settings {
    /// Non-secret values by field key. A field never written holds its
    /// default, or is absent.
    #[serde(default)]
    pub values: Map<String, Value>,
    /// The state of each secret field: `set`, `not_set`, or `needs_value`.
    #[serde(default)]
    pub secrets: BTreeMap<String, String>,
    /// The revision; 0 means the operator has not saved settings yet.
    #[serde(default)]
    pub revision: i64,
}

impl Settings {
    /// A text value, or `None` when the field is absent or not text.
    pub fn string(&self, key: &str) -> Option<&str> {
        self.values.get(key).and_then(Value::as_str)
    }

    /// The text items of a list value. Non-text items are skipped.
    pub fn strings(&self, key: &str) -> Vec<&str> {
        self.values
            .get(key)
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default()
    }

    /// A number value.
    pub fn number(&self, key: &str) -> Option<f64> {
        self.values.get(key).and_then(Value::as_f64)
    }

    /// A boolean value.
    pub fn boolean(&self, key: &str) -> Option<bool> {
        self.values.get(key).and_then(Value::as_bool)
    }

    /// Whether an operator has stored the secret field.
    pub fn secret_is_set(&self, key: &str) -> bool {
        self.secrets.get(key).map(String::as_str) == Some(SECRET_SET)
    }
}

/// Reads the organization settings.
pub fn organization() -> Result<Settings, CallError> {
    call_json(GET, &Scope { scope: "organization" })
}
