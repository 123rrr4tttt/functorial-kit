//! Effect shell for the architecture gates: reads the project, runs the pure scan, asserts per gate.

use super::config::{parse_config, KitConfig};
use super::scan::{
    ratchet, scan_architecture, scan_source_boundaries, violation_key, GateName, Ratchet,
    Registries, ScanInput, SourceFile, Violation,
};
use crate::contribution::NativeCatalog;
use crate::core::failure::Failure;
use crate::core::registry::{parse_registry, Registry, RegistryKind};
use crate::core::vocab::Vocabulary;
use std::fs;
use std::path::{Path, PathBuf};

const IGNORED: &[&str] = &["target", ".git", "node_modules"];

fn walk(root: &Path, dir: &Path, out: &mut Vec<SourceFile>) -> std::io::Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .collect();
    entries.sort();
    for p in entries {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if IGNORED.contains(&name) {
            continue;
        }
        if p.is_dir() {
            walk(root, &p, out)?;
        } else if name.ends_with(".rs") {
            let rel = p
                .strip_prefix(root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            out.push(SourceFile {
                path: rel,
                text: fs::read_to_string(&p)?,
            });
        }
    }
    Ok(())
}

fn read_registry(root: &Path, config: &KitConfig, kind: RegistryKind) -> Result<Registry, Failure> {
    let path = root
        .join(&config.registries_dir)
        .join(format!("{}.json", kind.as_str()));
    match fs::read_to_string(&path) {
        Ok(text) => parse_registry(kind, &text),
        Err(_) => Ok(Registry::empty(kind)),
    }
}

pub struct ProjectScan {
    pub config: KitConfig,
    pub violations: Vec<Violation>,
    pub baseline: Vec<String>,
}

pub fn scan_project(root: &Path) -> Result<ProjectScan, Box<dyn std::error::Error>> {
    scan_project_impl(root, false)
}

/// A real native consumer checks its catalog directly; export copies are not prerequisites.
pub fn scan_project_with_catalog(
    root: &Path,
    catalog: &NativeCatalog<'_>,
) -> Result<ProjectScan, Box<dyn std::error::Error>> {
    catalog.validate_references()?;
    scan_project_impl(root, true)
}

fn scan_project_impl(root: &Path, native: bool) -> Result<ProjectScan, Box<dyn std::error::Error>> {
    let config = parse_config(&fs::read_to_string(root.join("functorial-kit.json"))?)?;
    let mut sources = Vec::new();
    for p in config.core_paths.iter().chain(config.shell_paths.iter()) {
        walk(root, &root.join(p), &mut sources)?;
    }
    let mut tests = Vec::new();
    for p in &config.test_paths {
        walk(root, &root.join(p), &mut tests)?;
    }
    let registries = Registries {
        codecs: if native {
            Registry::empty(RegistryKind::Codecs)
        } else {
            read_registry(root, &config, RegistryKind::Codecs)?
        },
        vocabularies: if native {
            Registry::empty(RegistryKind::Vocabularies)
        } else {
            read_registry(root, &config, RegistryKind::Vocabularies)?
        },
        failures: if native {
            Registry::empty(RegistryKind::Failures)
        } else {
            read_registry(root, &config, RegistryKind::Failures)?
        },
        ports: if native {
            Registry::empty(RegistryKind::Ports)
        } else {
            read_registry(root, &config, RegistryKind::Ports)?
        },
    };
    let sketches_text = if native {
        None
    } else {
        fs::read_to_string(root.join(&config.sketches)).ok()
    };
    let baseline: Vec<String> = match &config.baseline {
        Some(b) => fs::read_to_string(root.join(b))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let inp = ScanInput {
        config,
        sources,
        tests,
        registries,
        sketches_text,
    };
    let violations = if native {
        scan_source_boundaries(&inp)
    } else {
        scan_architecture(&inp)
    };
    Ok(ProjectScan {
        config: inp.config,
        violations,
        baseline,
    })
}

/// Scan, optionally rewrite the baseline (`KIT_ARCH_BASELINE_WRITE=1`), and apply the ratchet.
pub fn gate_result(root: &Path) -> Ratchet {
    let scan = scan_project(root)
        .unwrap_or_else(|e| panic!("functorial-kit: cannot scan {}: {e}", root.display()));
    if std::env::var("KIT_ARCH_BASELINE_WRITE").as_deref() == Ok("1") {
        if let Some(b) = &scan.config.baseline {
            let mut keys: Vec<String> = scan
                .violations
                .iter()
                .filter(|v| v.severity == super::scan::Severity::Fail)
                .map(violation_key)
                .collect();
            keys.sort();
            keys.dedup();
            let _ = fs::write(
                root.join(b),
                format!(
                    "{}\n",
                    serde_json::to_string_pretty(&keys).unwrap_or_default()
                ),
            );
        }
    }
    ratchet(&scan.violations, &scan.baseline)
}

/// Assert one gate. Panics with the violation list if any new violation is present.
pub fn assert_gate(root: &Path, gate: GateName) {
    let result = gate_result(root);
    let hits: Vec<&Violation> = result
        .new_violations
        .iter()
        .filter(|v| v.gate == gate)
        .collect();
    assert!(
        hits.is_empty(),
        "{}: {} new violation(s)\n{}",
        gate.as_str(),
        hits.len(),
        hits.iter()
            .map(|h| format!("  {}:{} {}", h.file, h.line, h.message))
            .collect::<Vec<_>>()
            .join("\n")
    );
}

pub fn assert_baseline_fresh(root: &Path) {
    let result = gate_result(root);
    assert!(
        result.stale_baseline.is_empty(),
        "remove from baseline: {}",
        result.stale_baseline.join(", ")
    );
}

pub fn print_reports(root: &Path) {
    for r in gate_result(root).reports {
        eprintln!("report: {} {}", r.gate.as_str(), r.message);
    }
}

/// Generate one `#[test]` per gate under `mod architecture_gates`.
#[macro_export]
macro_rules! architecture_gates {
    ($root:expr) => {
        mod architecture_gates {
            use $crate::arch::scan::GateName;
            fn root() -> ::std::path::PathBuf {
                ::std::path::PathBuf::from($root)
            }
            #[test]
            fn invariant_import_direction() {
                $crate::arch::gates::assert_gate(&root(), GateName::ImportDirection)
            }
            #[test]
            fn invariant_no_throw_in_core() {
                $crate::arch::gates::assert_gate(&root(), GateName::NoThrowInCore)
            }
            #[test]
            fn invariant_registry_complete() {
                $crate::arch::gates::assert_gate(&root(), GateName::RegistryComplete)
            }
            #[test]
            fn invariant_one_representation() {
                $crate::arch::gates::assert_gate(&root(), GateName::OneRepresentation)
            }
            #[test]
            fn invariant_sketch_valid() {
                $crate::arch::gates::assert_gate(&root(), GateName::SketchValid)
            }
            #[test]
            fn invariant_baseline_has_no_stale_entries() {
                $crate::arch::gates::assert_baseline_fresh(&root())
            }
            #[test]
            fn reports() {
                $crate::arch::gates::print_reports(&root())
            }
        }
    };
}
