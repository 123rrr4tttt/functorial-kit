"""Anchor: "I read this id set; refuse if it is no longer this set." """

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from .canonical import canonicalize, code_unit_key, sha256_hex


@dataclass(frozen=True, slots=True)
class Anchor:
    ids: tuple[str, ...]
    digest: str


@dataclass(frozen=True, slots=True)
class Drift:
    kind: Literal["NONE", "DRIFT"]
    added: tuple[str, ...] = ()
    removed: tuple[str, ...] = ()


def _sorted_unique(ids: Iterable[str]) -> tuple[str, ...]:
    return tuple(sorted(set(ids), key=code_unit_key))


def anchor_of(ids: Iterable[str]) -> Anchor:
    sorted_ids = _sorted_unique(ids)
    canonical = canonicalize(list(sorted_ids))
    return Anchor(sorted_ids, sha256_hex(canonical if isinstance(canonical, str) else "[]"))


def drift_of(anchor: Anchor, current: Iterable[str]) -> Drift:
    now = _sorted_unique(current)
    before, after = set(anchor.ids), set(now)
    added = tuple(i for i in now if i not in before)
    removed = tuple(i for i in anchor.ids if i not in after)
    return Drift("NONE") if not added and not removed else Drift("DRIFT", added, removed)
