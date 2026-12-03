//! Append-only single-file registries with exact version literals. Pure: takes file text.

use super::failure::{Failure, FailureCode};
use super::vocab::Vocabulary as _;
use serde::Deserialize;
use std::collections::BTreeMap;

crate::failure_family! {
    pub enum RegistryFailure: "kit.registry" {
        Unreadable = "REGISTRY_UNREADABLE",
        BadVersion = "REGISTRY_BAD_VERSION",
        Malformed = "REGISTRY_MALFORMED",
    }
}

crate::vocabulary! {
    pub enum RegistryKind: "kit.registry_kind" {
        Codecs = "codecs",
        Vocabularies = "vocabularies",
        Failures = "failures",
        Ports = "ports",
    }
}

impl RegistryKind {
    pub fn version(self) -> &'static str {
        match self {
            RegistryKind::Codecs => "kit-registry.codecs.v1",
            RegistryKind::Vocabularies => "kit-registry.vocabularies.v1",
            RegistryKind::Failures => "kit-registry.failures.v1",
            RegistryKind::Ports => "kit-registry.ports.v1",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub name: String,
    #[serde(default)]
    pub discriminant: Option<String>,
    #[serde(default)]
    pub members: Option<Vec<String>>,
    #[serde(default)]
    pub codes: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Registry {
    pub kind: RegistryKind,
    pub entries: Vec<Entry>,
}

impl Registry {
    pub fn empty(kind: RegistryKind) -> Self {
        Registry {
            kind,
            entries: Vec::new(),
        }
    }

    /// Name → members (discriminant as a one-element list; ports as empty).
    pub fn members_by_name(&self) -> BTreeMap<String, Vec<String>> {
        self.entries
            .iter()
            .map(|e| {
                let members = match self.kind {
                    RegistryKind::Codecs => e.discriminant.iter().cloned().collect(),
                    RegistryKind::Vocabularies => e.members.clone().unwrap_or_default(),
                    RegistryKind::Failures => e.codes.clone().unwrap_or_default(),
                    RegistryKind::Ports => Vec::new(),
                };
                (e.name.clone(), members)
            })
            .collect()
    }
}

#[derive(Deserialize)]
struct RawRegistry {
    version: String,
    entries: Vec<serde_json::Value>,
}

fn valid(kind: RegistryKind, e: &Entry) -> bool {
    match kind {
        RegistryKind::Codecs => e.discriminant.is_some(),
        RegistryKind::Vocabularies => e.members.is_some(),
        RegistryKind::Failures => e.codes.is_some(),
        RegistryKind::Ports => true,
    }
}

pub fn parse_registry(kind: RegistryKind, text: &str) -> Result<Registry, Failure> {
    let raw: serde_json::Value = serde_json::from_str(text)
        .map_err(|_| RegistryFailure::Unreadable.fail(format!("{}: not JSON", kind.as_str())))?;
    let raw: RawRegistry = serde_json::from_value(raw).map_err(|_| {
        RegistryFailure::Malformed.fail(format!(
            "{}: not an object with version/entries",
            kind.as_str()
        ))
    })?;
    if raw.version != kind.version() {
        return Err(RegistryFailure::BadVersion.fail_with(
            format!("{}: expected {}", kind.as_str(), kind.version()),
            serde_json::json!({ "actual": raw.version }),
        ));
    }
    let mut entries = Vec::with_capacity(raw.entries.len());
    for value in raw.entries {
        let entry: Entry = serde_json::from_value(value).map_err(|_| {
            RegistryFailure::Malformed.fail(format!("{}: malformed entries", kind.as_str()))
        })?;
        if !valid(kind, &entry) {
            return Err(
                RegistryFailure::Malformed.fail(format!("{}: malformed entries", kind.as_str()))
            );
        }
        entries.push(entry);
    }
    Ok(Registry { kind, entries })
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Completeness {
    pub missing_from_registry: Vec<String>,
    pub missing_from_source: Vec<String>,
    pub members_differ: Vec<String>,
}

pub fn completeness(
    registered: &BTreeMap<String, Vec<String>>,
    declared: &BTreeMap<String, Vec<String>>,
) -> Completeness {
    let sorted = |v: &Vec<String>| {
        let mut s = v.clone();
        s.sort();
        s
    };
    Completeness {
        missing_from_registry: declared
            .keys()
            .filter(|k| !registered.contains_key(*k))
            .cloned()
            .collect(),
        missing_from_source: registered
            .keys()
            .filter(|k| !declared.contains_key(*k))
            .cloned()
            .collect(),
        members_differ: declared
            .iter()
            .filter(|(k, v)| registered.get(*k).is_some_and(|r| sorted(r) != sorted(v)))
            .map(|(k, _)| k.clone())
            .collect(),
    }
}
