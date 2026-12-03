# Functorial Kit — cross-language conventions (v0)

Every kit (TypeScript, Python, Rust) realizes the same domain objects under the same names.
Language-specific integration differences are noted below. The golden vectors in
`fixtures/vectors/` check the shared primitive representations.

## Project config — `functorial-kit.json` (project root)

```json
{
  "version": "functorial-kit-config.v1",
  "core_paths": ["src/core"],
  "shell_paths": ["src/shell"],
  "test_paths": ["tests"],
  "registries_dir": "registries",
  "sketches": "sketches.json",
  "baseline": "arch-baseline.json"
}
```

`version` is an exact literal; parsers reject anything else. `baseline` is optional; when
present, violations listed in it are tolerated and entries that no longer hit fail as stale.

## Registries — `registries/*.json` (current declarations, one file per kind)

| File | Version literal | Entry |
| --- | --- | --- |
| `codecs.json` | `kit-registry.codecs.v1` | `{ "name", "discriminant" }` |
| `vocabularies.json` | `kit-registry.vocabularies.v1` | `{ "name", "members": [...] }` |
| `failures.json` | `kit-registry.failures.v1` | `{ "name", "codes": [...] }` |
| `ports.json` | `kit-registry.ports.v1` | `{ "name" }` |

Registry completeness is bidirectional: every declaration in source has an entry with equal
members; every entry has a declaration in source.
Contribution sync may update or remove its own unchanged generated entries when their
authoritative declarations change. Unmanaged entries and frozen historical records are
not removed by sync; incompatible semantic changes still require explicit version identities.

## Explicit contributions (TypeScript and Python)

A contribution has an `id`, native declarations and an optional factory. TypeScript/Python `owner`
labels on contributions and objects are optional navigation metadata. Neither label enforces runtime authority.
`defineContribution` / `define_contribution` do not invoke the factory. Composition collects
all structural issues into a kit Failure before exposing successful assembly. The supplied
order is authoritative: `dependsOn` / `depends_on` references earlier contributions; object
references are resolved against all contributed objects and may refer forward. Empty
composition is valid. Explicit assembly invokes only present factories, in order, returning
their native bindings without interpreting domain behavior.

Reusable project compilation uses `NativeContributionRule` with `lower`, `project`,
`assemble`, and `validateBinding` (`validate_binding` in Python).
`compileNativeContribution(source, rule)` / `compile_native_contribution(source, rule)`
checks the callable rule slots, invokes `lower` once, propagates a returned Failure unchanged,
and constructs an ordinary native contribution from the lowered definition. That same
definition is used for projection, explicit assembly and binding validation. Source and
target are native language types; there is no universal IR or business ontology in the kit.
`validateBinding` / `validate_binding` is optional: internal construction needs no duplicate validator.
External/dynamic bindings can provide one.
Lowering and projection must be pure; compilation never calls assembly, kernels or law
witnesses. Arbitrary callbacks are trusted code, not a purity sandbox. Programming defects
propagate rather than being relabeled as domain rejections.

An optional `verification(definition, native)` rule slot receives the same definition and
typed native handle and constructs verification metadata without running checks. A returned
Failure propagates unchanged. `planContributionVerification` /
`plan_contribution_verification` collect obligations from the actual native catalog and
validate structure and witness identities before registration. Missing dependency coverage
or unknown changes require full-catalog selection; a reduced plan covers only the declared
verification boundary, never all project tests implicitly. Registration adapters hand inert
callbacks to existing runners and maintain only per-registration execution observations.
Shared prerequisite failures are reported as roots, dependent checks as blocked, and
unexecuted checks as not_run. None of those states permits a passing aggregate. The
contribution-verification API itself introduces no persistent result reuse, test scheduling,
resource-order inference or permission changes. Repository-suite scheduling is a distinct
integration concern governed below.
Prerequisites preserve declared order and stop on the first failure. Shared identity requires
the same prerequisite object; a duplicate ID in different wrappers is a planning conflict.

Project rules own semantic interpretation and deterministic target construction. Capability
authors reuse a rule with their semantic source and kernel; they do not resupply the four
slots per instance. Framework tests use independent small domains; project migration tests
separately establish preserved behavior, order, failures and authority. A compiled projection
is neither execution permission nor proof that the rule preserves a domain equation.

## Full-suite execution plan

The repository-level `test-suite.json` is the authority for cross-runner test grouping. Each
discovered test file is covered by exactly one task. A task declares its native command,
working directory, prerequisites, and test-resource ports. These ports describe observable
test-process resources such as generated output, a property-test database, or a build target;
they are scheduling claims, not project business ports and not execution permissions.

Port access has two modes. `read` claims commute with other reads at this observation boundary.
`write` conflicts with every other claim on the same port. Different filenames, languages, or
test IDs do not establish independence by themselves. Explicit task dependencies preserve
build-before-test and any other required order. Host capacity is a separate bounded job limit.

`scripts/test-suite-planner.mjs` validates manifest identity, dependency acyclicity, root
containment, declared ports, and exact test-file coverage before running anything. It schedules
ready tasks dynamically, continues independent tasks after failures, and marks only their
dependents blocked. The native runners retain assertion discovery, their own safe internal
parallelism, and their original exit status. It does not infer resource claims or dependency
faces from source text.

The suite is covered by local verification faces rather than collapsed into one Boolean. Each
task declares the `facets` needed to interpret its result, while covered tests and the task
contract are anchored automatically. A prior real pass may be transported as `kept` only when
that complete anchor and its environment probes are unchanged. This is identity on the declared
observation boundary: an extension outside the face can preserve the witness, while a change to
the face, an unqualifiable probe, or an unknown dependency requires execution. Refinements and
losses therefore invalidate every task whose declared face they touch.

There are two judgment logics, but still one planner. Identity facets hash declared `paths` and
environment `probes`. A reflected facet runs one trusted, read-only `reflect` command and hashes
its canonical JSON observation instead of its concrete inputs; required fast `checks` qualify
that observation by exit status without contributing their incidental output. Shared reflected
facets are computed once. Equal qualified observations yield `transportable`; a changed
observation yields `affected`; failed commands, malformed JSON, or failed checks yield
`unknown`. The latter two states run the original local task. A reflection is allowed to hide a
concrete difference only when its observation is sufficient for every consuming task; a merely
selective abstraction must remain an ordinary path dependency or conservatively force
execution.

External reflection covers structure as well as evidence locality. From the authored task
declarations it derives one read-only topology containing evidence judgments, dependency edges,
and shared-resource conflict edges. Both deterministic wave planning and live execution query
that topology; they do not separately infer readiness or port compatibility from task records.
The executor still reads commands and working directories from the manifest and applies the
host job bound, but it has no second scheduling semantics.

The whole-suite fold preserves `passed`, `kept`, `failed`, and `blocked` as different states.
`kept` never claims that the native runner executed in the current run, and it cannot cross a
failed prerequisite. The only persistent artifact is the derived, Git-ignored, deletable local
ledger `.functorial/test-evidence.v1.json`; it is not a qualification record, approval layer,
release authority, business receipt, or reusable cache platform. `reuse: never` and `--fresh`
provide explicit materialization boundaries. Any uncertainty falls back to running the original
task.

The compatible lower-level native API uses `defineNativeContribution` / `define_native_contribution` with a
factory-free `ProjectedContributionSpec`, an explicit native assembler and binding validator.
The native result retains its definition and projected declaration; project consumers use
that same definition. An assembler may return the kit Failure directly; that Failure is
returned unchanged and binding validation is skipped. Codec projections carry only registry
identity (`name` and `discriminant`), so one native contribution may register real codecs
for distinct payload types without exporting serialization through the catalog boundary. Whole-catalog composition resolves cross-contribution references before
consumption. Binding validation checks the project's actual identities and capabilities;
projection success alone is not runtime permission or law evidence.

Objects carry `{id, kind, owner?, references?}`. `kind` is project vocabulary: native types,
Fields and relations can be added without teaching the kit a fixed business ontology. A
registered object descriptor is not a substitute for its actual native type or implementation.
Port v1 projections contain only `name`; extra native port metadata is not compared or
certified by that projection. Same-name registry declarations, including repeats within one
contribution, may share exactly equal projected metadata; differing metadata,
duplicate contribution or object IDs, conflicting codec discriminants, missing references
and dependency-order violations reject composition. A closed vocabulary remains a known
member set for the actual build, even when development extends it.

Sketch inputs pair a contributed `objectId` (`object_id` in Python) with an authored `entry`.
The object must belong to that contribution and owns at most one sketch. The output unwraps
the entry into the existing `kit-sketches.v1` format; laws and authority are never inferred.

The explicit catalog export is `contributionCatalog` / `contribution_catalog`, containing
`contributions` and optional registry-directory and sketch-path overrides. The CLI's check
mode is read-only; sync plans all changes before writing and preserves unmanaged contents.
Identical existing entries can be adopted. A generated `.functorial/contributions.json` record
tracks managed identities and their last generated content, so a changed human entry is a
conflict rather than implicit permission to overwrite it. It is not a domain receipt, gate
waiver, or evidence of assembly. Catalog imports are trusted code, not sandboxed plugins;
keep imports inert and put native construction inside explicit factories.

Both contribution shells use ownership version `kit.contributions.sync.v1`. Its `registries`
maps each registry kind and entry name to `{content}`; `sketches` maps contributed object IDs
to `{content, entry_index}`. Distinct objects may own identical sketch contents at distinct
positions. Modified or missing managed sketches are conflicts. Generated JSON uses recursively
sorted keys, two-space indentation, UTF-8 and a trailing newline, so either host can check the
same projection without rewriting it solely for formatting.

`contributions inspect` emits `kit.contributions.inspect.v1` from the same declarations.
An optional `--id` selects a contribution or an object it owns. Explicit dependency and
reference edges are distinguished from lexical source/test matches; those matches contain
relative paths, one-based lines and matched terms, not inferred semantic authority. Both
hosts report `complete_dependency_graph: false`, missing search paths, total match counts
and whether the 100-match source/test display limits truncate candidates. Inspection does
not invoke factories or maintain a second index. Static import graphs are also derived code
observations: they cannot infer or overwrite contribution identities, owners, permissions,
ordered dependencies or law witnesses. Interpret import evidence using the existing project
boundaries, keeping type dependencies distinct from runtime dependencies. Compare analyzer
differences against those semantics; reproducing an old scanner's false positives or omissions
is not a framework law. Neither navigation nor an import graph alone justifies skipping gates.

Maintain definitions, consumers, registrations and witnesses as one coherent change. Run
behavior checks during editing and required gates on the integrated result. Reuse valid
results only while their actual dependencies and environmental conditions remain applicable.
Never rewrite baselines or frozen records to make synchronization succeed.

## Source declarations the architecture scanner recognizes

| Object | TypeScript | Python | Rust |
| --- | --- | --- | --- |
| vocabulary | `defineVocabulary('name', ['a', 'b'] as const)` | `define_vocabulary("name", ("a", "b"))` or `define_vocabulary("name", get_args(Alias))` with `Alias = Literal[...]` in the same file | `vocabulary! { pub enum T: "name" { A = "a", B = "b" } }` |
| failure family | `defineFailureFamily('name', ['A', 'B'] as const)` | `define_failure_family("name", ("A", "B"))` | `failure_family! { pub enum E: "name" { A = "A", B = "B" } }` |
| codec | `defineCodec({ name: 'n', discriminant: 'n.v1', ... })` | `define_codec(name="n", discriminant="n.v1", ...)` | `CodecSpec { name: "n", discriminant: "n.v1", .. }` |
| port | `interface Name` / `type Name =` | `class Name(Protocol)` | `trait Name` |
| test double | identifier matching `(Fake\|InMemory\|Stub)<Port>` | same | same |
| port law call | `describePortLaws('<Port>', ...)` | `port_laws("<Port>", ...)` | `port_laws!("<Port>", ...)` |
| derived projection | exported `build*\|plan*\|preflight*\|simulate*` | same, module-level `def` | same, `pub fn` |

## Architecture gates (`kit/arch`)

All languages now run five gate categories. `fakes-run-laws` and `derived-marked` are removed;
`one-representation` no longer rejects equal enum member sets. Sketch witness labels are
optional documentation, not proof of test execution.

| Gate | Scope |
| --- | --- |
| `import-direction` | Configured source dependency boundaries |
| `no-throw-in-core` | Unmarked exception/panic boundaries, not runtime permissions |
| `registry-complete` | Legacy export/source consistency; native catalog entries validate their actual composition instead |
| `one-representation` | Conflicting codec discriminants, not identical enum members |
| `sketch-valid` | Structure of explicitly consumed sketch files, not test-source string presence |

TypeScript `scanProject(root, catalog)` and Python `scan_project(root, catalog=...)` skip
registry/sketch copies. Rust provides `scan_project_with_catalog(root, &catalog)` for a real
native consumer; its generic scanner keeps the legacy path. JSON exports remain available
for actual external consumers. TypeScript/Python scaffolds consume a real counter catalog.

Duplicate-helper detection (same helper name in ≥3 files) is reported under `one-representation`
with severity `report`; it never fails the gate.

## Sketches — `sketches.json`

```json
{ "version": "kit-sketches.v1", "entries": [ { "shape": "...", "objects": [...],
  "operations": [...], "equations": [ { "claim": "...", "class": "strict|testable|heuristic",
  "witness": "type:<T> | test:<id> | DEVIATION: <reason>" } ], "failures": [...],
  "axes": {...}, "derived": {...}, "change": { "kind": "extension|refinement|loss",
  "declared_loss": [...] } } ] }
```

`shape` is one of: `map-in-context`, `natural-transformation`, `independent-requests`,
`dependent-sequence`, `traverse`, `views-fold`, `command-adt`, `capability-interface`, `codec`,
`anchor`, `resource-discipline`, `parameter-family`, `core-upgrade`. Witness labels are optional documentation; `change.kind = loss` requires non-empty `declared_loss`.

## Canonical form (all codecs, anchors, digests)

JCS (RFC 8785) restricted to the **safe-integer subset**:

- `null`, booleans, strings, arrays, objects;
- numbers only when integral and `|n| ≤ 2^53 − 1`, rendered without fraction or exponent;
  anything else fails with `CANONICAL_UNSUPPORTED_VALUE` (declared deviation from JCS, so that
  three languages agree byte-for-byte without reimplementing ES number formatting);
- object keys sorted by UTF-16 code units; string escaping per JSON with the short forms
  `\" \\ \b \f \n \r \t` and `\u00XX` (lowercase hex) for other control characters.

Digest is SHA-256 of the canonical UTF-8 bytes, lowercase hex.

## Failure

A failure is a plain value, never an exception, inside core:
`{ failure: true, family, code, message, context? }`. Kit-internal families:

- `kit.codec`: `CODEC_NOT_OBJECT`, `CODEC_UNKNOWN_DISCRIMINANT`, `CODEC_INVALID_KEYS`,
  `CODEC_INVALID_FIELD`, `CANONICAL_UNSUPPORTED_VALUE`
- `kit.fold`: `FOLD_KEY_NOT_TOTAL`
- `kit.registry`: `REGISTRY_UNREADABLE`, `REGISTRY_BAD_VERSION`, `REGISTRY_MALFORMED`

## Non-authoritative marker

`{ authoritative: false, reverse_write: false, derived_as: <kind>, fact_source, value }`
with `derived_as` from the closed vocabulary
`view | plan | preflight | simulation | external_claim | generated_evidence`.
Existing public dictionary ABIs may use `NonAuthoritativeDict`. Existing non-dictionary ABIs
may use `typing.Annotated[T, NonAuthoritativeReturn(...)]`; this is a type-level witness and
does not change the runtime value. Prepared commands, canonical reads, and canonical writes
use their corresponding return metadata and are not derived values.

Projects whose runtime does not depend on the kit package may use the equivalent standard-library
metadata form: `Annotated[T, "kit:non-authoritative derived_as=view fact_source=<owner> witness=test:<id>"]`.
The other tags are `kit:prepared-command`, `kit:canonical-read`, and
`kit:authoritative-write`, with the same fields as their object metadata counterparts.

## Anchor

`anchorOf(ids)` = `{ ids: sorted-unique, digest: sha256(canonical(ids)) }`;
`driftOf(anchor, current)` = `{ kind: "NONE" }` or `{ kind: "DRIFT", added, removed }`
(both sorted).

## Fold

`foldOrdered(items, totalKey, step, empty)` sorts by `totalKey` compared as UTF-16 code units
and folds left. Two items with the same key is `FOLD_KEY_NOT_TOTAL`.

## Law naming

Every law test's name starts with its tag from `law-classes.md`. TypeScript: `[TAG] ...`.
Python: `test_TAG__...`. Rust: generated suites put the tag in the module path
(`counter::idempotence::read_is_idempotent`); hand-written tests use `tag_...` (lowercase, single
underscore, to stay snake_case). A declared deviation is a passing test named
`DEVIATION_DECLARED ...` / `test_DEVIATION_DECLARED__...` / `deviation_declared::...`.

A `test:` witness in `sketches.json` is the law's name string as passed to the suite
(`"read is idempotent"`), which an explicitly requested reference checker may look for in test files. Default
architecture scans do not use this string as admission evidence. Actual law callbacks run through the test runner.

## Golden vectors — `fixtures/vectors/<discriminant>/<case>.json`

```json
{ "input": {...}, "canonical_utf8": "...", "sha256": "..." }
```

Every kit ships a vector runner. Every kit must pass every vector. Changing a vector is a
`loss` or `refinement` entry in `CHANGELOG.md`.


Rust native contribution metadata can start from `ContributionDeclaration::new(id)`.
`project` defaults to the declaration, `assemble` to `construct`; `check`,
`validate_binding`, and `verification` have empty defaults. These remain distinct overridable
operations for real transformations and external conditions. Projection is not compared
again to a second owner/version declaration, and owner-label changes do not gate file sync.
