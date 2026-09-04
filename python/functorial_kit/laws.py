"""Law-suite templates: functions returning pytest test classes, parameterized by the implementation.

Usage in a test module::

    TestRecordCodec = codec_laws(record_codec, record_strategy)

Test names carry the law tag as the first token after ``test_``.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeVar

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from .core.anchor import anchor_of, drift_of
from .core.codec import Codec
from .core.failure import Failure, is_failure
from .core.fold import fold_failures, fold_ordered

T = TypeVar("T")
Impl = TypeVar("Impl")

_SETTINGS = settings(
    max_examples=int(os.environ.get("KIT_LAW_RUNS", "100")),
    suppress_health_check=[HealthCheck.too_slow],
    deadline=None,
    derandomize=os.environ.get("KIT_LAW_SEED") is not None,
)


@dataclass(frozen=True, slots=True)
class Deviation:
    law: str
    reason: str


def _deviation_tests(deviations: Sequence[Deviation]) -> dict[str, Callable[[Any], None]]:
    out: dict[str, Callable[[Any], None]] = {}
    for i, d in enumerate(deviations):
        def test(self: Any, _d: Deviation = d) -> None:
            assert _d.reason
        test.__doc__ = f"DEVIATION_DECLARED {d.law}: {d.reason}"
        out[f"test_DEVIATION_DECLARED__{i}_{d.law}"] = test
    return out


def _reorder_keys(value: Any) -> Any:
    if isinstance(value, list):
        return [_reorder_keys(v) for v in value]
    if isinstance(value, Mapping):
        return {k: _reorder_keys(value[k]) for k in reversed(list(value.keys()))}
    return value


def codec_laws(codec: Codec[T], strategy: st.SearchStrategy[T], deviations: Sequence[Deviation] = ()) -> type:
    @_SETTINGS
    @given(strategy)
    def test_ROUNDTRIP__parse_serialize(self: Any, x: T) -> None:
        wire = codec.serialize(x)
        assert isinstance(wire, str), wire
        back = codec.parse(json.loads(wire))
        assert not is_failure(back), back
        assert codec.serialize(back) == wire  # type: ignore[arg-type]

    @_SETTINGS
    @given(strategy)
    def test_DETERMINISM__digest_key_order_insensitive(self: Any, x: T) -> None:
        wire = codec.to_wire(x)
        reordered = codec.parse(_reorder_keys(dict(wire)))
        assert not is_failure(reordered)
        assert codec.digest(x) == codec.digest(reordered)  # type: ignore[arg-type]

    @_SETTINGS
    @given(strategy)
    def test_FAILURE_PRESERVED__foreign_discriminant(self: Any, x: T) -> None:
        wire = dict(codec.to_wire(x))
        wire[codec.discriminant_key] = f"{codec.discriminant}.not"
        r = codec.parse(wire)
        assert isinstance(r, Failure) and r.code == "CODEC_UNKNOWN_DISCRIMINANT"

    @_SETTINGS
    @given(strategy)
    def test_INVARIANT__extra_key_rejected(self: Any, x: T) -> None:
        wire = dict(codec.to_wire(x))
        wire["__extra"] = 1
        r = codec.parse(wire)
        assert isinstance(r, Failure) and r.code == "CODEC_INVALID_KEYS"

    body: dict[str, Any] = {
        "test_ROUNDTRIP__parse_serialize": test_ROUNDTRIP__parse_serialize,
        "test_DETERMINISM__digest_key_order_insensitive": test_DETERMINISM__digest_key_order_insensitive,
        "test_FAILURE_PRESERVED__foreign_discriminant": test_FAILURE_PRESERVED__foreign_discriminant,
        "test_INVARIANT__extra_key_rejected": test_INVARIANT__extra_key_rejected,
        **_deviation_tests(deviations),
    }
    return type(f"CodecLaws_{codec.name.replace('-', '_')}", (), body)


@dataclass(frozen=True, slots=True)
class FoldSpec:
    name: str
    total_key: Callable[[Any], str]
    step: Callable[[Any, Any], Any]
    empty: Any
    items: st.SearchStrategy[list[Any]]  # items with pairwise-distinct keys


def fold_laws(spec: FoldSpec, deviations: Sequence[Deviation] = ()) -> type:
    @_SETTINGS
    @given(spec.items, st.randoms())
    def test_DETERMINISM__permutation_invariance(self: Any, items: list[Any], rnd: Any) -> None:
        shuffled = list(items)
        rnd.shuffle(shuffled)
        assert fold_ordered(items, spec.total_key, spec.step, spec.empty) == fold_ordered(shuffled, spec.total_key, spec.step, spec.empty)

    @_SETTINGS
    @given(spec.items.filter(lambda xs: len(xs) > 0))
    def test_INVARIANT__duplicate_key_rejected(self: Any, items: list[Any]) -> None:
        r = fold_ordered([*items, items[0]], spec.total_key, spec.step, spec.empty)
        assert fold_failures.matches(r) and r.code == "FOLD_KEY_NOT_TOTAL"  # type: ignore[union-attr]

    body: dict[str, Any] = {
        "test_DETERMINISM__permutation_invariance": test_DETERMINISM__permutation_invariance,
        "test_INVARIANT__duplicate_key_rejected": test_INVARIANT__duplicate_key_rejected,
        **_deviation_tests(deviations),
    }
    return type(f"FoldLaws_{spec.name.replace(' ', '_')}", (), body)


def anchor_laws(ids_strategy: st.SearchStrategy[list[str]] | None = None) -> type:
    ids = st.lists(st.text()) if ids_strategy is None else ids_strategy

    @_SETTINGS
    @given(ids)
    def test_DETERMINISM__permutation_and_duplicate_insensitive(self: Any, xs: list[str]) -> None:
        assert anchor_of(xs) == anchor_of(list(reversed(xs)) + xs[:1])

    @_SETTINGS
    @given(ids)
    def test_IDEMPOTENCE__drift_of_own_ids_is_none(self: Any, xs: list[str]) -> None:
        assert drift_of(anchor_of(xs), xs).kind == "NONE"

    @_SETTINGS
    @given(ids, st.text())
    def test_INVARIANT__drift_reports_added(self: Any, xs: list[str], extra: str) -> None:
        anchor = anchor_of(xs)
        new = extra + "+"
        if new in anchor.ids:
            return
        d = drift_of(anchor, [*xs, new])
        assert d.kind == "DRIFT" and d.added == (new,) and d.removed == ()

    return type(
        "AnchorLaws",
        (),
        {
            "test_DETERMINISM__permutation_and_duplicate_insensitive": test_DETERMINISM__permutation_and_duplicate_insensitive,
            "test_IDEMPOTENCE__drift_of_own_ids_is_none": test_IDEMPOTENCE__drift_of_own_ids_is_none,
            "test_INVARIANT__drift_reports_added": test_INVARIANT__drift_reports_added,
        },
    )


@dataclass(frozen=True, slots=True)
class Idempotent:
    name: str
    run: Callable[[Any], Any]


@dataclass(frozen=True, slots=True)
class Ordered:
    name: str
    first: Callable[[Any], None]
    second: Callable[[Any], None]
    observe: Callable[[Any], Any]
    commutes: bool


@dataclass(frozen=True, slots=True)
class FailureLaw:
    name: str
    codes: tuple[str, ...]
    run: Callable[[Any], Any]


@dataclass(frozen=True, slots=True)
class PortLawSpec:
    idempotent: Sequence[Idempotent] = ()
    ordered: Sequence[Ordered] = ()
    failures: Sequence[FailureLaw] = ()
    deviations: Sequence[Deviation] = field(default_factory=tuple)


def _ident(name: str) -> str:
    return "".join(c if c.isalnum() else "_" for c in name)


def port_laws(port_name: str, make_impl: Callable[[], Impl], spec: PortLawSpec) -> type:
    body: dict[str, Any] = {}
    for law in spec.idempotent:
        def test_idem(self: Any, _law: Idempotent = law) -> None:
            impl = make_impl()
            assert _law.run(impl) == _law.run(impl)
        body[f"test_IDEMPOTENCE__{_ident(law.name)}"] = test_idem
    for law in spec.ordered:
        def test_ord(self: Any, _law: Ordered = law) -> None:
            x = make_impl()
            _law.first(x)
            _law.second(x)
            y = make_impl()
            _law.second(y)
            _law.first(y)
            ox, oy = _law.observe(x), _law.observe(y)
            assert (ox == oy) if _law.commutes else (ox != oy)
        tag = "COMMUTATIVITY" if law.commutes else "ORDERED_COMPOSITION"
        body[f"test_{tag}__{_ident(law.name)}"] = test_ord
    for law in spec.failures:
        def test_fail(self: Any, _law: FailureLaw = law) -> None:
            r = _law.run(make_impl())
            assert isinstance(r, Failure), "expected a failure value, not an exception or success"
            assert r.code in _law.codes, f"code {r.code} not in {_law.codes}"
        body[f"test_FAILURE_PRESERVED__{_ident(law.name)}"] = test_fail
    body.update(_deviation_tests(spec.deviations))
    return type(f"PortLaws_{_ident(port_name)}", (), body)


def vector_laws(codec: Codec[T], vectors_dir: str | Path) -> type:
    body: dict[str, Any] = {}
    for path in sorted(Path(vectors_dir).glob("*.json")):
        def test_vec(self: Any, _path: Path = path) -> None:
            vector = json.loads(_path.read_text(encoding="utf-8"))
            parsed = codec.parse(vector["input"])
            assert not is_failure(parsed), parsed
            assert codec.serialize(parsed) == vector["canonical_utf8"]  # type: ignore[arg-type]
            assert codec.digest(parsed) == vector["sha256"]  # type: ignore[arg-type]
            assert codec.parse(json.loads(vector["canonical_utf8"])) == parsed
        body[f"test_ROUNDTRIP__vector_{_ident(path.stem)}"] = test_vec
    return type(f"VectorLaws_{_ident(codec.name)}", (), body)
