"""Project one authoritative native definition onto the inert contribution protocol."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, ClassVar, Generic, TypeVar

if TYPE_CHECKING:
    from .contribution_verification import ContributionVerification

from .contributions import (
    Contribution,
    ContributionCodec,
    ContributionObject,
    ContributionSketch,
    ContributionSpec,
    contribution_failures,
    define_contribution,
)
from .core.failure import Failure, FailureFamily
from .core.vocab import Vocabulary

Definition = TypeVar("Definition")
Context = TypeVar("Context")
Binding = TypeVar("Binding")


@dataclass(frozen=True, slots=True)
class ProjectedContributionSpec:
    """Factory-free projection input derived from one native definition.

    The projection reuses the kit's native declarations. It deliberately has no ``factory``
    field; runtime capabilities remain on :class:`NativeContribution`.
    """

    id: str
    owner: str | None = None
    depends_on: tuple[str, ...] = ()
    objects: tuple[ContributionObject, ...] = ()
    codecs: tuple[ContributionCodec, ...] = ()
    vocabularies: tuple[Vocabulary, ...] = ()
    failures: tuple[FailureFamily, ...] = ()
    ports: tuple[Mapping[str, object], ...] = ()
    sketches: tuple[ContributionSketch, ...] = ()


@dataclass(frozen=True, slots=True)
class NativeBindingIssue:
    path: str
    message: str


@dataclass(frozen=True, slots=True)
class BindingAccepted(Generic[Binding]):
    binding: Binding


@dataclass(frozen=True, slots=True)
class BindingRejected:
    issues: tuple[NativeBindingIssue, ...]


@dataclass(frozen=True, slots=True)
class NativeContributionSpec(Generic[Definition, Context, Binding]):
    definition: Definition
    project: Callable[[Definition], ProjectedContributionSpec | Failure]
    assemble: Callable[[Definition, Context], Binding | Failure]
    validate_binding: Callable[[Definition, object], BindingAccepted[Binding] | BindingRejected] | None = None
    verification: Callable[[Definition, NativeContribution[Definition, Context, Binding]], ContributionVerification | Failure] | None = None


@dataclass(frozen=True, slots=True)
class NativeContribution(Generic[Definition, Context, Binding]):
    kind: ClassVar[str] = "kit.native-contribution.v1"

    definition: Definition
    projection: Contribution[object, object]
    _assembler: Callable[[Definition, Context], Binding | Failure]
    _validator: Callable[[Definition, object], BindingAccepted[Binding] | BindingRejected] | None = None
    verification: ContributionVerification | None = None

    def assemble(self, context: Context) -> Binding | Failure:
        """Construct the native binding; apply a supplied dynamic-boundary validator if present."""

        candidate = self._assembler(self.definition, context)
        if isinstance(candidate, Failure):
            return candidate
        if self._validator is None:
            return candidate
        decision = self._validator(self.definition, candidate)
        if isinstance(decision, BindingAccepted):
            return decision.binding
        if isinstance(decision, BindingRejected):
            return contribution_failures.fail(
                "CONTRIBUTION_INVALID",
                "native binding does not match its definition",
                {
                    "issues": tuple(
                        {
                            "code": "binding_mismatch",
                            "path": item.path,
                            "message": item.message,
                        }
                        for item in decision.issues
                    )
                },
            )
        return contribution_failures.fail(
            "CONTRIBUTION_INVALID",
            "native binding does not match its definition",
            {
                "issues": (
                    {
                        "code": "binding_mismatch",
                        "path": "$.validate_binding",
                        "message": "expected BindingAccepted or BindingRejected",
                    },
                )
            },
        )


def _definition_failure(path: str, message: str) -> Failure:
    return contribution_failures.fail(
        "CONTRIBUTION_INVALID",
        "native contribution definition is invalid",
        {"issues": ({"code": "invalid_spec", "path": path, "message": message},)},
    )


def _normalize_projection(
    spec: ProjectedContributionSpec,
) -> Contribution[object, object]:
    """Use the existing declaration normalizer without adding an executable factory."""

    return define_contribution(
        ContributionSpec[object, object](
            id=spec.id,
            owner=spec.owner,
            depends_on=spec.depends_on,
            objects=spec.objects,
            codecs=spec.codecs,
            vocabularies=spec.vocabularies,
            failures=spec.failures,
            ports=spec.ports,
            sketches=spec.sketches,
        )
    )


def define_native_contribution(
    spec: NativeContributionSpec[Definition, Context, Binding],
) -> NativeContribution[Definition, Context, Binding] | Failure:
    """Project once; cross-contribution validation remains the composition boundary."""

    if not isinstance(spec, NativeContributionSpec):
        return _definition_failure("$", "spec must be a NativeContributionSpec")
    if not callable(spec.project):
        return _definition_failure("$.project", "project must be callable")
    if not callable(spec.assemble):
        return _definition_failure("$.assemble", "assemble must be callable")
    if spec.validate_binding is not None and not callable(spec.validate_binding):
        return _definition_failure("$.validate_binding", "validate_binding must be callable")
    if spec.verification is not None and not callable(spec.verification):
        return _definition_failure("$.verification", "verification must be callable")

    # Like the TypeScript boundary, projection defects are programming errors and propagate.
    projected_spec = spec.project(spec.definition)
    if isinstance(projected_spec, Failure):
        return projected_spec
    # Reject the old ContributionSpec even when its optional factory contains None.
    if hasattr(projected_spec, "factory"):
        return contribution_failures.fail(
            "CONTRIBUTION_INVALID",
            "native projection must not contain a factory",
            {
                "issues": (
                    {
                        "code": "invalid_spec",
                        "path": "$.project.factory",
                        "message": "native projection must be factory-free",
                    },
                )
            },
        )
    if not isinstance(projected_spec, ProjectedContributionSpec):
        return _definition_failure(
            "$.project",
            "project must return a ProjectedContributionSpec",
        )

    native = NativeContribution(
        definition=spec.definition,
        projection=_normalize_projection(projected_spec),
        _assembler=spec.assemble,
        _validator=spec.validate_binding,
    )
    if spec.verification is None:
        return native
    verification = spec.verification(spec.definition, native)
    if isinstance(verification, Failure):
        return verification
    return replace(native, verification=verification)
