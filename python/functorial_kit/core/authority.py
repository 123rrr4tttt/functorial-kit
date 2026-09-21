"""Non-authoritative markers for boxed and ABI-preserving derived values."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Generic, Literal, TypeVar, get_args

from .vocab import define_vocabulary

DerivedKind = Literal[
    "view",
    "plan",
    "preflight",
    "simulation",
    "external_claim",
    "generated_evidence",
]
derived_kinds = define_vocabulary("kit.derived_kind", get_args(DerivedKind))

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class NonAuthoritative(Generic[T]):
    derived_as: DerivedKind
    value: T
    fact_source: str = ""
    authoritative: Literal[False] = field(default=False, init=False)
    reverse_write: Literal[False] = field(default=False, init=False)


@dataclass(frozen=True, slots=True)
class NonAuthoritativeReturn:
    """Typing metadata for a legacy return whose runtime ABI must stay unchanged."""

    derived_as: DerivedKind
    fact_source: str
    witness: str
    authoritative: Literal[False] = field(default=False, init=False)
    reverse_write: Literal[False] = field(default=False, init=False)


@dataclass(frozen=True, slots=True)
class PreparedCommandReturn:
    """Typing metadata for a description that has not executed its effect."""

    effect_boundary: str
    witness: str


@dataclass(frozen=True, slots=True)
class CanonicalReadReturn:
    """Typing metadata for a read from the named canonical owner."""

    canonical_owner: str
    witness: str


@dataclass(frozen=True, slots=True)
class AuthoritativeWriteReturn:
    """Typing metadata for a return produced by the named canonical writer."""

    canonical_writer: str
    witness: str


class NonAuthoritativeDict(dict[str, Any]):
    """Dict-compatible realization for an existing public dictionary ABI."""

    authoritative: Literal[False] = False
    reverse_write: Literal[False] = False

    def __init__(
        self,
        value: dict[str, Any],
        *,
        derived_as: DerivedKind,
        fact_source: str = "",
    ) -> None:
        super().__init__(value)
        self.derived_as = derived_as
        self.fact_source = fact_source


def derived(
    kind: DerivedKind,
    value: T,
    *,
    fact_source: str = "",
) -> NonAuthoritative[T]:
    return NonAuthoritative(kind, value, fact_source)


def is_non_authoritative(value: object) -> bool:
    return isinstance(value, (NonAuthoritative, NonAuthoritativeDict))
