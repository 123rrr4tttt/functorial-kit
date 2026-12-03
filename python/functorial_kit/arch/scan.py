"""Pure architecture scans over in-memory source files. Regex-based; heuristic gates by design."""

from __future__ import annotations

import ast
import re
import shlex
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, get_args

from ..core.registry import Registry, completeness
from ..core.failure import Failure
from ..core.vocab import define_vocabulary
from ..contributions import ContributionCatalog, compose_contributions
from ..sketch import validate_sketches
from .config import KitConfig

GateName = Literal[
    "import-direction",
    "no-throw-in-core",
    "registry-complete",
    "one-representation",
    "sketch-valid",
]
gate_names = define_vocabulary("kit.arch_gate", get_args(GateName))


@dataclass(frozen=True, slots=True)
class SourceFile:
    path: str  # relative to project root, `/` separated
    text: str


@dataclass(frozen=True, slots=True)
class Violation:
    gate: GateName
    file: str
    line: int
    message: str
    severity: Literal["fail", "report"]


@dataclass(frozen=True, slots=True)
class Declarations:
    vocabularies: Mapping[str, tuple[str, ...]]
    failures: Mapping[str, tuple[str, ...]]
    codecs: Mapping[str, str]
    ports: frozenset[str]


@dataclass(frozen=True, slots=True)
class Registries:
    codecs: Registry
    vocabularies: Registry
    failures: Registry
    ports: Registry


@dataclass(frozen=True, slots=True)
class ScanInput:
    config: KitConfig
    sources: Sequence[SourceFile]
    tests: Sequence[SourceFile]
    registries: Registries
    sketches_text: str | None
    catalog: ContributionCatalog | None = None


_RE_IMPORT = re.compile(r"^(?P<indent>[ \t]*)(?:from\s+(?P<mod>[\w.]+)\s+import\b|import\s+(?P<mod2>[\w.]+))", re.M)
_RE_VOCAB = re.compile(r"define_vocabulary\(\s*['\"]([^'\"]+)['\"]\s*,\s*(\([^)]*\)|get_args\((\w+)\))")
_RE_FAMILY = re.compile(r"define_failure_family\(\s*['\"]([^'\"]+)['\"]\s*,\s*(\([^)]*\)|get_args\((\w+)\))")
_RE_CODEC = re.compile(r"define_codec\(([\s\S]*?)\bparse\s*=")
_RE_PORT = re.compile(r"^class\s+([A-Z]\w*)\s*\((?:[\w.]*\bProtocol\b|ABC)\b", re.M)
_RE_HELPER = re.compile(r"^def\s+(_?[a-z]\w*)\s*\(", re.M)
_RE_BOUNDARY = re.compile(r"#\s*kit:boundary(?:\s+(.*))?$")

def _under(path: str, roots: Sequence[str]) -> bool:
    return any(path == r or path.startswith(r.rstrip("/") + "/") for r in roots)


def _under_core(path: str, inp: ScanInput) -> bool:
    """Shell paths take precedence over an enclosing core path."""

    return _under(path, inp.config.core_paths) and not _under(
        path, inp.config.shell_paths
    )


def _line_of(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def _boundary_fields(line: str) -> dict[str, str] | None:
    match = _RE_BOUNDARY.search(line)
    if not match:
        return None
    payload = match.group(1)
    if not payload:
        return {}
    fields: dict[str, str] = {}
    try:
        tokens = shlex.split(payload)
    except ValueError:
        return {"__invalid__": "unparseable"}
    if not any("=" in token for token in tokens):
        return {}
    for token in tokens:
        if "=" not in token:
            return {"__invalid__": "expected key=value fields"}
        key, value = token.split("=", 1)
        if not key or not value or key in fields:
            return {"__invalid__": "empty or duplicate field"}
        fields[key] = value
    return fields


def _literals(s: str) -> tuple[str, ...]:
    return tuple(sorted(m.group(1) for m in re.finditer(r"['\"]([^'\"]+)['\"]", s)))


def _members(match: re.Match[str], text: str) -> tuple[str, ...]:
    if match.group(3):
        alias = re.search(rf"^{re.escape(match.group(3))}\s*=\s*Literal\[([\s\S]*?)\]", text, re.M)
        return _literals(alias.group(1)) if alias else ()
    return _literals(match.group(2))


def collect_declarations(sources: Sequence[SourceFile]) -> Declarations:
    vocabularies: dict[str, tuple[str, ...]] = {}
    failures: dict[str, tuple[str, ...]] = {}
    codecs: dict[str, str] = {}
    ports: set[str] = set()
    for f in sources:
        for m in _RE_VOCAB.finditer(f.text):
            vocabularies[m.group(1)] = _members(m, f.text)
        for m in _RE_FAMILY.finditer(f.text):
            failures[m.group(1)] = _members(m, f.text)
        for m in _RE_CODEC.finditer(f.text):
            name = re.search(r"\bname\s*=\s*['\"]([^'\"]+)['\"]", m.group(1))
            disc = re.search(r"\bdiscriminant\s*=\s*['\"]([^'\"]+)['\"]", m.group(1))
            if name and disc:
                codecs[name.group(1)] = disc.group(1)
        for m in _RE_PORT.finditer(f.text):
            ports.add(m.group(1))
    return Declarations(vocabularies, failures, codecs, frozenset(ports))


def _module_of(path: str) -> str:
    p = path[4:] if path.startswith("src/") else path
    p = p.removesuffix(".py").removesuffix("/__init__")
    return p.replace("/", ".")


def _resolve(from_path: str, mod: str) -> str:
    """Resolve an import module string to a module path (dots) relative to project root."""
    if not mod.startswith("."):
        return mod
    dots = len(mod) - len(mod.lstrip("."))
    base = _module_of(from_path).split(".")
    base = base[: len(base) - dots] if not from_path.endswith("__init__.py") else base[: len(base) - dots + 1]
    rest = mod.lstrip(".")
    return ".".join([*base, rest]) if rest else ".".join(base)


def _in_type_checking_block(text: str, index: int, indent: str) -> bool:
    if not indent:
        return False
    before = text[:index].split("\n")
    for line in reversed(before[:-1]):
        stripped = line.lstrip()
        if not stripped:
            continue
        if len(line) - len(stripped) < len(indent):
            return stripped.startswith("if TYPE_CHECKING")
    return False


def _imports_configured_shell(mod: str, shell_paths: Sequence[str]) -> bool:
    for path in shell_paths:
        shell_mod = _module_of(path)
        if path.endswith(".py"):
            if mod == shell_mod:
                return True
        elif mod == shell_mod or mod.startswith(shell_mod + "."):
            return True
    return False


def _import_direction(inp: ScanInput) -> list[Violation]:
    out: list[Violation] = []
    for f in inp.sources:
        if not _under_core(f.path, inp):
            continue
        for m in _RE_IMPORT.finditer(f.text):
            line_text = f.text[m.start() : f.text.find("\n", m.start())]
            if "kit:boundary" in line_text:
                continue
            if _in_type_checking_block(f.text, m.start(), m.group("indent")):
                continue
            mod = _resolve(f.path, m.group("mod") or m.group("mod2"))
            if _imports_configured_shell(mod, inp.config.shell_paths) or re.search(r"(^|\.)(shell|adapters|features)(\.|$)", mod):
                out.append(Violation("import-direction", f.path, _line_of(f.text, m.start()), f"core imports {mod}", "fail"))
    return out


def _no_raise_in_core(inp: ScanInput) -> list[Violation]:
    out: list[Violation] = []
    for f in inp.sources:
        if not _under_core(f.path, inp):
            continue
        lines = f.text.split("\n")
        try:
            tree = ast.parse(f.text)
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Raise):
                continue
            line = node.lineno
            window_lines = lines[max(0, line - 3) : line]
            boundary = next(
                (fields for candidate in reversed(window_lines) if (fields := _boundary_fields(candidate)) is not None),
                None,
            )
            if boundary is not None:
                continue
            out.append(Violation("no-throw-in-core", f.path, line, "raise in core path", "fail"))
    return out


def _registry_complete(inp: ScanInput, decl: Declarations) -> list[Violation]:
    out: list[Violation] = []
    reg_dir = inp.config.registries_dir

    def report(kind: str, registered: Mapping[str, Sequence[str]], declared: Mapping[str, Sequence[str]]) -> None:
        c = completeness(registered, declared)
        file = f"{reg_dir}/{kind}.json"
        out.extend(Violation("registry-complete", file, 0, f"{kind}: '{n}' declared in source but not registered", "fail") for n in c.missing_from_registry)
        out.extend(Violation("registry-complete", file, 0, f"{kind}: '{n}' registered but not declared in source", "fail") for n in c.missing_from_source)
        out.extend(Violation("registry-complete", file, 0, f"{kind}: '{n}' members differ between source and registry", "fail") for n in c.members_differ)

    report("vocabularies", inp.registries.vocabularies.members_by_name(), decl.vocabularies)
    report("failures", inp.registries.failures.members_by_name(), decl.failures)
    report("codecs", inp.registries.codecs.members_by_name(), {n: (d,) for n, d in decl.codecs.items()})
    for e in inp.registries.ports.entries:
        if e["name"] not in decl.ports:
            out.append(Violation("registry-complete", f"{reg_dir}/ports.json", 0, f"ports: '{e['name']}' registered but no Protocol/ABC class declares it", "fail"))
    return out


def _one_representation(inp: ScanInput, decl: Declarations) -> list[Violation]:
    out: list[Violation] = []
    by_disc: dict[str, list[str]] = {}
    for name, disc in decl.codecs.items():
        by_disc.setdefault(disc, []).append(name)
    for disc, names in by_disc.items():
        if len(names) > 1:
            out.append(Violation("one-representation", "(source)", 0, f"discriminant '{disc}' shared by codecs {', '.join(sorted(names))}", "fail"))
    helper_files: dict[str, set[str]] = {}
    for f in inp.sources:
        for m in _RE_HELPER.finditer(f.text):
            helper_files.setdefault(m.group(1), set()).add(f.path)
    for name, files in sorted(helper_files.items()):
        if len(files) >= 3:
            out.append(Violation("one-representation", "(source)", 0, f"helper '{name}' defined in {len(files)} files (extract to core)", "report"))
    return out


def _sketch_valid(inp: ScanInput) -> list[Violation]:
    if inp.sketches_text is None:
        return []
    return [Violation("sketch-valid", inp.config.sketches, 0, i.message, "fail") for i in validate_sketches(inp.sketches_text)]


def scan_architecture(inp: ScanInput) -> list[Violation]:
    found = [*_import_direction(inp), *_no_raise_in_core(inp)]
    if inp.catalog is not None:
        if not isinstance(inp.catalog, ContributionCatalog):
            found.append(Violation("registry-complete", "(catalog)", 0, "expected ContributionCatalog", "fail"))
        else:
            composed = compose_contributions(inp.catalog.contributions)
            if isinstance(composed, Failure):
                found.append(Violation("registry-complete", "(catalog)", 0, composed.message, "fail"))
    else:
        decl = collect_declarations(inp.sources)
        found.extend([*_registry_complete(inp, decl), *_one_representation(inp, decl), *_sketch_valid(inp)])
    return sorted(found, key=lambda v: (v.gate, v.file, v.line, v.message))


def violation_key(v: Violation) -> str:
    return f"{v.gate}|{v.file}|{v.message}"


@dataclass(frozen=True, slots=True)
class Ratchet:
    new_violations: tuple[Violation, ...]
    stale_baseline: tuple[str, ...]
    reports: tuple[Violation, ...]


def ratchet(violations: Sequence[Violation], baseline: Sequence[str]) -> Ratchet:
    known = set(baseline)
    present = {violation_key(v) for v in violations}
    return Ratchet(
        tuple(v for v in violations if v.severity == "fail" and violation_key(v) not in known),
        tuple(sorted(k for k in baseline if k not in present)),
        tuple(v for v in violations if v.severity == "report"),
    )


TestIdExists = Callable[[str], bool]
