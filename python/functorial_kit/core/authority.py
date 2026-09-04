"""Non-authoritative marker for derived values (views, plans, preflights, simulations)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Generic, Literal, TypeVar, get_args

from .vocab import define_vocabulary

DerivedKind = Literal["view", "plan", "preflight", "simulation", "external_claim"]
derived_kinds = define_vocabulary("kit.derived_kind", get_args(DerivedKind))

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class NonAuthoritative(Generic[T]):
    derived_as: DerivedKind
    value: T
    authoritative: Literal[False] = field(default=False, init=False)


def derived(kind: DerivedKind, value: T) -> NonAuthoritative[T]:
    return NonAuthoritative(kind, value)


def is_non_authoritative(value: object) -> bool:
    return isinstance(value, NonAuthoritative)
