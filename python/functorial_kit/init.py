"""`python -m functorial_kit init <dir>` — scaffold a project that runs the gates and one example law suite."""

from __future__ import annotations

import json
from pathlib import Path


def scaffold_files(package: str, kit_spec: str) -> dict[str, str]:
    files: dict[str, str] = {}

    def put(path: str, text: str) -> None:
        files[path] = text if text.endswith("\n") else text + "\n"

    def js(obj: object) -> str:
        return json.dumps(obj, indent=2, ensure_ascii=False)

    put(
        "pyproject.toml",
        f'''[project]
name = "{package.replace("_", "-")}"
version = "0.0.0"
requires-python = ">=3.11"
dependencies = []

[project.optional-dependencies]
dev = ["{kit_spec}", "hypothesis>=6", "pytest>=8", "pyright>=1.1", "ruff>=0.5"]

[tool.pytest.ini_options]
pythonpath = ["src"]
testpaths = ["tests"]

[tool.pyright]
include = ["src", "tests"]
typeCheckingMode = "strict"

[tool.ruff]
line-length = 120
[tool.ruff.lint]
select = ["B", "E", "F", "UP", "TRY"]
''',
    )
    put(
        "functorial-kit.json",
        js(
            {
                "version": "functorial-kit-config.v1",
                "core_paths": [f"src/{package}/core"],
                "shell_paths": [f"src/{package}/shell"],
                "test_paths": ["tests"],
                "registries_dir": "registries",
                "sketches": "sketches.json",
            }
        ),
    )
    put("registries/codecs.json", js({"version": "kit-registry.codecs.v1", "entries": []}))
    put("registries/vocabularies.json", js({"version": "kit-registry.vocabularies.v1", "entries": []}))
    put("registries/failures.json", js({"version": "kit-registry.failures.v1", "entries": []}))
    put("registries/ports.json", js({"version": "kit-registry.ports.v1", "entries": [{"name": "Counter"}]}))
    put(
        "sketches.json",
        js(
            {
                "version": "kit-sketches.v1",
                "entries": [
                    {
                        "shape": "capability-interface",
                        "objects": [{"name": "Counter", "kind": "record", "owner": f"src/{package}/core/counter.py"}],
                        "operations": [{"name": "increment", "order_depends_on": []}, {"name": "read", "order_depends_on": ["increment"]}],
                        "equations": [
                            {"claim": "read twice observes the same value", "class": "testable", "witness": "test:read is idempotent"},
                            {"claim": "increment(a); increment(b) = increment(b); increment(a)", "class": "testable", "witness": "test:increments commute"},
                        ],
                        "failures": [],
                        "axes": {"open": "interpreters", "closed": "operations"},
                        "change": {"kind": "extension", "declared_loss": []},
                    }
                ],
            }
        ),
    )
    put(f"src/{package}/__init__.py", "")
    put(f"src/{package}/core/__init__.py", "")
    put(f"src/{package}/shell/__init__.py", "")
    put(
        f"src/{package}/core/counter.py",
        '''"""Example port. Core: Protocol only; interpreters live in shell."""

from typing import Protocol


class Counter(Protocol):
    def increment(self, by: int) -> None: ...

    def read(self) -> int: ...
''',
    )
    put(
        f"src/{package}/shell/in_memory_counter.py",
        '''class InMemoryCounter:
    def __init__(self) -> None:
        self._value = 0

    def increment(self, by: int) -> None:
        self._value += by

    def read(self) -> int:
        return self._value
''',
    )
    put(
        "tests/test_architecture.py",
        '''from pathlib import Path

from functorial_kit import architecture_gate_tests

TestArchitecture = architecture_gate_tests(Path(__file__).resolve().parent.parent)
''',
    )
    put(
        "tests/test_counter_laws.py",
        f'''from functorial_kit import Idempotent, Ordered, PortLawSpec, port_laws
from {package}.shell.in_memory_counter import InMemoryCounter

TestCounterLaws = port_laws(
    "Counter",
    InMemoryCounter,
    PortLawSpec(
        idempotent=[Idempotent("read is idempotent", lambda c: c.read())],
        ordered=[
            Ordered(
                "increments commute",
                first=lambda c: c.increment(2),
                second=lambda c: c.increment(3),
                observe=lambda c: c.read(),
                commutes=True,
            )
        ],
    ),
)
''',
    )
    put(
        "tests/test_example_codec_laws.py",
        '''from hypothesis import strategies as st

from functorial_kit import KitExample, Nested, codec_laws, kit_example_codec

SAFE = 2**53 - 1
examples = st.builds(
    KitExample,
    id=st.text(),
    tags=st.lists(st.text()).map(tuple),
    count=st.integers(min_value=-SAFE, max_value=SAFE),
    nested=st.builds(Nested, flag=st.booleans(), note=st.none() | st.text()),
)

TestKitExampleCodec = codec_laws(kit_example_codec, examples)
''',
    )
    put(".gitignore", ".venv\n__pycache__\n")
    return files


def write_scaffold(directory: str | Path, package: str = "project", kit_spec: str = "functorial-kit") -> list[str]:
    root = Path(directory)
    written: list[str] = []
    for rel, text in scaffold_files(package, kit_spec).items():
        full = root / rel
        if full.exists():
            continue
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_text(text, encoding="utf-8")
        written.append(rel)
    return written
