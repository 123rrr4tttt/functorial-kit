from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from functorial_kit import (
    Failure,
    LawWitness,
    LawWitnessRegistration,
    define_law_witness,
    law_witness_reference,
    register_law_witnesses,
)


def issues_of(failure: Failure) -> list[dict[str, str]]:
    assert failure.context is not None
    return list(failure.context["issues"])


class TestLawWitness:
    def test_IDENTITY__definition_reference_and_registration_do_not_run(self) -> None:
        calls: list[str] = []

        def run() -> object:
            calls.append("run")
            return "law-result"

        witness = define_law_witness("inventory/read-idempotent", run)
        assert isinstance(witness, LawWitness)
        assert law_witness_reference(witness) == "test:inventory/read-idempotent"

        registered: list[tuple[str, object]] = []

        def register(name: str, runnable: object) -> None:
            registered.append((name, runnable))

        second = define_law_witness("inventory/second", lambda: "second-result")
        assert isinstance(second, LawWitness)
        result = register_law_witnesses((witness, second), register)
        assert result == LawWitnessRegistration(registered=2)
        assert registered == [
            ("test:inventory/read-idempotent", witness.run),
            ("test:inventory/second", second.run),
        ]
        assert calls == []

    def test_FAILURE__definition_validates_id_callable_and_sync_contract(self) -> None:
        def run() -> object:
            return "unused"

        async def async_run() -> object:
            return "unused"

        cases = (
            ("", run, "invalid_id"),
            (" spaced", run, "invalid_id"),
            ("line\nbreak", run, "invalid_id"),
            ("law", None, "missing_callable"),
            ("law", async_run, "async_callable"),
        )
        for id, callback, code in cases:
            result = define_law_witness(id, callback)  # type: ignore[arg-type]
            assert isinstance(result, Failure)
            assert result.family == "kit.law-witness"
            assert result.code == "LAW_WITNESS_INVALID"
            assert [issue["code"] for issue in issues_of(result)] == [code]

    def test_FAILURE__registration_validates_every_witness_before_registering(self) -> None:
        first = define_law_witness("same-law", lambda: None)
        duplicate = define_law_witness("same-law", lambda: None)
        assert isinstance(first, LawWitness)
        assert isinstance(duplicate, LawWitness)
        registrations: list[str] = []

        def register(name: str, runnable: object) -> None:
            registrations.append(name)

        result = register_law_witnesses((first, object(), duplicate), register)
        assert isinstance(result, Failure)
        assert registrations == []
        assert [issue["code"] for issue in issues_of(result)] == [
            "invalid_witness",
            "duplicate_id",
        ]
        assert issues_of(result)[1]["path"] == "$.witnesses[2].id"

    def test_FAILURE__invalid_register_is_aggregated_before_registration(self) -> None:
        witness = define_law_witness("law", lambda: None)
        assert isinstance(witness, LawWitness)
        result = register_law_witnesses((witness, object()), None)
        assert isinstance(result, Failure)
        assert [issue["code"] for issue in issues_of(result)] == [
            "invalid_register",
            "invalid_witness",
        ]

    def test_FAILURE__real_pytest_execution_fails_when_registered_law_fails(self, tmp_path: Path) -> None:
        test_path = tmp_path / "test_real_law_witness.py"
        test_path.write_text(
            '''
import pytest

from functorial_kit import LawWitness, register_law_witnesses

witness = LawWitness(
    id="inventory/fails",
    run=lambda: (_ for _ in ()).throw(AssertionError("witness law failed")),
)
registered = []
result = register_law_witnesses((witness,), lambda name, run: registered.append((name, run)))

@pytest.mark.parametrize("name,run", registered, ids=lambda value: str(value))
def test_law(name: str, run: object) -> None:
    assert name == "test:inventory/fails"
    run()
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
        assert "witness law failed" in output
        assert "test:inventory/fails" in output
