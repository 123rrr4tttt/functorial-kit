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

## Registries — `registries/*.json` (append-only, one file per kind)

| File | Version literal | Entry |
| --- | --- | --- |
| `codecs.json` | `kit-registry.codecs.v1` | `{ "name", "discriminant" }` |
| `vocabularies.json` | `kit-registry.vocabularies.v1` | `{ "name", "members": [...] }` |
| `failures.json` | `kit-registry.failures.v1` | `{ "name", "codes": [...] }` |
| `ports.json` | `kit-registry.ports.v1` | `{ "name" }` |

Registry completeness is bidirectional: every declaration in source has an entry with equal
members; every entry has a declaration in source.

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
| `no-throw-in-core` | a file under `core_paths` contains `throw` / `raise` / `panic!` / `.unwrap()` / `.expect(` outside a line marked `kit:boundary` |
| `registry-complete` | a declaration is missing from its registry, or a registry entry has no declaration, or members differ |
| `one-representation` | two vocabularies or failure families declare the same member set; two codecs share a discriminant |
| `fakes-run-laws` | a test double for a registered port is not referenced from a file that calls the port law suite for that port |
| `derived-marked` | an exported `build*|plan*|preflight*|simulate*` function neither mentions `NonAuthoritative` in its signature nor calls `derived(` |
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

`{ authoritative: false, derived_as: <kind>, value }` with `derived_as` from the closed
vocabulary `view | plan | preflight | simulation | external_claim`.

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
