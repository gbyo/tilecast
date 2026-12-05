//! `settings.read@1`: the package's own organization settings (manifest
//! version 5). The answer holds non-secret values and the state of each
//! secret field. A secret value never reaches package code: name it in an
//! [`crate::http`] request and the host adds it.
use crate::{CallError, call_json};
use serde::{Deserialize, Deserializer, Serialize};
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
    #[serde(default, deserialize_with = "null_as_default")]
    pub values: Map<String, Value>,
    /// The state of each secret field: `set`, `not_set`, or `needs_value`.
    #[serde(default, deserialize_with = "null_as_default")]
    pub secrets: BTreeMap<String, String>,
    /// The revision; 0 means the operator has not saved settings yet.
    #[serde(default)]
    pub revision: i64,
}

/// Reads JSON `null` as the default. A package with no secret fields can
/// receive `"secrets": null` from an older Server, and a missing member alone
/// does not cover that.
fn null_as_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_package_without_secret_fields_reads_null_secrets() {
        let settings: Settings =
            serde_json::from_str(r#"{"values":{"notices":["Closed"]},"secrets":null,"revision":2}"#)
                .expect("null secrets decode");
        assert_eq!(settings.strings("notices"), vec!["Closed"]);
        assert!(settings.secrets.is_empty());
        assert_eq!(settings.revision, 2);
    }

    #[test]
    fn null_values_and_missing_members_read_as_empty() {
        let settings: Settings = serde_json::from_str(r#"{"values":null}"#).expect("null values decode");
        assert!(settings.values.is_empty());
        assert!(settings.secrets.is_empty());
        assert_eq!(settings.revision, 0);
    }
}
