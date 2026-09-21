"""Read-only lexical inspection of composed contribution declarations."""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal

from .arch.config import KitConfig
from .contributions import ComposedContributions, Contribution, compose_contributions
from .core.failure import Failure

INSPECT_VERSION = "kit.contributions.inspect.v1"
MATCH_LIMIT = 100
SOURCE_EXTENSIONS = {
    ".py",
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
}
IGNORED_DIRECTORIES = {
    "__pycache__",
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".tox",
    ".venv",
    "build",
    "dist",
    "node_modules",
    "venv",
}

SearchClassification = Literal["source", "test"]
InspectIssue = dict[str, str]


def _issue(path: str, message: str) -> InspectIssue:
    return {"path": path, "message": message}


@dataclass(frozen=True, slots=True)
class SearchFile:
    path: Path
    relative: str
    classification: SearchClassification


@dataclass(frozen=True, slots=True)
class SearchScope:
    core_paths: tuple[str, ...]
    shell_paths: tuple[str, ...]
    test_paths: tuple[str, ...]
    missing_paths: tuple[str, ...]


def _has_symlink(path: Path) -> bool:
    current = path
    while current.name not in ("", "/"):
        if current.is_symlink():
            return True
        current = current.parent
    return False


def _inside_root(path: Path, root: Path) -> str | None:
    try:
        path.relative_to(root)
    except ValueError:
        return "path escapes project root"
    return None


def _search_scope(scope: SearchScope) -> dict[str, Any]:
    return {
        "method": "literal-references",
        "core_paths": list(scope.core_paths),
        "shell_paths": list(scope.shell_paths),
        "test_paths": list(scope.test_paths),
        "complete_dependency_graph": False,
        "match_limit": MATCH_LIMIT,
        "missing_paths": list(scope.missing_paths),
    }


def _catalog_issue(raw_catalog: Path, catalog_path: Path, root: Path) -> str | None:
    if not catalog_path.is_file():
        return "catalog file does not exist or is not a regular file"
    if _has_symlink(raw_catalog.absolute()):
        return "catalog path is a symlink"
    return None


def _configured_search_paths(
    root: Path,
    configured: str,
    classification: SearchClassification,
    issues: list[InspectIssue],
    missing: list[str],
    source: dict[Path, tuple[str, SearchClassification]],
) -> None:
    if not isinstance(configured, str) or not configured or "\\" in configured:
        issues.append(_issue(configured, f"search path {configured!r} must be a non-empty relative POSIX path"))
        return
    relative = Path(configured)
    if relative.is_absolute() or ".." in relative.parts or not relative.parts:
        issues.append(_issue(configured, f"search path {configured!r} must remain inside the project root"))
        return
    base = root / relative
    if _has_symlink(base):
        issues.append(_issue(configured, f"search path {configured!r} is a symlink"))
        return
    if not base.exists():
        missing.append(configured)
        return
    if base.is_file():
        target = base
        if target.suffix in SOURCE_EXTENSIONS:
            existing = source.get(target)
            next_classification: SearchClassification = "test" if classification == "test" or existing is not None and existing[1] == "test" else "source"
            source[target] = (target.relative_to(root).as_posix(), next_classification)
        return
    if not base.is_dir():
        issues.append(_issue(configured, f"search path {configured!r} is not a regular file or directory"))
        return
    if base.name in IGNORED_DIRECTORIES or base.name.startswith(".venv"):
        return
    for directory, names, files in os.walk(base, topdown=True, followlinks=False):
        names[:] = sorted(name for name in names if name not in IGNORED_DIRECTORIES and not name.startswith(".venv"))
        for name in sorted(files):
            target = Path(directory) / name
            if target.suffix not in SOURCE_EXTENSIONS:
                continue
            if _has_symlink(target):
                issues.append(_issue(target.relative_to(root).as_posix(), f"search path {target.relative_to(root).as_posix()} is a symlink"))
                continue
            if not target.is_file():
                issues.append(_issue(target.relative_to(root).as_posix(), f"search path {target.relative_to(root).as_posix()} is not a regular file"))
                continue
            existing = source.get(target)
            next_classification: SearchClassification = "test" if classification == "test" or existing is not None and existing[1] == "test" else "source"
            source[target] = (target.relative_to(root).as_posix(), next_classification)


def _collect_files(root: Path, config: KitConfig, catalog_relative: str | None) -> tuple[dict[Path, tuple[str, SearchClassification]], list[InspectIssue], tuple[str, ...]]:
    issues: list[InspectIssue] = []
    missing: list[str] = []
    found: dict[Path, tuple[str, SearchClassification]] = {}
    for value in config.core_paths:
        _configured_search_paths(root, value, "source", issues, missing, found)
    for value in config.shell_paths:
        _configured_search_paths(root, value, "source", issues, missing, found)
    for value in config.test_paths:
        _configured_search_paths(root, value, "test", issues, missing, found)
    if catalog_relative is not None:
        catalog = root / catalog_relative
        found[catalog] = (catalog_relative, "source")
    return found, issues, tuple(dict.fromkeys(missing))


def _read_lines(files: Mapping[Path, tuple[str, SearchClassification]]) -> tuple[dict[Path, list[str]], list[InspectIssue]]:
    lines_by_path: dict[Path, list[str]] = {}
    issues: list[InspectIssue] = []
    for path, (relative, _classification) in sorted(files.items(), key=lambda item: item[1][0]):
        try:
            lines_by_path[path] = path.read_text(encoding="utf-8").splitlines()
        except (OSError, UnicodeError) as error:
            issues.append(_issue(relative, f"unreadable UTF-8 ({error})"))
    return lines_by_path, issues


def _registry_projection(contribution: Contribution[Any, Any]) -> dict[str, list[dict[str, Any]]]:
    registries: dict[str, list[dict[str, Any]]] = {
        "codecs": [],
        "vocabularies": [],
        "failures": [],
        "ports": [],
    }
    for codec in contribution.codecs:
        registries["codecs"].append({"name": codec.name, "discriminant": codec.discriminant})
    for vocabulary in contribution.vocabularies:
        registries["vocabularies"].append({"name": vocabulary.name, "members": list(vocabulary.members)})
    for family in contribution.failures:
        registries["failures"].append({"name": family.name, "codes": list(family.codes)})
    for port in contribution.ports:
        registries["ports"].append({"name": port["name"]})
    return registries


def _witnesses(contribution: Contribution[Any, Any]) -> list[str]:
    witnesses: list[str] = []

    def visit(value: object) -> None:
        if isinstance(value, str) and value.startswith("test:"):
            if value not in witnesses:
                witnesses.append(value)
        elif isinstance(value, Mapping):
            for item in value.values():
                visit(item)
        elif isinstance(value, (list, tuple)):
            for item in value:
                visit(item)

    for sketch in contribution.sketches:
        visit(sketch.entry)
    return sorted(witnesses)


def _terms(contribution: Contribution[Any, Any], registries: Mapping[str, Sequence[Mapping[str, Any]]]) -> list[str]:
    terms = {contribution.id, *(obj.id for obj in contribution.objects)}
    factory_name = getattr(contribution.factory, "__name__", None)
    if isinstance(factory_name, str) and factory_name:
        terms.add(factory_name)
    for entries in registries.values():
        for entry in entries:
            name = entry.get("name")
            if isinstance(name, str) and name:
                terms.add(name)
    for witness in _witnesses(contribution):
        lookup = witness.removeprefix("test:")
        if lookup:
            terms.add(lookup)
    return sorted(terms)


def _matches(
    terms: Sequence[str],
    files: Mapping[Path, tuple[str, SearchClassification]],
    lines_by_path: Mapping[Path, Sequence[str]],
    classification: SearchClassification,
) -> list[dict[str, Any]]:
    matches: list[dict[str, Any]] = []
    for path, (relative, file_classification) in sorted(files.items(), key=lambda item: item[1][0]):
        if file_classification != classification:
            continue
        for line, text in enumerate(lines_by_path.get(path, ()), start=1):
            matched = sorted(term for term in terms if term in text)
            if matched:
                matches.append({"path": relative, "line": line, "terms": matched})
    return matches


def _object_output(
    contribution: Contribution[Any, Any],
    referenced_by: Mapping[str, tuple[str, ...]],
) -> list[dict[str, Any]]:
    return [
        {
            "id": obj.id,
            "kind": obj.kind,
            "owner": obj.owner,
            "references": list(obj.references),
            "referenced_by": list(referenced_by.get(obj.id, ())),
        }
        for obj in contribution.objects
    ]


def _contribution_output(
    contribution: Contribution[Any, Any],
    dependents: Mapping[str, tuple[str, ...]],
    referenced_by: Mapping[str, tuple[str, ...]],
    files: Mapping[Path, tuple[str, SearchClassification]],
    lines_by_path: Mapping[Path, Sequence[str]],
) -> dict[str, Any]:
    registries = _registry_projection(contribution)
    source = _matches(_terms(contribution, registries), files, lines_by_path, "source")
    test = _matches(_terms(contribution, registries), files, lines_by_path, "test")
    factory_name = getattr(contribution.factory, "__name__", None)
    symbol = factory_name if isinstance(factory_name, str) and factory_name else None
    return {
        "id": contribution.id,
        "owner": contribution.owner,
        "depends_on": list(contribution.depends_on),
        "dependents": list(dependents.get(contribution.id, ())),
        "objects": _object_output(contribution, referenced_by),
        "registries": registries,
        "factory": {"symbol": symbol},
        "witnesses": _witnesses(contribution),
        "source_matches": source[:MATCH_LIMIT],
        "test_matches": test[:MATCH_LIMIT],
        "source_match_count": len(source),
        "test_match_count": len(test),
        "source_matches_truncated": len(source) > MATCH_LIMIT,
        "test_matches_truncated": len(test) > MATCH_LIMIT,
    }


def _graph(composed: ComposedContributions[Any, Any]) -> tuple[dict[str, tuple[str, ...]], dict[str, tuple[str, ...]]]:
    objects_by_contribution: dict[str, set[str]] = {
        contribution.id: {obj.id for obj in contribution.objects} for contribution in composed.contributions
    }
    referenced_by: dict[str, list[str]] = {}
    for contribution in composed.contributions:
        for obj in contribution.objects:
            for reference in obj.references:
                referenced_by.setdefault(reference, []).append(obj.id)

    dependents: dict[str, list[str]] = {contribution.id: [] for contribution in composed.contributions}
    for provider in composed.contributions:
        for consumer in composed.contributions:
            if provider.id == consumer.id:
                continue
            references_provider_object = any(
                reference in objects_by_contribution[provider.id] for obj in consumer.objects for reference in obj.references
            )
            if provider.id in consumer.depends_on or references_provider_object:
                dependents.setdefault(provider.id, []).append(consumer.id)

    normalized_references = {key: tuple(values) for key, values in referenced_by.items()}
    normalized_dependents = {key: tuple(values) for key, values in dependents.items()}
    return normalized_dependents, normalized_references


def _composition_issues(composed: ComposedContributions[Any, Any] | Failure) -> list[InspectIssue]:
    if not isinstance(composed, Failure):
        return []
    return [_issue("contributionCatalog", composed.message)]


def _select(composed: ComposedContributions[Any, Any], query: str | None) -> tuple[list[Contribution[Any, Any]], list[InspectIssue]]:
    if query is None:
        return list(composed.contributions), []
    selected = [
        contribution
        for contribution in composed.contributions
        if contribution.id == query or any(obj.id == query for obj in contribution.objects)
    ]
    if len(selected) == 1:
        return selected, []
    message = "unknown contribution or object ID" if not selected else "ambiguous contribution or object ID"
    return [], [_issue("--id", f"{message}: {query}")]


def _parse_args(argv: Sequence[str]) -> argparse.Namespace | int:
    parser = argparse.ArgumentParser(prog="python -m functorial_kit contributions inspect")
    parser.add_argument("--catalog", required=True)
    parser.add_argument("--root", required=True)
    parser.add_argument("--id")
    try:
        return parser.parse_args(list(argv))
    except SystemExit as error:
        return int(error.code or 2)


def inspect_contributions(args: argparse.Namespace) -> int:
    # These helpers remain private to the check/sync owner. Importing here avoids a module import
    # cycle while still using the same trusted catalog loader and project-config parser.
    from .contributions_cli import _load_catalog, _project_config

    raw_catalog = Path(args.catalog)
    catalog_path = raw_catalog.resolve()
    root = Path(args.root).resolve()
    query = args.id if isinstance(args.id, str) else None
    issues: list[InspectIssue] = []
    catalog_relative: str | None = None
    scope = SearchScope(("src",), (), ("tests",), ())
    contributions: list[dict[str, Any]] = []

    if not root.is_dir():
        issues.append(_issue(str(root), "project root is not a directory"))
    catalog_error = None if root.is_dir() else "project root is unavailable"
    if root.is_dir():
        catalog_error = _catalog_issue(raw_catalog, catalog_path, root)
    if catalog_error is not None:
        issues.append(_issue("catalog", catalog_error))
    else:
        try:
            catalog_relative = catalog_path.relative_to(root).as_posix()
        except ValueError:
            catalog_relative = None

    catalog = None
    if catalog_error is None:
        loader_issues: list[str] = []
        previous_dont_write_bytecode = sys.dont_write_bytecode
        sys.dont_write_bytecode = True
        try:
            catalog = _load_catalog(catalog_path, loader_issues)
        finally:
            sys.dont_write_bytecode = previous_dont_write_bytecode
        issues.extend(_issue("contributionCatalog", message) for message in loader_issues)
    composed = compose_contributions(catalog.contributions) if catalog is not None else None
    if isinstance(composed, Failure):
        issues.extend(_composition_issues(composed))
        composed = None

    config: KitConfig | None = None
    if root.is_dir():
        config_issues: list[str] = []
        config = _project_config(root, config_issues)
        issues.extend(_issue("functorial-kit.json", message) for message in config_issues)
        if not config_issues:
            if not (root / "functorial-kit.json").exists():
                config = replace(config, core_paths=("src", *config.core_paths))
            scope = SearchScope(config.core_paths, config.shell_paths, config.test_paths, ())
        else:
            config = None

    files: dict[Path, tuple[str, SearchClassification]] = {}
    selected: list[Contribution[Any, Any]] = []
    if composed is not None and config is not None and not issues:
        selected, selector_issues = _select(composed, query)
        issues.extend(selector_issues)
        if not issues:
            files, search_issues, missing_paths = _collect_files(root, config, catalog_relative)
            issues.extend(search_issues)
            scope = SearchScope(scope.core_paths, scope.shell_paths, scope.test_paths, missing_paths)
            lines_by_path, read_issues = _read_lines(files)
            issues.extend(read_issues)
            if selected:
                dependents, referenced_by = _graph(composed)
                contributions = [
                    _contribution_output(contribution, dependents, referenced_by, files, lines_by_path)
                    for contribution in selected
                ]

    result = {
        "command": "contributions inspect",
        "version": INSPECT_VERSION,
        "root": str(root),
        "catalog": str(catalog_path),
        "ok": not issues,
        "query": query,
        "contributions": contributions,
        "issues": issues,
        "search_scope": _search_scope(scope),
    }
    sys.stdout.write(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    return 0 if not issues else 1


def main(argv: Sequence[str]) -> int:
    parsed = _parse_args(argv)
    if not isinstance(parsed, argparse.Namespace):
        return parsed
    return inspect_contributions(parsed)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
