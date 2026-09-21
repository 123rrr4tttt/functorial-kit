"""Read-only check and staged, idempotent sync for declarative contributions."""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import tempfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NoReturn

from .arch.config import CONFIG_VERSION, KitConfig, parse_config
from .contribution_inspect import inspect_contributions
from .contributions import (
    ComposedContributions,
    ContributionCatalog,
    compose_contributions,
)
from .core.canonical import SAFE_MAX, canonicalize
from .core.failure import Failure
from .core.registry import REGISTRY_VERSIONS, RegistryKind, parse_registry
from .sketch import validate_sketches

OWNERSHIP_VERSION = "kit.contributions.sync.v1"
OWNERSHIP_PATH = Path(".functorial/contributions.json")
REGISTRY_KINDS: tuple[RegistryKind, ...] = ("codecs", "vocabularies", "failures", "ports")


@dataclass(frozen=True, slots=True)
class SyncPlan:
    issues: tuple[str, ...]
    writes: Mapping[Path, bytes]
    source_bytes: Mapping[Path, bytes | None]


@dataclass(frozen=True, slots=True)
class OwnedSketch:
    content: dict[str, Any]
    entry_index: int


@dataclass(frozen=True, slots=True)
class OwnershipState:
    registries: dict[str, dict[str, dict[str, Any]]]
    sketches: dict[str, OwnedSketch]


class WriteFailure(Exception):
    message: str


def _json_bytes(value: Mapping[str, Any]) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")


def _read_json(path: Path) -> tuple[Mapping[str, Any] | None, str | None]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        return None, f"{path.name}: unreadable JSON ({error})"
    if not isinstance(value, dict):
        return None, f"{path.name}: JSON value must be an object"
    return value, None


def _same(left: object, right: object) -> bool:
    canonical_left = canonicalize(left)
    canonical_right = canonicalize(right)
    return (
        not isinstance(canonical_left, Failure)
        and not isinstance(canonical_right, Failure)
        and canonical_left == canonical_right
    )


def _relative_path(value: object, label: str, issues: list[str]) -> Path | None:
    if not isinstance(value, str) or not value or "\\" in value:
        issues.append(f"{label} must be a non-empty relative POSIX path")
        return None
    relative = Path(value)
    if relative.is_absolute() or ".." in relative.parts or relative.parts == ():
        issues.append(f"{label} must remain inside the project root")
        return None
    return relative


def _safe_target(root: Path, relative: Path) -> str | None:
    resolved = (root / relative).resolve(strict=False)
    try:
        resolved.relative_to(root)
    except ValueError:
        return "target escapes project root"
    current = root
    if (root / relative).is_symlink():
        return "target is a symlink"
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            return f"path component {part!r} is a symlink"
    if resolved.exists() and not resolved.is_file():
        return "target is not a regular file"
    return None


def _default_config(root: Path) -> KitConfig:
    return KitConfig(
        core_paths=(),
        shell_paths=(),
        test_paths=("tests",),
        registries_dir="registries",
        sketches="sketches.json",
        baseline=None,
    )


def _project_config(root: Path, issues: list[str]) -> KitConfig:
    path = root / "functorial-kit.json"
    if not path.exists():
        return _default_config(root)
    raw, error = _read_json(path)
    if error or raw is None or raw.get("version") != CONFIG_VERSION:
        issues.append("functorial-kit.json: invalid project config")
        return _default_config(root)
    parsed = parse_config(json.dumps(raw))
    if isinstance(parsed, Failure):
        issues.append("functorial-kit.json: invalid project config")
        return _default_config(root)
    return parsed


def _load_catalog(path: Path, issues: list[str]) -> ContributionCatalog | None:
    try:
        spec = importlib.util.spec_from_file_location("functorial_kit_contributions_catalog", path)
        if spec is None or spec.loader is None:
            issues.append("catalog import failed: Python could not create an import spec")
            return None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    except (OSError, ValueError, ImportError, SyntaxError) as error:
        issues.append(f"catalog import failed: {error}")
        return None
    raw = getattr(module, "contribution_catalog", None)
    if raw is None:
        issues.append("catalog has no contribution_catalog")
        return None
    if isinstance(raw, ContributionCatalog):
        catalog = raw
    elif isinstance(raw, Mapping):
        contributions = raw.get("contributions")
        registries_dir = raw.get("registries_dir")
        sketches_path = raw.get("sketches_path")
        if not isinstance(contributions, (list, tuple)):
            issues.append("catalog contributions must be an array or tuple")
            return None
        catalog = ContributionCatalog(
            contributions=tuple(contributions),
            registries_dir=registries_dir if isinstance(registries_dir, str) else None,
            sketches_path=sketches_path if isinstance(sketches_path, str) else None,
        )
    else:
        issues.append("contribution_catalog must be a ContributionCatalog or mapping")
        return None
    if not isinstance(catalog.contributions, Sequence):
        issues.append("catalog contributions must be a sequence")
        return None
    return catalog


def _desired_registries(composed: ComposedContributions[Any, Any]) -> dict[str, dict[str, dict[str, Any]]]:
    desired: dict[str, dict[str, dict[str, Any]]] = {kind: {} for kind in REGISTRY_KINDS}
    for kind in REGISTRY_KINDS:
        for entry in getattr(composed.registry_entries, kind):
            desired[kind][entry["name"]] = dict(entry)
    return desired


def _desired_sketches(catalog: ContributionCatalog) -> dict[str, dict[str, Any]]:
    desired: dict[str, dict[str, Any]] = {}
    for contribution in catalog.contributions:
        for sketch in contribution.sketches:
            desired.setdefault(sketch.object_id, dict(sketch.entry))
    return desired


def _parse_ownership(raw: Mapping[str, Any] | None) -> tuple[OwnershipState | None, list[str]]:
    if raw is None:
        return OwnershipState({kind: {} for kind in REGISTRY_KINDS}, {}), []
    if raw.get("version") != OWNERSHIP_VERSION:
        return None, [".functorial/contributions.json: unsupported ownership version"]
    raw_registries = raw.get("registries")
    raw_sketches = raw.get("sketches")
    if not isinstance(raw_registries, Mapping) or not isinstance(raw_sketches, Mapping):
        return None, [".functorial/contributions.json: registries and sketches must be objects"]
    registries: dict[str, dict[str, dict[str, Any]]] = {}
    issues: list[str] = []
    for kind in REGISTRY_KINDS:
        values = raw_registries.get(kind)
        if not isinstance(values, Mapping):
            issues.append(f".functorial/contributions.json: registries.{kind} must be an object")
            continue
        parsed_kind: dict[str, dict[str, Any]] = {}
        for name, value in values.items():
            content = value.get("content") if isinstance(value, Mapping) else None
            if not isinstance(name, str) or not name or not isinstance(content, Mapping):
                issues.append(f".functorial/contributions.json: malformed registries.{kind} entry")
                continue
            parsed_kind[name] = dict(content)
        registries[kind] = parsed_kind
    sketches: dict[str, OwnedSketch] = {}
    for object_id, value in raw_sketches.items():
        content = value.get("content") if isinstance(value, Mapping) else None
        entry_index = value.get("entry_index") if isinstance(value, Mapping) else None
        if not isinstance(object_id, str) or not object_id or not isinstance(content, Mapping) or not isinstance(entry_index, int) or entry_index < 0 or entry_index > SAFE_MAX:
            issues.append(".functorial/contributions.json: malformed sketches entry")
            continue
        sketches[object_id] = OwnedSketch(dict(content), entry_index)
    if issues:
        return None, issues
    return OwnershipState(registries, sketches), []


def _ownership_bytes(
    desired_registries: Mapping[str, Mapping[str, dict[str, Any]]],
    desired_sketches: Mapping[str, dict[str, Any]],
    sketch_indices: Mapping[str, int],
) -> bytes:
    registries = {
        kind: {name: {"content": content} for name, content in sorted(names.items())}
        for kind, names in desired_registries.items()
    }
    sketches = {
        object_id: {"content": content, "entry_index": sketch_indices[object_id]}
        for object_id, content in sorted(desired_sketches.items())
    }
    return _json_bytes({"version": OWNERSHIP_VERSION, "registries": registries, "sketches": sketches})


def _plan_registry(
    kind: RegistryKind,
    path: Path,
    desired_kind: dict[str, dict[str, Any]],
    ownership_kind: dict[str, dict[str, Any]],
    issues: list[str],
) -> bytes | None:
    raw, error = _read_json(path) if path.exists() else (None, None)
    if error:
        issues.append(error)
        return None
    if raw is None:
        raw = {"version": REGISTRY_VERSIONS[kind], "entries": []}
    parsed = parse_registry(kind, json.dumps(raw))
    if isinstance(parsed, Failure):
        issues.append(f"{kind}.json: {parsed.message}")
        return None
    current_entries = list(raw.get("entries", []))
    names = [entry.get("name") for entry in current_entries if isinstance(entry, Mapping)]
    duplicates = {name for name in names if name is not None and names.count(name) > 1}
    for name in duplicates & (set(desired_kind) | set(ownership_kind)):
        issues.append(f"{kind}.json: duplicate entry name {name!r}")

    output: list[Mapping[str, Any]] = []
    seen: set[str] = set()
    for entry in current_entries:
        if not isinstance(entry, Mapping):
            continue
        name = entry.get("name")
        if not isinstance(name, str):
            continue
        desired_content = desired_kind.get(name)
        owned_content = ownership_kind.get(name)
        if desired_content is not None:
            if _same(entry, desired_content):
                output.append(entry)
                seen.add(name)
            elif owned_content is not None and _same(entry, owned_content):
                output.append(desired_content)
                seen.add(name)
            else:
                issues.append(f"{kind}.json: existing different entry {name!r} is not managed by this catalog")
        elif owned_content is not None:
            if _same(entry, owned_content):
                continue
            issues.append(f"{kind}.json: managed entry {name!r} was hand-modified; resolve it before sync")
        else:
            output.append(entry)
    for name, desired_content in desired_kind.items():
        if name not in seen:
            output.append(desired_content)

    projected = dict(raw)
    projected["version"] = REGISTRY_VERSIONS[kind]
    projected["entries"] = output
    return _json_bytes(projected)


def _plan_sketches(
    path: Path,
    desired: dict[str, dict[str, Any]],
    ownership: dict[str, OwnedSketch],
    issues: list[str],
) -> tuple[bytes, dict[str, int]] | None:
    raw, error = _read_json(path) if path.exists() else (None, None)
    if error:
        issues.append(error)
        return None
    if raw is None:
        raw = {"version": "kit-sketches.v1", "entries": []}
    if raw.get("version") != "kit-sketches.v1":
        issues.append("sketches.json: expected version kit-sketches.v1")
        return None
    current_entries = list(raw.get("entries", []))
    if not all(isinstance(entry, Mapping) for entry in current_entries):
        issues.append("sketches.json: entries must be objects")
        return None

    claimed_by: dict[int, str] = {}
    assignments: dict[str, int] = {}

    def claim(index: int, object_id: str) -> None:
        previous = claimed_by.get(index)
        if previous is not None:
            issues.append(f"sketches.json: index {index} is claimed by both {previous!r} and {object_id!r}")
            return
        claimed_by[index] = object_id
        assignments[object_id] = index

    # Exact index anchors survive unrelated insertions and distinguish identical entries.
    for object_id, record in sorted(ownership.items()):
        index = record.entry_index
        if 0 <= index < len(current_entries) and _same(current_entries[index], record.content):
            claim(index, object_id)

    # A removal can shift a managed entry. Relocate only an unclaimed exact-content match.
    for object_id, record in sorted(ownership.items()):
        if object_id in assignments:
            continue
        candidates = [
            index
            for index, entry in enumerate(current_entries)
            if index not in claimed_by and _same(entry, record.content)
        ]
        if len(candidates) == 1:
            claim(candidates[0], object_id)
        elif len(candidates) > 1:
            issues.append(f"sketches.json: managed sketch for object {object_id!r} is ambiguous")
        elif 0 <= record.entry_index < len(current_entries):
            issues.append(f"sketches.json: managed sketch for object {object_id!r} was hand-modified; resolve it before sync")

    # Newly managed identities may adopt identical unmanaged entries, one index at a time.
    for object_id, content in desired.items():
        if object_id in assignments:
            continue
        candidates = [
            index
            for index, entry in enumerate(current_entries)
            if index not in claimed_by and _same(entry, content)
        ]
        if candidates:
            claim(candidates[0], object_id)

    remove: set[int] = set()
    replace: dict[int, dict[str, Any]] = {}
    for object_id, index in assignments.items():
        if object_id in desired:
            replace[index] = desired[object_id]
        else:
            remove.add(index)

    output: list[Mapping[str, Any]] = []
    original_to_output: dict[int, int] = {}
    for index, entry in enumerate(current_entries):
        if index in remove:
            continue
        replacement = replace.get(index)
        output.append(replacement if replacement is not None else entry)
        original_to_output[index] = len(output) - 1

    appended: list[str] = []
    sketch_indices: dict[str, int] = {}
    for object_id, content in desired.items():
        if object_id in assignments:
            sketch_indices[object_id] = original_to_output[assignments[object_id]]
        else:
            appended.append(object_id)
            output.append(content)
            sketch_indices[object_id] = len(output) - 1

    if not desired and not ownership:
        return None
    projected = dict(raw)
    projected["version"] = "kit-sketches.v1"
    projected["entries"] = output
    return _json_bytes(projected), sketch_indices


def _test_text(root: Path, config: KitConfig) -> str:
    ignored = {"__pycache__", ".venv", "node_modules", ".git", "dist", "build"}
    chunks: list[str] = []
    for configured in config.test_paths:
        base = root / configured
        if not base.exists():
            continue
        paths = [base] if base.is_file() else sorted(base.rglob("*.py"))
        for path in paths:
            if any(part in ignored for part in path.parts):
                continue
            chunks.append(path.read_text(encoding="utf-8"))
    return "\n".join(chunks)


def _validate_projected_sketches(
    path: Path,
    projected: bytes | None,
    root: Path,
    config: KitConfig,
    issues: list[str],
) -> None:
    text = projected.decode("utf-8") if projected is not None else (path.read_text(encoding="utf-8") if path.exists() else None)
    if text is None:
        return
    tests = _test_text(root, config)
    issues.extend(f"sketches.json: {issue.message}" for issue in validate_sketches(text, lambda test_id: test_id in tests))


def _plan(root: Path, catalog: ContributionCatalog) -> SyncPlan:
    issues: list[str] = []
    composed = compose_contributions(catalog.contributions)
    if isinstance(composed, Failure):
        raw_issues = composed.context.get("issues", ()) if composed.context else ()
        return SyncPlan(tuple(f"contribution {issue['source']}: {issue['message']}" for issue in raw_issues), {}, {})

    config = _project_config(root, issues)
    registries_relative = _relative_path(
        catalog.registries_dir if catalog.registries_dir is not None else config.registries_dir,
        "catalog registries_dir",
        issues,
    )
    sketches_relative = _relative_path(
        catalog.sketches_path if catalog.sketches_path is not None else config.sketches,
        "catalog sketches_path",
        issues,
    )
    if registries_relative is None or sketches_relative is None:
        return SyncPlan(tuple(issues), {}, {})

    ownership_path = root / OWNERSHIP_PATH
    source_bytes: dict[Path, bytes | None] = {}
    source_bytes[ownership_path] = _source_bytes(ownership_path)
    ownership_raw, ownership_error = _read_json(ownership_path) if ownership_path.exists() else (None, None)
    if ownership_error:
        issues.append(str(ownership_error).replace(ownership_path.name, ".functorial/contributions.json"))
    ownership, ownership_issues = _parse_ownership(ownership_raw)
    issues.extend(ownership_issues)

    desired_registries = _desired_registries(composed)
    desired_sketches = _desired_sketches(catalog)
    if ownership is None:
        ownership = OwnershipState({kind: {} for kind in REGISTRY_KINDS}, {})

    relevant_registry_kinds: list[RegistryKind] = [
        kind
        for kind in REGISTRY_KINDS
        if desired_registries[kind] or ownership.registries[kind]
    ]
    candidate_paths = [ownership_path]
    candidate_paths.extend(root / registries_relative / f"{kind}.json" for kind in relevant_registry_kinds)
    sketches_target = root / sketches_relative
    if desired_sketches or ownership.sketches:
        candidate_paths.append(sketches_target)

    alias_detected = False
    resolved_targets: dict[Path, Path] = {}
    for relative in [path.relative_to(root) for path in candidate_paths]:
        target = root / relative
        if error := _safe_target(root, relative):
            issues.append(f"{relative.as_posix()}: {error}")
            alias_detected = True
            continue
        resolved = target.resolve(strict=False)
        if resolved in resolved_targets:
            issues.append(
                f"aliased output paths: {resolved_targets[resolved].relative_to(root).as_posix()} and "
                f"{target.relative_to(root).as_posix()} resolve to {resolved.as_posix()}"
            )
            alias_detected = True
        else:
            resolved_targets[resolved] = target
    if alias_detected:
        return SyncPlan(tuple(issues), {}, source_bytes)

    writes: dict[Path, bytes] = {}
    sketch_indices: dict[str, int] = {}
    for kind in relevant_registry_kinds:
        relative = registries_relative / f"{kind}.json"
        target = root / relative
        source_bytes[target] = _source_bytes(target)
        projected = _plan_registry(kind, target, desired_registries[kind], ownership.registries[kind], issues)
        if projected is not None and (not target.exists() or target.read_bytes() != projected):
            writes[target] = projected

    if desired_sketches or ownership.sketches:
        source_bytes[sketches_target] = _source_bytes(sketches_target)
        projected_sketches = _plan_sketches(sketches_target, desired_sketches, ownership.sketches, issues)
        _validate_projected_sketches(
            sketches_target,
            projected_sketches[0] if projected_sketches is not None else None,
            root,
            config,
            issues,
        )
        if projected_sketches is not None:
            sketch_indices = projected_sketches[1]
            if not sketches_target.exists() or sketches_target.read_bytes() != projected_sketches[0]:
                writes[sketches_target] = projected_sketches[0]

    # Validation and ownership conflicts are fail-closed: expose no staged writes even when a
    # lower-level planner was able to construct a projection before discovering the conflict.
    if issues:
        return SyncPlan(tuple(issues), {}, source_bytes)

    if desired_registries or desired_sketches or ownership_path.exists():
        if error := _safe_target(root, OWNERSHIP_PATH):
            issues.append(f".functorial/contributions.json: {error}")
        else:
            projected_ownership = _ownership_bytes(desired_registries, desired_sketches, sketch_indices)
            if not ownership_path.exists() or ownership_path.read_bytes() != projected_ownership:
                writes[ownership_path] = projected_ownership

    return SyncPlan(tuple(issues), writes, source_bytes)

def _stage(path: Path, content: bytes) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=f".{path.name}.stage-", dir=path.parent)
    os.close(descriptor)
    staged = Path(name)
    staged.write_text(content.decode("utf-8"), encoding="utf-8")
    return staged


def _source_bytes(path: Path) -> bytes | None:
    return path.read_bytes() if path.exists() else None


def _write_failure(message: str) -> NoReturn:
    raise WriteFailure(message)


def perform_writes(
    root: Path,
    writes: Mapping[Path, bytes],
    planning_bytes: Mapping[Path, bytes | None],
) -> list[Path]:
    """Stage every mutation, recheck planning sources, replace atomically, and roll back."""

    for path in writes:
        if path not in planning_bytes:
            _write_failure(f"{path.relative_to(root)} has no planning-time source snapshot")
        if _source_bytes(path) != planning_bytes[path]:
            _write_failure(f"{path.relative_to(root)} changed after planning")

    observed = {path: _source_bytes(path) for path in writes}
    rollback: dict[Path, Path | None] = {}
    staged: dict[Path, Path] = {}
    rollback_staged: dict[Path, Path] = {}
    completed: list[Path] = []
    retained_recovery: list[Path] = []
    try:
        for path, content in writes.items():
            relative = path.relative_to(root)
            if error := _safe_target(root, relative):
                _write_failure(f"{relative}: {error}")
            staged[path] = _stage(path, content)
            if observed[path] is not None:
                rollback_staged[path] = _stage(path, observed[path] or b"")
                rollback[path] = rollback_staged[path]
            else:
                rollback[path] = None
        for path, original in observed.items():
            if _source_bytes(path) != original:
                _write_failure(f"{path.relative_to(root)} changed during sync preflight")
        for path, temporary in staged.items():
            if path.is_symlink() or _source_bytes(path) != observed[path]:
                _write_failure(f"{path.relative_to(root)} changed during sync replacement")
            os.replace(temporary, path)
            completed.append(path)
    except (OSError, WriteFailure) as error:
        unrecovered: list[str] = []
        for path in reversed(completed):
            recovery = rollback[path]
            try:
                if recovery is None:
                    path.unlink(missing_ok=True)
                else:
                    os.replace(recovery, path)
            except OSError:
                relative = path.relative_to(root)
                unrecovered.append(relative.as_posix())
                if recovery is not None:
                    retained_recovery.append(recovery)
        message = str(error)
        if unrecovered:
            message += f"; rollback incomplete for: {', '.join(unrecovered)}; retained recovery files: {', '.join(str(path) for path in retained_recovery)}"
        raise WriteFailure(message) from error
    finally:
        retained = set(retained_recovery)
        for temporary in [*staged.values(), *rollback_staged.values()]:
            if temporary in retained:
                continue
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
    return completed

def _parse_args(argv: Sequence[str]) -> argparse.Namespace | int:
    parser = argparse.ArgumentParser(prog="python -m functorial_kit contributions")
    subparsers = parser.add_subparsers(dest="command", required=True)
    for command in ("check", "sync", "inspect"):
        command_parser = subparsers.add_parser(command)
        command_parser.add_argument("--catalog", required=True)
        command_parser.add_argument("--root", required=True)
        if command == "inspect":
            command_parser.add_argument("--id")
    try:
        return parser.parse_args(list(argv))
    except SystemExit as error:
        return int(error.code or 2)


def main(argv: Sequence[str]) -> int:
    parsed = _parse_args(argv)
    if not isinstance(parsed, argparse.Namespace):
        return parsed
    args = parsed
    catalog_path = Path(args.catalog).resolve()
    root = Path(args.root).resolve()
    command = args.command
    if command == "inspect":
        return inspect_contributions(args)

    issues: list[str] = []
    if not catalog_path.is_file():
        issues.append("catalog file does not exist")
        catalog = None
    else:
        catalog = _load_catalog(catalog_path, issues)
    plan = _plan(root, catalog) if catalog is not None else SyncPlan(tuple(issues), {}, {})
    changed: list[Path] = []
    write_error: str | None = None
    postcheck: SyncPlan | None = None
    if command == "sync" and not plan.issues:
        try:
            changed = perform_writes(root, plan.writes, plan.source_bytes)
            # Reuse the already-loaded inert catalog. This is a read-only postcondition check;
            # any drift or error is reported without attempting a second mutation.
            if catalog is not None:
                postcheck = _plan(root, catalog)
        except WriteFailure as error:
            write_error = str(error)
    all_issues = [*plan.issues]
    if write_error is not None:
        all_issues.append(write_error)
    remaining_paths: list[Path] = []
    if postcheck is not None:
        all_issues.extend(f"post-sync validation: {issue}" for issue in postcheck.issues)
        remaining_paths = list(postcheck.writes)
        if remaining_paths:
            all_issues.append(
                "post-sync validation remains drifted: "
                + ", ".join(path.relative_to(root).as_posix() for path in sorted(remaining_paths))
            )
    relative_changes = sorted(path.relative_to(root).as_posix() for path in changed)
    result = {
        "command": f"contributions {command}",
        "catalog": str(catalog_path),
        "root": str(root),
        "clean": not all_issues and not (plan.writes if command == "check" else remaining_paths),
        "issues": all_issues,
        "changed_paths": relative_changes if command == "sync" else sorted(path.relative_to(root).as_posix() for path in plan.writes),
    }
    sys.stdout.write(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    success = not all_issues and not (plan.writes if command == "check" else remaining_paths)
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
