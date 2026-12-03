//! `functorial-kit init <dir>` — scaffold a project that runs the gates and one example law suite.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// `kit_dep` is the `functorial-kit` dependency line body, e.g. `path = "../kit/rust"` or `version = "0.1"`.
pub fn scaffold_files(crate_name: &str, kit_dep: &str) -> BTreeMap<String, String> {
    let mut files = BTreeMap::new();
    let mut put = |path: &str, text: String| {
        files.insert(
            path.to_string(),
            if text.ends_with('\n') {
                text
            } else {
                format!("{text}\n")
            },
        );
    };
    let lib_name = crate_name.replace('-', "_");

    put(
        "Cargo.toml",
        format!(
            r#"[package]
name = "{crate_name}"
version = "0.0.0"
edition = "2021"

[dependencies]
serde = {{ version = "1.0", features = ["derive"] }}
serde_json = "1.0"

[dev-dependencies]
functorial-kit = {{ {kit_dep}, features = ["laws"] }}
proptest = "1.5"

[lints.rust]
unsafe_code = "forbid"

[lints.clippy]
all = {{ level = "warn", priority = -1 }}
pedantic = {{ level = "warn", priority = -1 }}
"#
        ),
    );
    put(
        "functorial-kit.json",
        serde_json::to_string_pretty(&serde_json::json!({
            "version": "functorial-kit-config.v1",
            "core_paths": ["src/core"],
            "shell_paths": ["src/shell"],
            "test_paths": ["tests"],
            "registries_dir": "registries",
            "sketches": "sketches.json"
        }))
        .unwrap_or_default(),
    );
    for (kind, entries) in [
        ("codecs", serde_json::json!([])),
        ("vocabularies", serde_json::json!([])),
        ("failures", serde_json::json!([])),
        ("ports", serde_json::json!([{ "name": "Counter" }])),
    ] {
        put(&format!("registries/{kind}.json"), serde_json::to_string_pretty(&serde_json::json!({ "version": format!("kit-registry.{kind}.v1"), "entries": entries })).unwrap_or_default());
    }
    put(
        "sketches.json",
        serde_json::to_string_pretty(&serde_json::json!({
            "version": "kit-sketches.v1",
            "entries": [{
                "shape": "capability-interface",
                "objects": [{ "name": "Counter", "kind": "record", "owner": "src/core/counter.rs" }],
                "operations": [{ "name": "increment", "order_depends_on": [] }, { "name": "read", "order_depends_on": ["increment"] }],
                "equations": [
                    { "claim": "read twice observes the same value", "class": "testable", "witness": "test:read is idempotent" },
                    { "claim": "increment(a); increment(b) = increment(b); increment(a)", "class": "testable", "witness": "test:increments commute" }
                ],
                "failures": [],
                "axes": { "open": "interpreters", "closed": "operations" },
                "change": { "kind": "extension", "declared_loss": [] }
            }]
        }))
        .unwrap_or_default(),
    );
    put("src/lib.rs", "pub mod core;\npub mod shell;\n".to_string());
    put("src/core/mod.rs", "pub mod counter;\n".to_string());
    put(
        "src/core/counter.rs",
        "//! Example port. Core: trait only; interpreters live in src/shell.\n\npub trait Counter {\n    fn increment(&mut self, by: i64);\n    fn read(&self) -> i64;\n}\n".to_string(),
    );
    put(
        "src/shell/mod.rs",
        "pub mod in_memory_counter;\n".to_string(),
    );
    put(
        "src/shell/in_memory_counter.rs",
        "use crate::core::counter::Counter;\n\n#[derive(Default)]\npub struct InMemoryCounter {\n    value: i64,\n}\n\nimpl Counter for InMemoryCounter {\n    fn increment(&mut self, by: i64) {\n        self.value += by;\n    }\n    fn read(&self) -> i64 {\n        self.value\n    }\n}\n".to_string(),
    );
    put(
        "tests/architecture.rs",
        "functorial_kit::architecture_gates!(env!(\"CARGO_MANIFEST_DIR\"));\n".to_string(),
    );
    put(
        "tests/counter_laws.rs",
        format!(
            r#"use {lib_name}::core::counter::Counter;
use {lib_name}::shell::in_memory_counter::InMemoryCounter;

functorial_kit::port_laws! {{
    counter, "Counter", make = InMemoryCounter::default,
    idempotent: [ (read_is_idempotent, "read is idempotent", |c| c.read()) ],
    commuting: [ (increments_commute, "increments commute", |c| c.increment(2), |c| c.increment(3), |c| c.read()) ],
    ordered: [],
    failures: [],
    deviations: [],
}}
"#
        ),
    );
    put(
        "tests/example_codec_laws.rs",
        "functorial_kit::codec_laws!(kit_example, codec = functorial_kit::example::kit_example_codec(), strategy = functorial_kit::example::arb_kit_example());\n".to_string(),
    );
    put(".gitignore", "target\n".to_string());
    files
}

pub fn write_scaffold(dir: &Path, crate_name: &str, kit_dep: &str) -> std::io::Result<Vec<String>> {
    let mut written = Vec::new();
    for (rel, text) in scaffold_files(crate_name, kit_dep) {
        let full = dir.join(&rel);
        if full.exists() {
            continue;
        }
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&full, text)?;
        written.push(rel);
    }
    Ok(written)
}
