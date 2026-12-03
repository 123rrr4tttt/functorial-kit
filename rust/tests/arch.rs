use functorial_kit::arch::{
    ratchet, scan_architecture, violation_key, GateName, KitConfig, Registries, ScanInput,
    Severity, SourceFile,
};
use functorial_kit::core::{parse_registry, Registry, RegistryKind, Vocabulary};
use serde_json::json;

fn reg(kind: RegistryKind, entries: serde_json::Value) -> Registry {
    parse_registry(
        kind,
        &json!({ "version": kind.version(), "entries": entries }).to_string(),
    )
    .unwrap()
}

fn src(path: &str, text: &str) -> SourceFile {
    SourceFile {
        path: path.to_string(),
        text: text.to_string(),
    }
}

fn clean() -> ScanInput {
    ScanInput {
        config: KitConfig {
            version: "functorial-kit-config.v1".into(),
            core_paths: vec!["src/core".into()],
            shell_paths: vec!["src/shell".into()],
            test_paths: vec!["tests".into()],
            registries_dir: "registries".into(),
            sketches: "sketches.json".into(),
            baseline: None,
        },
        sources: vec![
            src(
                "src/core/status.rs",
                "functorial_kit::vocabulary! { pub enum Status: \"status\" { Active = \"active\", Blocked = \"blocked\" } }\npub trait Counter { fn read(&self) -> i64; }\npub fn build_view(x: i64) -> NonAuthoritative<i64> { derived(DerivedKind::View, x) }\n",
            ),
            src("src/shell/fake.rs", "pub struct InMemoryCounter;\n"),
        ],
        tests: vec![src("tests/counter.rs", "functorial_kit::port_laws! { counter, \"Counter\", make = InMemoryCounter::default, idempotent: [ (read_is_idempotent, \"read is idempotent\", |c| c.read()) ], commuting: [], ordered: [], failures: [], deviations: [] }\n")],
        registries: Registries {
            codecs: reg(RegistryKind::Codecs, json!([])),
            vocabularies: reg(RegistryKind::Vocabularies, json!([{ "name": "status", "members": ["active", "blocked"] }])),
            failures: reg(RegistryKind::Failures, json!([])),
            ports: reg(RegistryKind::Ports, json!([{ "name": "Counter" }])),
        },
        sketches_text: Some(json!({ "version": "kit-sketches.v1", "entries": [{ "shape": "capability-interface", "equations": [{ "claim": "c", "class": "testable", "witness": "test:read is idempotent" }], "change": { "kind": "extension" } }] }).to_string()),
    }
}

fn gates(inp: &ScanInput) -> Vec<&'static str> {
    let mut g: Vec<&'static str> = scan_architecture(inp)
        .into_iter()
        .filter(|v| v.severity == Severity::Fail)
        .map(|v| v.gate.as_str())
        .collect();
    g.sort_unstable();
    g.dedup();
    g
}

fn with_source(extra: Vec<SourceFile>) -> ScanInput {
    let mut inp = clean();
    inp.sources.extend(extra);
    inp
}

#[test]
fn invariant_clean_project() {
    assert_eq!(gates(&clean()), Vec::<&str>::new());
}

#[test]
fn invariant_core_importing_shell_fails() {
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/bad.rs",
            "use crate::shell::fake::InMemoryCounter;\n"
        )])),
        ["import-direction"]
    );
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/bad2.rs",
            "use super::super::shell::fake::InMemoryCounter;\n"
        )])),
        ["import-direction"]
    );
}

#[test]
fn invariant_panic_in_core_fails_unless_boundary() {
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/t.rs",
            "pub fn f() { panic!(\"x\") }\n"
        )])),
        ["no-throw-in-core"]
    );
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/t.rs",
            "pub fn f(x: Option<i64>) -> i64 { x.unwrap() }\n"
        )])),
        ["no-throw-in-core"]
    );
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/t.rs",
            "pub fn f() {\n    // kit:boundary\n    panic!(\"x\")\n}\n"
        )])),
        Vec::<&str>::new()
    );
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/t.rs",
            "pub fn f() {}\n#[cfg(test)]\nmod tests { #[test] fn t() { None::<i64>.unwrap(); } }\n"
        )])),
        Vec::<&str>::new()
    );
}

#[test]
fn invariant_unregistered_vocabulary_fails() {
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/v.rs",
            "functorial_kit::vocabulary! { pub enum Mode: \"mode\" { A = \"a\" } }\n"
        )])),
        ["registry-complete"]
    );
}

#[test]
fn invariant_members_differ_fails() {
    let mut inp = clean();
    inp.registries.vocabularies = reg(
        RegistryKind::Vocabularies,
        json!([{ "name": "status", "members": ["active", "blocked", "open"] }]),
    );
    assert_eq!(gates(&inp), ["registry-complete"]);
}

#[test]
fn invariant_unregistered_codec_fails() {
    let inp = with_source(vec![src("src/core/c.rs", "pub fn c() -> Codec<X> { Codec::define(CodecSpec { name: \"rec\", discriminant: \"rec.v1\", discriminant_key: None, keys: &[\"kind\"], parse }) }\n")]);
    assert_eq!(gates(&inp), ["registry-complete"]);
}

#[test]
fn invariant_same_members_do_not_imply_same_domain() {
    let mut inp = with_source(vec![src("src/core/dup.rs", "functorial_kit::vocabulary! { pub enum State: \"state\" { Blocked = \"blocked\", Active = \"active\" } }\n")]);
    inp.registries.vocabularies = reg(
        RegistryKind::Vocabularies,
        json!([{ "name": "status", "members": ["active", "blocked"] }, { "name": "state", "members": ["active", "blocked"] }]),
    );
    assert_eq!(gates(&inp), Vec::<String>::new());
}

#[test]
fn invariant_fake_name_is_not_a_test_obligation() {
    let mut inp = clean();
    inp.tests.clear();
    assert_eq!(gates(&inp), Vec::<String>::new());
}

#[test]
fn invariant_pure_builder_needs_no_authority_metadata() {
    assert_eq!(
        gates(&with_source(vec![src(
            "src/core/p.rs",
            "pub fn build_plan(x: i64) -> i64 {\n    x\n}\n"
        )])),
        Vec::<String>::new()
    );
}

#[test]
fn invariant_sketch_reference_is_not_execution_evidence() {
    let mut inp = clean();
    inp.sketches_text = Some(json!({ "version": "kit-sketches.v1", "entries": [{ "shape": "codec", "equations": [{ "claim": "c", "class": "testable", "witness": "test:nope" }] }] }).to_string());
    assert_eq!(gates(&inp), Vec::<String>::new());
}

#[test]
fn invariant_duplicate_helpers_reported_not_failed() {
    let files: Vec<SourceFile> = ["a", "b", "c"]
        .iter()
        .map(|n| {
            src(
                &format!("src/shell/{n}.rs"),
                "fn is_record(x: bool) -> bool { x }\n",
            )
        })
        .collect();
    let inp = with_source(files);
    assert_eq!(gates(&inp), Vec::<&str>::new());
    assert!(scan_architecture(&inp)
        .iter()
        .any(|v| v.severity == Severity::Report && v.message.contains("helper 'is_record'")));
}

#[test]
fn invariant_ratchet() {
    let inp = with_source(vec![src("src/core/t.rs", "pub fn f() { panic!(\"x\") }\n")]);
    let violations = scan_architecture(&inp);
    let mut baseline: Vec<String> = violations.iter().map(violation_key).collect();
    baseline.push("no-throw-in-core|src/core/gone.rs|`panic!` in core path".into());
    let r = ratchet(&violations, &baseline);
    assert!(r.new_violations.is_empty());
    assert_eq!(
        r.stale_baseline,
        vec!["no-throw-in-core|src/core/gone.rs|`panic!` in core path".to_string()]
    );
    assert_eq!(violations[0].gate, GateName::NoThrowInCore);
}
