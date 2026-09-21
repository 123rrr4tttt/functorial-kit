"""Synchronous callable law witnesses and their runner-neutral registration adapter."""

from __future__ import annotations

import inspect
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from .core.failure import Failure, define_failure_family

LawWitnessIssueCode = Literal[
    "invalid_witness",
    "invalid_id",
    "missing_callable",
    "async_callable",
    "duplicate_id",
    "invalid_register",
]

law_witness_failures = define_failure_family(
    "kit.law-witness",
    ("LAW_WITNESS_INVALID",),
)


@dataclass(frozen=True, slots=True)
class LawWitness:
    id: str
    run: Callable[[], object]


@dataclass(frozen=True, slots=True)
class LawWitnessRegistration:
    registered: int


def _issue(code: LawWitnessIssueCode, path: str, message: str) -> dict[str, str]:
    return {"code": code, "path": path, "message": message}


def _failure(issues: Sequence[dict[str, str]]) -> Failure:
    return law_witness_failures.fail(
        "LAW_WITNESS_INVALID",
        f"{len(issues)} law witness issue(s)",
        {"issues": tuple(issues)},
    )


def _is_async_callable(value: object) -> bool:
    if inspect.iscoroutinefunction(value):
        return True
    return callable(value) and inspect.iscoroutinefunction(type(value).__call__)


def _validate_witness(value: object, path: str) -> list[dict[str, str]]:
    if not isinstance(value, LawWitness):
        return [_issue("invalid_witness", path, "must be a LawWitness")]
    issues: list[dict[str, str]] = []
    if (
        not isinstance(value.id, str)
        or not value.id
        or value.id.strip() != value.id
        or "\r" in value.id
        or "\n" in value.id
    ):
        issues.append(
            _issue(
                "invalid_id",
                f"{path}.id",
                "must be a non-empty, trimmed, single-line string",
            )
        )
    if not callable(value.run):
        issues.append(
            _issue("missing_callable", f"{path}.run", "must be a callable function")
        )
    elif _is_async_callable(value.run):
        issues.append(
            _issue(
                "async_callable",
                f"{path}.run",
                "must be synchronous; Python law witness registration does not await callbacks",
            )
        )
    return issues


def define_law_witness(id: str, run: Callable[[], object]) -> LawWitness | Failure:
    """Define one inert synchronous witness. ``run`` is retained and never invoked."""

    candidate = LawWitness(id, run)
    issues = _validate_witness(candidate, "$")
    return _failure(issues) if issues else candidate


def law_witness_reference(witness: LawWitness) -> str:
    """Return the sketch-compatible test reference for a witness."""

    return f"test:{witness.id}"


def register_law_witnesses(
    witnesses: Sequence[object],
    register: Callable[[str, Callable[[], object]], object] | object,
) -> LawWitnessRegistration | Failure:
    """Validate the complete set, then synchronously register callbacks without running them."""

    issues: list[dict[str, str]] = []
    valid: list[LawWitness] = []
    first_by_id: dict[str, int] = {}

    if not callable(register):
        issues.append(
            _issue("invalid_register", "$.register", "must be a callable function")
        )

    for index, candidate in enumerate(witnesses):
        path = f"$.witnesses[{index}]"
        candidate_issues = _validate_witness(candidate, path)
        issues.extend(candidate_issues)
        if candidate_issues or not isinstance(candidate, LawWitness):
            continue
        previous = first_by_id.get(candidate.id)
        if previous is not None:
            issues.append(
                _issue(
                    "duplicate_id",
                    f"{path}.id",
                    f"duplicate witness id {candidate.id!r} (first declared at index {previous})",
                )
            )
            continue
        first_by_id[candidate.id] = index
        valid.append(candidate)

    if issues:
        return _failure(issues)

    if not callable(register):  # defensive narrowing; invalid adapters returned above
        return _failure(
            [_issue("invalid_register", "$.register", "must be a callable function")]
        )
    for witness in valid:
        register(law_witness_reference(witness), witness.run)
    return LawWitnessRegistration(registered=len(valid))
