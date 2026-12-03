//! Codec: one pair T ⇄ canonical bytes with an exact-literal discriminant.

use super::canonical::{canonicalize, digest_of, CodecFailure};
use super::failure::{Failure, FailureCode};
use serde::Serialize;
use serde_json::{Map, Value};

/// Declaration form read by the architecture scanner: `CodecSpec { name: "...", discriminant: "...", .. }`.
pub struct CodecSpec<T> {
    pub name: &'static str,
    pub discriminant: &'static str,
    /// Field holding the discriminant. `None` means `kind`.
    pub discriminant_key: Option<&'static str>,
    /// Exact key set of the wire object, including the discriminant key.
    pub keys: &'static [&'static str],
    /// Field-level parse; receives an object whose key set and discriminant are already checked.
    pub parse: fn(&Map<String, Value>) -> Result<T, Failure>,
}

pub struct Codec<T> {
    pub name: &'static str,
    pub discriminant: &'static str,
    pub discriminant_key: &'static str,
    pub keys: &'static [&'static str],
    parse: fn(&Map<String, Value>) -> Result<T, Failure>,
}

impl<T: Serialize> Codec<T> {
    pub fn define(spec: CodecSpec<T>) -> Self {
        Codec {
            name: spec.name,
            discriminant: spec.discriminant,
            discriminant_key: spec.discriminant_key.unwrap_or("kind"),
            keys: spec.keys,
            parse: spec.parse,
        }
    }

    pub fn parse(&self, input: &Value) -> Result<T, Failure> {
        let Value::Object(map) = input else {
            return Err(CodecFailure::NotObject.fail(format!("{}: expected object", self.name)));
        };
        let actual_disc = map.get(self.discriminant_key);
        if actual_disc.and_then(Value::as_str) != Some(self.discriminant) {
            return Err(CodecFailure::UnknownDiscriminant.fail_with(
                format!("{}: expected {}", self.name, self.discriminant),
                serde_json::json!({ "expected": self.discriminant, "actual": actual_disc }),
            ));
        }
        let mut expected: Vec<&str> = self.keys.to_vec();
        expected.sort_unstable();
        let mut actual: Vec<&str> = map.keys().map(String::as_str).collect();
        actual.sort_unstable();
        if actual != expected {
            return Err(CodecFailure::InvalidKeys.fail_with(
                format!("{}: key set mismatch", self.name),
                serde_json::json!({ "expected": expected, "actual": actual }),
            ));
        }
        (self.parse)(map)
    }

    pub fn to_wire(&self, value: &T) -> Result<Value, Failure> {
        serde_json::to_value(value)
            .map_err(|e| CodecFailure::UnsupportedValue.fail(format!("{}: {e}", self.name)))
    }

    pub fn serialize(&self, value: &T) -> Result<String, Failure> {
        canonicalize(&self.to_wire(value)?)
    }

    pub fn digest(&self, value: &T) -> Result<String, Failure> {
        digest_of(&self.to_wire(value)?)
    }
}
