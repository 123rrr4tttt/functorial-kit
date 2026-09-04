"""Example objects shipped with the kit: used by scaffolds, law-suite examples, and golden vectors."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from .core.canonical import SAFE_MAX, codec_failures
from .core.codec import define_codec
from .core.failure import Failure


@dataclass(frozen=True, slots=True)
class Nested:
    flag: bool
    note: str | None


@dataclass(frozen=True, slots=True)
class KitExample:
    id: str
    tags: tuple[str, ...]
    count: int
    nested: Nested
    kind: Literal["kit-example.v1"] = "kit-example.v1"


def _bad(field: str) -> Failure:
    return codec_failures.fail("CODEC_INVALID_FIELD", f"kit-example: invalid {field}", {"field": field})


def _parse(raw: Mapping[str, Any]) -> KitExample | Failure:
    if not isinstance(raw["id"], str):
        return _bad("id")
    if not isinstance(raw["tags"], list) or not all(isinstance(t, str) for t in raw["tags"]):
        return _bad("tags")
    count = raw["count"]
    if isinstance(count, bool) or not isinstance(count, int) or abs(count) > SAFE_MAX:
        return _bad("count")
    nested = raw["nested"]
    if (
        not isinstance(nested, Mapping)
        or sorted(nested.keys()) != ["flag", "note"]
        or not isinstance(nested["flag"], bool)
        or not (nested["note"] is None or isinstance(nested["note"], str))
    ):
        return _bad("nested")
    return KitExample(raw["id"], tuple(raw["tags"]), count, Nested(nested["flag"], nested["note"]))


def _to_wire(value: KitExample) -> Mapping[str, Any]:
    return {
        "kind": value.kind,
        "id": value.id,
        "tags": list(value.tags),
        "count": value.count,
        "nested": {"flag": value.nested.flag, "note": value.nested.note},
    }


kit_example_codec = define_codec(
    name="kit-example",
    discriminant="kit-example.v1",
    keys=("kind", "id", "tags", "count", "nested"),
    parse=_parse,
    to_wire=_to_wire,
)


class Counter(Protocol):
    """Example port used by the scaffold's law suite."""

    def increment(self, by: int) -> None: ...

    def read(self) -> int: ...


class InMemoryCounter:
    def __init__(self) -> None:
        self._value = 0

    def increment(self, by: int) -> None:
        self._value += by

    def read(self) -> int:
        return self._value
