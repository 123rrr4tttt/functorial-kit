//! Anchor: "I read this id set; refuse if it is no longer this set."

use super::canonical::{canonicalize, code_units, sha256_hex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub ids: Vec<String>,
    pub digest: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum Drift {
    #[serde(rename = "NONE")]
    None,
    #[serde(rename = "DRIFT")]
    Drift {
        added: Vec<String>,
        removed: Vec<String>,
    },
}

fn sorted_unique<I: IntoIterator<Item = S>, S: AsRef<str>>(ids: I) -> Vec<String> {
    let set: BTreeSet<String> = ids.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut v: Vec<String> = set.into_iter().collect();
    v.sort_by_key(|s| code_units(s));
    v
}

pub fn anchor_of<I: IntoIterator<Item = S>, S: AsRef<str>>(ids: I) -> Anchor {
    let ids = sorted_unique(ids);
    let canonical = canonicalize(&serde_json::json!(ids)).unwrap_or_else(|_| "[]".to_string());
    Anchor {
        digest: sha256_hex(&canonical),
        ids,
    }
}

pub fn drift_of<I: IntoIterator<Item = S>, S: AsRef<str>>(anchor: &Anchor, current: I) -> Drift {
    let now = sorted_unique(current);
    let before: BTreeSet<&str> = anchor.ids.iter().map(String::as_str).collect();
    let after: BTreeSet<&str> = now.iter().map(String::as_str).collect();
    let added: Vec<String> = now
        .iter()
        .filter(|id| !before.contains(id.as_str()))
        .cloned()
        .collect();
    let removed: Vec<String> = anchor
        .ids
        .iter()
        .filter(|id| !after.contains(id.as_str()))
        .cloned()
        .collect();
    if added.is_empty() && removed.is_empty() {
        Drift::None
    } else {
        Drift::Drift { added, removed }
    }
}
