"""Compile a native semantic source through a reusable contribution rule."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Generic, TypeVar

if TYPE_CHECKING:
    from .contribution_verification import ContributionVerification

from .contributions import contribution_failures
from .core.failure import Failure
from .native_contribution import (
    BindingAccepted,
    BindingRejected,
    NativeContribution,
    NativeContributionSpec,
    ProjectedContributionSpec,
    define_native_contribution,
)

Source = TypeVar("Source")
Definition = TypeVar("Definition")
Context = TypeVar("Context")
Binding = TypeVar("Binding")


@dataclass(frozen=True, slots=True)
class NativeContributionRule(Generic[Source, Definition, Context, Binding]):
    """Reusable lowering and native-contribution callbacks for one source family."""

    lower: Callable[[Source], Definition | Failure]
    project: Callable[[Definition], ProjectedContributionSpec | Failure]
    assemble: Callable[[Definition, Context], Binding | Failure]
    validate_binding: Callable[[Definition, object], BindingAccepted[Binding] | BindingRejected] | None = None
    verification: Callable[[Definition, NativeContribution[Definition, Context, Binding]], ContributionVerification | Failure] | None = None


def _rule_failure(issues: tuple[tuple[str, str], ...]) -> Failure:
    return contribution_failures.fail(
        "CONTRIBUTION_INVALID",
        "native contribution rule is invalid",
        {
            "issues": tuple(
                {"code": "invalid_spec", "path": path, "message": message}
                for path, message in issues
            )
        },
    )


def compile_native_contribution(
    source: Source,
    rule: NativeContributionRule[Source, Definition, Context, Binding],
) -> NativeContribution[Definition, Context, Binding] | Failure:
    """Lower once, then delegate projection and explicit runtime callbacks to the native API."""

    if not isinstance(rule, NativeContributionRule):
        return _rule_failure((("$.rule", "rule must be a NativeContributionRule"),))
    slot_issues = tuple(
        (path, message)
        for path, callback, message in (
            ("$.rule.lower", rule.lower, "lower must be callable"),
            ("$.rule.project", rule.project, "project must be callable"),
            ("$.rule.assemble", rule.assemble, "assemble must be callable"),
                    )
        if not callable(callback)
    )
    if rule.validate_binding is not None and not callable(rule.validate_binding):
        return _rule_failure((("$.rule.validate_binding", "validate_binding must be callable"),))
    if slot_issues:
        return _rule_failure(slot_issues)
    if rule.verification is not None and not callable(rule.verification):
        return _rule_failure((("$.rule.verification", "verification must be callable"),))

    definition = rule.lower(source)
    if isinstance(definition, Failure):
        return definition

    return define_native_contribution(
        NativeContributionSpec[Definition, Context, Binding](
            definition=definition,
            project=rule.project,
            assemble=rule.assemble,
            validate_binding=rule.validate_binding,
            verification=rule.verification,
        )
    )
