from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from functorial_kit import (
    Codec,
    ComposedContributions,
    ContributionObject,
    ContributionSketch,
    ContributionSpec,
    Failure,
    compose_contributions,
    define_codec,
    define_contribution,
    define_failure_family,
    define_vocabulary,
)


def codec(name: str = "demo.codec", discriminant: str = "demo.codec.v1") -> Codec[Mapping[str, Any]]:
    return define_codec(
        name=name,
        discriminant=discriminant,
        keys=("value",),
        parse=lambda value: dict(value),
        to_wire=lambda value: {"kind": discriminant, "value": value["value"]},
    )


def issues_of(failure: Failure) -> list[str]:
    assert failure.context is not None
    return [issue["message"] for issue in failure.context["issues"]]


def expect_failure(value: ComposedContributions[Any, Any] | Failure) -> Failure:
    assert isinstance(value, Failure)
    return value


class TestContributionCore:
    def test_INVARIANT__empty_composition_is_identity(self) -> None:
        composed = compose_contributions([])
        assert isinstance(composed, ComposedContributions)

        assert composed.contributions == ()
        assert composed.objects == ()
        assert composed.registry_entries.codecs == ()
        assert composed.registry_entries.vocabularies == ()
        assert composed.registry_entries.failures == ()
        assert composed.registry_entries.ports == ()
        assert composed.sketches == ()
        assert composed.assemble(object()) == ()

    def test_INVARIANT__declaration_and_composition_do_not_call_factory(self) -> None:
        calls: list[object] = []

        def factory(context: object) -> int:
            calls.append(context)
            return 7

        contribution = define_contribution(ContributionSpec(id="runtime", owner="main", factory=factory))
        composed = compose_contributions([contribution])
        assert isinstance(composed, ComposedContributions)

        assert calls == []
        assert composed.assemble("context") == (7,)
        assert calls == ["context"]

    def test_INVARIANT__assembly_preserves_order_and_skips_unimplemented_contributions(self) -> None:
        def first_factory(context: int) -> int:
            return context + 1

        first = define_contribution(ContributionSpec(id="first", owner="main", factory=first_factory))
        declarative = define_contribution(ContributionSpec(id="declarative", owner="main", depends_on=("first",)))
        def last_factory(context: int) -> int:
            return context * 10

        last = define_contribution(
            ContributionSpec(id="last", owner="main", depends_on=("first", "declarative"), factory=last_factory)
        )
        composed = compose_contributions([first, declarative, last])
        assert isinstance(composed, ComposedContributions)

        assert [item.id for item in composed.contributions] == ["first", "declarative", "last"]
        assert composed.assemble(3) == (4, 30)

    def test_INVARIANT__forward_object_reference_spans_complete_composition(self) -> None:
        graph = ContributionObject("graph", "projection", "main", references=("record",))
        record = ContributionObject("record", "Field", "main", references=("graph",))
        first = define_contribution(ContributionSpec(id="graph", owner="main", objects=(graph,)))
        second = define_contribution(ContributionSpec(id="record", owner="main", depends_on=("graph",), objects=(record,)))

        composed = compose_contributions([first, second])
        assert isinstance(composed, ComposedContributions)
        assert [obj.id for obj in composed.objects] == ["graph", "record"]

    def test_INVARIANT__shared_registry_declarations_reuse_one_projection(self) -> None:
        shared_codec = codec()
        shared_vocabulary = define_vocabulary("demo.status", ("active", "closed"))
        shared_failure = define_failure_family("demo.failure", ("BAD",))
        first = define_contribution(
            ContributionSpec(
                id="first",
                owner="main",
                codecs=(shared_codec,),
                vocabularies=(shared_vocabulary,),
                failures=(shared_failure,),
                ports=({"name": "Port", "adapter": "first"},),
            )
        )
        second = define_contribution(
            ContributionSpec(
                id="second",
                owner="other",
                depends_on=("first",),
                codecs=(shared_codec,),
                vocabularies=(shared_vocabulary,),
                failures=(shared_failure,),
                ports=({"name": "Port", "adapter": "second"},),
            )
        )

        composed = compose_contributions([first, second])
        assert isinstance(composed, ComposedContributions)
        assert len(composed.registry_entries.codecs) == 1
        assert len(composed.registry_entries.vocabularies) == 1
        assert len(composed.registry_entries.failures) == 1
        assert len(composed.registry_entries.ports) == 1
        assert composed.registry_entries.ports == ({"name": "Port"},)

    def test_INVARIANT__identical_projections_deduplicate_within_one_contribution(self) -> None:
        shared_codec = codec()
        shared_vocabulary = define_vocabulary("demo.status", ("active", "closed"))
        shared_failure = define_failure_family("demo.failure", ("BAD",))
        contribution = define_contribution(
            ContributionSpec(
                id="one",
                owner="main",
                codecs=(shared_codec, shared_codec),
                vocabularies=(shared_vocabulary, shared_vocabulary),
                failures=(shared_failure, shared_failure),
                ports=({"name": "Port", "adapter": "first"}, {"name": "Port", "adapter": "second"}),
            )
        )

        composed = compose_contributions([contribution])
        assert isinstance(composed, ComposedContributions)
        assert composed.registry_entries.codecs == ({"name": "demo.codec", "discriminant": "demo.codec.v1"},)
        assert composed.registry_entries.vocabularies == ({"name": "demo.status", "members": ["active", "closed"]},)
        assert composed.registry_entries.failures == ({"name": "demo.failure", "codes": ["BAD"]},)
        assert composed.registry_entries.ports == ({"name": "Port"},)

    def test_FAILURE__metadata_only_codec_does_not_bypass_runtime_declaration_validation(self) -> None:
        @dataclass(frozen=True, slots=True)
        class MetadataOnlyCodec:
            name: str
            discriminant: str

        contribution = define_contribution(
            ContributionSpec(
                id="metadata-only",
                owner="main",
                codecs=(MetadataOnlyCodec("metadata.codec", "metadata.v1"),),
            )
        )

        result = compose_contributions([contribution])
        assert isinstance(result, Failure)
        assert any("is not a kit Codec" in message for message in issues_of(result))

    def test_INVARIANT__validation_conflicts_are_aggregated(self) -> None:
        duplicate_id = define_contribution(ContributionSpec(id="same", owner="main"))
        second_id = define_contribution(ContributionSpec(id="same", owner="main"))
        self_dependency = define_contribution(ContributionSpec(id="self", owner="main", depends_on=("self",)))
        missing_dependency = define_contribution(ContributionSpec(id="missing-dep", owner="main", depends_on=("absent",)))
        conflict_one = define_contribution(
            ContributionSpec(
                id="conflict-one",
                owner="one",
                objects=(ContributionObject("shared", "record", "one"),),
                codecs=(codec(name="same-codec", discriminant="one.v1"),),
            )
        )
        conflict_two = define_contribution(
            ContributionSpec(
                id="conflict-two",
                owner="two",
                objects=(ContributionObject("shared", "record", "two"),),
                codecs=(codec(name="same-codec", discriminant="two.v1"),),
            )
        )
        discriminant_one = define_contribution(ContributionSpec(id="disc-one", owner="one", codecs=(codec(name="one", discriminant="same.v1"),)))
        discriminant_two = define_contribution(ContributionSpec(id="disc-two", owner="two", codecs=(codec(name="two", discriminant="same.v1"),)))

        result = compose_contributions(
            [duplicate_id, second_id, self_dependency, missing_dependency, conflict_one, conflict_two, discriminant_one, discriminant_two]
        )
        assert isinstance(result, Failure)
        messages = issues_of(result)
        assert "duplicate contribution id" in messages
        assert "dependency 'self' is missing or does not precede its consumer" in messages
        assert "dependency 'absent' is missing or does not precede its consumer" in messages
        assert "duplicate object id 'shared'" in messages
        assert "codecs 'same-codec': conflicting same-name declarations" in messages
        assert "codec discriminant 'same.v1' is already used by 'one'" in messages

    def test_INVARIANT__same_contribution_name_conflicts_are_not_overwritten(self) -> None:
        contribution = define_contribution(
            ContributionSpec(
                id="one",
                owner="main",
                codecs=(codec(name="same", discriminant="one.v1"), codec(name="same", discriminant="two.v1")),
            )
        )

        result = compose_contributions([contribution])
        assert isinstance(result, Failure)
        messages = issues_of(result)
        assert "codecs 'same': conflicting same-name declarations" in messages

    def test_INVARIANT__missing_object_reference_is_reported(self) -> None:
        contribution = define_contribution(
            ContributionSpec(id="one", owner="main", objects=(ContributionObject("one", "record", "main", references=("missing",)),))
        )

        result = compose_contributions([contribution])
        assert isinstance(result, Failure)
        assert "object 'one' references missing object 'missing'" in issues_of(result)

    def test_INVARIANT__sketch_ownership_uses_local_object_and_one_entry_per_object(self) -> None:
        valid = define_contribution(
            ContributionSpec(
                id="one",
                owner="main",
                objects=(ContributionObject("graph", "projection", "main"),),
                sketches=(ContributionSketch("graph", {"shape": "codec"}),),
            )
        )
        valid_composed = compose_contributions([valid])
        assert isinstance(valid_composed, ComposedContributions)
        assert valid_composed.sketches == ({"shape": "codec"},)

        foreign = define_contribution(
            ContributionSpec(
                id="one",
                owner="main",
                objects=(ContributionObject("graph", "projection", "main"),),
                sketches=(ContributionSketch("other", {"shape": "codec"}),),
            )
        )
        duplicate = define_contribution(
            ContributionSpec(
                id="one",
                owner="main",
                objects=(ContributionObject("graph", "projection", "main"),),
                sketches=(
                    ContributionSketch("graph", {"shape": "codec"}),
                    ContributionSketch("graph", {"shape": "anchor"}),
                ),
            )
        )
        assert "sketch object 'other' is not in this contribution" in issues_of(expect_failure(compose_contributions([foreign])))
        assert "object 'graph' has more than one sketch" in issues_of(expect_failure(compose_contributions([duplicate])))

    def test_INVARIANT__malformed_candidates_are_reported_without_traversal(self) -> None:
        result = compose_contributions([object()])  # type: ignore[list-item]

        assert isinstance(result, Failure)
        assert "contribution is not a Contribution" in issues_of(result)
