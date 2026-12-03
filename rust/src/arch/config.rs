//! Project config `functorial-kit.json` — exact version literal, relative paths.

use crate::core::failure::{Failure, FailureCode};
use serde::Deserialize;

pub const CONFIG_VERSION: &str = "functorial-kit-config.v1";

crate::failure_family! {
    pub enum ConfigFailure: "kit.config" {
        Unreadable = "CONFIG_UNREADABLE",
        BadVersion = "CONFIG_BAD_VERSION",
        Malformed = "CONFIG_MALFORMED",
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KitConfig {
    pub version: String,
    pub core_paths: Vec<String>,
    pub shell_paths: Vec<String>,
    pub test_paths: Vec<String>,
    pub registries_dir: String,
    pub sketches: String,
    #[serde(default)]
    pub baseline: Option<String>,
}

pub fn parse_config(text: &str) -> Result<KitConfig, Failure> {
    let raw: serde_json::Value = serde_json::from_str(text)
        .map_err(|_| ConfigFailure::Unreadable.fail("functorial-kit.json is not JSON"))?;
    if raw.get("version").and_then(serde_json::Value::as_str) != Some(CONFIG_VERSION) {
        return Err(ConfigFailure::BadVersion.fail_with(
            format!("expected {CONFIG_VERSION}"),
            serde_json::json!({ "actual": raw.get("version") }),
        ));
    }
    serde_json::from_value(raw)
        .map_err(|e| ConfigFailure::Malformed.fail(format!("config fields malformed: {e}")))
}
