import json
from pathlib import Path

from hypothesis import strategies as st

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
    kit_example_codec,
    parse_registry,
    vector_laws,
)

VECTORS = Path(__file__).resolve().parents[2] / "fixtures" / "vectors" / "kit-example.v1"
SAFE = 2**53 - 1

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
