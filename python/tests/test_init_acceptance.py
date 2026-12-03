"""Acceptance §8: `kit init` yields a project whose ordinary test command is green; seeded violations fail."""

import os
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from functorial_kit.init import write_scaffold

KIT = Path(__file__).resolve().parents[1]


def run_tests(directory: Path) -> tuple[int, str]:
    env = {**os.environ, "PYTHONPATH": f"{KIT}{os.pathsep}{directory / 'src'}"}
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider"], cwd=directory, env=env, capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


@pytest.fixture(scope="module")
def project() -> Iterator[Path]:
    with tempfile.TemporaryDirectory(prefix="functorial-kit-init-") as d:
        write_scaffold(d, "project", f"functorial-kit @ file://{KIT}")
        yield Path(d)


def test_INVARIANT__scaffold_is_green(project: Path) -> None:
    code, out = run_tests(project)
    assert code == 0, out
    assert "passed" in out
    assert not (project / "registries").exists()
    assert not (project / "sketches.json").exists()


def test_INVARIANT__raise_in_core_fails(project: Path) -> None:
    bad = project / "src/project/core/bad.py"
    bad.write_text("def f() -> None:\n    raise ValueError('no')\n")
    try:
        code, out = run_tests(project)
    finally:
        bad.unlink()
    assert code != 0
    assert "no-throw-in-core: 1 new violation" in out


def test_INVARIANT__fake_name_imposes_no_registration(project: Path) -> None:
    stub = project / "src/project/shell/stub.py"
    stub.write_text("class StubCounter:\n    def increment(self, by: int) -> None: ...\n    def read(self) -> int:\n        return 0\n")
    try:
        code, out = run_tests(project)
    finally:
        stub.unlink()
    assert code == 0, out
    assert "passed" in out
