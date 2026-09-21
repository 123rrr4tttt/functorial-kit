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

## Contributions: define locally, register once (TypeScript and Python)

An Agent can build a whole initial domain or extend one with native types, Fields, interfaces,
relations, and implementations together. Export
one contribution and add it once to an explicit project catalog. The same catalog drives
native assembly and registry projection; project semantics and runtime ownership stay in the
project. Rust retains its existing primitives and gates; contribution tooling is currently
TypeScript/Python only.

For native assembly use `defineNativeContribution` / `define_native_contribution`:

- `definition` is the actual project-native definition, including references to native types,
  codecs, relationships and allowed operations that require mechanical integration.
- `project(definition)` returns a factory-free `ProjectedContributionSpec`. It runs once at
  definition time and may return a structured contribution Failure for invalid native
  semantics. Declarations and projectors must remain inert trusted local code.
- `assemble(definition, context)` constructs the existing native binding only on explicit use.
- `validateBinding(definition, candidate)` (`validate_binding` in Python) accepts the binding
  or reports correspondence issues. Check actual operation, codec, relation and writer
  capabilities here; the kit cannot infer domain authority from an owner string.

The result retains `.definition`, `.projection`, and `.assemble(context)`. Register the native
entry once in a project list; derive the existing `contributionCatalog.contributions` (Python
`contribution_catalog`) by mapping that list to `.projection`. Native consumers read the same
definitions and explicitly assemble them. Full reference/dependency validation remains in
`composeContributions` / `compose_contributions`; a definition may depend on later object
references supplied by another catalog entry. Runtime schemas are needed only for runtime
parsing or serialization, not for every static helper type.

The older `defineContribution` / `define_contribution` with optional factory remains supported.
See `typescript/tests/native-contribution.test.ts` and `python/tests/test_native_contribution.py`
for a complete new domain, one authoritative change, and invalid-binding examples.

Reference actual kit codecs, vocabularies, failure families, ports and authored sketches from
the contribution instead of copying their declarations. Dependencies name earlier contributions; object references may point
forward within the composition. Factories are never called by definition, composition, check,
or sync. Catalog imports are trusted local code and must contain inert declarations.

```bash
functorial-kit contributions check --catalog ./catalog.js --root .
functorial-kit contributions sync --catalog ./catalog.js --root .
functorial-kit contributions inspect --catalog ./catalog.js --root . --id reading
python -m functorial_kit contributions check --catalog ./catalog.py --root .
python -m functorial_kit contributions sync --catalog ./catalog.py --root .
python -m functorial_kit contributions inspect --catalog ./catalog.py --root . --id reading
```

Check reports drift without writing. Sync preserves unmanaged entries, adopts identical
existing entries, and updates only its managed projection after checking ownership and
concurrent changes. `.functorial/contributions.json` tracks generated ownership, not execution
or authority. Semantic definitions and tests remain authored. Do not edit generated entries
independently. Synchronization complements the seven existing gates; it does not replace
behavior tests, permission checks, exact execution bindings, or frozen candidate evidence.

Inspect answers where a contribution is declared and referenced, including its objects,
declared dependencies/dependents, native factory symbol, registry definitions and explicit
test witnesses. `--id` selects a contribution or any object it owns. Source/test matches are
bounded lexical navigation candidates with file and line locations, not a complete dependency
graph or an automatic test-selection guarantee. It uses the existing project config, reads
no source outside that root, writes no index and never assembles factories. Missing search
paths and truncated candidate lists are explicit. Prefer a project's existing dev command
when it binds the catalog and development dependency for you; environment setup remains an
explicit action, while ordinary inspect/check commands should not install packages.

## Executable law witnesses

`defineLawWitness({id, run})` and Python `define_law_witness(id, run)` retain a real callable.
`lawWitnessReference` / `law_witness_reference` derives the sketch's `test:` reference.
`registerLawWitnesses` / `register_law_witnesses` checks the whole list for missing callables
and duplicate identities before passing callbacks to the existing test runner. Registration
never invokes a callback. Node/Vitest can use their normal `test` function as registrar;
Python can collect the same witnesses into pytest cases. The Python adapter has an explicit
synchronous contract and rejects async functions; existing async suites keep their own runner.
TypeScript witnesses may return a Promise. No runner or evidence database is added.

Only actual execution supports a testable claim. Callable presence alone does not establish
that its assertions are meaningful, and legacy lexical witness scans still do not verify a
proof term or test result. These APIs do not promote testable claims to strict proofs.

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

No business runtime, DI container, result monad, HKT emulation, or bundled effect library.
The kit does not make the judgment half—naming domain objects, deciding sameness, choosing
the weakest representation, classifying change—any less the developer's.
