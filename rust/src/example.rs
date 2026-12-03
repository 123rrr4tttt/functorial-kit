//! Example objects shipped with the kit: used by scaffolds, law-suite examples, and golden vectors.

use crate::core::canonical::{CodecFailure, SAFE_MAX};
use crate::core::codec::{Codec, CodecSpec};
use crate::core::failure::{Failure, FailureCode};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Nested {
    pub flag: bool,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KitExample {
    pub kind: String,
    pub id: String,
    pub tags: Vec<String>,
    pub count: i64,
    pub nested: Nested,
}

fn bad(field: &str) -> Failure {
    CodecFailure::InvalidField.fail_with(
        format!("kit-example: invalid {field}"),
        serde_json::json!({ "field": field }),
    )
}

fn parse(raw: &Map<String, Value>) -> Result<KitExample, Failure> {
    let id = raw["id"].as_str().ok_or_else(|| bad("id"))?.to_string();
    let tags = raw["tags"]
        .as_array()
        .ok_or_else(|| bad("tags"))?
        .iter()
        .map(|t| t.as_str().map(str::to_string).ok_or_else(|| bad("tags")))
        .collect::<Result<Vec<_>, _>>()?;
    let count = raw["count"]
        .as_i64()
        .filter(|c| c.unsigned_abs() <= SAFE_MAX)
        .ok_or_else(|| bad("count"))?;
    let nested = raw["nested"].as_object().ok_or_else(|| bad("nested"))?;
    let mut keys: Vec<&str> = nested.keys().map(String::as_str).collect();
    keys.sort_unstable();
    if keys != ["flag", "note"] {
        return Err(bad("nested"));
    }
    let flag = nested["flag"].as_bool().ok_or_else(|| bad("nested"))?;
    let note = match &nested["note"] {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        _ => return Err(bad("nested")),
    };
    Ok(KitExample {
        kind: "kit-example.v1".to_string(),
        id,
        tags,
        count,
        nested: Nested { flag, note },
    })
}

pub fn kit_example_codec() -> Codec<KitExample> {
    Codec::define(CodecSpec {
        name: "kit-example",
        discriminant: "kit-example.v1",
        discriminant_key: None,
        keys: &["kind", "id", "tags", "count", "nested"],
        parse,
    })
}

/// Example port used by the scaffold's law suite.
pub trait Counter {
    fn increment(&mut self, by: i64);
    fn read(&self) -> i64;
}

#[derive(Default)]
pub struct InMemoryCounter {
    value: i64,
}

impl Counter for InMemoryCounter {
    fn increment(&mut self, by: i64) {
        self.value += by;
    }
    fn read(&self) -> i64 {
        self.value
    }
}

#[cfg(feature = "laws")]
pub fn arb_kit_example() -> impl proptest::strategy::Strategy<Value = KitExample> {
    use proptest::prelude::*;
    #[allow(clippy::cast_possible_wrap)]
    let safe = SAFE_MAX as i64;
    (
        any::<String>(),
        proptest::collection::vec(any::<String>(), 0..4),
        -safe..=safe,
        any::<bool>(),
        proptest::option::of(any::<String>()),
    )
        .prop_map(|(id, tags, count, flag, note)| KitExample {
            kind: "kit-example.v1".to_string(),
            id,
            tags,
            count,
            nested: Nested { flag, note },
        })
}
