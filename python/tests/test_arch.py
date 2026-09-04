import json
from dataclasses import replace

from functorial_kit import KitConfig, Registries, ScanInput, SourceFile, parse_registry, ratchet, scan_architecture, violation_key
from functorial_kit.core.registry import Registry


def reg(kind: str, entries: list[dict[str, object]]) -> Registry:
    r = parse_registry(kind, json.dumps({"version": f"kit-registry.{kind}.v1", "entries": entries}))  # type: ignore[arg-type]
    assert isinstance(r, Registry)
    return r


CONFIG = KitConfig(("src/project/core",), ("src/project/shell",), ("tests",), "registries", "sketches.json")

CLEAN = ScanInput(
    CONFIG,
    [
        SourceFile(
            "src/project/core/status.py",
            'from typing import Literal, Protocol, get_args\nfrom functorial_kit import define_vocabulary\n\nStatus = Literal["active", "blocked"]\nstatus = define_vocabulary("status", get_args(Status))\n\n\nclass Counter(Protocol):\n    def read(self) -> int: ...\n\n\ndef build_view(x: int) -> NonAuthoritative[int]:\n    return derived("view", x)\n',
        ),
        SourceFile("src/project/shell/fake.py", "class InMemoryCounter:\n    def read(self) -> int:\n        return 1\n"),
    ],
    [SourceFile("tests/test_counter.py", 'TestCounter = port_laws("Counter", InMemoryCounter, PortLawSpec(idempotent=[Idempotent("read is idempotent", lambda c: c.read())]))\n')],
    Registries(reg("codecs", []), reg("vocabularies", [{"name": "status", "members": ["active", "blocked"]}]), reg("failures", []), reg("ports", [{"name": "Counter"}])),
    json.dumps({"version": "kit-sketches.v1", "entries": [{"shape": "capability-interface", "equations": [{"claim": "c", "class": "testable", "witness": "test:read is idempotent"}], "change": {"kind": "extension"}}]}),
)


def gates(inp: ScanInput) -> list[str]:
    return sorted({v.gate for v in scan_architecture(inp) if v.severity == "fail"})


def with_source(*extra: SourceFile, tests: list[SourceFile] | None = None) -> ScanInput:
    return replace(CLEAN, sources=[*CLEAN.sources, *extra], tests=CLEAN.tests if tests is None else tests)


class TestArchitectureGates:
    def test_INVARIANT__clean_project(self) -> None:
        assert gates(CLEAN) == []

    def test_INVARIANT__core_importing_shell_fails(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/bad.py", "from ..shell.fake import InMemoryCounter\n"))) == ["import-direction"]
        assert gates(with_source(SourceFile("src/project/core/bad2.py", "import project.shell.fake\n"))) == ["import-direction"]

    def test_INVARIANT__type_checking_imports_exempt(self) -> None:
        text = "from typing import TYPE_CHECKING\n\nif TYPE_CHECKING:\n    from ..shell.fake import InMemoryCounter\n"
        assert gates(with_source(SourceFile("src/project/core/ok.py", text))) == []

    def test_INVARIANT__raise_in_core_fails_unless_boundary(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/t.py", "def f():\n    raise ValueError('x')\n"))) == ["no-throw-in-core"]
        assert gates(with_source(SourceFile("src/project/core/t.py", "def f():\n    # kit:boundary\n    raise ValueError('x')\n"))) == []

    def test_INVARIANT__unregistered_vocabulary_fails(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/v.py", 'mode = define_vocabulary("mode", ("a",))\n'))) == ["registry-complete"]

    def test_INVARIANT__members_differ_fails(self) -> None:
        inp = replace(CLEAN, registries=replace(CLEAN.registries, vocabularies=reg("vocabularies", [{"name": "status", "members": ["active", "blocked", "open"]}])))
        assert gates(inp) == ["registry-complete"]

    def test_INVARIANT__unregistered_codec_fails(self) -> None:
        src = SourceFile("src/project/core/c.py", 'c = define_codec(name="rec", discriminant="rec.v1", keys=("kind",), parse=lambda r: r, to_wire=lambda x: x)\n')
        assert gates(with_source(src)) == ["registry-complete"]

    def test_INVARIANT__same_members_twice_fails_one_representation(self) -> None:
        inp = with_source(SourceFile("src/project/core/dup.py", 'state = define_vocabulary("state", ("blocked", "active"))\n'))
        inp = replace(inp, registries=replace(inp.registries, vocabularies=reg("vocabularies", [{"name": "status", "members": ["active", "blocked"]}, {"name": "state", "members": ["active", "blocked"]}])))
        assert gates(inp) == ["one-representation"]

    def test_INVARIANT__fake_without_port_laws_fails(self) -> None:
        assert gates(with_source(tests=[])) == ["fakes-run-laws", "sketch-valid"]

    def test_INVARIANT__unmarked_build_fails_derived_marked(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/p.py", "def build_plan(x: int) -> int:\n    return x\n"))) == ["derived-marked"]

    def test_INVARIANT__sketch_missing_witness_fails(self) -> None:
        inp = replace(CLEAN, sketches_text=json.dumps({"version": "kit-sketches.v1", "entries": [{"shape": "codec", "equations": [{"claim": "c", "class": "testable", "witness": "test:nope"}]}]}))
        assert gates(inp) == ["sketch-valid"]

    def test_INVARIANT__duplicate_helpers_reported_not_failed(self) -> None:
        files = [SourceFile(f"src/project/shell/{n}.py", "def is_record(x):\n    return bool(x)\n") for n in "abc"]
        inp = with_source(*files)
        assert gates(inp) == []
        assert any(v.severity == "report" and "helper 'is_record'" in v.message for v in scan_architecture(inp))

    def test_INVARIANT__ratchet(self) -> None:
        inp = with_source(SourceFile("src/project/core/t.py", "def f():\n    raise ValueError('x')\n"))
        violations = scan_architecture(inp)
        r = ratchet(violations, [*(violation_key(v) for v in violations), "no-throw-in-core|src/project/core/gone.py|raise in core path"])
        assert r.new_violations == ()
        assert r.stale_baseline == ("no-throw-in-core|src/project/core/gone.py|raise in core path",)
