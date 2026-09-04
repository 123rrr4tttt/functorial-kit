//! Pure architecture scans over in-memory source files. Regex-based; heuristic gates by design.

use super::config::KitConfig;
use crate::core::registry::{completeness, Registry};
use crate::core::vocab::Vocabulary;
use crate::sketch::validate_sketches;
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

crate::vocabulary! {
    pub enum GateName: "kit.arch_gate" {
        ImportDirection = "import-direction",
        NoThrowInCore = "no-throw-in-core",
        RegistryComplete = "registry-complete",
        OneRepresentation = "one-representation",
        FakesRunLaws = "fakes-run-laws",
        DerivedMarked = "derived-marked",
        SketchValid = "sketch-valid",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    Fail,
    Report,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceFile {
    /// Path relative to project root, `/` separated.
    pub path: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Violation {
    pub gate: GateName,
    pub file: String,
    pub line: usize,
    pub message: String,
    pub severity: Severity,
}

impl PartialOrd for GateName {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for GateName {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.as_str().cmp(other.as_str())
    }
}

#[derive(Clone, Debug, Default)]
pub struct Declarations {
    pub vocabularies: BTreeMap<String, Vec<String>>,
    pub failures: BTreeMap<String, Vec<String>>,
    pub codecs: BTreeMap<String, String>,
    pub ports: BTreeSet<String>,
}

pub struct Registries {
    pub codecs: Registry,
    pub vocabularies: Registry,
    pub failures: Registry,
    pub ports: Registry,
}

pub struct ScanInput {
    pub config: KitConfig,
    pub sources: Vec<SourceFile>,
    pub tests: Vec<SourceFile>,
    pub registries: Registries,
    pub sketches_text: Option<String>,
}

macro_rules! re {
    ($name:ident, $pattern:literal) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("static regex"));
    };
}

re!(RE_USE, r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self)(?:::\w+)*)");
re!(RE_PANIC, r"panic!|\.unwrap\(\)|\.expect\(|unreachable!|todo!|unimplemented!");
re!(RE_VOCAB, r#"vocabulary!\s*\{\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+\w+\s*:\s*"([^"]+)"\s*\{([^}]*)\}"#);
re!(RE_FAMILY, r#"failure_family!\s*\{\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+\w+\s*:\s*"([^"]+)"\s*\{([^}]*)\}"#);
re!(RE_CODEC, r"CodecSpec\s*\{([\s\S]*?)\bparse\b");
re!(RE_NAME, r#"\bname\s*:\s*"([^"]+)""#);
re!(RE_DISC, r#"\bdiscriminant\s*:\s*"([^"]+)""#);
re!(RE_PORT, r"(?m)^\s*pub(?:\([^)]*\))?\s+trait\s+([A-Z]\w*)");
re!(RE_DERIVED, r"(?m)^\s*pub(?:\([^)]*\))?\s+fn\s+((?:build|plan|preflight|simulate)\w*)\s*(?:<[^>]*>)?\(([^)]*)\)\s*(?:->\s*([^{]+))?\{");
re!(RE_HELPER, r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?fn\s+([a-z]\w*)\s*[(<]");
re!(RE_PORT_LAWS, r#"port_laws!\s*[\(\{]\s*\w+\s*,\s*"([^"]+)""#);
re!(RE_LITERAL, r#""([^"]+)""#);

const TRAIT_METHODS: &[&str] = &["new", "fmt", "from", "default", "eq", "hash", "clone", "drop", "deref", "as_ref", "into", "try_from", "next", "main", "code", "as_str", "parse"];

fn under(path: &str, roots: &[String]) -> bool {
    roots.iter().any(|r| path == r || path.starts_with(&format!("{}/", r.trim_end_matches('/'))))
}

fn line_of(text: &str, index: usize) -> usize {
    text[..index].matches('\n').count() + 1
}

fn literals(body: &str) -> Vec<String> {
    let mut v: Vec<String> = RE_LITERAL.captures_iter(body).map(|c| c[1].to_string()).collect();
    v.sort();
    v
}

/// Module path (`a::b`) of a source file relative to `src/`.
fn module_of(path: &str) -> Vec<String> {
    let p = path.strip_prefix("src/").unwrap_or(path);
    let p = p.strip_suffix(".rs").unwrap_or(p);
    let mut parts: Vec<String> = p.split('/').map(str::to_string).collect();
    if matches!(parts.last().map(String::as_str), Some("mod" | "lib" | "main")) {
        parts.pop();
    }
    parts
}

fn resolve_use(from_path: &str, spec: &str) -> Vec<String> {
    let mut segments = spec.split("::");
    let head = segments.next().unwrap_or("");
    let mut base: Vec<String> = match head {
        "crate" => Vec::new(),
        _ => {
            // `self` is the current module; `super` its parent. A file `a/b.rs` is module `a::b`.
            let mut m = module_of(from_path);
            if head == "super" {
                m.pop();
            }
            m
        }
    };
    for seg in segments {
        if seg == "super" {
            base.pop();
        } else {
            base.push(seg.to_string());
        }
    }
    base
}

pub fn collect_declarations(sources: &[SourceFile]) -> Declarations {
    let mut d = Declarations::default();
    for f in sources {
        for c in RE_VOCAB.captures_iter(&f.text) {
            d.vocabularies.insert(c[1].to_string(), literals(&c[2]));
        }
        for c in RE_FAMILY.captures_iter(&f.text) {
            d.failures.insert(c[1].to_string(), literals(&c[2]));
        }
        for c in RE_CODEC.captures_iter(&f.text) {
            if let (Some(n), Some(disc)) = (RE_NAME.captures(&c[1]), RE_DISC.captures(&c[1])) {
                d.codecs.insert(n[1].to_string(), disc[1].to_string());
            }
        }
        for c in RE_PORT.captures_iter(&f.text) {
            d.ports.insert(c[1].to_string());
        }
    }
    d
}

fn violation(gate: GateName, file: &str, line: usize, message: String, severity: Severity) -> Violation {
    Violation { gate, file: file.to_string(), line, message, severity }
}

fn import_direction(inp: &ScanInput) -> Vec<Violation> {
    let shell_mods: Vec<Vec<String>> = inp.config.shell_paths.iter().map(|p| module_of(p)).collect();
    let mut out = Vec::new();
    for f in inp.sources.iter().filter(|f| under(&f.path, &inp.config.core_paths)) {
        for c in RE_USE.captures_iter(&f.text) {
            let target = resolve_use(&f.path, &c[1]);
            let hits_shell = shell_mods.iter().any(|s| target.starts_with(s)) || target.iter().any(|seg| matches!(seg.as_str(), "shell" | "adapters" | "features"));
            if hits_shell {
                out.push(violation(GateName::ImportDirection, &f.path, line_of(&f.text, c.get(0).map_or(0, |m| m.start())), format!("core imports {}", target.join("::")), Severity::Fail));
            }
        }
    }
    out
}

fn no_panic_in_core(inp: &ScanInput) -> Vec<Violation> {
    let mut out = Vec::new();
    for f in inp.sources.iter().filter(|f| under(&f.path, &inp.config.core_paths)) {
        let scan_end = f.text.find("#[cfg(test)]").unwrap_or(f.text.len());
        let lines: Vec<&str> = f.text.split('\n').collect();
        for m in RE_PANIC.find_iter(&f.text[..scan_end]) {
            let line = line_of(&f.text, m.start());
            let window = lines[line.saturating_sub(2)..line].join("\n");
            if window.contains("kit:boundary") {
                continue;
            }
            out.push(violation(GateName::NoThrowInCore, &f.path, line, format!("`{}` in core path", m.as_str()), Severity::Fail));
        }
    }
    out
}

fn registry_complete(inp: &ScanInput, decl: &Declarations) -> Vec<Violation> {
    let mut out = Vec::new();
    let dir = &inp.config.registries_dir;
    let mut report = |kind: &str, registered: &BTreeMap<String, Vec<String>>, declared: &BTreeMap<String, Vec<String>>| {
        let c = completeness(registered, declared);
        let file = format!("{dir}/{kind}.json");
        out.extend(c.missing_from_registry.iter().map(|n| violation(GateName::RegistryComplete, &file, 0, format!("{kind}: '{n}' declared in source but not registered"), Severity::Fail)));
        out.extend(c.missing_from_source.iter().map(|n| violation(GateName::RegistryComplete, &file, 0, format!("{kind}: '{n}' registered but not declared in source"), Severity::Fail)));
        out.extend(c.members_differ.iter().map(|n| violation(GateName::RegistryComplete, &file, 0, format!("{kind}: '{n}' members differ between source and registry"), Severity::Fail)));
    };
    report("vocabularies", &inp.registries.vocabularies.members_by_name(), &decl.vocabularies);
    report("failures", &inp.registries.failures.members_by_name(), &decl.failures);
    report("codecs", &inp.registries.codecs.members_by_name(), &decl.codecs.iter().map(|(n, d)| (n.clone(), vec![d.clone()])).collect());
    for e in &inp.registries.ports.entries {
        if !decl.ports.contains(&e.name) {
            out.push(violation(GateName::RegistryComplete, &format!("{dir}/ports.json"), 0, format!("ports: '{}' registered but no pub trait declares it", e.name), Severity::Fail));
        }
    }
    out
}

fn one_representation(inp: &ScanInput, decl: &Declarations) -> Vec<Violation> {
    let mut out = Vec::new();
    let mut by_members: BTreeMap<Vec<String>, Vec<String>> = BTreeMap::new();
    for (name, members) in decl.vocabularies.iter().chain(decl.failures.iter()) {
        let mut key = members.clone();
        key.sort();
        by_members.entry(key).or_default().push(name.clone());
    }
    for (members, names) in &by_members {
        if names.len() > 1 {
            out.push(violation(GateName::OneRepresentation, "(source)", 0, format!("same member set [{}] declared by {}", members.join(","), names.join(", ")), Severity::Fail));
        }
    }
    let mut by_disc: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
    for (name, disc) in &decl.codecs {
        by_disc.entry(disc).or_default().push(name);
    }
    for (disc, names) in &by_disc {
        if names.len() > 1 {
            out.push(violation(GateName::OneRepresentation, "(source)", 0, format!("discriminant '{disc}' shared by codecs {}", names.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")), Severity::Fail));
        }
    }
    let mut helper_files: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for f in &inp.sources {
        for c in RE_HELPER.captures_iter(&f.text) {
            if !TRAIT_METHODS.contains(&&c[1]) {
                helper_files.entry(c[1].to_string()).or_default().insert(f.path.clone());
            }
        }
    }
    for (name, files) in &helper_files {
        if files.len() >= 3 {
            out.push(violation(GateName::OneRepresentation, "(source)", 0, format!("helper '{name}' defined in {} files (extract to core)", files.len()), Severity::Report));
        }
    }
    out
}

fn fakes_run_laws(inp: &ScanInput) -> Vec<Violation> {
    let mut out = Vec::new();
    let mut law_text: BTreeMap<String, String> = BTreeMap::new();
    for t in &inp.tests {
        for c in RE_PORT_LAWS.captures_iter(&t.text) {
            law_text.entry(c[1].to_string()).or_default().push_str(&t.text);
        }
    }
    for e in &inp.registries.ports.entries {
        let re = Regex::new(&format!(r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|type)\s+((?:Fake|InMemory|Stub){})\b", regex::escape(&e.name))).expect("port regex");
        for f in inp.sources.iter().chain(inp.tests.iter()) {
            for c in re.captures_iter(&f.text) {
                if !law_text.get(&e.name).is_some_and(|t| t.contains(&c[1])) {
                    out.push(violation(GateName::FakesRunLaws, &f.path, line_of(&f.text, c.get(0).map_or(0, |m| m.start())), format!("{} is not referenced by any port_laws!(_, \"{}\", …)", &c[1], e.name), Severity::Fail));
                }
            }
        }
    }
    out
}

fn derived_marked(inp: &ScanInput) -> Vec<Violation> {
    let mut out = Vec::new();
    for f in &inp.sources {
        for c in RE_DERIVED.captures_iter(&f.text) {
            let ret = c.get(3).map_or("", |m| m.as_str());
            let end = c.get(0).map_or(0, |m| m.end());
            let body = &f.text[end..(end + 4000).min(f.text.len())];
            if ret.contains("NonAuthoritative") || body.contains("derived(") {
                continue;
            }
            out.push(violation(GateName::DerivedMarked, &f.path, line_of(&f.text, c.get(0).map_or(0, |m| m.start())), format!("{} returns an unmarked derived value", &c[1]), Severity::Fail));
        }
    }
    out
}

fn sketch_valid(inp: &ScanInput) -> Vec<Violation> {
    let Some(text) = &inp.sketches_text else { return Vec::new() };
    let test_text: String = inp.tests.iter().map(|t| t.text.as_str()).collect::<Vec<_>>().join("\n");
    validate_sketches(text, &|id| test_text.contains(id)).into_iter().map(|i| violation(GateName::SketchValid, &inp.config.sketches, 0, i.message, Severity::Fail)).collect()
}

pub fn scan_architecture(inp: &ScanInput) -> Vec<Violation> {
    let decl = collect_declarations(&inp.sources);
    let mut all = Vec::new();
    all.extend(import_direction(inp));
    all.extend(no_panic_in_core(inp));
    all.extend(registry_complete(inp, &decl));
    all.extend(one_representation(inp, &decl));
    all.extend(fakes_run_laws(inp));
    all.extend(derived_marked(inp));
    all.extend(sketch_valid(inp));
    all.sort();
    all
}

pub fn violation_key(v: &Violation) -> String {
    format!("{}|{}|{}", v.gate.as_str(), v.file, v.message)
}

#[derive(Clone, Debug, Default)]
pub struct Ratchet {
    pub new_violations: Vec<Violation>,
    pub stale_baseline: Vec<String>,
    pub reports: Vec<Violation>,
}

pub fn ratchet(violations: &[Violation], baseline: &[String]) -> Ratchet {
    let known: BTreeSet<&String> = baseline.iter().collect();
    let present: BTreeSet<String> = violations.iter().map(violation_key).collect();
    let mut stale: Vec<String> = baseline.iter().filter(|k| !present.contains(*k)).cloned().collect();
    stale.sort();
    Ratchet {
        new_violations: violations.iter().filter(|v| v.severity == Severity::Fail && !known.contains(&violation_key(v))).cloned().collect(),
        stale_baseline: stale,
        reports: violations.iter().filter(|v| v.severity == Severity::Report).cloned().collect(),
    }
}
