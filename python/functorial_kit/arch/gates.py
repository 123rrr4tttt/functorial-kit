"""Effect shell for the architecture gates: reads the project, runs the pure scan, builds a test class."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..core.failure import Failure, FailureError
from ..contributions import ContributionCatalog
from ..core.registry import Registry, RegistryKind, parse_registry
from .config import KitConfig, parse_config
from .scan import Registries, ScanInput, SourceFile, Violation, gate_names, ratchet, scan_architecture, violation_key

_IGNORED = {"__pycache__", ".venv", "node_modules", ".git", "dist", "build"}


def _walk(root: Path, base: Path, out: list[SourceFile]) -> None:
    if not base.exists():
        return
    paths = [base] if base.is_file() else sorted(base.rglob("*.py"))
    for p in paths:
        if any(part in _IGNORED for part in p.parts):
            continue
        out.append(SourceFile(p.relative_to(root).as_posix(), p.read_text(encoding="utf-8")))


def _read_registry(root: Path, config: KitConfig, kind: RegistryKind) -> Any:
    path = root / config.registries_dir / f"{kind}.json"
    text = path.read_text(encoding="utf-8") if path.exists() else json.dumps({"version": f"kit-registry.{kind}.v1", "entries": []})
    parsed = parse_registry(kind, text)
    if isinstance(parsed, Failure):
        raise FailureError(parsed)  # kit:boundary
    return parsed


@dataclass(frozen=True, slots=True)
class ProjectScan:
    config: KitConfig
    violations: tuple[Violation, ...]
    baseline: tuple[str, ...]


def scan_project(root: str | Path, *, catalog: ContributionCatalog | None = None) -> ProjectScan:
    root = Path(root)
    config = parse_config((root / "functorial-kit.json").read_text(encoding="utf-8"))
    if isinstance(config, Failure):
        raise FailureError(config)  # kit:boundary
    sources: list[SourceFile] = []
    for p in [*config.core_paths, *config.shell_paths]:
        _walk(root, root / p, sources)
    tests: list[SourceFile] = []
    for p in config.test_paths:
        _walk(root, root / p, tests)
    sketches_path = root / config.sketches
    inp = ScanInput(
        config,
        sources,
        tests,
        Registries(
            _read_registry(root, config, "codecs") if catalog is None else Registry("codecs", ()),
            _read_registry(root, config, "vocabularies") if catalog is None else Registry("vocabularies", ()),
            _read_registry(root, config, "failures") if catalog is None else Registry("failures", ()),
            _read_registry(root, config, "ports") if catalog is None else Registry("ports", ()),
        ),
        sketches_path.read_text(encoding="utf-8") if catalog is None and sketches_path.exists() else None,
        catalog,
    )
    baseline: tuple[str, ...] = ()
    if config.baseline and (root / config.baseline).exists():
        baseline = tuple(json.loads((root / config.baseline).read_text(encoding="utf-8")))
    return ProjectScan(config, tuple(scan_architecture(inp)), baseline)


def architecture_gate_tests(root: str | Path, *, catalog: ContributionCatalog | None = None) -> type:
    """Return a pytest test class with one test per gate. KIT_ARCH_BASELINE_WRITE=1 rewrites the baseline."""
    scan = scan_project(root, catalog=catalog)
    if os.environ.get("KIT_ARCH_BASELINE_WRITE") == "1" and scan.config.baseline:
        keys = sorted({violation_key(v) for v in scan.violations if v.severity == "fail"})
        (Path(root) / scan.config.baseline).write_text(json.dumps(keys, indent=2) + "\n", encoding="utf-8")
    result = ratchet(scan.violations, scan.baseline)
    body: dict[str, Any] = {}
    for gate in gate_names.members:
        def test_gate(self: Any, _gate: str = gate) -> None:
            hits = [v for v in result.new_violations if v.gate == _gate]
            detail = "\n".join(f"  {h.file}:{h.line} {h.message}" for h in hits)
            assert not hits, f"{_gate}: {len(hits)} new violation(s)\n{detail}"
        body[f"test_INVARIANT__{gate.replace('-', '_')}"] = test_gate

    def test_baseline(self: Any) -> None:
        assert not result.stale_baseline, f"remove from baseline: {', '.join(result.stale_baseline)}"

    body["test_INVARIANT__baseline_has_no_stale_entries"] = test_baseline
    for i, r in enumerate(result.reports):
        def test_report(self: Any, _r: Violation = r) -> None:
            assert True
        test_report.__doc__ = f"report: {r.gate} {r.message}"
        body[f"test_report__{i}"] = test_report
    return type("ArchitectureGates", (), body)
