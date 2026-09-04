"""Ordered fold: sort by a total key, then fold left. Permutation-invariant by construction."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import TypeVar

from .canonical import code_unit_key
from .failure import Failure, define_failure_family

fold_failures = define_failure_family("kit.fold", ("FOLD_KEY_NOT_TOTAL",))

Item = TypeVar("Item")
Acc = TypeVar("Acc")


def fold_ordered(items: Iterable[Item], total_key: Callable[[Item], str], step: Callable[[Acc, Item], Acc], empty: Acc) -> Acc | Failure:
    keyed = sorted(((total_key(i), i) for i in items), key=lambda kv: code_unit_key(kv[0]))
    for (a, _), (b, _) in zip(keyed, keyed[1:], strict=False):
        if a == b:
            return fold_failures.fail("FOLD_KEY_NOT_TOTAL", f"duplicate key {a}", {"key": a})
    acc = empty
    for _, item in keyed:
        acc = step(acc, item)
    return acc
