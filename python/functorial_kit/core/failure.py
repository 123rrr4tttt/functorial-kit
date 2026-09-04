"""Closed failure family. A failure is a plain value; core never raises it."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class Failure:
    family: str
    code: str
    message: str
    context: Mapping[str, Any] | None = None

    @property
    def failure(self) -> bool:
        return True


@dataclass(frozen=True, slots=True)
class FailureFamily:
    name: str
    codes: tuple[str, ...]

    def fail(self, code: str, message: str, context: Mapping[str, Any] | None = None) -> Failure:
        if code not in self.codes:
            # kit:boundary — programming error in the caller, not a domain failure.
            raise ValueError(f"failure family {self.name}: unknown code {code!r}")
        return Failure(self.name, code, message, context)

    def matches(self, value: object) -> bool:
        return isinstance(value, Failure) and value.family == self.name and value.code in self.codes


def is_failure(value: object) -> bool:
    return isinstance(value, Failure)


def define_failure_family(name: str, codes: tuple[str, ...]) -> FailureFamily:
    return FailureFamily(name, tuple(codes))


class FailureError(Exception):
    """Shell-side only: lift a failure value into an exception at a declared boundary."""

    def __init__(self, failure: Failure) -> None:
        super().__init__(f"{failure.family}/{failure.code}: {failure.message}")
        self.failure = failure
