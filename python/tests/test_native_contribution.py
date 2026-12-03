from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, cast

import pytest

from functorial_kit import (
    BindingAccepted,
    BindingRejected,
    Codec,
    ComposedContributions,
    ContributionObject,
    ContributionSpec,
    Failure,
    FailureFamily,
    NativeBindingIssue,
    NativeContribution,
    NativeContributionSpec,
    ProjectedContributionSpec,
    compose_contributions,
    contribution_failures,
    define_codec,
    define_contribution,
    define_failure_family,
    define_native_contribution,
)


@dataclass(frozen=True, slots=True)
class Evidence:
    kind: Literal["evidence.v1"]
    text: str


EVIDENCE_FAILURES = define_failure_family(
    "evidence.failure",
    ("EVIDENCE_INVALID",),
)

COUNT_FAILURES = define_failure_family(
    "count.failure",
    ("COUNT_INVALID",),
)


def parse_evidence(raw: Mapping[str, object]) -> Evidence | Failure:
    text = raw.get("text")
    if not isinstance(text, str):
        return EVIDENCE_FAILURES.fail(
            "EVIDENCE_INVALID",
            "evidence text must be a string",
            {"path": "$.text"},
        )
    return Evidence(kind="evidence.v1", text=text)


def evidence_codec() -> Codec[Evidence]:
    return define_codec(
        name="EvidenceCodec",
        discriminant="evidence.v1",
        keys=("kind", "text"),
        parse=parse_evidence,
        to_wire=lambda value: {"kind": value.kind, "text": value.text},
    )


@dataclass(frozen=True, slots=True)
class Count:
    kind: Literal["count.v1"]
    count: int


def parse_count(raw: Mapping[str, object]) -> Count | Failure:
    count = raw.get("count")
    if not isinstance(count, int):
        return COUNT_FAILURES.fail(
            "COUNT_INVALID",
            "count must be an integer",
            {"path": "$.count"},
        )
    return Count(kind="count.v1", count=count)


def count_codec() -> Codec[Count]:
    return define_codec(
        name="CountCodec",
        discriminant="count.v1",
        keys=("kind", "count"),
        parse=parse_count,
        to_wire=lambda value: {"kind": value.kind, "count": value.count},
    )


@dataclass(frozen=True, slots=True)
class MultiDefinition:
    codecs: tuple[Codec[Evidence], Codec[Count]]


@dataclass(frozen=True, slots=True)
class MultiContext:
    owner: str


@dataclass(frozen=True, slots=True)
class MultiBinding:
    evidence_codec: Codec[Evidence]
    count_codec: Codec[Count]


@dataclass(frozen=True, slots=True)
class Definition:
    id: str
    owner: str
    field: str
    operation: str
    codec: Codec[Evidence]
    failure: FailureFamily


@dataclass(slots=True)
class Writer:
    owner: str
    writes: list[str]

    def write(self, evidence: Evidence) -> None:
        self.writes.append(evidence.text)


@dataclass(frozen=True, slots=True)
class Binding:
    field: str
    operation: str
    codec: Codec[Evidence]
    writer: Writer
    execute: Callable[[Evidence], None]


DEFINITION = Definition(
    id="evidence.native",
    owner="evidence-team",
    field="evidence.record",
    operation="evidence.write",
    codec=evidence_codec(),
    failure=EVIDENCE_FAILURES,
)


def project(definition: Definition) -> ProjectedContributionSpec:
    return ProjectedContributionSpec(
        id=definition.id,
        owner=definition.owner,
        codecs=(definition.codec,),
        failures=(definition.failure,),
        ports=({"name": definition.owner, "adapter": "native-writer"},),
        objects=(
            ContributionObject(definition.field, "Field", definition.owner),
            ContributionObject(
                definition.operation,
                "Operation",
                definition.owner,
                references=(definition.field,),
            ),
        ),
    )


def validate_binding(
    definition: Definition,
    candidate: object,
) -> BindingAccepted[Binding] | BindingRejected:
    if not isinstance(candidate, Binding):
        return BindingRejected((NativeBindingIssue("binding", "wrong binding type"),))
    issues = tuple(
        issue
        for issue in (
            NativeBindingIssue("operation", "wrong operation")
            if candidate.operation != definition.operation
            else None,
            NativeBindingIssue("field", "wrong field")
            if candidate.field != definition.field
            else None,
            NativeBindingIssue("codec", "wrong codec identity")
            if candidate.codec is not definition.codec
            else None,
            NativeBindingIssue("writer.owner", "wrong writer authority")
            if candidate.writer.owner != definition.owner
            else None,
        )
        if issue is not None
    )
    return BindingRejected(issues) if issues else BindingAccepted(candidate)


def native(
    definition: Definition,
    calls: list[str],
    *,
    wrong_operation: bool = False,
    wrong_field: bool = False,
    wrong_codec: bool = False,
) -> NativeContribution[Definition, Writer, Binding] | Failure:
    def tracked_project(value: Definition) -> ProjectedContributionSpec:
        calls.append("project")
        return project(value)

    def assemble(value: Definition, writer: Writer) -> Binding:
        calls.append("assemble")
        return Binding(
            field="wrong" if wrong_field else value.field,
            operation="wrong" if wrong_operation else value.operation,
            codec=evidence_codec() if wrong_codec else value.codec,
            writer=writer,
            execute=writer.write,
        )

    def validate(
        value: Definition,
        candidate: object,
    ) -> BindingAccepted[Binding] | BindingRejected:
        calls.append("validate")
        return validate_binding(value, candidate)

    return define_native_contribution(
        NativeContributionSpec[Definition, Writer, Binding](
            definition=definition,
            project=tracked_project,
            assemble=assemble,
            validate_binding=validate,
        )
    )


def multi_native(calls: list[str]) -> NativeContribution[MultiDefinition, MultiContext, MultiBinding] | Failure:
    definition = MultiDefinition((DEFINITION.codec, count_codec()))

    def project(value: MultiDefinition) -> ProjectedContributionSpec:
        return ProjectedContributionSpec(
            id="multi.native",
            owner="multi-team",
            codecs=value.codecs,
            ports=({"name": "multi-team"},),
        )

    def assemble(value: MultiDefinition, _context: MultiContext) -> MultiBinding:
        calls.append("assemble")
        return MultiBinding(value.codecs[0], value.codecs[1])

    def validate(value: MultiDefinition, candidate: object) -> BindingAccepted[MultiBinding] | BindingRejected:
        calls.append("validate")
        if not isinstance(candidate, MultiBinding):
            return BindingRejected((NativeBindingIssue("binding", "wrong binding type"),))
        if candidate.evidence_codec is not value.codecs[0] or candidate.count_codec is not value.codecs[1]:
            return BindingRejected((NativeBindingIssue("codecs", "wrong native codecs"),))
        return BindingAccepted(candidate)

    return define_native_contribution(
        NativeContributionSpec[MultiDefinition, MultiContext, MultiBinding](
            definition=definition,
            project=project,
            assemble=assemble,
            validate_binding=validate,
        )
    )


class TestNativeContribution:
    def test_FAILURE__pure_projection_returns_failure_without_assembly(self) -> None:
        failure = contribution_failures.fail("CONTRIBUTION_INVALID", "native definition is inconsistent")
        calls: list[str] = []

        def assemble(_: Definition, writer: Writer) -> Binding:
            calls.append("assemble")
            return Binding(DEFINITION.field, DEFINITION.operation, DEFINITION.codec, writer, writer.write)

        spec = NativeContributionSpec[Definition, Writer, Binding](
            definition=DEFINITION,
            project=lambda _: failure,
            assemble=assemble,
            validate_binding=validate_binding,
        )
        assert define_native_contribution(spec) is failure
        assert calls == []

    def test_INVARIANT__fresh_domain_projects_inertly_and_explicitly_assembles(self) -> None:
        calls: list[str] = []
        entry = native(DEFINITION, calls)
        assert isinstance(entry, NativeContribution)
        assert calls == ["project"]
        assert entry.kind == "kit.native-contribution.v1"
        assert entry.projection.factory is None

        composed = compose_contributions((entry.projection,))
        assert isinstance(composed, ComposedContributions)
        assert [item.id for item in composed.objects] == [DEFINITION.field, DEFINITION.operation]
        assert composed.registry_entries.ports == ({"name": DEFINITION.owner},)
        assert composed.assemble(object()) == ()
        assert calls == ["project"]

        writer = Writer(DEFINITION.owner, [])
        binding = entry.assemble(writer)
        assert isinstance(binding, Binding)
        assert calls == ["project", "assemble", "validate"]
        binding.execute(Evidence("evidence.v1", "written"))
        assert writer.writes == ["written"]

    def test_INVARIANT__one_native_contribution_registers_heterogeneous_codecs(self) -> None:
        calls: list[str] = []
        entry = multi_native(calls)
        assert isinstance(entry, NativeContribution)

        composed = compose_contributions((entry.projection,))
        assert isinstance(composed, ComposedContributions)
        assert composed.registry_entries.codecs == (
            {"name": "EvidenceCodec", "discriminant": "evidence.v1"},
            {"name": "CountCodec", "discriminant": "count.v1"},
        )
        assert calls == []

        binding = entry.assemble(MultiContext("multi-team"))
        assert isinstance(binding, MultiBinding)
        assert calls == ["assemble", "validate"]
        evidence = binding.evidence_codec.parse({"kind": "evidence.v1", "text": "exact"})
        assert isinstance(evidence, Evidence)
        assert evidence.text == "exact"
        count = binding.count_codec.parse({"kind": "count.v1", "count": 7})
        assert isinstance(count, Count)
        assert count.count == 7

    def test_FAILURE__assembly_failure_returns_identity_without_validation(self) -> None:
        failure = contribution_failures.fail("CONTRIBUTION_INVALID", "native assembly is unavailable")
        calls: list[str] = []

        def assemble(_: Definition, writer: Writer) -> Binding | Failure:
            calls.append("assemble")
            return failure

        entry = define_native_contribution(
            NativeContributionSpec[Definition, Writer, Binding](
                definition=DEFINITION,
                project=project,
                assemble=assemble,
                validate_binding=validate_binding,
            )
        )
        assert isinstance(entry, NativeContribution)
        result = entry.assemble(Writer(DEFINITION.owner, []))
        assert result is failure
        assert calls == ["assemble"]

    def test_INVARIANT__one_definition_change_reaches_projection_and_binding(self) -> None:
        changed = Definition(
            id=DEFINITION.id,
            owner=DEFINITION.owner,
            field="evidence.revised.field",
            operation="evidence.revised.write",
            codec=DEFINITION.codec,
            failure=DEFINITION.failure,
        )
        entry = native(changed, [])
        assert isinstance(entry, NativeContribution)
        assert entry.projection.objects[0].id == changed.field
        assert entry.projection.objects[1].references == (changed.field,)
        binding = entry.assemble(Writer(changed.owner, []))
        assert isinstance(binding, Binding)
        assert (binding.field, binding.operation) == (changed.field, changed.operation)

    def test_FAILURE__wrong_operation_and_writer_return_json_binding_issues(self) -> None:
        calls: list[str] = []
        entry = native(DEFINITION, calls, wrong_operation=True)
        assert isinstance(entry, NativeContribution)
        result = entry.assemble(Writer("unauthorized.writer", []))
        assert isinstance(result, Failure)
        assert result.family == "kit.contribution"
        assert result.code == "CONTRIBUTION_INVALID"
        assert result.context == {
            "issues": (
                {
                    "code": "binding_mismatch",
                    "path": "operation",
                    "message": "wrong operation",
                },
                {
                    "code": "binding_mismatch",
                    "path": "writer.owner",
                    "message": "wrong writer authority",
                },
            )
        }
        json.dumps(result.context)
        assert calls == ["project", "assemble", "validate"]

    def test_FAILURE__codec_rejects_wrong_field_type(self) -> None:
        result = DEFINITION.codec.parse({"kind": "evidence.v1", "text": 42})
        assert isinstance(result, Failure)
        assert result.family == "evidence.failure"
        assert result.code == "EVIDENCE_INVALID"
        assert result.context == {"path": "$.text"}

    def test_FAILURE__binding_checks_field_and_codec_identity(self) -> None:
        entry = native(DEFINITION, [], wrong_field=True, wrong_codec=True)
        assert isinstance(entry, NativeContribution)
        result = entry.assemble(Writer(DEFINITION.owner, []))
        assert isinstance(result, Failure)
        assert result.context == {
            "issues": (
                {
                    "code": "binding_mismatch",
                    "path": "field",
                    "message": "wrong field",
                },
                {
                    "code": "binding_mismatch",
                    "path": "codec",
                    "message": "wrong codec identity",
                },
            )
        }

    def test_INVARIANT__external_dependencies_are_validated_only_by_composition(self) -> None:
        provider = define_contribution(
            ContributionSpec(
                id="provider",
                owner="provider-team",
                objects=(ContributionObject("provider.field", "Field", "provider-team"),),
            )
        )

        def consumer_project(_: Definition) -> ProjectedContributionSpec:
            return ProjectedContributionSpec(
                id="consumer",
                owner="consumer-team",
                depends_on=("provider",),
                objects=(
                    ContributionObject(
                        "consumer.operation",
                        "Operation",
                        "consumer-team",
                        references=("provider.field",),
                    ),
                ),
            )

        entry = define_native_contribution(
            NativeContributionSpec[Definition, Writer, Binding](
                DEFINITION,
                consumer_project,
                lambda definition, writer: Binding(
                    definition.field,
                    definition.operation,
                    definition.codec,
                    writer,
                    writer.write,
                ),
                validate_binding,
            )
        )
        assert isinstance(entry, NativeContribution)
        assert isinstance(compose_contributions((provider, entry.projection)), ComposedContributions)

    def test_FAILURE__any_factory_slot_is_rejected_including_none(self) -> None:
        def legacy_project(definition: Definition) -> ProjectedContributionSpec:
            return cast(
                ProjectedContributionSpec,
                ContributionSpec(id=definition.id, owner=definition.owner, factory=None),
            )

        result = define_native_contribution(
            NativeContributionSpec[Definition, Writer, Binding](
                DEFINITION,
                legacy_project,
                lambda definition, writer: Binding(
                    definition.field,
                    definition.operation,
                    definition.codec,
                    writer,
                    writer.write,
                ),
                validate_binding,
            )
        )
        assert isinstance(result, Failure)
        assert result.context == {
            "issues": (
                {
                    "code": "invalid_spec",
                    "path": "$.project.factory",
                    "message": "native projection must be factory-free",
                },
            )
        }

    def test_FAILURE__project_programming_error_propagates(self) -> None:
        def broken_project(_: Definition) -> ProjectedContributionSpec:
            raise RuntimeError("projection defect")

        with pytest.raises(RuntimeError, match="projection defect"):
            define_native_contribution(
                NativeContributionSpec[Definition, Writer, Binding](
                    DEFINITION,
                    broken_project,
                    lambda definition, writer: Binding(
                        definition.field,
                        definition.operation,
                        definition.codec,
                        writer,
                        writer.write,
                    ),
                    validate_binding,
                )
            )


def test_typed_construction_without_owner_or_duplicate_validator():
    from functorial_kit import NativeContributionSpec, ProjectedContributionSpec, define_native_contribution
    definition = {"factor": 3}
    native = define_native_contribution(NativeContributionSpec[dict[str, int], int, tuple[dict[str, int], int]](
        definition=definition, project=lambda d: ProjectedContributionSpec("scale"),
        assemble=lambda d, value: (d, value * d["factor"]),
    ))
    assert not isinstance(native, Failure)
    binding = native.assemble(7)
    assert not isinstance(binding, Failure)
    assert binding[0] is definition
    assert binding[1] == 21
