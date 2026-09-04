"""Sketch registry (`sketches.json`) validator. Pure."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, get_args

from .core.vocab import define_vocabulary

SKETCHES_VERSION = "kit-sketches.v1"

Shape = Literal[
    "map-in-context",
    "natural-transformation",
    "independent-requests",
    "dependent-sequence",
    "traverse",
    "views-fold",
    "command-adt",
    "capability-interface",
    "codec",
    "anchor",
    "resource-discipline",
    "parameter-family",
    "core-upgrade",
]
shapes = define_vocabulary("kit.shape", get_args(Shape))
ClaimClass = Literal["strict", "testable", "heuristic"]
claim_classes = define_vocabulary("kit.claim_class", get_args(ClaimClass))
ChangeKind = Literal["extension", "refinement", "loss"]
change_kinds = define_vocabulary("kit.change_kind", get_args(ChangeKind))


@dataclass(frozen=True, slots=True)
class SketchIssue:
    entry: int
    message: str


def validate_sketches(text: str, test_id_exists: Callable[[str], bool]) -> list[SketchIssue]:
    try:
        raw = json.loads(text)
    except ValueError:
        return [SketchIssue(-1, "sketches: not JSON")]
    if not isinstance(raw, Mapping):
        return [SketchIssue(-1, "sketches: not an object")]
    if raw.get("version") != SKETCHES_VERSION:
        return [SketchIssue(-1, f"sketches: expected version {SKETCHES_VERSION}")]
    entries = raw.get("entries")
    if not isinstance(entries, list):
        return [SketchIssue(-1, "sketches: entries must be an array")]
    issues: list[SketchIssue] = []
    for i, entry in enumerate(entries):
        if not isinstance(entry, Mapping):
            issues.append(SketchIssue(i, f"entry {i}: not an object"))
            continue
        if not shapes.has(entry.get("shape")):
            issues.append(SketchIssue(i, f"entry {i}: unknown shape {entry.get('shape')!r}"))
        equations = entry.get("equations")
        if equations is not None:
            if not isinstance(equations, list):
                issues.append(SketchIssue(i, f"entry {i}: equations must be an array"))
            else:
                for j, eq in enumerate(equations):
                    eq = eq if isinstance(eq, Mapping) else {}
                    cls, witness = eq.get("class"), eq.get("witness")
                    if not claim_classes.has(cls):
                        issues.append(SketchIssue(i, f"entry {i} equation {j}: class must be strict|testable|heuristic"))
                    if not isinstance(witness, str) or not witness.startswith(("type:", "test:", "DEVIATION:")):
                        issues.append(SketchIssue(i, f"entry {i} equation {j}: witness must start with type:, test:, or DEVIATION:"))
                    elif cls == "testable" and not witness.startswith("test:"):
                        issues.append(SketchIssue(i, f"entry {i} equation {j}: testable claim needs a test: witness"))
                    elif witness.startswith("test:") and not test_id_exists(witness[5:].strip()):
                        issues.append(SketchIssue(i, f"entry {i} equation {j}: test id '{witness[5:].strip()}' not found in test files"))
        change = entry.get("change")
        if change is not None:
            c = change if isinstance(change, Mapping) else {}
            if not change_kinds.has(c.get("kind")):
                issues.append(SketchIssue(i, f"entry {i}: change.kind must be extension|refinement|loss"))
            elif c.get("kind") == "loss" and not c.get("declared_loss"):
                issues.append(SketchIssue(i, f"entry {i}: change.kind=loss requires non-empty declared_loss"))
    return issues
