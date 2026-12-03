# functorial-kit

Repository: https://github.com/123rrr4tttt/functorial-kit

Per-language kits that make the mechanical half of functorial programming a machine's job.
The kernel (the `functorial-programming-foundations` skill: shape table, law classes, sketch
entry) is language-independent; each kit realizes the same seven primitives, four law-suite
templates, architecture checks, a sketch validator, and an `init` scaffold in one
language. `CONVENTIONS.md` is the cross-language contract; `fixtures/vectors/` witnesses it.

| | TypeScript | Python | Rust |
| --- | --- | --- | --- |
| package | `typescript/` (`functorial-kit`, Node ≥ 22.18, `node:test` + `fast-check`) | `python/` (`functorial-kit`, ≥ 3.11, `pytest` + `hypothesis`) | `rust/` (`functorial-kit`, feature `laws` = `proptest`) |
| primitives | `defineFailureFamily`, `defineVocabulary`, `derived`, `defineCodec`, `anchorOf/driftOf`, `foldOrdered`, `parseRegistry` | `define_failure_family`, `define_vocabulary`, `derived`, `define_codec`, `anchor_of/drift_of`, `fold_ordered`, `parse_registry` | `failure_family!`, `vocabulary!`, `derived`, `Codec::define`, `anchor_of/drift_of`, `fold_ordered`, `parse_registry` |
| law suites | `describeCodecLaws`, `describePortLaws`, `describeFoldLaws`, `describeAnchorLaws`, `describeVectorLaws` | `codec_laws`, `port_laws`, `fold_laws`, `anchor_laws`, `vector_laws` (return test classes) | `codec_laws!`, `port_laws!`, `fold_laws!`, `anchor_laws!`, `vector_laws!` |
| gates | `describeArchitectureGates(root, catalog?)` | `architecture_gate_tests(root)` | `architecture_gates!(root)` |
| scaffold | `functorial-kit init <dir> [--kit <spec>]` | `python -m functorial_kit init <dir> [--package p] [--kit spec]` | `functorial-kit init <dir> [--name n] [--kit 'path = "…"']` |
| tests | `pnpm test` | `pytest` | `cargo test --features laws` |

## Full repository suite

Run the complete cross-language suite from the repository root with:

```bash
node scripts/test-suite-planner.mjs
```

`test-suite.json` is the single authored execution plan. It assigns every discovered test
file to exactly one task, records explicit dependencies, and names shared test-resource ports
with `read` or `write` access. Read/read tasks may overlap; a writer is isolated from readers
and other writers of the same port. The planner also applies a bounded job limit, continues
independent work after a failure, and reports dependent tasks as blocked rather than passed.
It delegates assertions and intra-runner behavior to `node:test`, pytest, and Cargo and never
replaces their exit status.

Each task also names the source/configuration/runtime `facets` on which its result depends.
After a real pass, the planner stores a small derived ledger at
`.functorial/test-evidence.v1.json`. A later run reports that task as `kept` only when its task
contract, covered tests, declared facets, and environment probes have the same anchor. A
changed or unknown face runs normally; `reuse: never` always runs. `kept` is deliberately
distinct from a pass executed in the current run, and a failed prerequisite still blocks it.
The ledger is ignored by Git, safe to delete, and grants no approval, release authority, or
business receipt. It is the planner's local cost shortcut, not a general cache service.

Facets support two evidence logics inside that same traversal. Plain `paths` and `probes`
provide exact identity evidence. An optional `reflect` command instead emits one canonical JSON
observation; representation-only changes may retain the same observation. Every reflected
facet declares one or more fast `checks` whose output is ignored and whose successful exit qualifies
the reflection. The external judgment is `transportable`, `affected`, or `unknown`; it never
produces a test pass. Only the original task command produces current `passed` or `failed`, and
both `affected` and `unknown` execute it. Reflection and checks are evaluated once per shared
facet, not once per consuming task.

The same read-only reflection step also derives the suite's execution topology from the
manifest: ordered dependency edges, shared-port conflict edges, and the ready execution
frontier. Planning and execution consume that reflected structure instead of independently
re-reading dependency or port declarations. This remains one planner; the reflection has no
write authority, while `--jobs` is only a host-capacity bound applied by the executor.

Use `node scripts/test-suite-planner.mjs --plan` to inspect external judgments and deterministic
execution waves, `--fresh` to require current execution of every task, and `--jobs N` (or
`FUNCTORIAL_TEST_JOBS=N`) to bound host concurrency. Adding or removing a test file without
updating its task assignment makes manifest validation fail before execution.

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

The primitives can be used directly. `functorial-kit.json` configures architecture checks.
TypeScript native consumers pass their existing catalog directly:

```typescript
describeArchitectureGates(projectRoot, contributionCatalog);
// Or inspect without registering tests:
const scan = scanProject(projectRoot, contributionCatalog);
```

This path checks catalog composition without assembly. It does not read or require registry
or sketch JSON copies, nor compare the catalog to lexical guesses about source declarations.
Use `contributions sync/check` only when an external consumer needs those JSON exports.
Omitting the catalog retains the legacy JSON/source consistency path.

Python projects with an explicit contribution catalog can pass that same declaration
catalog to the architecture runner:

```python
from functorial_kit import architecture_gate_tests
from project.catalog import contribution_catalog

TestArchitecture = architecture_gate_tests(project_root, catalog=contribution_catalog)
```

`scan_project(root, catalog=...)` checks the actual catalog without assembly or persisted
registry/sketch copies. Omitting it retains the legacy JSON/source comparison.
Rust's `arch::scan_project_with_catalog(root, &catalog)` provides the same native-consumer
path; generic SDK roots without a business catalog can retain their source scan.

## What a project gets

1. `functorial-kit.json` declares source boundaries. TypeScript and Python `init` create
   a real counter catalog used by architecture checks and the law factory, with no JSON
   registry/sketch copies. Rust scaffolding retains its legacy JSON path.
2. Five structural check categories: `import-direction`, `no-throw-in-core`,
   `registry-complete`, `one-representation`, `sketch-valid`. Enum-member equality is not
   semantic identity; builder/fake names and witness text do not establish permissions or
   behavior. Native catalog consumers skip unused export-copy checks.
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

For a supported project shape use `compileNativeContribution(source, rule)` /
`compile_native_contribution(source, rule)`. The source carries native semantic choices
and the special kernel; a reusable `NativeContributionRule` supplies `lower`, `project`,
`assemble` and optional `validateBinding` / `validate_binding`. The compiler lowers once,
propagates failures and connects the resulting native definition to the existing contribution
machinery. Assembly and business execution remain explicit. Authors do not resupply these
slots or hand-build determined contracts and wrappers for each capability.

Framework mechanisms are tested with independent small domains in
`typescript/tests/contribution-compiler.test.ts` and `python/tests/test_contribution_compiler.py`.
Projects separately verify that their rules preserve actual behavior, failure, order and
authority through their original consumers. Project-specific lowering rules stay outside
the kit; the compiler does not infer a domain ontology or grant execution permission.

The compatible lower-level native API is `defineNativeContribution` / `define_native_contribution`:

- `definition` is the actual project-native definition, including references to native types,
  codecs, relationships and allowed operations that require mechanical integration.
- `project(definition)` returns a factory-free `ProjectedContributionSpec`. It runs once at
  definition time and may return a structured contribution Failure for invalid native
  semantics. Declarations and projectors must remain inert trusted local code.
- `assemble(definition, context)` constructs the existing native binding only on explicit use.
- `validateBinding(definition, candidate)` / `validate_binding` is optional for external/dynamic
  bindings. Internal construction can return its value directly. This callback is not
  automatic permission enforcement.
- TypeScript/Python contribution/object `owner` labels are optional navigation metadata; they do
  not grant or restrict execution.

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
independently. Export synchronization is only needed for JSON consumers; native execution
requires no persistent registration copy. It does not replace behavior tests.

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

Native rules may also supply `verification(definition, native)`. It returns a
`ContributionVerification`: `ruleId`, shared `inputs`, `checks` containing actual
`LawWitness` objects, and optional `complete` dependency coverage (default false).
The typed native handle retains its real assembly context and binding; witness callbacks
can exercise it at test time without recovering types from string catalog lookup.
This callback only constructs obligations. It must not assemble or perform domain effects.
The Python names are `rule_id`, `VerificationCheck`, and `VerificationPrerequisite`.

Collect from the **same effective native catalog** used for assembly:

```ts
const plan = planContributionVerification(nativeCatalog);
if (isFailure(plan)) throw new Error(plan.message);
const registration = registerVerificationPlan(plan, (name, run) => test(name, run));
if (isFailure(registration)) throw new Error(registration.message);
// The existing runner executes callbacks. registration.report() reports observations only.
```

Python uses `plan_contribution_verification` over
`VerificationSource(native.projection, native.verification)` values, and
`register_verification_plan(plan, registrar)` to collect callbacks into pytest cases.
Both adapters validate before registering; neither starts its own test loop. Shared
prerequisites reference one actual `VerificationPrerequisite` object. Each registration
evaluates it at most once when the runner first requests it; a failed prerequisite blocks
dependent checks while independent checks can still run. Reports distinguish `not_run`,
`passed`, `failed`, and `blocked`; registration or an unexecuted check is never a pass.
Prerequisites run in their declared order and stop at the first failure; later prerequisite
bodies are not executed for that check. Reusing an ID through distinct prerequisite wrappers
is rejected during planning, even if both wrappers point to the same witness.
Python sharing is local to one registration/process, not an xdist coordination mechanism.
That registration API does not schedule tests or infer resource order. Repository-suite
scheduling is the separate integration boundary described above.

The plan includes a structural catalog check and collects rule-generated obligations.
An optional changes argument names contributions, rules or declared inputs. Selection
widens to the full supplied catalog if coverage is incomplete, a change is unknown, or
no change set is supplied. Complete coverage is an explicit, justified rule-owner claim,
not something proved by import scanning, string matches or `dependsOn` alone. Derived
reference/dependency edges extend affected scope; they never establish commutativity.
Input identities can name existing source/config/resource/environment inputs; the planner
does not discover file changes, hash inputs, cache results, or replace project-wide gates.
Existing suites outside the supplied catalog remain the integration owner's responsibility.

Runnable independent examples are `typescript/tests/native-verification-compiler.test.ts`
and `python/tests/test_contribution_verification.py`. Keep semantic oracles independent
of the projection under test. Build legal fixtures through their existing native constructors;
intentional invalid-input tests must preserve the invariant they are intended to violate.

Only actual execution supports a testable claim. Callable presence alone does not establish
that its assertions are meaningful, and legacy lexical witness scans still do not verify a
proof term or test result. These APIs do not promote testable claims to strict proofs.

## Acceptance

- `init` → green with no code beyond the scaffolded example port and its law suite.
- All languages allow distinct domain vocabularies with the same members.
- The legacy JSON path checks registry consistency; the TypeScript native catalog path has no export-copy prerequisite.
- The scanner checks neither fake names nor builder names as evidence of behavior or authority.
- `throw` / `raise` / `panic!`/`unwrap()` in core → `no-throw-in-core` fails.
- Vectors produced by TypeScript pass in Python and Rust.

## Deviations from the draft spec (declared)

- `sketches.json` instead of `sketches.yaml`: no YAML dependency in any language.
- Source architecture scans remain heuristic. TypeScript has removed name-based authority
  and witness admission; native catalog composition checks actual declared references without
  reconstructing a parallel source model. Rust native consumers can use the explicit catalog
  entry; its generic scanner and scaffold retain the legacy JSON path.
- No eslint plugin / ruff plugin: `no-throw-in-core` and `import-direction` run as tests, not
  lints. The compiler presets (tsconfig strict set, pyright strict, clippy pedantic) are
  scaffolded as config.
- Canonical numbers restricted to safe integers so that three languages agree without
  reimplementing ES number formatting; non-integers fail with `CANONICAL_UNSUPPORTED_VALUE`.

## Non-goals

No business runtime, DI container, result monad, HKT emulation, or bundled effect library.
The kit does not make the judgment half—naming domain objects, deciding sameness, choosing
the weakest representation, classifying change—any less the developer's.


Rust native rules retain separate `lower`, `project`, `construct`, `check`, `assemble`, and
`verification` meanings. Unchanged projection defaults to the declaration; assembly defaults
to construction; additional checks and witness obligations are optional overrides.
`ContributionDeclaration::new(id)` needs no owner/version/meaning labels. A real external
transformation can still provide its own projection and validation. Sync does not treat a
changed owner label as permission, and still preserves manually modified files.
