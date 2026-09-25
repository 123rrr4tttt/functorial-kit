# Changelog

Kits obey the kernel's change classification. Adding a primitive or law: extension.
Tightening a law: refinement (lists projects that must re-run suites). Removing or weakening:
loss, with the declared loss.

## Unreleased

- Added a manifest-validated cross-language full-suite planner with bounded concurrency,
  explicit read/write test-resource ports, dependency blocking, and exact test-file coverage.
- Added task-local dependency facets and anchored transport of prior passing evidence. Reused
  results remain visible as `kept`, unknown or changed inputs rerun, and `--fresh` bypasses reuse;
  the only ledger is local, derived, Git-ignored, and safe to delete.
- Added optional canonical JSON reflection and fast adequacy checks to shared facets. External
  judgments distinguish `transportable`, `affected`, and `unknown`; only original runner tasks
  can produce current `passed` or `failed`. The golden-vector facet is the first realization.
- Extended the read-only reflection to derive dependency and shared-resource conflict graphs.
  Wave planning and execution now consume that single topology instead of re-inferring
  dependencies and port compatibility.

## 0.1.0 — 2026-09-04 (extension: initial)

- TypeScript, Python, Rust kits: seven primitives, law suites, seven gates, sketch validator,
  `init` scaffold.
- Golden vectors `fixtures/vectors/kit-example.v1/{basic,shuffled-keys,escapes,empty,astral}`
  produced by TypeScript, passing in Python and Rust.
- Cross-project shape registry `shapes.json` (no projects registered yet).
