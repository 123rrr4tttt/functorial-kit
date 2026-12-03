"""Declarative contribution composition.

The descriptions are pure: defining and composing them never invokes a factory. Assembly is
an explicit runtime operation and therefore lives on the composed value, not in projection.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Generic, Protocol, TypeVar

from .core.canonical import canonicalize
from .core.codec import Codec
from .core.failure import Failure, FailureFamily, define_failure_family
from .core.vocab import Vocabulary

Context = TypeVar("Context")
Binding = TypeVar("Binding")

contribution_failures = define_failure_family(
    "kit.contribution",
    ("CONTRIBUTION_INVALID",),
)


@dataclass(frozen=True, slots=True)
class ContributionObject:
    id: str
    kind: str
    owner: str | None = None
    references: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ContributionSketch:
    """Owned sketch projection: identity comes from a contributed domain object."""

    object_id: str
    entry: Mapping[str, Any]


class ContributionCodec(Protocol):
    """Registry-only codec projection; composition still requires the real Codec object."""

    @property
    def name(self) -> str: ...

    @property
    def discriminant(self) -> str: ...


@dataclass(frozen=True, slots=True)
class ContributionCatalog:
    """Trusted local catalog module result; it contains declarations only."""

    contributions: tuple[Contribution[Any, Any], ...]
    registries_dir: str | None = None
    sketches_path: str | None = None


@dataclass(frozen=True, slots=True)
class ContributionSpec(Generic[Context, Binding]):
    id: str
    owner: str | None = None
    depends_on: tuple[str, ...] = ()
    objects: tuple[ContributionObject, ...] = ()
    codecs: tuple[ContributionCodec, ...] = ()
    vocabularies: tuple[Vocabulary, ...] = ()
    failures: tuple[FailureFamily, ...] = ()
    ports: tuple[Mapping[str, Any], ...] = ()
    sketches: tuple[ContributionSketch, ...] = ()
    factory: Callable[[Context], Binding] | None = None


@dataclass(frozen=True, slots=True)
class Contribution(Generic[Context, Binding]):
    id: str
    owner: str | None
    depends_on: tuple[str, ...]
    objects: tuple[ContributionObject, ...]
    codecs: tuple[ContributionCodec, ...]
    vocabularies: tuple[Vocabulary, ...]
    failures: tuple[FailureFamily, ...]
    ports: tuple[Mapping[str, Any], ...]
    sketches: tuple[ContributionSketch, ...]
    factory: Callable[[Context], Binding] | None


def define_contribution(spec: ContributionSpec[Context, Binding]) -> Contribution[Context, Binding]:
    """Return the declarative contribution without interpreting or invoking its factory."""

    return Contribution(
        id=spec.id,
        owner=spec.owner,
        depends_on=tuple(spec.depends_on),
        objects=tuple(spec.objects),
        codecs=tuple(spec.codecs),
        vocabularies=tuple(spec.vocabularies),
        failures=tuple(spec.failures),
        ports=tuple(dict(port) for port in spec.ports),
        sketches=tuple(
            ContributionSketch(sketch.object_id, dict(sketch.entry))
            for sketch in spec.sketches
        ),
        factory=spec.factory,
    )


@dataclass(frozen=True, slots=True)
class ContributionRegistries:
    codecs: tuple[Mapping[str, Any], ...] = ()
    vocabularies: tuple[Mapping[str, Any], ...] = ()
    failures: tuple[Mapping[str, Any], ...] = ()
    ports: tuple[Mapping[str, Any], ...] = ()


@dataclass(frozen=True, slots=True)
class ComposedContributions(Generic[Context, Binding]):
    contributions: tuple[Contribution[Any, Any], ...] = field(default=())
    objects: tuple[ContributionObject, ...] = field(default=())
    registry_entries: ContributionRegistries = field(default_factory=ContributionRegistries)
    sketches: tuple[Mapping[str, Any], ...] = field(default=())

    def assemble(self, context: Context) -> tuple[Binding, ...]:
        """Explicit assembly of implemented contributions, preserving declaration order."""

        return tuple(
            contribution.factory(context)
            for contribution in self.contributions
            if contribution.factory is not None
        )


def _issue(source: str, message: str) -> dict[str, str]:
    return {"source": source, "message": message}


def _wire_entry(codec: ContributionCodec) -> dict[str, Any]:
    return {"name": codec.name, "discriminant": codec.discriminant}


def _same_declaration(left: Mapping[str, Any], right: Mapping[str, Any]) -> bool | str:
    canonical_left = canonicalize(left)
    canonical_right = canonicalize(right)
    if isinstance(canonical_left, Failure):
        return f"non-canonical declaration: {canonical_left.message}"
    if isinstance(canonical_right, Failure):
        return f"non-canonical declaration: {canonical_right.message}"
    return canonical_left == canonical_right


def _declare(
    kind: str,
    name: object,
    projection: dict[str, Any],
    source: str,
    local_names: dict[tuple[str, str], dict[str, Any]],
    declared: list[tuple[str, str, dict[str, Any]]],
    issues: list[dict[str, str]],
) -> None:
    if not isinstance(name, str) or not name:
        issues.append(_issue(source, f"{kind} name must be a non-empty string"))
        return
    identity = (kind, name)
    previous = local_names.get(identity)
    if previous is not None:
        same = _same_declaration(previous, projection)
        if isinstance(same, str):
            issues.append(_issue(source, f"{kind} {name!r}: {same}"))
        elif not same:
            issues.append(_issue(source, f"{kind} {name!r}: conflicting same-name declarations"))
        return
    local_names[identity] = projection
    declared.append((kind, name, projection))


def compose_contributions(
    contributions: Sequence[Contribution[Any, Any]],
) -> ComposedContributions[Any, Any] | Failure:
    """Validate typed declarations and compose them in input order.

    All validation issues are collected before one ``Failure`` is returned. Malformed specs are
    not traversed as if they were Contributions; their position is still reported.
    """

    issues: list[dict[str, str]] = []
    ids: list[str] = []
    valid_contributions: list[Contribution[Any, Any]] = []
    objects_by_id: dict[str, ContributionObject] = {}
    all_objects: list[ContributionObject] = []
    sketches: list[Mapping[str, Any]] = []
    entries: dict[str, dict[str, tuple[str, dict[str, Any]]]] = {
        "codecs": {},
        "vocabularies": {},
        "failures": {},
        "ports": {},
    }
    discriminants: dict[str, str] = {}

    for index, candidate in enumerate(contributions):
        if not isinstance(candidate, Contribution):
            issues.append(_issue(str(index), "contribution is not a Contribution"))
            continue
        contribution = candidate
        source = contribution.id if isinstance(contribution.id, str) and contribution.id else str(index)
        valid_contributions.append(contribution)

        if not isinstance(contribution.id, str) or not contribution.id:
            issues.append(_issue(source, "contribution id must be a non-empty string"))
        if contribution.owner is not None and (not isinstance(contribution.owner, str) or not contribution.owner):
            issues.append(_issue(source, "contribution owner must be a non-empty string"))
        for dependency in contribution.depends_on:
            if not isinstance(dependency, str):
                issues.append(_issue(source, "dependency must be a string"))
            elif dependency not in ids:
                issues.append(_issue(source, f"dependency {dependency!r} is missing or does not precede its consumer"))

        if contribution.id in ids:
            issues.append(_issue(source, "duplicate contribution id"))
        else:
            ids.append(contribution.id)

        contribution_objects: set[str] = set()
        valid_objects: list[ContributionObject] = []
        for obj in contribution.objects:
            if not isinstance(obj, ContributionObject):
                issues.append(_issue(source, f"object {obj!r} is not a ContributionObject"))
                continue
            if not isinstance(obj.id, str) or not obj.id:
                issues.append(_issue(source, "object id must be a non-empty string"))
                continue
            if not isinstance(obj.kind, str) or not obj.kind:
                issues.append(_issue(source, f"object {obj.id!r} kind must be a non-empty string"))
            if obj.owner is not None and (not isinstance(obj.owner, str) or not obj.owner):
                issues.append(_issue(source, f"object {obj.id!r} owner must be a non-empty string"))
            if obj.id in objects_by_id:
                issues.append(_issue(source, f"duplicate object id {obj.id!r}"))
            else:
                objects_by_id[obj.id] = obj
                all_objects.append(obj)
            contribution_objects.add(obj.id)
            valid_objects.append(obj)

        for obj in valid_objects:
            for reference in obj.references:
                if not isinstance(reference, str):
                    issues.append(_issue(source, f"object {obj.id!r} reference must be a string"))

        seen_sketch_objects: set[str] = set()
        for sketch in contribution.sketches:
            if not isinstance(sketch, ContributionSketch):
                issues.append(_issue(source, f"sketch {sketch!r} is not a ContributionSketch"))
                continue
            if not isinstance(sketch.object_id, str) or not sketch.object_id:
                issues.append(_issue(source, "sketch object_id must be a non-empty string"))
                continue
            if sketch.object_id not in contribution_objects:
                issues.append(_issue(source, f"sketch object {sketch.object_id!r} is not in this contribution"))
                continue
            if sketch.object_id in seen_sketch_objects:
                issues.append(_issue(source, f"object {sketch.object_id!r} has more than one sketch"))
            else:
                seen_sketch_objects.add(sketch.object_id)
            if not isinstance(sketch.entry, Mapping):
                issues.append(_issue(source, f"sketch for {sketch.object_id!r} entry must be an object"))
            else:
                sketches.append(sketch.entry)

        declared: list[tuple[str, str, dict[str, Any]]] = []
        local_names: dict[tuple[str, str], dict[str, Any]] = {}

        for codec in contribution.codecs:
            if not isinstance(codec, Codec):
                issues.append(_issue(source, f"codec {codec!r} is not a kit Codec"))
                continue
            _declare("codecs", codec.name, _wire_entry(codec), source, local_names, declared, issues)
        for vocabulary in contribution.vocabularies:
            if not isinstance(vocabulary, Vocabulary):
                issues.append(_issue(source, f"vocabulary {vocabulary!r} is not a kit Vocabulary"))
                continue
            _declare("vocabularies", vocabulary.name, {"name": vocabulary.name, "members": list(vocabulary.members)}, source, local_names, declared, issues)
        for family in contribution.failures:
            if not isinstance(family, FailureFamily):
                issues.append(_issue(source, f"failure family {family!r} is not a kit FailureFamily"))
                continue
            _declare("failures", family.name, {"name": family.name, "codes": list(family.codes)}, source, local_names, declared, issues)
        for port in contribution.ports:
            if not isinstance(port, Mapping):
                issues.append(_issue(source, f"port {port!r} must be a mapping"))
                continue
            _declare("ports", port.get("name"), {"name": port.get("name")}, source, local_names, declared, issues)

        for kind, name, projection in declared:
            previous = entries[kind].get(name)
            if previous is None:
                entries[kind][name] = (contribution.id, projection)
            else:
                same = _same_declaration(previous[1], projection)
                if isinstance(same, str):
                    issues.append(_issue(source, f"{kind} {name!r}: {same}"))
                elif not same:
                    issues.append(_issue(source, f"{kind} {name!r}: conflicting same-name declarations"))
            if kind == "codecs":
                discriminant = projection["discriminant"]
                if discriminant in discriminants and discriminants[discriminant] != name:
                    issues.append(_issue(source, f"codec discriminant {discriminant!r} is already used by {discriminants[discriminant]!r}"))
                else:
                    discriminants[discriminant] = name

    for obj in all_objects:
        for reference in obj.references:
            if isinstance(reference, str) and reference not in objects_by_id:
                issues.append(_issue(obj.id, f"object {obj.id!r} references missing object {reference!r}"))

    if issues:
        return contribution_failures.fail(
            "CONTRIBUTION_INVALID",
            "contribution composition is invalid",
            {"issues": tuple(issues)},
        )

    return ComposedContributions(
        contributions=tuple(valid_contributions),
        objects=tuple(all_objects),
        registry_entries=ContributionRegistries(
            codecs=tuple(entry[1] for entry in entries["codecs"].values()),
            vocabularies=tuple(entry[1] for entry in entries["vocabularies"].values()),
            failures=tuple(entry[1] for entry in entries["failures"].values()),
            ports=tuple(entry[1] for entry in entries["ports"].values()),
        ),
        sketches=tuple(sketches),
    )
