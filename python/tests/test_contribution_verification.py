from __future__ import annotations

import os
import subprocess
import sys
from collections.abc import Callable, Generator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import cast

from functorial_kit.contribution_verification import (
    CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
    CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
    ContributionVerification,
    VerificationBlockedError,
    VerificationChanges,
    VerificationCheck,
    VerificationPlan,
    VerificationPrerequisite,
    VerificationRegistration,
    VerificationReturnedAwaitableError,
    VerificationReturnedFailureError,
    VerificationSelection,
    VerificationSource,
    plan_contribution_verification,
    register_verification_plan,
)
from functorial_kit.contributions import Contribution, ContributionObject, contribution_failures
from functorial_kit.core.failure import Failure
from functorial_kit.law_witness import LawWitness
from functorial_kit.native_contribution import (
    BindingAccepted,
    BindingRejected,
    NativeBindingIssue,
    NativeContribution,
    ProjectedContributionSpec,
)
from functorial_kit.contribution_compiler import NativeContributionRule, compile_native_contribution


def issues_of(failure: Failure) -> list[dict[str, str]]:
    assert failure.context is not None
    return list(failure.context["issues"])


def object_of(id: str, references: tuple[str, ...] = ()) -> ContributionObject:
    return ContributionObject(id=id, kind="Field", owner="toy.owner", references=references)


def contribution_of(
    id: str,
    objects: tuple[ContributionObject, ...] = (),
    depends_on: tuple[str, ...] = (),
    factory_calls: list[str] | None = None,
) -> Contribution[object, object]:
    def factory(_: object) -> object:
        if factory_calls is not None:
            factory_calls.append(id)
        return id

    return Contribution(
        id=id,
        owner="toy.owner",
        depends_on=depends_on,
        objects=objects,
        codecs=(),
        vocabularies=(),
        failures=(),
        ports=(),
        sketches=(),
        factory=factory,
    )


def witness_of(id: str, run: Callable[[], object]) -> LawWitness:
    return LawWitness(id=id, run=run)


def verification_of(
    id: str,
    inputs: tuple[str, ...] = (),
    checks: tuple[VerificationCheck, ...] = (),
    rule_id: str = "toy.rule",
    complete: bool = True,
) -> ContributionVerification:
    return ContributionVerification(
        rule_id=rule_id,
        inputs=inputs,
        checks=checks,
        complete=complete,
    )


def register_plan(plan: VerificationPlan) -> tuple[VerificationRegistration | Failure, dict[str, Callable[[], object]]]:
    callbacks: dict[str, Callable[[], object]] = {}

    def register(name: str, run: Callable[[], object]) -> None:
        callbacks[name] = run

    return register_verification_plan(plan, register), callbacks


def callback(callbacks: dict[str, Callable[[], object]], id: str) -> Callable[[], object]:
    return callbacks[f"test:{id}"]


class TestContributionVerificationPlanning:
    def test_planning_is_lazy_and_collects_the_structure_check(self) -> None:
        factory_calls: list[str] = []
        check_calls: list[str] = []
        projection = contribution_of("toy.alpha", (object_of("toy.alpha.field"),), factory_calls=factory_calls)
        check = VerificationCheck(witness_of("toy.alpha/check", lambda: check_calls.append("run")))
        source = VerificationSource(projection, verification_of("toy.alpha", ("spec:alpha",), (check,)))

        plan = plan_contribution_verification((source,))
        assert not isinstance(plan, Failure)
        assert plan.selection == VerificationSelection("full", ("changes_not_provided",), ("toy.alpha",))
        assert [(item.witness.id, item.contribution_id, item.inputs, item.prerequisites) for item in plan.checks] == [
            ("toy.alpha/check", "toy.alpha", ("spec:alpha",), ()),
            (
                CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
                CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
                (),
                (),
            ),
        ]
        assert factory_calls == []
        assert check_calls == []

        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        assert registration.registered == 2
        assert factory_calls == []
        assert check_calls == []
        assert registration.report().passed is False

        composed = callback(callbacks, CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID)()
        assert composed.__class__.__name__ == "ComposedContributions"
        callback(callbacks, "toy.alpha/check")()
        report = registration.report()
        assert report.complete is True
        assert report.passed is True
        assert [(result.id, result.kind, result.status) for result in report.results] == [
            ("toy.alpha/check", "check", "passed"),
            (CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, "check", "passed"),
        ]
        assert factory_calls == []

    def test_affected_selection_matches_rules_and_combines_inputs_in_order(self) -> None:
        first = VerificationCheck(witness_of("toy.first/check", lambda: None))
        second = VerificationCheck(witness_of("toy.second/check", lambda: None))
        sources = (
            VerificationSource(
                contribution_of("toy.first"),
                verification_of("toy.first", ("spec:first",), (first,), rule_id="toy.shared-rule"),
            ),
            VerificationSource(
                contribution_of("toy.second"),
                verification_of("toy.second", ("spec:second",), (second,), rule_id="toy.shared-rule"),
            ),
        )

        plan = plan_contribution_verification(sources, VerificationChanges(rules=("toy.shared-rule",)))
        assert not isinstance(plan, Failure)
        assert plan.selection == VerificationSelection("affected", (), ("toy.first", "toy.second"))
        assert [item.contribution_id for item in plan.checks] == [
            "toy.first",
            "toy.second",
            CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
        ]
        assert [item.inputs for item in plan.checks] == [("spec:first",), ("spec:second",), ()]

        empty = plan_contribution_verification(sources, VerificationChanges())
        assert not isinstance(empty, Failure)
        assert empty.selection == VerificationSelection("affected", (), ())
        assert [item.contribution_id for item in empty.checks] == [
            CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID
        ]

    def test_changes_propagate_through_dependencies_and_reverse_object_references(self) -> None:
        alpha = contribution_of("toy.alpha", (object_of("toy.alpha.field"),))
        dependent = contribution_of("toy.dependent", depends_on=("toy.alpha",))
        referencing = contribution_of(
            "toy.referencing",
            (object_of("toy.referencing.operation", ("toy.alpha.field",)),),
        )
        sources = tuple(
            VerificationSource(
                projection,
                verification_of(projection.id, checks=(VerificationCheck(witness_of(f"{projection.id}/check", lambda: None)),)),
            )
            for projection in (alpha, dependent, referencing)
        )

        plan = plan_contribution_verification(sources, VerificationChanges(contributions=("toy.alpha",)))
        assert not isinstance(plan, Failure)
        assert plan.selection == VerificationSelection(
            "affected",
            (),
            ("toy.alpha", "toy.dependent", "toy.referencing"),
        )
        assert {item.contribution_id for item in plan.checks} == {
            CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
            "toy.alpha",
            "toy.dependent",
            "toy.referencing",
        }

    def test_incomplete_unknown_and_unmatched_changes_fall_back_to_full(self) -> None:
        complete = VerificationSource(
            contribution_of("toy.complete"),
            verification_of(
                "toy.complete",
                checks=(VerificationCheck(witness_of("toy.complete/check", lambda: None)),),
            ),
        )
        incomplete = VerificationSource(
            contribution_of("toy.incomplete"),
            verification_of(
                "toy.incomplete",
                checks=(VerificationCheck(witness_of("toy.incomplete/check", lambda: None)),),
                complete=False,
            ),
        )
        cases: list[tuple[tuple[VerificationSource, ...], VerificationChanges | None, str, tuple[str, ...]]] = [
            ((complete,), None, "changes_not_provided", ("toy.complete",)),
            ((complete,), VerificationChanges(unknown=True), "unknown_changes", ("toy.complete",)),
            (
                (complete, incomplete),
                VerificationChanges(),
                "verification_not_complete",
                ("toy.complete", "toy.incomplete"),
            ),
            (
                (complete, VerificationSource(contribution_of("toy.missing"))),
                VerificationChanges(contributions=("toy.complete",)),
                "verification_not_complete",
                ("toy.complete", "toy.missing"),
            ),
            (
                (complete,),
                VerificationChanges(inputs=("missing/input",)),
                "unmatched_inputs",
                ("toy.complete",),
            ),
        ]
        for configured, changes, reason, contribution_ids in cases:
            plan = plan_contribution_verification(configured, changes)
            assert not isinstance(plan, Failure)
            assert plan.selection == VerificationSelection("full", (reason,), contribution_ids)
            behavior_ids = [
                item.contribution_id
                for item in plan.checks
                if item.contribution_id != CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID
            ]
            expected_behavior_ids = [item for item in contribution_ids if item != "toy.missing"]
            assert behavior_ids == expected_behavior_ids

    def test_composition_failure_is_returned_before_verification_filtering(self) -> None:
        projection = contribution_of("toy.bad", (object_of("toy.bad.field", ("missing.object",)),))
        source = VerificationSource(projection, verification_of("toy.bad"))
        result = plan_contribution_verification((source,))
        assert isinstance(result, Failure)
        assert result.family == "kit.contribution"
        assert result.code == "CONTRIBUTION_INVALID"
        assert any("references missing object" in issue["message"] for issue in issues_of(result))

    def test_metadata_and_identity_conflicts_are_collected_without_partial_registration(self) -> None:
        malformed = VerificationCheck(witness_of("toy/check", lambda: None), cast(tuple[str, ...], (1,)))
        malformed_result = plan_contribution_verification(
            (
                VerificationSource(
                    contribution_of("toy.malformed"),
                    verification_of("toy.malformed", checks=(malformed,)),
                ),
            )
        )
        assert isinstance(malformed_result, Failure)
        assert [issue["code"] for issue in issues_of(malformed_result)] == ["invalid_spec"]

        checks = (
            VerificationCheck(witness_of("toy.same", lambda: None)),
            VerificationCheck(witness_of("toy.same", lambda: None)),
        )
        duplicate_result = plan_contribution_verification(
            (
                VerificationSource(
                    contribution_of("toy.duplicate"),
                    verification_of("toy.duplicate", checks=checks),
                ),
            )
        )
        assert isinstance(duplicate_result, Failure)
        assert any("duplicate verification witness id" in issue["message"] for issue in issues_of(duplicate_result))

        valid = plan_contribution_verification(
            (VerificationSource(contribution_of("toy.good"), verification_of("toy.good")),)
        )
        assert not isinstance(valid, Failure)
        invalid_witness = cast(LawWitness, object())
        broken = replace(
            valid,
            checks=(*valid.checks[:-1], replace(valid.checks[-1], witness=invalid_witness)),
        )
        registration, callbacks = register_plan(broken)
        assert isinstance(registration, Failure)
        assert callbacks == {}

    def test_global_witness_id_conflicts_and_same_object_prerequisite_reuse(self) -> None:
        shared = VerificationPrerequisite(witness_of("toy/shared", lambda: None), ("input:pre", "input:shared"))
        first = VerificationCheck(
            witness_of("toy.first", lambda: None),
            ("input:check",),
            (shared,),
        )
        second = VerificationCheck(witness_of("toy.second", lambda: None), prerequisites=(shared,))
        sources = (
            VerificationSource(
                contribution_of("toy.first"),
                verification_of("toy.first", ("input:spec", "input:shared"), (first,)),
            ),
            VerificationSource(contribution_of("toy.second"), verification_of("toy.second", checks=(second,))),
        )
        plan = plan_contribution_verification(sources)
        assert not isinstance(plan, Failure)
        assert len(plan.prerequisites) == 1
        assert plan.prerequisites[0].witness is shared.witness
        assert plan.checks[0].inputs == ("input:spec", "input:shared", "input:check", "input:pre")
        assert all(
            item.prerequisites == ("toy/shared",)
            for item in plan.checks
            if item.contribution_id != CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID
        )

        conflict = VerificationCheck(
            witness_of(CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, lambda: None)
        )
        failed = plan_contribution_verification(
            (
                VerificationSource(
                    contribution_of("toy.first"),
                    verification_of("toy.first", checks=(conflict,)),
                ),
            )
        )
        assert isinstance(failed, Failure)
        assert any("duplicate verification witness id" in issue["message"] for issue in issues_of(failed))


class TestContributionVerificationRunner:
    def test_failed_first_prerequisite_does_not_trigger_later_effect(self) -> None:
        calls: list[str] = []

        def fail() -> None:
            calls.append("first")
            raise RuntimeError("first failed")

        first = VerificationPrerequisite(witness_of("ordered:first", fail), ())
        later = VerificationPrerequisite(witness_of("ordered:later", lambda: calls.append("later")), ())
        check = VerificationCheck(witness_of("ordered:check", lambda: calls.append("body")), prerequisites=(first, later))
        plan = plan_contribution_verification((VerificationSource(
            contribution_of("ordered"), verification_of("ordered", checks=(check,)),
        ),))
        assert not isinstance(plan, Failure)
        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        try:
            callback(callbacks, "ordered:check")()
        except VerificationBlockedError as error:
            assert error.blocked_by == ("ordered:first",)
        else:
            raise AssertionError("blocked check passed")
        assert calls == ["first"]
        assert next(r for r in registration.report().results if r.id == "ordered:later").status == "not_run"
        # A separately requested runner test remains independent of the failed check.
        callback(callbacks, "ordered:later")()
        assert calls == ["first", "later"]

    def test_distinct_prerequisite_wrappers_are_rejected_during_planning(self) -> None:
        witness = witness_of("shared:condition", lambda: None)
        first = VerificationPrerequisite(witness, ("source:first",))
        second = VerificationPrerequisite(witness, ("source:second",))
        checks = (
            VerificationCheck(witness_of("first:check", lambda: None), prerequisites=(first,)),
            VerificationCheck(witness_of("second:check", lambda: None), prerequisites=(second,)),
        )
        plan = plan_contribution_verification((VerificationSource(
            contribution_of("conflict"), verification_of("conflict", checks=checks),
        ),), VerificationChanges())
        assert isinstance(plan, Failure)
        assert any("duplicate verification witness id" in issue["message"] for issue in issues_of(plan))

    def test_check_before_prerequisite_keeps_root_and_precise_blocked_by(self) -> None:
        calls: list[str] = []
        first = VerificationPrerequisite(witness_of("toy/first", lambda: calls.append("first") or "first-result"), ())
        second = VerificationPrerequisite(
            witness_of(
                "toy/second",
                lambda: (_ for _ in ()).throw(RuntimeError("second prerequisite failed")),
            ),
            (),
        )
        dependent = VerificationCheck(
            witness_of("toy/dependent", lambda: calls.append("dependent")),
            prerequisites=(first, second),
        )
        independent = VerificationCheck(witness_of("toy/independent", lambda: calls.append("independent")))
        unrelated = VerificationPrerequisite(witness_of("toy/unrelated", lambda: calls.append("unrelated")), ())
        unaffected = VerificationCheck(
            witness_of("toy/unaffected", lambda: calls.append("unaffected")),
            prerequisites=(unrelated,),
        )
        source = VerificationSource(
            contribution_of("toy.alpha"),
            verification_of("toy.alpha", checks=(dependent, independent, unaffected)),
        )
        plan = plan_contribution_verification((source,))
        assert not isinstance(plan, Failure)

        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        blocked: VerificationBlockedError | None = None
        try:
            callback(callbacks, "toy/dependent")()
        except VerificationBlockedError as error:
            blocked = error
        assert blocked is not None
        assert blocked.blocked_by == ("toy/second",)
        assert isinstance(blocked.cause, RuntimeError)
        assert "dependent" not in calls

        root: RuntimeError | None = None
        try:
            callback(callbacks, "toy/second")()
        except RuntimeError as error:
            root = error
        assert root is not None
        assert str(root) == "second prerequisite failed"
        assert callback(callbacks, "toy/first")() == "first-result"
        callback(callbacks, "toy/independent")()
        assert calls == ["first", "independent"]

        report = registration.report()
        by_id = {result.id: result for result in report.results}
        assert by_id["toy/dependent"].status == "blocked"
        assert by_id["toy/dependent"].blocked_by == ("toy/second",)
        assert by_id["toy/first"].status == "passed"
        assert by_id["toy/second"].status == "failed"
        assert isinstance(by_id["toy/second"].error, RuntimeError)
        assert by_id["toy/independent"].status == "passed"
        assert by_id[CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID].status == "not_run"
        assert report.complete is False
        assert report.passed is False

    def test_each_registration_reruns_prerequisites_once(self) -> None:
        calls: list[str] = []
        prerequisite = VerificationPrerequisite(witness_of("toy/shared", lambda: calls.append("prerequisite")), ())
        check = VerificationCheck(witness_of("toy/check", lambda: calls.append("check")), prerequisites=(prerequisite,))
        plan = plan_contribution_verification(
            (VerificationSource(contribution_of("toy.alpha"), verification_of("toy.alpha", checks=(check,))),)
        )
        assert not isinstance(plan, Failure)
        first_registration, first_callbacks = register_plan(plan)
        second_registration, second_callbacks = register_plan(plan)
        assert not isinstance(first_registration, Failure)
        assert not isinstance(second_registration, Failure)

        callback(first_callbacks, "toy/check")()
        callback(second_callbacks, "toy/shared")()
        assert calls == ["prerequisite", "check", "prerequisite"]
        assert {
            result.id: result.status for result in first_registration.report().results
        }["toy/check"] == "passed"
        assert {
            result.id: result.status for result in second_registration.report().results
        }["toy/shared"] == "passed"

    def test_check_retry_updates_pass_to_failure_and_failure_to_pass(self) -> None:
        values: list[object] = ["pass", RuntimeError("retry failed"), "pass"]

        def flaky() -> object:
            value = values.pop(0)
            if isinstance(value, RuntimeError):
                raise value
            return value

        check = VerificationCheck(witness_of("toy/retry", flaky))
        plan = plan_contribution_verification(
            (VerificationSource(contribution_of("toy.alpha"), verification_of("toy.alpha", checks=(check,))),)
        )
        assert not isinstance(plan, Failure)
        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)

        callback(callbacks, "toy/retry")()
        assert registration.report().passed is False
        try:
            callback(callbacks, "toy/retry")()
        except RuntimeError as error:
            assert str(error) == "retry failed"
        else:
            raise AssertionError("second retry should fail")
        report = registration.report()
        result = {item.id: item for item in report.results}["toy/retry"]
        assert result.status == "failed"
        assert isinstance(result.error, RuntimeError)
        callback(callbacks, "toy/retry")()
        final_result = {item.id: item for item in registration.report().results}["toy/retry"]
        assert final_result.status == "passed"
        assert final_result.error is None

    def test_sync_wrapper_returning_an_awaitable_is_not_a_pass(self) -> None:
        finalized: list[str] = []

        class Suspend:
            def __await__(self) -> Generator[object, None, None]:
                yield object()
                return

        async def async_value() -> object:
            try:
                await Suspend()
            finally:
                finalized.append("closed")

        coroutine = async_value()
        assert coroutine.send(None) is not None
        check = VerificationCheck(witness_of("toy/awaitable", lambda: coroutine))
        plan = plan_contribution_verification(
            (VerificationSource(contribution_of("toy.alpha"), verification_of("toy.alpha", checks=(check,))),)
        )
        assert not isinstance(plan, Failure)
        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        error: VerificationReturnedAwaitableError | None = None
        try:
            callback(callbacks, "toy/awaitable")()
        except VerificationReturnedAwaitableError as caught:
            error = caught
        assert error is not None
        assert error.awaitable is coroutine
        assert finalized == ["closed"]
        assert {
            result.id: result.status for result in registration.report().results
        }["toy/awaitable"] == "failed"

    def test_returned_failure_is_not_a_pass(self) -> None:
        failure = contribution_failures.fail("CONTRIBUTION_INVALID", "returned failure")
        check = VerificationCheck(witness_of("toy/failure", lambda: failure))
        plan = plan_contribution_verification(
            (VerificationSource(contribution_of("toy.alpha"), verification_of("toy.alpha", checks=(check,))),)
        )
        assert not isinstance(plan, Failure)
        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        error: VerificationReturnedFailureError | None = None
        try:
            callback(callbacks, "toy/failure")()
        except VerificationReturnedFailureError as caught:
            error = caught
        assert error is not None
        assert error.failure is failure
        assert {
            result.id: result.status for result in registration.report().results
        }["toy/failure"] == "failed"


@dataclass(frozen=True, slots=True)
class CounterSource:
    id: str
    owner: str
    field: str
    kernel: Callable[[int], int]
    input: int
    expected: int


@dataclass(frozen=True, slots=True)
class CounterContext:
    writer: str


@dataclass(frozen=True, slots=True)
class CounterBinding:
    field: str
    writer: str
    run: Callable[[int], int]


def counter_rule(events: list[str]) -> NativeContributionRule[CounterSource, CounterSource, CounterContext, CounterBinding]:
    def lower(source: CounterSource) -> CounterSource | Failure:
        events.append("lower")
        return source

    def project(definition: CounterSource) -> ProjectedContributionSpec:
        return ProjectedContributionSpec(
            id=definition.id,
            owner=definition.owner,
            objects=(ContributionObject(definition.field, "Field", definition.owner),),
        )

    def assemble(definition: CounterSource, context: CounterContext) -> CounterBinding | Failure:
        events.append("assemble")
        return CounterBinding(definition.field, context.writer, definition.kernel)

    def validate_binding(
        definition: CounterSource,
        candidate: object,
    ) -> BindingAccepted[CounterBinding] | BindingRejected:
        if not isinstance(candidate, CounterBinding):
            return BindingRejected((NativeBindingIssue("$.binding", "not a CounterBinding"),))
        if (
            candidate.field != definition.field
            or candidate.writer != definition.owner
            or candidate.run is not definition.kernel
        ):
            return BindingRejected((NativeBindingIssue("$.binding", "crossed field, writer, or kernel"),))
        return BindingAccepted(candidate)

    def verification(
        definition: CounterSource,
        native: NativeContribution[CounterSource, CounterContext, CounterBinding],
    ) -> ContributionVerification | Failure:
        events.append("verification")
        def run() -> object:
            accepted = native.assemble(CounterContext(definition.owner))
            assert not isinstance(accepted, Failure)
            assert accepted.run(definition.input) == definition.expected
            rejected = native.assemble(CounterContext("unauthorized"))
            assert isinstance(rejected, Failure)
            assert rejected.family == "kit.contribution"
            return "verified"

        return ContributionVerification(
            rule_id="toy.counter",
            inputs=("toy/counter-rule.py", definition.id),
            checks=(VerificationCheck(witness_of(f"{definition.id}/example", run),),
            ),
            complete=True,
        )

    return NativeContributionRule(
        lower=lower,
        project=project,
        assemble=assemble,
        validate_binding=validate_binding,
        verification=verification,
    )


class TestNativeContributionVerification:
    def test_compiler_bindings_fresh_callbacks_and_real_validator_without_eager_assembly(self) -> None:
        events: list[str] = []
        rule = counter_rule(events)
        first_source = CounterSource("toy.first", "writer:first", "toy.field:first", lambda value: (value + 1) * 2, 2, 6)
        second_source = CounterSource("toy.second", "writer:second", "toy.field:second", lambda value: value * 2 + 1, 2, 5)
        first = compile_native_contribution(first_source, rule)
        second = compile_native_contribution(second_source, rule)
        assert not isinstance(first, Failure)
        assert not isinstance(second, Failure)
        assert "assemble" not in events

        sources = (
            VerificationSource(first.projection, first.verification),
            VerificationSource(second.projection, second.verification),
        )
        plan = plan_contribution_verification(sources, VerificationChanges(rules=("toy.counter",)))
        assert not isinstance(plan, Failure)
        assert plan.selection == VerificationSelection("affected", (), ("toy.first", "toy.second"))
        registration, callbacks = register_plan(plan)
        assert not isinstance(registration, Failure)
        assert "assemble" not in events
        assert first.verification is not None
        assert second.verification is not None
        assert first.verification.checks[0].witness is not second.verification.checks[0].witness

        first_result = callback(callbacks, "toy.first/example")()
        second_result = callback(callbacks, "toy.second/example")()
        callback(callbacks, CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID)()
        assert first_result == second_result == "verified"
        assert events.count("assemble") == 4
        assert registration.report().passed is True

        wrong_writer = first.assemble(CounterContext("unauthorized"))
        assert isinstance(wrong_writer, Failure)
        assert wrong_writer.family == "kit.contribution"


class TestRealPytestRunner:
    def test_real_pytest_failure_preserves_the_verification_error(self, tmp_path: Path) -> None:
        test_path = tmp_path / "test_real_verification.py"
        test_path.write_text(
            '''
from functorial_kit.contribution_verification import (
    ContributionVerification,
    VerificationCheck,
    VerificationSource,
    plan_contribution_verification,
    register_verification_plan,
)
from functorial_kit.contributions import Contribution
from functorial_kit.core.failure import Failure
from functorial_kit.law_witness import LawWitness

projection = Contribution(
    id="toy.alpha",
    owner="toy.owner",
    depends_on=(),
    objects=(),
    codecs=(),
    vocabularies=(),
    failures=(),
    ports=(),
    sketches=(),
    factory=None,
)
witness = LawWitness(id="toy/fails", run=lambda: (_ for _ in ()).throw(AssertionError("real verification failed")))
verification = ContributionVerification(rule_id="toy.rule", inputs=(), checks=(VerificationCheck(witness),), complete=True)
plan = plan_contribution_verification((VerificationSource(projection, verification),))
assert not isinstance(plan, Failure)
registered = []
result = register_verification_plan(plan, lambda name, run: registered.append((name, run)))
assert not isinstance(result, Failure)

def test_verification():
    registered[0][1]()
''',
            encoding="utf-8",
        )
        environment = dict(os.environ)
        environment["PYTHONDONTWRITEBYTECODE"] = "1"
        environment["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
        completed = subprocess.run(
            [sys.executable, "-m", "pytest", str(test_path), "-q"],
            cwd=Path(__file__).resolve().parents[1],
            env=environment,
            check=False,
            capture_output=True,
            text=True,
        )
        output = completed.stdout + completed.stderr
        assert completed.returncode != 0
        assert "real verification failed" in output
