from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from copy import deepcopy
from pathlib import Path
from dataclasses import dataclass, replace
from typing import assert_type

from test_contribution_cli import make_project, run

from functorial_kit import (
    BindingAccepted,
    BindingRejected,
    Codec,
    ComposedContributions,
    ContributionObject,
    Failure,
    NativeBindingIssue,
    NativeContribution,
    NativeContributionRule,
    ProjectedContributionSpec,
    compile_native_contribution,
    compose_contributions,
    contribution_failures,
    define_codec,
    define_failure_family,
)

TOY_FAILURES = define_failure_family("toy.native", ("TOY_INVALID",))


@dataclass(frozen=True, slots=True)
class ToyEvent:
    kind: str
    text: str


def parse_toy_event(raw: Mapping[str, object]) -> ToyEvent | Failure:
    kind = raw["kind"]
    text = raw["text"]
    if not isinstance(kind, str) or not isinstance(text, str):
        return TOY_FAILURES.fail("TOY_INVALID", "toy event kind and text must be strings", {"path": "$"})
    return ToyEvent(kind=kind, text=text)


@dataclass(frozen=True, slots=True)
class KernelStep:
    id: str
    transform: Callable[[str], str]


@dataclass(frozen=True, slots=True)
class KernelPipeline:
    steps: tuple[KernelStep, ...]

    def __call__(self, value: str) -> str:
        result = value
        for step in self.steps:
            result = step.transform(result)
        return result


@dataclass(frozen=True, slots=True)
class SemanticSource:
    contribution_id: str
    owner: str
    type_id: str
    field_id: str
    operation_id: str
    target_id: str
    event_kind: str
    depends_on: tuple[str, ...]
    kernel: KernelPipeline


@dataclass(frozen=True, slots=True)
class ToyDefinition:
    contribution_id: str
    owner: str
    type_id: str
    field_id: str
    operation_id: str
    target_id: str
    event_kind: str
    depends_on: tuple[str, ...]
    kernel_step_ids: tuple[str, ...]
    kernel: KernelPipeline
    codec: Codec[ToyEvent]


@dataclass(slots=True)
class ToyContext:
    owner: str
    target_id: str
    writes: list[tuple[str, str, str]]


@dataclass(frozen=True, slots=True)
class ToyBinding:
    owner: str
    type_id: str
    field_id: str
    operation_id: str
    target_id: str
    codec: Codec[ToyEvent]
    kernel_step_ids: tuple[str, ...]
    run: Callable[[ToyEvent], str]


def lower_toy(source: SemanticSource) -> ToyDefinition | Failure:
    if not source.event_kind.startswith("toy."):
        return TOY_FAILURES.fail(
            "TOY_INVALID",
            "toy event kind must use the toy discriminant namespace",
            {"path": "$.event_kind"},
        )
    codec = define_codec(
        name=f"{source.contribution_id}.EventCodec",
        discriminant=source.event_kind,
        keys=("kind", "text"),
        parse=parse_toy_event,
        to_wire=lambda event: {"kind": event.kind, "text": event.text},
    )
    kernel_step_ids = tuple(f"{source.operation_id}.{step.id}" for step in source.kernel.steps)
    return ToyDefinition(
        contribution_id=source.contribution_id,
        owner=source.owner,
        type_id=source.type_id,
        field_id=source.field_id,
        operation_id=source.operation_id,
        target_id=source.target_id,
        event_kind=source.event_kind,
        depends_on=source.depends_on,
        kernel_step_ids=kernel_step_ids,
        kernel=source.kernel,
        codec=codec,
    )


def project_toy(definition: ToyDefinition) -> ProjectedContributionSpec:
    return ProjectedContributionSpec(
        id=definition.contribution_id,
        owner=definition.owner,
        depends_on=definition.depends_on,
        codecs=(definition.codec,),
        failures=(TOY_FAILURES,),
        ports=({"name": definition.owner},),
        objects=(
            ContributionObject(definition.type_id, "Type", definition.owner),
            ContributionObject(definition.field_id, "Field", definition.owner, references=(definition.type_id,)),
            *(ContributionObject(step_id, "KernelStep", definition.owner) for step_id in definition.kernel_step_ids),
            ContributionObject(
                definition.operation_id,
                "Operation",
                definition.owner,
                references=(definition.field_id, *definition.kernel_step_ids),
            ),
            ContributionObject(definition.target_id, "TargetBinding", definition.owner, references=(definition.operation_id,)),
        ),
    )


def assemble_toy(definition: ToyDefinition, context: ToyContext) -> ToyBinding:
    def run(event: ToyEvent) -> str:
        transformed = definition.kernel(event.text)
        context.writes.append((definition.target_id, event.kind, transformed))
        return transformed

    return ToyBinding(
        owner=context.owner,
        type_id=definition.type_id,
        field_id=definition.field_id,
        operation_id=definition.operation_id,
        target_id=context.target_id,
        codec=definition.codec,
        kernel_step_ids=definition.kernel_step_ids,
        run=run,
    )


def validate_toy_binding(
    definition: ToyDefinition,
    candidate: object,
) -> BindingAccepted[ToyBinding] | BindingRejected:
    if not isinstance(candidate, ToyBinding):
        return BindingRejected((NativeBindingIssue("binding", "wrong binding type"),))
    issues = tuple(
        issue
        for issue in (
            NativeBindingIssue("owner", "wrong owner") if candidate.owner != definition.owner else None,
            NativeBindingIssue("type", "wrong native type") if candidate.type_id != definition.type_id else None,
            NativeBindingIssue("field", "wrong Field") if candidate.field_id != definition.field_id else None,
            NativeBindingIssue("operation", "wrong Operation") if candidate.operation_id != definition.operation_id else None,
            NativeBindingIssue("target", "wrong target binding") if candidate.target_id != definition.target_id else None,
            NativeBindingIssue("codec", "wrong codec identity") if candidate.codec is not definition.codec else None,
            NativeBindingIssue("kernel", "wrong ordered kernel") if candidate.kernel_step_ids != definition.kernel_step_ids else None,
        )
        if issue is not None
    )
    return BindingRejected(issues) if issues else BindingAccepted(candidate)


CALLS: list[str] = []


def tracked_lower(source: SemanticSource) -> ToyDefinition | Failure:
    CALLS.append("lower")
    return lower_toy(source)


def tracked_project(definition: ToyDefinition) -> ProjectedContributionSpec | Failure:
    CALLS.append("project")
    return project_toy(definition)


def tracked_assemble(definition: ToyDefinition, context: ToyContext) -> ToyBinding | Failure:
    CALLS.append("assemble")
    return assemble_toy(definition, context)


def tracked_validate(definition: ToyDefinition, candidate: object) -> BindingAccepted[ToyBinding] | BindingRejected:
    CALLS.append("validate")
    return validate_toy_binding(definition, candidate)


TOY_RULE = NativeContributionRule[SemanticSource, ToyDefinition, ToyContext, ToyBinding](
    lower=tracked_lower,
    project=tracked_project,
    assemble=tracked_assemble,
    validate_binding=tracked_validate,
)
RUNTIME_COMPILER: Callable[..., NativeContribution[ToyDefinition, ToyContext, ToyBinding] | Failure] = compile_native_contribution


def alpha_first(value: str) -> str:
    CALLS.append("kernel:alpha:first")
    return f"alpha:{value}"


def alpha_second(value: str) -> str:
    CALLS.append("kernel:alpha:second")
    return f"{value}|second"


SOURCE_ALPHA = SemanticSource(
    contribution_id="alpha.native",
    owner="alpha-owner",
    type_id="alpha.Record.v1",
    field_id="alpha.record.text",
    operation_id="alpha.record.transform",
    target_id="alpha.targets.writer",
    event_kind="toy.alpha.v1",
    depends_on=(),
    kernel=KernelPipeline((KernelStep("z-first", alpha_first), KernelStep("a-second", alpha_second))),
)
SOURCE_BETA = SemanticSource(
    contribution_id="beta.native",
    owner="beta-owner",
    type_id="beta.Record.v1",
    field_id="beta.record.text",
    operation_id="beta.record.transform",
    target_id="beta.targets.writer",
    event_kind="toy.beta.v1",
    depends_on=("alpha.native",),
    kernel=KernelPipeline(
        (
            KernelStep("z-uppercase", lambda value: value.upper()),
            KernelStep("a-suffix", lambda value: f"{value}-beta"),
        )
    ),
)


class TestContributionCompiler:
    def test_FAILURE__invalid_rule_and_callables_are_rejected_before_lowering(self) -> None:
        CALLS.clear()

        invalid_shape = RUNTIME_COMPILER(SOURCE_ALPHA, "not a rule")
        assert isinstance(invalid_shape, Failure)
        assert invalid_shape.family == "kit.contribution"
        assert invalid_shape.code == "CONTRIBUTION_INVALID"
        assert invalid_shape.context == {
            "issues": ({"code": "invalid_spec", "path": "$.rule", "message": "rule must be a NativeContributionRule"},)
        }

        invalid_lower = deepcopy(TOY_RULE)
        object.__setattr__(invalid_lower, "lower", None)
        result = RUNTIME_COMPILER(SOURCE_ALPHA, invalid_lower)
        assert isinstance(result, Failure)
        assert result.context == {
            "issues": ({"code": "invalid_spec", "path": "$.rule.lower", "message": "lower must be callable"},)
        }
        assert CALLS == []

        invalid_project = deepcopy(invalid_lower)
        object.__setattr__(invalid_project, "project", None)
        result = RUNTIME_COMPILER(SOURCE_ALPHA, invalid_project)
        assert isinstance(result, Failure)
        assert result.context == {
            "issues": (
                {"code": "invalid_spec", "path": "$.rule.lower", "message": "lower must be callable"},
                {"code": "invalid_spec", "path": "$.rule.project", "message": "project must be callable"},
            )
        }
        assert CALLS == []

    def test_FAILURE__lowering_failure_is_returned_once_without_projection_or_assembly(self) -> None:
        CALLS.clear()
        failure = TOY_FAILURES.fail("TOY_INVALID", "authored source is outside this rule")

        def lower_once(_: SemanticSource) -> ToyDefinition | Failure:
            CALLS.append("lower")
            return failure

        result = compile_native_contribution(SOURCE_ALPHA, replace(TOY_RULE, lower=lower_once))
        assert result is failure
        assert CALLS == ["lower"]

    def test_INVARIANT__one_reused_rule_compiles_two_sources_and_preserves_kernel_order(self) -> None:
        CALLS.clear()
        alpha = compile_native_contribution(SOURCE_ALPHA, TOY_RULE)
        beta = compile_native_contribution(SOURCE_BETA, TOY_RULE)
        assert_type(alpha, NativeContribution[ToyDefinition, ToyContext, ToyBinding] | Failure)
        assert_type(beta, NativeContribution[ToyDefinition, ToyContext, ToyBinding] | Failure)
        assert isinstance(alpha, NativeContribution)
        assert isinstance(beta, NativeContribution)
        assert CALLS == ["lower", "project", "lower", "project"]

        assert alpha.definition.type_id == "alpha.Record.v1"
        assert beta.definition.type_id == "beta.Record.v1"
        assert alpha.definition.codec.discriminant == "toy.alpha.v1"
        assert beta.definition.codec.discriminant == "toy.beta.v1"

        composed = compose_contributions((alpha.projection, beta.projection))
        assert isinstance(composed, ComposedContributions)
        assert [(item.id, item.kind) for item in composed.objects] == [
            ("alpha.Record.v1", "Type"),
            ("alpha.record.text", "Field"),
            ("alpha.record.transform.z-first", "KernelStep"),
            ("alpha.record.transform.a-second", "KernelStep"),
            ("alpha.record.transform", "Operation"),
            ("alpha.targets.writer", "TargetBinding"),
            ("beta.Record.v1", "Type"),
            ("beta.record.text", "Field"),
            ("beta.record.transform.z-uppercase", "KernelStep"),
            ("beta.record.transform.a-suffix", "KernelStep"),
            ("beta.record.transform", "Operation"),
            ("beta.targets.writer", "TargetBinding"),
        ]
        assert composed.objects[1].references == ("alpha.Record.v1",)
        assert composed.objects[4].references == (
            "alpha.record.text",
            "alpha.record.transform.z-first",
            "alpha.record.transform.a-second",
        )
        assert composed.objects[5].references == ("alpha.record.transform",)
        assert [item.id for item in composed.contributions] == ["alpha.native", "beta.native"]

        alpha_context = ToyContext("alpha-owner", "alpha.targets.writer", [])
        alpha_binding = alpha.assemble(alpha_context)
        assert_type(alpha_binding, ToyBinding | Failure)
        assert isinstance(alpha_binding, ToyBinding)
        assert alpha_binding.type_id == alpha.definition.type_id
        assert alpha_binding.field_id == alpha.definition.field_id
        assert alpha_binding.operation_id == alpha.definition.operation_id
        assert alpha_binding.target_id == alpha.definition.target_id
        assert alpha_binding.codec is alpha.definition.codec
        assert alpha_binding.kernel_step_ids == alpha.definition.kernel_step_ids

        beta_context = ToyContext("beta-owner", "beta.targets.writer", [])
        beta_binding = beta.assemble(beta_context)
        assert isinstance(beta_binding, ToyBinding)
        assert beta_binding.target_id == beta.definition.target_id
        assert beta_binding.codec is beta.definition.codec
        assert beta_binding.kernel_step_ids == beta.definition.kernel_step_ids

        assert alpha_binding.run(ToyEvent("toy.alpha.v1", "input")) == "alpha:input|second"
        assert alpha_context.writes == [("alpha.targets.writer", "toy.alpha.v1", "alpha:input|second")]
        assert beta_binding.run(ToyEvent("toy.beta.v1", "input")) == "INPUT-beta"
        assert beta_context.writes == [("beta.targets.writer", "toy.beta.v1", "INPUT-beta")]
        assert CALLS[4:8] == ["assemble", "validate", "assemble", "validate"]
        assert CALLS[8:] == ["kernel:alpha:first", "kernel:alpha:second"]

        parsed = beta_binding.codec.parse({"kind": "toy.beta.v1", "text": "typed"})
        assert isinstance(parsed, ToyEvent)
        assert parsed.text == "typed"

    def test_FAILURE__original_projection_and_assembly_failures_remain_identical(self) -> None:
        CALLS.clear()
        definition = lower_toy(SOURCE_ALPHA)
        projection_failure = contribution_failures.fail("CONTRIBUTION_INVALID", "authored projection is inconsistent")

        projection_result = compile_native_contribution(
            SOURCE_ALPHA,
            replace(TOY_RULE, lower=lambda _: definition, project=lambda _: projection_failure),
        )
        assert projection_result is projection_failure
        assert CALLS == []

        CALLS.clear()
        assembly_failure = contribution_failures.fail("CONTRIBUTION_INVALID", "target is unavailable")

        def unavailable_assembly(_: ToyDefinition, __: ToyContext) -> ToyBinding | Failure:
            CALLS.append("assemble")
            return assembly_failure

        entry = compile_native_contribution(
            SOURCE_ALPHA,
            replace(TOY_RULE, lower=lambda _: definition, assemble=unavailable_assembly),
        )
        assert isinstance(entry, NativeContribution)
        assembly_result = entry.assemble(ToyContext("alpha-owner", "alpha.targets.writer", []))
        assert assembly_result is assembly_failure
        assert CALLS == ["project", "assemble"]

    def test_FAILURE__binding_mismatch_keeps_native_issue_shape(self) -> None:
        CALLS.clear()
        entry = compile_native_contribution(SOURCE_ALPHA, TOY_RULE)
        assert isinstance(entry, NativeContribution)
        result = entry.assemble(ToyContext("wrong-owner", "wrong-target", []))
        assert isinstance(result, Failure)
        assert result.family == "kit.contribution"
        assert result.code == "CONTRIBUTION_INVALID"
        assert result.context == {
            "issues": (
                {"code": "binding_mismatch", "path": "owner", "message": "wrong owner"},
                {"code": "binding_mismatch", "path": "target", "message": "wrong target binding"},
            )
        }
        assert CALLS == ["lower", "project", "assemble", "validate"]

    def test_FAILURE__composition_rejects_missing_dependency_and_duplicate_identity(self) -> None:
        definition = lower_toy(SOURCE_ALPHA)

        def missing_dependency_project(value: ToyDefinition) -> ProjectedContributionSpec | Failure:
            projected = project_toy(value)
            return replace(projected, depends_on=("missing.contribution",))

        missing = compile_native_contribution(
            SOURCE_ALPHA,
            replace(TOY_RULE, lower=lambda _: definition, project=missing_dependency_project),
        )
        assert isinstance(missing, NativeContribution)
        missing_result = compose_contributions((missing.projection,))
        assert isinstance(missing_result, Failure)
        assert missing_result.context is not None
        assert any("dependency 'missing.contribution' is missing" in str(issue) for issue in missing_result.context["issues"])

        duplicate_result = compose_contributions((missing.projection, missing.projection))
        assert isinstance(duplicate_result, Failure)
        assert duplicate_result.context is not None
        assert any("duplicate contribution id" in str(issue) for issue in duplicate_result.context["issues"])

    def test_INVARIANT__compiled_projection_check_and_sync_are_inert_idempotent_and_owned(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "compiled-catalog.py"
        catalog.write_text(
            """from functorial_kit import ContributionCatalog, Failure, compile_native_contribution
from test_contribution_compiler import SOURCE_ALPHA, TOY_RULE

entry = compile_native_contribution(SOURCE_ALPHA, TOY_RULE)
if isinstance(entry, Failure):
    raise AssertionError("compiler fixture failed")
contribution_catalog = ContributionCatalog(contributions=(entry.projection,))
""",
            encoding="utf-8",
        )
        registry_files = sorted((root / "registries").iterdir())
        before = {path: path.read_bytes() for path in registry_files}

        CALLS.clear()
        check = run("check", catalog, root)
        assert check[0] == 1
        assert "registries/codecs.json" in check[1]["changed_paths"]
        assert {path: path.read_bytes() for path in registry_files} == before
        assert not (root / ".functorial").exists()
        assert CALLS == ["lower", "project"]

        first_sync = run("sync", catalog, root)
        assert first_sync[0] == 0
        assert CALLS == ["lower", "project", "lower", "project"]

        ownership_path = root / ".functorial" / "contributions.json"
        assert ownership_path.is_file()
        after_sync = {path: path.read_bytes() for path in registry_files}
        ownership_before_resync = ownership_path.read_bytes()
        second_sync = run("sync", catalog, root)
        assert second_sync[0] == 0
        assert second_sync[1]["changed_paths"] == []
        assert {path: path.read_bytes() for path in registry_files} == after_sync
        assert ownership_path.read_bytes() == ownership_before_resync
        assert CALLS == ["lower", "project"] * 3

        codec_path = root / "registries" / "codecs.json"
        codec_value = json.loads(codec_path.read_text(encoding="utf-8"))
        for entry_value in codec_value["entries"]:
            if entry_value["name"] == "alpha.native.EventCodec":
                entry_value["discriminant"] = "hand.edited.v1"
        codec_path.write_text(json.dumps(codec_value, indent=2) + "\n", encoding="utf-8")
        drifted = codec_path.read_bytes()
        ownership_before_drift = ownership_path.read_bytes()

        drift_check = run("check", catalog, root)
        assert drift_check[0] == 1
        assert any(
            "existing different entry 'alpha.native.EventCodec' is not managed by this catalog" in issue
            for issue in drift_check[1]["issues"]
        )

        drift_sync = run("sync", catalog, root)
        assert drift_sync[0] == 1
        assert any(
            "existing different entry 'alpha.native.EventCodec' is not managed by this catalog" in issue
            for issue in drift_sync[1]["issues"]
        )
        assert codec_path.read_bytes() == drifted
        assert ownership_path.read_bytes() == ownership_before_drift
