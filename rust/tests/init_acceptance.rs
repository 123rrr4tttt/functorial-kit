//! Acceptance §8: `kit init` yields a project whose ordinary test command is green; seeded violations fail.

use std::path::Path;
use std::process::Command;

fn run_tests(dir: &Path) -> (bool, String) {
    let kit_target = format!("{}/target", env!("CARGO_MANIFEST_DIR"));
    let out = Command::new(env!("CARGO"))
        .args(["test", "--offline"])
        .current_dir(dir)
        .env("CARGO_TARGET_DIR", &kit_target)
        .env_remove("RUSTFLAGS")
        .output()
        .expect("cargo test");
    (
        out.status.success(),
        format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        ),
    )
}

#[test]
fn invariant_scaffold_is_green_and_seeded_violations_fail() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let kit_dep = format!("path = \"{}\"", env!("CARGO_MANIFEST_DIR"));
    functorial_kit::init::write_scaffold(dir, "functorial-project", &kit_dep).expect("scaffold");
    // Reuse the kit's lockfile so `--offline` resolves without touching the network.
    std::fs::copy(
        format!("{}/Cargo.lock", env!("CARGO_MANIFEST_DIR")),
        dir.join("Cargo.lock"),
    )
    .ok();

    let (ok, out) = run_tests(dir);
    assert!(ok, "scaffold must be green:\n{out}");
    assert!(
        out.contains("counter::idempotence::read_is_idempotent"),
        "{out}"
    );

    std::fs::write(
        dir.join("src/core/bad.rs"),
        "pub fn f() -> ! {\n    panic!(\"no\")\n}\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("src/core/mod.rs"),
        "pub mod bad;\npub mod counter;\n",
    )
    .unwrap();
    let (ok, out) = run_tests(dir);
    assert!(!ok);
    assert!(out.contains("no-throw-in-core: 1 new violation"), "{out}");
    std::fs::remove_file(dir.join("src/core/bad.rs")).unwrap();
    std::fs::write(dir.join("src/core/mod.rs"), "pub mod counter;\n").unwrap();

    std::fs::write(dir.join("src/shell/stub.rs"), "pub struct StubCounter;\n").unwrap();
    std::fs::write(
        dir.join("src/shell/mod.rs"),
        "pub mod in_memory_counter;\npub mod stub;\n",
    )
    .unwrap();
    let (ok, out) = run_tests(dir);
    assert!(ok, "{out}");
}
