//! Canonical form: JCS restricted to the safe-integer subset (see CONVENTIONS.md).

use super::failure::{Failure, FailureCode};
use serde_json::Value;
use sha2::{Digest, Sha256};

crate::failure_family! {
    pub enum CodecFailure: "kit.codec" {
        NotObject = "CODEC_NOT_OBJECT",
        UnknownDiscriminant = "CODEC_UNKNOWN_DISCRIMINANT",
        InvalidKeys = "CODEC_INVALID_KEYS",
        InvalidField = "CODEC_INVALID_FIELD",
        UnsupportedValue = "CANONICAL_UNSUPPORTED_VALUE",
    }
}

pub const SAFE_MAX: u64 = (1 << 53) - 1;

/// Sort key equal to UTF-16 code-unit order (JCS key order).
pub fn code_units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn unsupported(path: &str) -> Failure {
    CodecFailure::UnsupportedValue.fail_with(
        format!("non-safe-integer number at {path}"),
        serde_json::json!({ "path": path }),
    )
}

fn number(n: &serde_json::Number, path: &str) -> Result<String, Failure> {
    if let Some(i) = n.as_i64() {
        return if i.unsigned_abs() <= SAFE_MAX {
            Ok(i.to_string())
        } else {
            Err(unsupported(path))
        };
    }
    if let Some(u) = n.as_u64() {
        return if u <= SAFE_MAX {
            Ok(u.to_string())
        } else {
            Err(unsupported(path))
        };
    }
    match n.as_f64() {
        #[allow(clippy::cast_possible_truncation)]
        Some(f) if f.is_finite() && f.fract() == 0.0 && f.abs() <= SAFE_MAX as f64 => {
            Ok((f as i64).to_string())
        }
        _ => Err(unsupported(path)),
    }
}

fn escape(s: &str) -> String {
    // serde_json escapes `"`, `\`, and control characters exactly as JSON.stringify does.
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

pub fn canonicalize(value: &Value) -> Result<String, Failure> {
    canonicalize_at(value, "$")
}

fn canonicalize_at(value: &Value, path: &str) -> Result<String, Failure> {
    match value {
        Value::Null => Ok("null".to_string()),
        Value::Bool(b) => Ok(if *b { "true" } else { "false" }.to_string()),
        Value::Number(n) => number(n, path),
        Value::String(s) => Ok(escape(s)),
        Value::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for (i, item) in items.iter().enumerate() {
                parts.push(canonicalize_at(item, &format!("{path}[{i}]"))?);
            }
            Ok(format!("[{}]", parts.join(",")))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by_key(|k| code_units(k));
            let mut parts = Vec::with_capacity(keys.len());
            for key in keys {
                parts.push(format!(
                    "{}:{}",
                    escape(key),
                    canonicalize_at(&map[key], &format!("{path}.{key}"))?
                ));
            }
            Ok(format!("{{{}}}", parts.join(",")))
        }
    }
}

pub fn sha256_hex(utf8: &str) -> String {
    hex::encode(Sha256::digest(utf8.as_bytes()))
}

pub fn digest_of(value: &Value) -> Result<String, Failure> {
    canonicalize(value).map(|c| sha256_hex(&c))
}
