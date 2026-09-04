"""Codec: one pair T ⇄ canonical bytes with an exact-literal discriminant."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

from .canonical import canonicalize, codec_failures, digest_of
from .failure import Failure

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class Codec(Generic[T]):
    name: str
    discriminant: str
    discriminant_key: str
    keys: tuple[str, ...]
    _parse: Callable[[Mapping[str, Any]], T | Failure]
    _to_wire: Callable[[T], Mapping[str, Any]]

    def parse(self, value: object) -> T | Failure:
        if not isinstance(value, Mapping):
            return codec_failures.fail("CODEC_NOT_OBJECT", f"{self.name}: expected object")
        actual_disc = value.get(self.discriminant_key)
        if actual_disc != self.discriminant:
            return codec_failures.fail(
                "CODEC_UNKNOWN_DISCRIMINANT",
                f"{self.name}: expected {self.discriminant}",
                {"expected": self.discriminant, "actual": actual_disc},
            )
        expected = sorted(self.keys)
        actual = sorted(str(k) for k in value.keys())
        if actual != expected:
            return codec_failures.fail("CODEC_INVALID_KEYS", f"{self.name}: key set mismatch", {"expected": expected, "actual": actual})
        return self._parse(value)

    def to_wire(self, value: T) -> Mapping[str, Any]:
        return self._to_wire(value)

    def serialize(self, value: T) -> str | Failure:
        return canonicalize(self._to_wire(value))

    def digest(self, value: T) -> str | Failure:
        return digest_of(self._to_wire(value))


def define_codec(
    *,
    name: str,
    discriminant: str,
    keys: tuple[str, ...],
    parse: Callable[[Mapping[str, Any]], T | Failure],
    to_wire: Callable[[T], Mapping[str, Any]],
    discriminant_key: str = "kind",
) -> Codec[T]:
    return Codec(name, discriminant, discriminant_key, tuple(keys), parse, to_wire)
