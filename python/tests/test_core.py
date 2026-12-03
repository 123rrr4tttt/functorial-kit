import hashlib
import json
from collections.abc import Mapping, Sequence
from pathlib import Path

import pytest
from hypothesis import given, strategies as st

import functorial_kit.core.canonical as canonical_module
from functorial_kit import (
    AuthoritativeWriteReturn,
    Failure,
    FoldSpec,
    KitExample,
    Nested,
    NonAuthoritativeDict,
    NonAuthoritativeReturn,
    PreparedCommandReturn,
    CanonicalReadReturn,
    anchor_laws,
    anchor_of,
    canonicalize,
    codec_laws,
    define_failure_family,
    define_vocabulary,
    derived,
    digest_of,
    drift_of,
    fold_laws,
    fold_ordered,
    is_failure,
    is_non_authoritative,
    iter_canonical,
    kit_example_codec,
    parse_registry,
    vector_laws,
)

VECTORS = Path(__file__).resolve().parents[2] / "fixtures" / "vectors" / "kit-example.v1"
SAFE = 2**53 - 1


def _original_escape_string(value: str) -> str:
    """Independent byte oracle, copied from the pre-streaming implementation."""
    short = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}
    parts = ['"']
    for character in value:
        number = ord(character)
        if character in short:
            parts.append(short[character])
        elif number < 0x20 or 0xD800 <= number <= 0xDFFF:
            parts.append(f"\\u{number:04x}")
        else:
            parts.append(character)
    return "".join([*parts, '"'])


def _original_canonicalize(value: object, path: str = "$") -> str | Failure:
    """Original eager traversal; keep its ordering and rejection oracle independent."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if abs(value) <= SAFE:
            return str(value)
        message = f"non-safe-integer number at {path}"
    elif isinstance(value, float):
        if value == value and value not in (float("inf"), float("-inf")) and value.is_integer() and abs(value) <= SAFE:
            return str(int(value))
        message = f"non-safe-integer number at {path}"
    elif isinstance(value, str):
        return _original_escape_string(value)
    elif isinstance(value, Mapping):
        parts = []
        for key in sorted(value.keys(), key=lambda key: key.encode("utf-16-be", "surrogatepass")):
            if not isinstance(key, str):
                return Failure("kit.codec", "CANONICAL_UNSUPPORTED_VALUE", f"non-string key at {path}", {"path": path})
            part = _original_canonicalize(value[key], f"{path}.{key}")
            if isinstance(part, Failure):
                return part
            parts.append(f"{_original_escape_string(key)}:{part}")
        return "{" + ",".join(parts) + "}"
    elif isinstance(value, Sequence):
        parts = []
        for index, item in enumerate(value):
            part = _original_canonicalize(item, f"{path}[{index}]")
            if isinstance(part, Failure):
                return part
            parts.append(part)
        return "[" + ",".join(parts) + "]"
    else:
        message = f"unsupported {type(value).__name__} at {path}"
    return Failure("kit.codec", "CANONICAL_UNSUPPORTED_VALUE", message, {"path": path})


unicode_text = st.text(alphabet=st.integers(0, 0x10FFFF).map(chr), max_size=40)
canonical_values = st.recursive(
    st.none() | st.booleans() | st.integers(-SAFE, SAFE) | st.integers(-SAFE, SAFE).map(float) | unicode_text,
    lambda children: st.lists(children, max_size=5) | st.dictionaries(unicode_text, children, max_size=5),
    max_leaves=20,
)


def _assert_canonical_matches_original(value: object) -> None:
    expected = _original_canonicalize(value)
    assert isinstance(expected, str)
    chunks: list[str] = []
    for chunk in iter_canonical(value):
        assert isinstance(chunk, str)
        chunks.append(chunk)
    assert "".join(chunks).encode("utf-8") == expected.encode("utf-8")
    assert canonicalize(value) == expected
    assert digest_of(value) == hashlib.sha256(expected.encode("utf-8")).hexdigest()


examples = st.builds(
    KitExample,
    id=st.text(),
    tags=st.lists(st.text()).map(tuple),
    count=st.integers(min_value=-SAFE, max_value=SAFE),
    nested=st.builds(Nested, flag=st.booleans(), note=st.none() | st.text()),
)


class TestCanonical:
    def test_INVARIANT__sorts_keys_by_code_units_and_renders_integers(self) -> None:
        assert canonicalize({"b": 1, "a": [True, None, "x"], "\uffff": 0, "😀": 0.0}) == '{"a":[true,null,"x"],"b":1,"😀":0,"\uffff":0}'

    def test_FAILURE_PRESERVED__unsupported_numbers(self) -> None:
        for v in (1.5, float("nan"), float("inf"), 2**53, object()):
            r = canonicalize({"v": v})
            assert isinstance(r, Failure) and r.code == "CANONICAL_UNSUPPORTED_VALUE", v

    def test_DETERMINISM__digest_matches_typescript(self) -> None:
        assert digest_of([]) == "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"

    def test_INVARIANT__escapes_match_json_stringify(self) -> None:
        assert canonicalize("a\"b\\c\n\t\u0001\u007f\ud800") == '"a\\"b\\\\c\\n\\t\\u0001\u007f\\ud800"'

    def test_COMPATIBILITY__streaming_matches_original_unicode_and_numbers(self) -> None:
        controls = "".join(map(chr, range(0x20)))
        unicode_edges = "\x7f\x80é中\u2028\u2029\ud7ff\ue000\uffff\U00010000\U0010ffff"
        surrogates = "\ud800\udbff\udc00\udfff\ud83d\ude00"
        keys = {"\uffff": 1, "\U00010000": 2, "\ud800\udc00": 3, "\ud800": 4, "\ue000": 5, "": 6}
        for value in (
            "", controls, unicode_edges, surrogates, '"\\/', keys,
            [None, True, False, 0, -0.0, -SAFE, SAFE, float(-SAFE), float(SAFE), 1.0, -1.0],
            (b"\x00\xff", bytearray(b"abc"), {"nested": [controls, surrogates]}),
        ):
            _assert_canonical_matches_original(value)

    @given(canonical_values)
    def test_COMPATIBILITY__streaming_matches_original_recursive_values(self, value: object) -> None:
        _assert_canonical_matches_original(value)

    @pytest.mark.parametrize("value", [1.5, float("nan"), float("inf"), float("-inf"), SAFE + 1, -SAFE - 1, 1e20, object(), {1}])
    def test_FAILURE_PRESERVED__streaming_matches_original_failure_and_path(self, value: object) -> None:
        wrapped = {"z": "unvisited", "a": [True, {"bad": value}]}
        expected = _original_canonicalize(wrapped)
        assert isinstance(expected, Failure)
        assert list(iter_canonical(wrapped))[-1] == expected
        assert canonicalize(wrapped) == digest_of(wrapped) == expected
        custom_expected = _original_canonicalize(wrapped, "root")
        assert canonicalize(wrapped, "root") == custom_expected
        assert list(iter_canonical(wrapped, "root"))[-1] == custom_expected

    def test_FAILURE_PRESERVED__stream_stops_before_consuming_later_values(self) -> None:
        class ObservedList(list):
            def __iter__(self):
                yield {"bad": 1.5}
                pytest.fail("traversal continued after the first Failure")

        chunks = list(iter_canonical({"a": ObservedList()}))
        assert isinstance(chunks[-1], Failure)
        assert sum(isinstance(chunk, Failure) for chunk in chunks) == 1
        assert chunks[-1].context == {"path": "$.a[0].bad"}
        assert canonicalize(ObservedList()) == digest_of(ObservedList())

    def test_FAILURE_PRESERVED__invalid_keys_keep_original_sorting_errors(self) -> None:
        for value in ({1: "invalid"}, {"a": 1, None: 2}):
            with pytest.raises(AttributeError):
                _original_canonicalize(value)
            for consume in (canonicalize, digest_of, lambda item: list(iter_canonical(item))):
                with pytest.raises(AttributeError):
                    consume(value)

    def test_COMPATIBILITY__large_strings_and_keys_cross_chunk_boundaries(self) -> None:
        size = canonical_module._STRING_CHUNK_SIZE
        for edge in ('"', "\\", "\x00", "\n", "中", "\U0001f600", "\ud83d\ude00"):
            value = "a" * (size - 1) + edge + "b" * size + edge
            _assert_canonical_matches_original({"value": value})
            _assert_canonical_matches_original({value: "value"})
        escaped = "\ud800" * (2 * size + 1)
        chunks = list(iter_canonical(escaped))
        assert len(chunks) > 3
        assert all(isinstance(chunk, str) and len(chunk) <= 6 * size + 2 for chunk in chunks)
        _assert_canonical_matches_original(escaped)

    def test_INVARIANT__digest_consumes_stream_without_materializing_canonical_text(self, monkeypatch: pytest.MonkeyPatch) -> None:
        value = {"large": "中\ud800\n" * canonical_module._STRING_CHUNK_SIZE}
        expected = _original_canonicalize(value)
        assert isinstance(expected, str)

        def reject_materialization(*_args: object) -> None:
            pytest.fail("digest_of materialized the complete canonical text")

        monkeypatch.setattr(canonical_module, "canonicalize", reject_materialization)
        assert digest_of(value) == hashlib.sha256(expected.encode("utf-8")).hexdigest()


TestKitExampleCodec = codec_laws(kit_example_codec, examples)
TestKitExampleVectors = vector_laws(kit_example_codec, VECTORS)
TestAnchor = anchor_laws()
TestFold = fold_laws(
    FoldSpec(
        name="sum by id",
        total_key=lambda x: x[0],
        step=lambda acc, x: acc * 31 + x[1],
        empty=7,
        items=st.lists(st.tuples(st.text(), st.integers(-1000, 1000)), unique_by=lambda x: x[0]),
    )
)


class TestPrimitives:
    def test_INVARIANT__failure_family_guards_own_codes(self) -> None:
        fam = define_failure_family("t", ("A", "B"))
        f = fam.fail("A", "msg", {"k": 1})
        assert fam.matches(f) and is_failure(f)
        assert not fam.matches(Failure("t", "C", ""))
        assert not fam.matches(Failure("u", "A", ""))

    def test_INVARIANT__vocabulary_predicate_exact(self) -> None:
        v = define_vocabulary("t", ("x", "y"))
        assert v.has("x") and not v.has("z") and not v.has(1)

    def test_INVARIANT__derived_marked(self) -> None:
        d = derived("view", {"n": 1}, fact_source="canonical.records")
        assert d.authoritative is False and d.reverse_write is False
        assert d.fact_source == "canonical.records" and is_non_authoritative(d)

    def test_COMPATIBILITY__non_authoritative_dict_preserves_json_abi(self) -> None:
        original = {"n": 1, "items": ["a", "b"]}
        marked = NonAuthoritativeDict(
            original,
            derived_as="generated_evidence",
            fact_source="canonical.records",
        )
        assert isinstance(marked, dict)
        assert marked == original
        assert json.dumps(marked, separators=(",", ":")) == json.dumps(
            original, separators=(",", ":")
        )
        assert marked.authoritative is False and marked.reverse_write is False
        assert marked.fact_source == "canonical.records" and is_non_authoritative(marked)

    def test_INVARIANT__semantic_return_metadata_is_explicit(self) -> None:
        projection = NonAuthoritativeReturn(
            derived_as="view",
            fact_source="canonical.records",
            witness="test:view projection",
        )
        command = PreparedCommandReturn(
            effect_boundary="delivery.port",
            witness="test:command is not executed",
        )
        read = CanonicalReadReturn(
            canonical_owner="record.store",
            witness="test:canonical readback",
        )
        write = AuthoritativeWriteReturn(
            canonical_writer="record.store",
            witness="test:canonical write receipt",
        )
        assert projection.authoritative is False and projection.reverse_write is False
        assert command.effect_boundary == "delivery.port"
        assert read.canonical_owner == "record.store"
        assert write.canonical_writer == "record.store"

    def test_INVARIANT__drift_sorted(self) -> None:
        d = drift_of(anchor_of(["b", "a", "a"]), ["c", "a", "d"])
        assert (d.kind, d.added, d.removed) == ("DRIFT", ("c", "d"), ("b",))

    def test_FAILURE_PRESERVED__fold_non_total(self) -> None:
        r = fold_ordered([("a",), ("a",)], lambda x: x[0], lambda acc, _x: acc + 1, 0)
        assert isinstance(r, Failure) and r.code == "FOLD_KEY_NOT_TOTAL"

    def test_FAILURE_PRESERVED__registry_bad_version(self) -> None:
        r = parse_registry("codecs", '{"version":"kit-registry.codecs.v2","entries":[]}')
        assert isinstance(r, Failure) and r.code == "REGISTRY_BAD_VERSION"
