# functorial-kit

Repository: https://github.com/123rrr4tttt/functorial-kit

Per-language kits that make the mechanical half of functorial programming a machine's job.
The kernel (the `functorial-programming-foundations` skill: shape table, law classes, sketch
entry) is language-independent; each kit realizes the same seven primitives, four law-suite
templates, seven architecture gates, a sketch validator, and an `init` scaffold in one
language. `CONVENTIONS.md` is the cross-language contract; `fixtures/vectors/` witnesses it.

| | TypeScript | Python | Rust |
| --- | --- | --- | --- |
| package | `typescript/` (`functorial-kit`, Node ≥ 22.18, `node:test` + `fast-check`) | `python/` (`functorial-kit`, ≥ 3.11, `pytest` + `hypothesis`) | `rust/` (`functorial-kit`, feature `laws` = `proptest`) |
| primitives | `defineFailureFamily`, `defineVocabulary`, `derived`, `defineCodec`, `anchorOf/driftOf`, `foldOrdered`, `parseRegistry` | `define_failure_family`, `define_vocabulary`, `derived`, `define_codec`, `anchor_of/drift_of`, `fold_ordered`, `parse_registry` | `failure_family!`, `vocabulary!`, `derived`, `Codec::define`, `anchor_of/drift_of`, `fold_ordered`, `parse_registry` |
| law suites | `describeCodecLaws`, `describePortLaws`, `describeFoldLaws`, `describeAnchorLaws`, `describeVectorLaws` | `codec_laws`, `port_laws`, `fold_laws`, `anchor_laws`, `vector_laws` (return test classes) | `codec_laws!`, `port_laws!`, `fold_laws!`, `anchor_laws!`, `vector_laws!` |
| gates | `describeArchitectureGates(root)` | `architecture_gate_tests(root)` | `architecture_gates!(root)` |
| scaffold | `functorial-kit init <dir> [--kit <spec>]` | `python -m functorial_kit init <dir> [--package p] [--kit spec]` | `functorial-kit init <dir> [--name n] [--kit 'path = "…"']` |
| tests | `pnpm test` (40) | `pytest` (40) | `cargo test --features laws` (32 + acceptance) |

## Use from another project

Clone once, then depend on that checkout (path / `file:` / Cargo `path`). Do not copy the
seven primitives into the consuming project.

```bash
git clone https://github.com/123rrr4tttt/functorial-kit.git
```

| Language | Add as dependency | Scaffold a new tree |
| --- | --- | --- |
| TypeScript | `"functorial-kit": "file:<clone>/typescript"` | `node <clone>/typescript/dist/bin/functorial-kit.js init <dir> --kit "file:<clone>/typescript"` (build the kit first: `cd typescript && pnpm install && pnpm run build`) |
| Python | `pip install -e <clone>/python` or `functorial-kit @ file://<clone>/python` | `python -m functorial_kit init <dir> --package <name> --kit "functorial-kit @ file://<clone>/python"` |
| Rust | `functorial-kit = { path = "<clone>/rust", features = ["laws"] }` | `cargo run --manifest-path <clone>/rust/Cargo.toml --bin functorial-kit -- init <dir> --name <crate> --kit 'path = "<clone>/rust"'` |

A consuming project is using the kit when it has `functorial-kit.json` at the root. Then:
read `registries/` and `sketches.json` before adding a representation; do not re-check the
seven architecture gates by hand.

## What a project gets

1. `functorial-kit.json` declaring core, shell, and test paths; registries for codecs,
   vocabularies, failure families, ports; `sketches.json`.
2. Seven gates in the ordinary test command: `import-direction`, `no-throw-in-core`,
   `registry-complete`, `one-representation`, `fakes-run-laws`, `derived-marked`,
   `sketch-valid`. Optional ratchet baseline for adoption on existing code
   (`KIT_ARCH_BASELINE_WRITE=1` writes it; stale entries fail).
3. Law-suite templates parameterized by the implementation. Fakes and live implementations run
   the same suite; every test name starts with its law tag; declared deviations render as
   `DEVIATION_DECLARED`, never as pass.
4. One canonical form (JCS safe-integer subset) and one digest across the three languages,
   witnessed by `fixtures/vectors/`.

## Acceptance (spec §8), all three languages

- `init` → green with no code beyond the scaffolded example port and its law suite.
- Second vocabulary with the same members → `one-representation` fails.
- Unregistered discriminant / vocabulary → `registry-complete` fails.
- Fake for the example port without a port-law call → `fakes-run-laws` fails.
- `throw` / `raise` / `panic!`/`unwrap()` in core → `no-throw-in-core` fails.
- Vectors produced by TypeScript pass in Python and Rust.

## Deviations from the draft spec (declared)

- `sketches.json` instead of `sketches.yaml`: no YAML dependency in any language.
- Architecture gates are regex scans in all three (the spec suggested `syn` for Rust). Same
  gate names, same violation keys, same ratchet; the heuristic nature is documented per gate.
- No eslint plugin / ruff plugin: `no-throw-in-core` and `import-direction` run as tests, not
  lints. The compiler presets (tsconfig strict set, pyright strict, clippy pedantic) are
  scaffolded as config.
- Canonical numbers restricted to safe integers so that three languages agree without
  reimplementing ES number formatting; non-integers fail with `CANONICAL_UNSUPPORTED_VALUE`.

## Non-goals

No framework, runtime, DI container, result monad, HKT emulation, or bundled effect library.
The kit does not make the judgment half—naming domain objects, deciding sameness, choosing
the weakest representation, classifying change—any less the developer's.
