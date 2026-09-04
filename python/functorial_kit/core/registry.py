"""Append-only single-file registries with exact version literals. Pure: takes file text."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, get_args

from .failure import Failure, define_failure_family
from .vocab import define_vocabulary

registry_failures = define_failure_family("kit.registry", ("REGISTRY_UNREADABLE", "REGISTRY_BAD_VERSION", "REGISTRY_MALFORMED"))

RegistryKind = Literal["codecs", "vocabularies", "failures", "ports"]
registry_kinds = define_vocabulary("kit.registry_kind", get_args(RegistryKind))

REGISTRY_VERSIONS: Mapping[str, str] = {
    "codecs": "kit-registry.codecs.v1",
    "vocabularies": "kit-registry.vocabularies.v1",
    "failures": "kit-registry.failures.v1",
    "ports": "kit-registry.ports.v1",
}


@dataclass(frozen=True, slots=True)
class Registry:
    kind: RegistryKind
    entries: tuple[Mapping[str, Any], ...]

    def members_by_name(self) -> dict[str, tuple[str, ...]]:
        out: dict[str, tuple[str, ...]] = {}
        for e in self.entries:
            if self.kind == "codecs":
                out[e["name"]] = (e["discriminant"],)
            elif self.kind == "vocabularies":
                out[e["name"]] = tuple(e["members"])
            elif self.kind == "failures":
                out[e["name"]] = tuple(e["codes"])
            else:
                out[e["name"]] = ()
        return out


def _strings(v: object) -> bool:
    return isinstance(v, list) and all(isinstance(s, str) for s in v)


def _valid_entry(kind: RegistryKind, e: object) -> bool:
    if not isinstance(e, Mapping) or not isinstance(e.get("name"), str):
        return False
    if kind == "codecs":
        return isinstance(e.get("discriminant"), str)
    if kind == "vocabularies":
        return _strings(e.get("members"))
    if kind == "failures":
        return _strings(e.get("codes"))
    return True


def parse_registry(kind: RegistryKind, text: str) -> Registry | Failure:
    try:
        raw = json.loads(text)
    except ValueError:
        return registry_failures.fail("REGISTRY_UNREADABLE", f"{kind}: not JSON")
    if not isinstance(raw, Mapping):
        return registry_failures.fail("REGISTRY_MALFORMED", f"{kind}: not an object")
    if raw.get("version") != REGISTRY_VERSIONS[kind]:
        return registry_failures.fail("REGISTRY_BAD_VERSION", f"{kind}: expected {REGISTRY_VERSIONS[kind]}", {"actual": raw.get("version")})
    entries = raw.get("entries")
    if not isinstance(entries, list) or not all(_valid_entry(kind, e) for e in entries):
        return registry_failures.fail("REGISTRY_MALFORMED", f"{kind}: malformed entries")
    return Registry(kind, tuple(entries))


@dataclass(frozen=True, slots=True)
class Completeness:
    missing_from_registry: tuple[str, ...]
    missing_from_source: tuple[str, ...]
    members_differ: tuple[str, ...]


def completeness(registered: Mapping[str, Sequence[str]], declared: Mapping[str, Sequence[str]]) -> Completeness:
    return Completeness(
        tuple(sorted(k for k in declared if k not in registered)),
        tuple(sorted(k for k in registered if k not in declared)),
        tuple(sorted(k for k in declared if k in registered and sorted(registered[k]) != sorted(declared[k]))),
    )
