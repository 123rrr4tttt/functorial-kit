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
            'from typing import Literal, Protocol, get_args\nfrom functorial_kit import define_vocabulary\n\nStatus = Literal["active", "blocked"]\nstatus = define_vocabulary("status", get_args(Status))\n\n\nclass Counter(Protocol):\n    def read(self) -> int: ...\n\n\ndef build_view(x: int) -> NonAuthoritative[int]:\n    return derived("view", x, fact_source="counter")\n',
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


def import_direction_violations(config: KitConfig, *sources: SourceFile) -> list[str]:
    inp = replace(CLEAN, config=config, sources=list(sources))
    return [v.message for v in scan_architecture(inp) if v.gate == "import-direction" and v.severity == "fail"]


class TestArchitectureGates:
    def test_INVARIANT__clean_project(self) -> None:
        assert gates(CLEAN) == []

    def test_INVARIANT__core_importing_shell_fails(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/bad.py", "from ..shell.fake import InMemoryCounter\n"))) == ["import-direction"]
        assert gates(with_source(SourceFile("src/project/core/bad2.py", "import project.shell.fake\n"))) == ["import-direction"]

    def test_INVARIANT__shell_init_file_does_not_mark_submodules(self) -> None:
        config = replace(CONFIG, shell_paths=("src/project/pkg/__init__.py",))
        assert import_direction_violations(config, SourceFile("src/project/core/child.py", "from ..pkg.child import exposed\n")) == []
        assert import_direction_violations(config, SourceFile("src/project/core/pkg.py", "from ..pkg import exposed\n")) == ["core imports project.pkg"]

    def test_INVARIANT__single_shell_file_matches_only_exact_module(self) -> None:
        config = replace(CONFIG, shell_paths=("src/project/prefix.py",))
        assert import_direction_violations(config, SourceFile("src/project/core/child.py", "from ..prefix_child import exposed\n")) == []
        assert import_direction_violations(config, SourceFile("src/project/core/code.py", "from ..prefix import exposed\n")) == ["core imports project.prefix"]

    def test_INVARIANT__shell_directory_still_matches_submodules(self) -> None:
        config = replace(CONFIG, shell_paths=("src/project/pkg",))
        assert import_direction_violations(config, SourceFile("src/project/core/child.py", "from ..pkg.child import exposed\n")) == ["core imports project.pkg.child"]

    def test_INVARIANT__relative_import_and_file_shell_override_parent_core(self) -> None:
        config = replace(CONFIG, core_paths=("src/project",), shell_paths=("src/project/pkg/__init__.py",))
        text = "from ..pkg import exposed\n"
        assert import_direction_violations(
            config,
            SourceFile("src/project/pkg/__init__.py", text),
            SourceFile("src/project/pkg/child.py", text),
        ) == ["core imports project.pkg"]

    def test_INVARIANT__type_checking_imports_exempt(self) -> None:
        text = "from typing import TYPE_CHECKING\n\nif TYPE_CHECKING:\n    from ..shell.fake import InMemoryCounter\n"
        assert gates(with_source(SourceFile("src/project/core/ok.py", text))) == []

    def test_INVARIANT__explicit_import_boundary_exempt(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/ok.py", "from ..shell.fake import InMemoryCounter  # kit:boundary\n"))) == []

    def test_INVARIANT__raise_in_core_fails_unless_boundary(self) -> None:
        assert gates(with_source(SourceFile("src/project/core/t.py", "def f():\n    raise ValueError('x')\n"))) == ["no-throw-in-core"]
        assert gates(with_source(SourceFile("src/project/core/t.py", "def f():\n    # kit:boundary\n    raise ValueError('x')\n"))) == []

    def test_INVARIANT__only_ast_raise_nodes_fail_no_throw_in_core(self) -> None:
        text = '''"""Document how to raise or re-raise an error."""

# This comment mentions raise and re-raise.
class Example:
    """Class docstring: raise only as prose."""

    def explain(self) -> None:
        """Function docstring: re-raise is documentation."""
        # A raise in a comment is not an exception statement.
        return None
'''
        assert gates(with_source(SourceFile("src/project/core/docs.py", text))) == []

    def test_INVARIANT__ast_raise_reports_the_statement_line(self) -> None:
        text = "def f():\n    # explanation\n    raise ValueError('x')\n"
        violations = [
            violation
            for violation in scan_architecture(
                with_source(SourceFile("src/project/core/t.py", text))
            )
            if violation.gate == "no-throw-in-core"
        ]
        assert [(violation.file, violation.line, violation.message) for violation in violations] == [
            ("src/project/core/t.py", 3, "raise in core path")
        ]

    def test_INVARIANT__syntax_error_does_not_abort_no_throw_scan(self) -> None:
        text = "def f(:\n    raise ValueError('x')\n"
        assert gates(with_source(SourceFile("src/project/core/broken.py", text))) == []

    def test_INVARIANT__structured_programmer_boundary_requires_complete_metadata(self) -> None:
        valid = "def f():\n    # kit:boundary owner=project.core class=PROGRAMMER_DEFECT failure_family=none witness=test:read\n    raise AssertionError('x')\n"
        assert gates(with_source(SourceFile("src/project/core/valid.py", valid))) == []
        invalid = "def f():\n    # kit:boundary owner=project.core class=PROGRAMMER_DEFECT\n    raise AssertionError('x')\n"
        assert gates(with_source(SourceFile("src/project/core/invalid.py", invalid))) == ["no-throw-in-core"]

    def test_INVARIANT__structured_boundary_rejects_domain_failure_classification(self) -> None:
        text = "def f():\n    # kit:boundary owner=project.core class=DOMAIN_REJECTION failure_family=none witness=test:read\n    raise ValueError('x')\n"
        assert gates(with_source(SourceFile("src/project/core/invalid.py", text))) == ["no-throw-in-core"]

    def test_INVARIANT__nested_shell_path_overrides_parent_core(self) -> None:
        config = replace(CONFIG, core_paths=("src/project",), shell_paths=("src/project/shell",))
        assert gates(replace(CLEAN, config=config)) == []

    def test_INVARIANT__single_file_core_path_is_scanned(self) -> None:
        config = replace(CONFIG, core_paths=("src/project/core/status.py",))
        assert gates(replace(CLEAN, config=config)) == []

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

    def test_INVARIANT__annotated_semantic_return_requires_witness(self) -> None:
        valid = 'def build_plan(x: int) -> Annotated[int, PreparedCommandReturn(effect_boundary="queue", witness="test:read")]:\n    return x\n'
        assert gates(with_source(SourceFile("src/project/core/valid.py", valid))) == []
        invalid = 'def build_plan(x: int) -> Annotated[int, PreparedCommandReturn(effect_boundary="queue", witness="test:missing")]:\n    return x\n'
        assert gates(with_source(SourceFile("src/project/core/invalid.py", invalid))) == ["derived-marked"]

    def test_INVARIANT__annotated_non_authoritative_return_is_abi_preserving_marker(self) -> None:
        text = 'def build_view(x: int) -> Annotated[int, NonAuthoritativeReturn(derived_as="view", fact_source="counter", witness="test:read")]:\n    return x\n'
        assert gates(with_source(SourceFile("src/project/core/view.py", text))) == []

    def test_INVARIANT__string_semantic_metadata_avoids_runtime_kit_dependency(self) -> None:
        text = 'def build_view(x: int) -> Annotated[int, "kit:non-authoritative derived_as=view fact_source=counter witness=test:read"]:\n    return x\n'
        assert gates(with_source(SourceFile("src/project/core/view.py", text))) == []

    def test_INVARIANT__string_semantic_metadata_rejects_missing_fields(self) -> None:
        text = 'def build_view(x: int) -> Annotated[int, "kit:non-authoritative derived_as=view witness=test:read"]:\n    return x\n'
        assert gates(with_source(SourceFile("src/project/core/view.py", text))) == ["derived-marked"]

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
