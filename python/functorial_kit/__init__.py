"""functorial-kit: core primitives, law-suite templates, architecture gates, and scaffold."""

from .arch import (
    CONFIG_VERSION,
    Declarations,
    GateName,
    KitConfig,
    ProjectScan,
    Ratchet,
    Registries,
    ScanInput,
    SourceFile,
    Violation,
    architecture_gate_tests,
    collect_declarations,
    config_failures,
    gate_names,
    parse_config,
    ratchet,
    scan_architecture,
    scan_project,
    violation_key,
)
from .core import *  # noqa: F403
from .core import __all__ as _core_all
from .example import Counter, InMemoryCounter, KitExample, Nested, kit_example_codec
from .sketch import SKETCHES_VERSION, SketchIssue, change_kinds, claim_classes, shapes, validate_sketches

try:  # laws need hypothesis; core does not
    from .laws import Deviation, FailureLaw, FoldSpec, Idempotent, Ordered, PortLawSpec, anchor_laws, codec_laws, fold_laws, port_laws, vector_laws
except ModuleNotFoundError:  # pragma: no cover
    pass

__all__ = [
    *_core_all,
    "CONFIG_VERSION",
    "Counter",
    "Declarations",
    "Deviation",
    "FailureLaw",
    "FoldSpec",
    "GateName",
    "Idempotent",
    "InMemoryCounter",
    "KitConfig",
    "KitExample",
    "Nested",
    "Ordered",
    "PortLawSpec",
    "ProjectScan",
    "Ratchet",
    "Registries",
    "SKETCHES_VERSION",
    "ScanInput",
    "SketchIssue",
    "SourceFile",
    "Violation",
    "anchor_laws",
    "architecture_gate_tests",
    "change_kinds",
    "claim_classes",
    "codec_laws",
    "collect_declarations",
    "config_failures",
    "fold_laws",
    "gate_names",
    "kit_example_codec",
    "parse_config",
    "port_laws",
    "ratchet",
    "scan_architecture",
    "scan_project",
    "shapes",
    "validate_sketches",
    "vector_laws",
    "violation_key",
]
