//! Sketch registry (`sketches.json`) validator. Pure.

use crate::core::vocab::Vocabulary;
use serde_json::Value;

pub const SKETCHES_VERSION: &str = "kit-sketches.v1";

crate::vocabulary! {
    pub enum Shape: "kit.shape" {
        MapInContext = "map-in-context",
        NaturalTransformation = "natural-transformation",
        IndependentRequests = "independent-requests",
        DependentSequence = "dependent-sequence",
        Traverse = "traverse",
        ViewsFold = "views-fold",
        CommandAdt = "command-adt",
        CapabilityInterface = "capability-interface",
        Codec = "codec",
        Anchor = "anchor",
        ResourceDiscipline = "resource-discipline",
        ParameterFamily = "parameter-family",
        CoreUpgrade = "core-upgrade",
    }
}

crate::vocabulary! {
    pub enum ClaimClass: "kit.claim_class" { Strict = "strict", Testable = "testable", Heuristic = "heuristic" }
}

crate::vocabulary! {
    pub enum ChangeKind: "kit.change_kind" { Extension = "extension", Refinement = "refinement", Loss = "loss" }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SketchIssue {
    pub entry: i64,
    pub message: String,
}

fn issue(entry: i64, message: impl Into<String>) -> SketchIssue {
    SketchIssue { entry, message: message.into() }
}

#[allow(clippy::too_many_lines)]
pub fn validate_sketches(text: &str, test_id_exists: &dyn Fn(&str) -> bool) -> Vec<SketchIssue> {
    let Ok(raw) = serde_json::from_str::<Value>(text) else {
        return vec![issue(-1, "sketches: not JSON")];
    };
    let Some(doc) = raw.as_object() else {
        return vec![issue(-1, "sketches: not an object")];
    };
    if doc.get("version").and_then(Value::as_str) != Some(SKETCHES_VERSION) {
        return vec![issue(-1, format!("sketches: expected version {SKETCHES_VERSION}"))];
    }
    let Some(entries) = doc.get("entries").and_then(Value::as_array) else {
        return vec![issue(-1, "sketches: entries must be an array")];
    };
    let mut issues = Vec::new();
    for (i, entry) in entries.iter().enumerate() {
        #[allow(clippy::cast_possible_wrap)]
        let i = i as i64;
        let Some(entry) = entry.as_object() else {
            issues.push(issue(i, format!("entry {i}: not an object")));
            continue;
        };
        let shape = entry.get("shape").and_then(Value::as_str).unwrap_or("");
        if !Shape::has(shape) {
            issues.push(issue(i, format!("entry {i}: unknown shape {shape:?}")));
        }
        if let Some(equations) = entry.get("equations") {
            match equations.as_array() {
                None => issues.push(issue(i, format!("entry {i}: equations must be an array"))),
                Some(eqs) => {
                    for (j, eq) in eqs.iter().enumerate() {
                        let cls = eq.get("class").and_then(Value::as_str).unwrap_or("");
                        let witness = eq.get("witness").and_then(Value::as_str);
                        if !ClaimClass::has(cls) {
                            issues.push(issue(i, format!("entry {i} equation {j}: class must be strict|testable|heuristic")));
                        }
                        match witness {
                            Some(w) if w.starts_with("type:") || w.starts_with("test:") || w.starts_with("DEVIATION:") => {
                                if cls == "testable" && !w.starts_with("test:") {
                                    issues.push(issue(i, format!("entry {i} equation {j}: testable claim needs a test: witness")));
                                } else if let Some(id) = w.strip_prefix("test:") {
                                    if !test_id_exists(id.trim()) {
                                        issues.push(issue(i, format!("entry {i} equation {j}: test id '{}' not found in test files", id.trim())));
                                    }
                                }
                            }
                            _ => issues.push(issue(i, format!("entry {i} equation {j}: witness must start with type:, test:, or DEVIATION:"))),
                        }
                    }
                }
            }
        }
        if let Some(change) = entry.get("change") {
            let kind = change.get("kind").and_then(Value::as_str).unwrap_or("");
            if !ChangeKind::has(kind) {
                issues.push(issue(i, format!("entry {i}: change.kind must be extension|refinement|loss")));
            } else if kind == "loss" && change.get("declared_loss").and_then(Value::as_array).is_none_or(Vec::is_empty) {
                issues.push(issue(i, format!("entry {i}: change.kind=loss requires non-empty declared_loss")));
            }
        }
    }
    issues
}
