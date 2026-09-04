"""Closed vocabulary: one owner, exhaustive matching everywhere else.

Pair with a ``Literal`` alias for the type level::

    Status = Literal["active", "blocked"]
    status = define_vocabulary("status", get_args(Status))
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import NoReturn


@dataclass(frozen=True, slots=True)
class Vocabulary:
    name: str
    members: tuple[str, ...]

    def has(self, value: object) -> bool:
        return isinstance(value, str) and value in self.members

    def assert_never(self, value: NoReturn) -> NoReturn:
        # kit:boundary — reached only when exhaustive matching was violated at type-check time.
        raise AssertionError(f"vocabulary {self.name}: unexpected member {value!r}")


def define_vocabulary(name: str, members: tuple[str, ...]) -> Vocabulary:
    return Vocabulary(name, tuple(members))
