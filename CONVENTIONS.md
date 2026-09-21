# Functorial Kit — cross-language conventions (v0)

Every kit (TypeScript, Python, Rust) realizes the same domain objects under the same names.
This file is the contract the three realizations are checked against; the golden vectors in
`fixtures/vectors/` are its witness.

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

A contribution owns an `id`, an authored `owner`, native declarations and an optional factory.
`defineContribution` / `define_contribution` do not invoke the factory. Composition collects
all structural issues into a kit Failure before exposing successful assembly. The supplied
order is authoritative: `dependsOn` / `depends_on` references earlier contributions; object
references are resolved against all contributed objects and may refer forward. Empty
composition is valid. Explicit assembly invokes only present factories, in order, returning
their native bindings without interpreting domain behavior.

Native definitions use `defineNativeContribution` / `define_native_contribution` with a
factory-free `ProjectedContributionSpec`, an explicit native assembler and binding validator.
The native result retains its definition and projected declaration; project consumers use
that same definition. An assembler may return the kit Failure directly; that Failure is
returned unchanged and binding validation is skipped. Codec projections carry only registry
identity (`name` and `discriminant`), so one native contribution may register real codecs
for distinct payload types without exporting serialization through the catalog boundary. Whole-catalog composition resolves cross-contribution references before
consumption. Binding validation checks the project's actual identities and capabilities;
projection success alone is not runtime permission or law evidence.

Objects carry `{id, kind, owner, references?}`. `kind` is project vocabulary: native types,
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

| Gate | Fails when |
| --- | --- |
| `import-direction` | a file under `core_paths` imports from `shell_paths`, or from a path containing `/shell/`, `/adapters/`, `/features/` |
| `no-throw-in-core` | a file under `core_paths` contains `throw` / `raise` / `panic!` / `.unwrap()` / `.expect(` outside a registered boundary; new Python boundaries declare `owner`, permitted `class`, registered `failure_family` (or `none` for a programmer defect), and a `test:` witness |
| `registry-complete` | a declaration is missing from its registry, or a registry entry has no declaration, or members differ |
| `one-representation` | two vocabularies or failure families declare the same member set; two codecs share a discriminant |
| `fakes-run-laws` | a test double for a registered port is not referenced from a file that calls the port law suite for that port |
| `derived-marked` | an exported `build*|plan*|preflight*|simulate*` function lacks a boxed/dict-compatible marker with `fact_source`, or ABI-preserving `NonAuthoritativeReturn` / `PreparedCommandReturn` / `CanonicalReadReturn` / `AuthoritativeWriteReturn` metadata with a present `test:` witness |
| `sketch-valid` | `sketches.json` is malformed, or a `test:` witness does not appear in any test file |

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
`anchor`, `resource-discipline`, `parameter-family`, `core-upgrade`. A `testable` equation must
carry a `test:` witness; `change.kind = loss` requires non-empty `declared_loss`.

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
(`"read is idempotent"`), which the gate looks for verbatim in the test files.

## Golden vectors — `fixtures/vectors/<discriminant>/<case>.json`

```json
{ "input": {...}, "canonical_utf8": "...", "sha256": "..." }
```

Every kit ships a vector runner. Every kit must pass every vector. Changing a vector is a
`loss` or `refinement` entry in `CHANGELOG.md`.
