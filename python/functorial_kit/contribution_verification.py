"""Inert contribution verification planning and runner-neutral registration."""

from __future__ import annotations

from collections.abc import Callable, Sequence
import inspect
from dataclasses import dataclass
from typing import Literal

from .contributions import (
    Contribution,
    compose_contributions,
    contribution_failures,
)
from .core.failure import Failure, FailureError
from .law_witness import LawWitness, define_law_witness, register_law_witnesses

VerificationMode = Literal["full", "affected"]
VerificationResultKind = Literal["prerequisite", "check"]
VerificationResultStatus = Literal["not_run", "passed", "failed", "blocked"]

CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID = "kit.structure:catalog"
CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID = "kit.structure:catalog"
VERIFICATION_PLAN_KIND = "kit.contribution-verification.plan.v1"


@dataclass(frozen=True, slots=True)
class VerificationPrerequisite:
    witness: LawWitness
    inputs: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class VerificationCheck:
    witness: LawWitness
    inputs: tuple[str, ...] = ()
    prerequisites: tuple[VerificationPrerequisite, ...] = ()


@dataclass(frozen=True, slots=True)
class ContributionVerification:
    rule_id: str
    inputs: tuple[str, ...]
    checks: tuple[VerificationCheck, ...]
    complete: bool = False


@dataclass(frozen=True, slots=True)
class VerificationSource:
    projection: Contribution[object, object]
    verification: ContributionVerification | None = None


@dataclass(frozen=True, slots=True)
class VerificationChanges:
    contributions: tuple[str, ...] = ()
    rules: tuple[str, ...] = ()
    inputs: tuple[str, ...] = ()
    unknown: bool = False


@dataclass(frozen=True, slots=True)
class VerificationPlanPrerequisite:
    id: str
    witness: LawWitness
    inputs: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class VerificationPlanCheck:
    witness: LawWitness
    contribution_id: str
    inputs: tuple[str, ...]
    prerequisites: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class VerificationSelection:
    mode: VerificationMode
    reasons: tuple[str, ...]
    contribution_ids: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class VerificationPlan:
    kind: str
    projections: tuple[Contribution[object, object], ...]
    prerequisites: tuple[VerificationPlanPrerequisite, ...]
    checks: tuple[VerificationPlanCheck, ...]
    selection: VerificationSelection


@dataclass(frozen=True, slots=True)
class VerificationResult:
    id: str
    kind: VerificationResultKind
    status: VerificationResultStatus
    blocked_by: tuple[str, ...] = ()
    error: BaseException | None = None


@dataclass(frozen=True, slots=True)
class VerificationReport:
    complete: bool
    passed: bool
    results: tuple[VerificationResult, ...]


class VerificationBlockedError(Exception):
    def __init__(self, blocked_by: tuple[str, ...], cause: BaseException | None = None) -> None:
        suffix = f": {', '.join(blocked_by)}" if blocked_by else ": no prerequisites"
        super().__init__(f"verification blocked by prerequisites{suffix}")
        self.blocked_by = blocked_by
        self.cause = cause


class VerificationReturnedFailureError(Exception):
    def __init__(self, failure: Failure) -> None:
        super().__init__("law witness returned a Failure value instead of throwing or passing")
        self.failure = failure


class VerificationReturnedAwaitableError(Exception):
    def __init__(self, awaitable: object) -> None:
        super().__init__("synchronous law witness returned an awaitable value")
        self.awaitable = awaitable


@dataclass(frozen=True, slots=True)
class _ParsedPrerequisite:
    source: VerificationPrerequisite
    witness: LawWitness
    inputs: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _ParsedCheck:
    witness: LawWitness
    inputs: tuple[str, ...]
    prerequisites: tuple[_ParsedPrerequisite, ...]


@dataclass(frozen=True, slots=True)
class _ParsedVerification:
    rule_id: str
    inputs: tuple[str, ...]
    complete: bool
    checks: tuple[_ParsedCheck, ...]


@dataclass(frozen=True, slots=True)
class _ParsedSource:
    projection: Contribution[object, object]
    verification: ContributionVerification | None


@dataclass(frozen=True, slots=True)
class _ParsedChanges:
    contributions: tuple[str, ...]
    rules: tuple[str, ...]
    inputs: tuple[str, ...]
    unknown: bool


@dataclass(frozen=True, slots=True)
class _WitnessOwner:
    scope: Literal["check", "prerequisite"]
    witness: LawWitness
    path: str
    source: object | None = None


class _VerificationState:
    """Single-registration, single-thread execution state for synchronous runners."""

    def __init__(self, plan: VerificationPlan) -> None:
        self._checks = {check.witness.id: check for check in plan.checks}
        self._prerequisites = {item.id: item for item in plan.prerequisites}
        self._results = {
            item.id: VerificationResult(item.id, "prerequisite", "not_run")
            for item in plan.prerequisites
        }
        for check in plan.checks:
            self._results[check.witness.id] = VerificationResult(check.witness.id, "check", "not_run")
        self._returns: dict[str, object] = {}

    def run(self, witness_id: str) -> object:
        if witness_id in self._prerequisites:
            self._execute_once(witness_id, self._prerequisites[witness_id].witness, "prerequisite")
            return self._return_or_raise(witness_id)

        check = self._checks.get(witness_id)
        if check is None:
            message = f"verification witness {witness_id!r} is not part of this registration"
            raise AssertionError(message)
        blocked = self._ensure_prerequisites(check.prerequisites)
        blocked_by = () if blocked is None else (blocked,)
        if blocked_by:
            error: BaseException = VerificationBlockedError(
                blocked_by,
                self._results[blocked_by[0]].error,
            )
            self._results[check.witness.id] = VerificationResult(
                check.witness.id,
                "check",
                "blocked",
                blocked_by,
                error,
            )
            raise error

        return self._execute_once(check.witness.id, check.witness, "check")

    def _ensure_prerequisites(self, prerequisite_ids: tuple[str, ...]) -> str | None:
        for prerequisite_id in prerequisite_ids:
            prerequisite = self._prerequisites[prerequisite_id]
            try:
                self._execute_once(prerequisite.id, prerequisite.witness, "prerequisite")
            except Exception:
                # Preserve declared order: the runner may separately execute later prerequisite
                # tests, but a blocked check cannot trigger them itself.
                return prerequisite_id
        return None

    def _execute_once(self, witness_id: str, witness: LawWitness, kind: VerificationResultKind) -> object:
        # Prerequisites execute once per registration. Checks are runner tests and may be retried;
        # every retry updates the current result instead of retaining an earlier pass or failure.
        if kind == "prerequisite":
            existing = self._results[witness_id]
            if existing.status == "passed":
                return self._returns[witness_id]
            if existing.status in {"failed", "blocked"}:
                assert existing.error is not None
                raise existing.error

        try:
            returned = witness.run()
        except Exception as error:  # law witnesses own their runner-facing failures
            self._results[witness_id] = VerificationResult(witness_id, kind, "failed", (), error)
            raise
        if inspect.isawaitable(returned):
            if inspect.iscoroutine(returned):
                returned.close()
            error = VerificationReturnedAwaitableError(returned)
            self._results[witness_id] = VerificationResult(witness_id, kind, "failed", (), error)
            raise error
        if isinstance(returned, Failure):
            error = VerificationReturnedFailureError(returned)
            self._results[witness_id] = VerificationResult(witness_id, kind, "failed", (), error)
            raise error
        self._results[witness_id] = VerificationResult(witness_id, kind, "passed")
        self._returns[witness_id] = returned
        return returned

    def _return_or_raise(self, witness_id: str) -> object:
        result = self._results[witness_id]
        if result.status == "passed":
            return self._returns[witness_id]
        if result.error is not None:
            raise result.error
        message = f"prerequisite {witness_id!r} did not execute"
        raise AssertionError(message)

    def report(self) -> VerificationReport:
        results = tuple(self._results.values())
        complete = all(result.status != "not_run" for result in results)
        passed = all(result.status == "passed" for result in results)
        return VerificationReport(complete=complete, passed=passed, results=results)


@dataclass(frozen=True, slots=True)
class VerificationRegistration:
    registered: int
    _state: _VerificationState

    def report(self) -> VerificationReport:
        return self._state.report()


def _issue(path: str, message: str) -> dict[str, str]:
    return {"code": "invalid_spec", "path": path, "message": message}


def _failure(issues: Sequence[dict[str, str]]) -> Failure:
    return contribution_failures.fail(
        "CONTRIBUTION_INVALID",
        f"{len(issues)} verification issue(s)",
        {"issues": tuple(issues)},
    )


def _string(value: object, path: str, issues: list[dict[str, str]]) -> str | None:
    if not isinstance(value, str):
        issues.append(_issue(path, "must be a string"))
        return None
    return value


def _string_tuple(value: object, path: str, issues: list[dict[str, str]]) -> tuple[str, ...] | None:
    if not isinstance(value, tuple):
        issues.append(_issue(path, "must be a tuple"))
        return None
    if not all(isinstance(item, str) for item in value):
        issues.append(_issue(path, "every item must be a string"))
        return None
    return value


def _boolean(value: object, path: str, issues: list[dict[str, str]]) -> bool | None:
    if not isinstance(value, bool):
        issues.append(_issue(path, "must be a boolean"))
        return None
    return value


def _witness_issues(failure: Failure, witness_path: str) -> list[dict[str, str]]:
    raw_issues = failure.context.get("issues") if failure.context is not None else None
    if not isinstance(raw_issues, tuple) or not all(isinstance(item, dict) for item in raw_issues):
        return [_issue(witness_path, failure.message)]
    issues: list[dict[str, str]] = []
    for raw_item in raw_issues:
        item = dict(raw_item)
        code = item.get("code")
        path = item.get("path")
        message = item.get("message")
        if not isinstance(code, str) or not isinstance(path, str) or not isinstance(message, str):
            issues.append(_issue(witness_path, failure.message))
            continue
        rewritten = witness_path if path == "$" else witness_path + path[1:]
        issues.append(_issue(rewritten, f"{code}: {message}"))
    return issues


def _validate_witness(value: object, path: str, issues: list[dict[str, str]]) -> LawWitness | None:
    if not isinstance(value, LawWitness):
        issues.append(_issue(path, "must be a LawWitness"))
        return None
    candidate = define_law_witness(value.id, value.run)
    if isinstance(candidate, Failure):
        issues.extend(_witness_issues(candidate, path))
        return None
    return value


def _parse_prerequisite(
    value: object,
    path: str,
    issues: list[dict[str, str]],
) -> _ParsedPrerequisite | None:
    if not isinstance(value, VerificationPrerequisite):
        issues.append(_issue(path, "must be a VerificationPrerequisite"))
        return None
    witness = _validate_witness(value.witness, f"{path}.witness", issues)
    inputs = _string_tuple(value.inputs, f"{path}.inputs", issues)
    if witness is None or inputs is None:
        return None
    return _ParsedPrerequisite(value, witness, inputs)


def _parse_check(value: object, path: str, issues: list[dict[str, str]]) -> _ParsedCheck | None:
    if not isinstance(value, VerificationCheck):
        issues.append(_issue(path, "must be a VerificationCheck"))
        return None
    witness = _validate_witness(value.witness, f"{path}.witness", issues)
    inputs = _string_tuple(value.inputs, f"{path}.inputs", issues)
    raw_prerequisites = value.prerequisites
    if not isinstance(raw_prerequisites, tuple):
        issues.append(_issue(f"{path}.prerequisites", "must be a tuple"))
        raw_prerequisites = ()
    prerequisites: list[_ParsedPrerequisite] = []
    seen: set[int] = set()
    for raw_prerequisite in raw_prerequisites:
        candidate = None if id(raw_prerequisite) in seen else _parse_prerequisite(
            raw_prerequisite,
            f"{path}.prerequisites[{len(prerequisites)}]",
            issues,
        )
        if raw_prerequisite is not None:
            seen.add(id(raw_prerequisite))
        if candidate is not None:
            prerequisites.append(candidate)
    if witness is None or inputs is None:
        return None
    return _ParsedCheck(witness, inputs, tuple(prerequisites))


def _parse_verification(
    value: object,
    path: str,
    issues: list[dict[str, str]],
) -> _ParsedVerification | None:
    if not isinstance(value, ContributionVerification):
        issues.append(_issue(path, "must be a ContributionVerification"))
        return None
    rule_id = _string(value.rule_id, f"{path}.rule_id", issues)
    inputs = _string_tuple(value.inputs, f"{path}.inputs", issues)
    complete = _boolean(value.complete, f"{path}.complete", issues)
    raw_checks = value.checks
    if not isinstance(raw_checks, tuple):
        issues.append(_issue(f"{path}.checks", "must be a tuple"))
        raw_checks = ()
    checks: list[_ParsedCheck] = []
    for index, raw_check in enumerate(raw_checks):
        check = _parse_check(raw_check, f"{path}.checks[{index}]", issues)
        if check is not None:
            checks.append(check)
    if rule_id is None or inputs is None or complete is None:
        return None
    return _ParsedVerification(rule_id, inputs, complete, tuple(checks))


def _parse_source(
    value: object,
    path: str,
    issues: list[dict[str, str]],
) -> _ParsedSource | None:
    if not isinstance(value, VerificationSource):
        issues.append(_issue(path, "must be a VerificationSource"))
        return None
    return _ParsedSource(value.projection, value.verification)


def _parse_changes(value: object, issues: list[dict[str, str]]) -> _ParsedChanges | None:
    if not isinstance(value, VerificationChanges):
        issues.append(_issue("$.changes", "must be a VerificationChanges"))
        return None
    contributions = _string_tuple(value.contributions, "$.changes.contributions", issues)
    rules = _string_tuple(value.rules, "$.changes.rules", issues)
    inputs = _string_tuple(value.inputs, "$.changes.inputs", issues)
    unknown = _boolean(value.unknown, "$.changes.unknown", issues)
    if contributions is None or rules is None or inputs is None or unknown is None:
        return None
    return _ParsedChanges(contributions, rules, inputs, unknown)


def _append_reason(reasons: list[str], reason: str) -> None:
    if reason not in reasons:
        reasons.append(reason)


def _append_strings(target: list[str], values: tuple[str, ...]) -> None:
    for value in values:
        if value not in target:
            target.append(value)


def _select_sources(
    sources: Sequence[tuple[Contribution[object, object], _ParsedVerification | None]],
    changes: _ParsedChanges | None,
) -> VerificationSelection:
    all_contribution_ids = {projection.id for projection, _ in sources}
    all_rule_ids = {
        verification.rule_id
        for _, verification in sources
        if verification is not None
    }
    all_inputs: set[str] = set()
    for _, verification in sources:
        if verification is None:
            continue
        all_inputs.update(verification.inputs)
        for check in verification.checks:
            all_inputs.update(check.inputs)
            for prerequisite in check.prerequisites:
                all_inputs.update(prerequisite.inputs)

    reasons: list[str] = []
    changed_contributions = changes.contributions if changes is not None else ()
    changed_rules = changes.rules if changes is not None else ()
    changed_inputs = changes.inputs if changes is not None else ()
    if changes is None:
        _append_reason(reasons, "changes_not_provided")
    if changes is not None and changes.unknown:
        _append_reason(reasons, "unknown_changes")
    if any(verification is None or not verification.complete for _, verification in sources):
        _append_reason(reasons, "verification_not_complete")
    if any(item not in all_contribution_ids for item in changed_contributions):
        _append_reason(reasons, "unmatched_contributions")
    if any(item not in all_rule_ids for item in changed_rules):
        _append_reason(reasons, "unmatched_rules")
    if any(item not in all_inputs for item in changed_inputs):
        _append_reason(reasons, "unmatched_inputs")
    if reasons:
        return VerificationSelection("full", tuple(reasons), tuple(projection.id for projection, _ in sources))

    selected: set[str] = set()
    for projection, verification in sources:
        direct_inputs: set[str] = set()
        if verification is not None:
            direct_inputs.update(verification.inputs)
            for check in verification.checks:
                direct_inputs.update(check.inputs)
                for prerequisite in check.prerequisites:
                    direct_inputs.update(prerequisite.inputs)
        if (
            projection.id in changed_contributions
            or (verification is not None and verification.rule_id in changed_rules)
            or bool(direct_inputs.intersection(changed_inputs))
        ):
            selected.add(projection.id)

    changed = True
    while changed:
        changed = False
        for projection, _ in sources:
            if projection.id in selected:
                continue
            if any(dependency in selected for dependency in projection.depends_on):
                selected.add(projection.id)
                changed = True
                continue
            affected_object_ids = {
                obj.id
                for candidate, _ in sources
                if candidate.id in selected
                for obj in candidate.objects
            }
            if any(reference in affected_object_ids for obj in projection.objects for reference in obj.references):
                selected.add(projection.id)
                changed = True

    ordered_ids = tuple(projection.id for projection, _ in sources if projection.id in selected)
    return VerificationSelection("affected", tuple(reasons), ordered_ids)


def _record_witness_owners(
    owners: dict[str, _WitnessOwner],
    witness: LawWitness,
    scope: Literal["check", "prerequisite"],
    path: str,
    issues: list[dict[str, str]],
    source: object | None = None,
) -> None:
    previous = owners.get(witness.id)
    if previous is None:
        owners[witness.id] = _WitnessOwner(scope, witness, path, source)
        return
    if previous.scope == "prerequisite" and scope == "prerequisite" and source is not None and previous.source is source:
        return
    issues.append(
        _issue(
            f"{path}.witness.id",
            f"duplicate verification witness id {witness.id!r} (first declared at {previous.path})",
        )
    )


def _run_structure_verification(projections: tuple[Contribution[object, object], ...]) -> object:
    composed = compose_contributions(projections)
    if isinstance(composed, Failure):
        raise FailureError(composed)
    return composed


def plan_contribution_verification(
    sources: Sequence[VerificationSource],
    changes: VerificationChanges | None = None,
) -> VerificationPlan | Failure:
    """Build an inert plan; no verification callback or assembly runs here."""

    issues: list[dict[str, str]] = []
    candidate_sources: list[VerificationSource] = []
    for index, candidate in enumerate(sources):
        if not isinstance(candidate, VerificationSource):
            issues.append(_issue(f"$.sources[{index}]", "must be a VerificationSource"))
        else:
            candidate_sources.append(candidate)
    if issues:
        return _failure(issues)

    # Structure is composed before verification metadata is filtered. Composition is inert and
    # assembly factories remain untouched.
    composed = compose_contributions(tuple(source.projection for source in candidate_sources))
    if isinstance(composed, Failure):
        return composed

    parsed_sources: list[_ParsedSource] = []
    for index, source in enumerate(candidate_sources):
        parsed = _parse_source(source, f"$.sources[{index}]", issues)
        if parsed is not None:
            parsed_sources.append(parsed)

    parsed_pairs: list[tuple[Contribution[object, object], _ParsedVerification | None]] = []
    for index, source in enumerate(parsed_sources):
        verification: _ParsedVerification | None = None
        if source.verification is not None:
            verification = _parse_verification(
                source.verification,
                f"$.sources[{index}].verification",
                issues,
            )
        parsed_pairs.append((source.projection, verification))

    parsed_changes = None if changes is None else _parse_changes(changes, issues)
    if issues:
        return _failure(issues)

    owners: dict[str, _WitnessOwner] = {
        CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID: _WitnessOwner(
            "check",
            LawWitness(CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, lambda: None),
            "$.structure",
        )
    }
    all_behavior_checks: list[VerificationPlanCheck] = []
    all_plan_prerequisites: list[VerificationPlanPrerequisite] = []
    prerequisite_by_identity: dict[int, VerificationPlanPrerequisite] = {}

    # Validate every authored verification before selection. An affected-only plan must never hide
    # malformed metadata, callable defects, or identity conflicts in an unselected source.
    for source_index, (projection, parsed_verification) in enumerate(parsed_pairs):
        if parsed_verification is None:
            continue
        for check_index, check in enumerate(parsed_verification.checks):
            check_path = f"$.sources[{source_index}].verification.checks[{check_index}]"
            _record_witness_owners(owners, check.witness, "check", check_path, issues)
            prerequisite_ids: list[str] = []
            for prerequisite in check.prerequisites:
                _record_witness_owners(
                    owners,
                    prerequisite.witness,
                    "prerequisite",
                    f"{check_path}.prerequisites",
                    issues,
                    prerequisite.source,
                )
                existing = prerequisite_by_identity.get(id(prerequisite.source))
                if existing is None:
                    existing = VerificationPlanPrerequisite(
                        prerequisite.witness.id,
                        prerequisite.witness,
                        prerequisite.inputs,
                    )
                    prerequisite_by_identity[id(prerequisite.source)] = existing
                    all_plan_prerequisites.append(existing)
                elif existing.inputs != prerequisite.inputs:
                    issues.append(
                        _issue(
                            f"{check_path}.prerequisites[{len(prerequisite_ids)}].inputs",
                            f"shared prerequisite {prerequisite.witness.id!r} declares different inputs",
                        )
                    )
                prerequisite_ids.append(prerequisite.witness.id)
            combined_inputs: list[str] = []
            _append_strings(combined_inputs, parsed_verification.inputs)
            _append_strings(combined_inputs, check.inputs)
            for prerequisite in check.prerequisites:
                _append_strings(combined_inputs, prerequisite.inputs)
            all_behavior_checks.append(
                VerificationPlanCheck(
                    check.witness,
                    projection.id,
                    tuple(combined_inputs),
                    tuple(prerequisite_ids),
                )
            )
    if issues:
        return _failure(issues)

    selection = _select_sources(parsed_pairs, parsed_changes)
    selected_ids = set(selection.contribution_ids) if selection.mode == "affected" else {
        projection.id for projection, _ in parsed_pairs
    }
    behavior_checks = [
        check for check in all_behavior_checks if check.contribution_id in selected_ids
    ]
    selected_prerequisite_ids = {
        prerequisite_id
        for check in behavior_checks
        for prerequisite_id in check.prerequisites
    }
    plan_prerequisites = [
        prerequisite
        for prerequisite in all_plan_prerequisites
        if prerequisite.id in selected_prerequisite_ids
    ]

    structure_witness = LawWitness(
        CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
        lambda: _run_structure_verification(tuple(source.projection for source in parsed_sources)),
    )
    structure_check = VerificationPlanCheck(
        structure_witness,
        CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
        (),
        (),
    )
    return VerificationPlan(
        VERIFICATION_PLAN_KIND,
        tuple(source.projection for source in parsed_sources),
        tuple(plan_prerequisites),
        (*behavior_checks, structure_check),
        selection,
    )


def _validate_plan(plan: object) -> tuple[VerificationPlan | None, list[dict[str, str]]]:
    issues: list[dict[str, str]] = []
    if not isinstance(plan, VerificationPlan):
        return None, [_issue("$.plan", "must be a VerificationPlan")]
    if plan.kind != VERIFICATION_PLAN_KIND:
        issues.append(_issue("$.plan.kind", "must be the contribution verification plan kind"))
    if not isinstance(plan.projections, tuple):
        issues.append(_issue("$.plan.projections", "must be a tuple"))
    if not isinstance(plan.prerequisites, tuple):
        issues.append(_issue("$.plan.prerequisites", "must be a tuple"))
    if not isinstance(plan.checks, tuple):
        issues.append(_issue("$.plan.checks", "must be a tuple"))
    if not isinstance(plan.selection, VerificationSelection):
        issues.append(_issue("$.plan.selection", "must be a VerificationSelection"))
    if issues:
        return None, issues

    prerequisite_ids = {item.id for item in plan.prerequisites}
    owners: dict[str, _WitnessOwner] = {}
    for index, prerequisite in enumerate(plan.prerequisites):
        path = f"$.plan.prerequisites[{index}]"
        if not isinstance(prerequisite, VerificationPlanPrerequisite):
            issues.append(_issue(path, "must be a VerificationPlanPrerequisite"))
            continue
        if _validate_witness(prerequisite.witness, f"{path}.witness", issues) is None:
            continue
        _string(prerequisite.id, f"{path}.id", issues)
        _string_tuple(prerequisite.inputs, f"{path}.inputs", issues)
        _record_witness_owners(owners, prerequisite.witness, "prerequisite", path, issues)
    for index, check in enumerate(plan.checks):
        path = f"$.plan.checks[{index}]"
        if not isinstance(check, VerificationPlanCheck):
            issues.append(_issue(path, "must be a VerificationPlanCheck"))
            continue
        if _validate_witness(check.witness, f"{path}.witness", issues) is None:
            continue
        _record_witness_owners(owners, check.witness, "check", path, issues)
        _string(check.contribution_id, f"{path}.contribution_id", issues)
        _string_tuple(check.inputs, f"{path}.inputs", issues)
        prerequisite_ids_for_check = _string_tuple(check.prerequisites, f"{path}.prerequisites", issues)
        if prerequisite_ids_for_check is None:
            continue
        for prerequisite_id in prerequisite_ids_for_check:
            if prerequisite_id not in prerequisite_ids:
                issues.append(_issue(f"{path}.prerequisites", f"missing prerequisite {prerequisite_id!r}"))
    return plan if not issues else None, issues


def register_verification_plan(
    plan: VerificationPlan,
    register: Callable[[str, Callable[[], object]], object],
) -> VerificationRegistration | Failure:
    """Validate and register all tests, but run nothing until a runner callback is invoked."""

    valid_plan, issues = _validate_plan(plan)
    if valid_plan is None or issues:
        return _failure(issues)

    state = _VerificationState(valid_plan)

    def callback_for(witness: LawWitness) -> Callable[[], object]:
        def run_registered_test() -> object:
            return state.run(witness.id)

        return run_registered_test

    original_witnesses = (
        *(prerequisite.witness for prerequisite in valid_plan.prerequisites),
        *(check.witness for check in valid_plan.checks),
    )
    original_validation = register_law_witnesses(original_witnesses, lambda _name, _run: None)
    if isinstance(original_validation, Failure):
        return _failure(_witness_issues(original_validation, "$.plan"))

    witnesses = tuple(LawWitness(witness.id, callback_for(witness)) for witness in original_witnesses)
    registration = register_law_witnesses(
        witnesses,
        lambda _name, callback: register(_name, callback),
    )
    if isinstance(registration, Failure):
        return registration
    return VerificationRegistration(registration.registered, state)
