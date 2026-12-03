pub mod config;
pub mod gates;
pub mod scan;

pub use config::{parse_config, ConfigFailure, KitConfig, CONFIG_VERSION};
pub use gates::{
    assert_baseline_fresh, assert_gate, gate_result, print_reports, scan_project,
    scan_project_with_catalog, ProjectScan,
};
pub use scan::{
    collect_declarations, ratchet, scan_architecture, violation_key, Declarations, GateName,
    Ratchet, Registries, ScanInput, Severity, SourceFile, Violation,
};
