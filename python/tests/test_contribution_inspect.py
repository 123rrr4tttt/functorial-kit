from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
from typing import Any

from functorial_kit.contributions_cli import main


def write_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def run(*args: str) -> tuple[int, dict[str, Any]]:
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        code = main(["inspect", *args])
    return code, json.loads(output.getvalue())


def inspection_project(root: Path) -> Path:
    root.mkdir()
    write_json(
        root / "functorial-kit.json",
        {
            "version": "functorial-kit-config.v1",
            "core_paths": ["src"],
            "shell_paths": [],
            "test_paths": ["tests"],
            "registries_dir": "registries",
            "sketches": "sketches.json",
        },
    )
    (root / "src").mkdir()
    (root / "tests").mkdir()
    (root / "src" / "alpha.py").write_text(
        "alpha.contribution\nalpha.object\nalpha.codec\nbinding_factory\n",
        encoding="utf-8",
    )
    (root / "tests" / "test_alpha.py").write_text(
        "alpha witness\nunrelated\n",
        encoding="utf-8",
    )
    catalog = root / "catalog.py"
    catalog.write_text(
        '''from functorial_kit import (
    ContributionCatalog,
    ContributionObject,
    ContributionSketch,
    ContributionSpec,
    define_codec,
    define_contribution,
    define_failure_family,
    define_vocabulary,
)

factory_calls = []

def binding_factory(context):
    factory_calls.append(context)
    return context

alpha = define_contribution(ContributionSpec(
    id="alpha.contribution",
    owner="team.alpha",
    objects=(ContributionObject("alpha.object", "Field", "team.alpha"),),
    codecs=(define_codec(
        name="alpha.codec",
        discriminant="alpha.codec.v1",
        keys=("value",),
        parse=lambda value: dict(value),
        to_wire=lambda value: {"kind": "alpha.codec.v1", "value": value["value"]},
    ),),
    vocabularies=(define_vocabulary("alpha.status", ("active", "closed")),),
    failures=(define_failure_family("alpha.failure", ("BAD",)),),
    ports=({"name": "AlphaPort", "adapter": "shared"},),
    sketches=(ContributionSketch(
        "alpha.object",
        {
            "shape": "record",
            "equations": [
                {"claim": "witness is declared", "class": "testable", "witness": "test:alpha witness"}
            ],
            "change": {"kind": "extension", "declared_loss": []},
        },
    ),),
    factory=binding_factory,
))
beta = define_contribution(ContributionSpec(
    id="beta.contribution",
    owner="team.beta",
    depends_on=("alpha.contribution",),
    objects=(ContributionObject("beta.object", "projection", "team.beta", references=("alpha.object",)),),
    factory=lambda context: context,
))
contribution_catalog = ContributionCatalog(contributions=(alpha, beta))
''',
        encoding="utf-8",
    )
    return catalog


def snapshot(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}


class TestContributionInspect:
    def test_INVARIANT__object_selector_returns_whole_contribution_without_factory_or_writes(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        catalog = inspection_project(root)
        before = snapshot(root)

        code, result = run("--catalog", str(catalog), "--root", str(root), "--id", "alpha.object")

        assert code == 0
        assert result["command"] == "contributions inspect"
        assert result["version"] == "kit.contributions.inspect.v1"
        assert result["ok"] is True
        assert result["query"] == "alpha.object"
        assert result["issues"] == []
        assert result["search_scope"]["method"] == "literal-references"
        assert result["search_scope"]["missing_paths"] == []
        assert result["search_scope"]["complete_dependency_graph"] is False
        assert result["search_scope"]["core_paths"] == ["src"]
        assert result["search_scope"]["shell_paths"] == []
        assert result["search_scope"]["test_paths"] == ["tests"]
        assert result["search_scope"]["match_limit"] == 100
        assert [item["id"] for item in result["contributions"]] == ["alpha.contribution"]
        alpha = result["contributions"][0]
        assert alpha["owner"] == "team.alpha"
        assert alpha["depends_on"] == []
        assert alpha["dependents"] == ["beta.contribution"]
        assert alpha["objects"] == [
            {
                "id": "alpha.object",
                "kind": "Field",
                "owner": "team.alpha",
                "references": [],
                "referenced_by": ["beta.object"],
            }
        ]
        assert alpha["registries"]["codecs"] == [{"name": "alpha.codec", "discriminant": "alpha.codec.v1"}]
        assert alpha["registries"]["vocabularies"] == [{"name": "alpha.status", "members": ["active", "closed"]}]
        assert alpha["registries"]["failures"] == [{"name": "alpha.failure", "codes": ["BAD"]}]
        assert alpha["registries"]["ports"] == [{"name": "AlphaPort"}]
        assert alpha["factory"] == {"symbol": "binding_factory"}
        assert alpha["witnesses"] == ["test:alpha witness"]
        assert {"catalog.py", "src/alpha.py"} <= {match["path"] for match in alpha["source_matches"]}
        assert ("src/alpha.py", 2, ["alpha.object"]) in [
            (match["path"], match["line"], match["terms"]) for match in alpha["source_matches"]
        ]
        assert alpha["test_matches"] == [{"path": "tests/test_alpha.py", "line": 1, "terms": ["alpha witness"]}]
        assert alpha["source_match_count"] == len(alpha["source_matches"])
        assert alpha["test_match_count"] == len(alpha["test_matches"])
        assert alpha["source_matches_truncated"] is False
        assert alpha["test_matches_truncated"] is False
        assert snapshot(root) == before


    def test_INVARIANT__explicit_and_object_reference_dependencies_are_both_directional(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        catalog = inspection_project(root)

        code, result = run("--catalog", str(catalog), "--root", str(root), "--id", "beta.contribution")

        assert code == 0
        beta = result["contributions"][0]
        assert beta["depends_on"] == ["alpha.contribution"]
        assert beta["dependents"] == []
        assert beta["objects"][0]["references"] == ["alpha.object"]

        code, result = run("--catalog", str(catalog), "--root", str(root))
        assert code == 0
        by_id = {item["id"]: item for item in result["contributions"]}
        assert by_id["alpha.contribution"]["dependents"] == ["beta.contribution"]

    def test_FAILURE__unknown_selector_and_invalid_catalog_return_json_issues(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        catalog = inspection_project(root)

        code, result = run("--catalog", str(catalog), "--root", str(root), "--id", "missing")

        assert code == 1
        assert result["ok"] is False
        assert result["contributions"] == []
        assert result["issues"] == [{"path": "--id", "message": "unknown contribution or object ID: missing"}]

        catalog.write_text("contribution_catalog = 7\n", encoding="utf-8")
        code, result = run("--catalog", str(catalog), "--root", str(root))
        assert code == 1
        assert result["ok"] is False
        assert result["issues"] == [{"path": "contributionCatalog", "message": "contribution_catalog must be a ContributionCatalog or mapping"}]

    def test_INVARIANT__overlapping_roots_dedupe_and_generated_directories_are_skipped(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        write_json(
            root / "functorial-kit.json",
            {
                "version": "functorial-kit-config.v1",
                "core_paths": ["src", "src/nested"],
                "shell_paths": [],
                "test_paths": ["tests"],
                "registries_dir": "registries",
                "sketches": "sketches.json",
            },
        )
        nested = root / "src" / "nested"
        nested.mkdir(parents=True)
        (root / "tests").mkdir()
        (nested / "implementation.py").write_text("limited.contribution\n" * 100, encoding="utf-8")
        (root / "build").mkdir()
        (root / "build" / "generated.py").write_text("limited.contribution\n", encoding="utf-8")
        (root / "tests" / "test_example.py").write_text("example\n", encoding="utf-8")
        catalog = root / "catalog.py"
        catalog.write_text(
            '''from functorial_kit import ContributionCatalog, ContributionObject, ContributionSpec, define_contribution
contribution = define_contribution(ContributionSpec(
    id="limited.contribution",
    owner="owner",
    objects=(ContributionObject("limited.object", "Field", "owner"),),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        code, result = run("--catalog", str(catalog), "--root", str(root))

        assert code == 0
        contribution = result["contributions"][0]
        implementation_matches = [match for match in contribution["source_matches"] if match["path"] == "src/nested/implementation.py"]
        assert len(implementation_matches) == 98
        assert contribution["source_match_count"] == 102
        assert len(contribution["source_matches"]) == 100
        assert contribution["source_matches_truncated"] is True
        assert contribution["test_match_count"] == 0
        assert contribution["test_matches_truncated"] is False
        assert all(match["path"] != "build/generated.py" for match in contribution["source_matches"])
        assert result["issues"] == []

    def test_INVARIANT__missing_scan_paths_are_nonfatal_observations(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        catalog = root / "catalog.py"
        catalog.write_text(
            '''from functorial_kit import ContributionCatalog, ContributionObject, ContributionSpec, define_contribution
contribution = define_contribution(ContributionSpec(
    id="missing.contribution",
    owner="owner",
    objects=(ContributionObject("missing.object", "Field", "owner"),),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        code, result = run("--catalog", str(catalog), "--root", str(root))

        assert code == 0
        assert result["ok"] is True
        assert result["issues"] == []
        assert result["search_scope"]["missing_paths"] == ["src", "tests"]
        assert result["contributions"][0]["source_matches"][0]["path"] == "catalog.py"

    def test_INVARIANT__outside_catalog_is_loaded_not_scanned_and_venv_trees_are_skipped(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        (root / "src").mkdir(parents=True)
        (root / "tests").mkdir()
        (root / "src" / "implementation.py").write_text("outside.contribution\n", encoding="utf-8")
        (root / "src" / "component.jsx").write_text("outside.contribution\n", encoding="utf-8")
        for generated in (root / "src" / ".venv311", root / "src" / ".tox"):
            generated.mkdir()
            (generated / "ignored.py").write_text("outside.contribution\n", encoding="utf-8")
        write_json(
            root / "functorial-kit.json",
            {
                "version": "functorial-kit-config.v1",
                "core_paths": ["src"],
                "shell_paths": [],
                "test_paths": ["tests"],
                "registries_dir": "registries",
                "sketches": "sketches.json",
            },
        )
        catalog = tmp_path / "outside-catalog.py"
        catalog.write_text(
            '''from functorial_kit import ContributionCatalog, ContributionObject, ContributionSpec, define_contribution
contribution = define_contribution(ContributionSpec(
    id="outside.contribution",
    owner="owner",
    objects=(ContributionObject("outside.object", "Field", "owner"),),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        code, result = run("--catalog", str(catalog), "--root", str(root))

        assert code == 0
        assert result["catalog"] == str(catalog.resolve())
        contribution = result["contributions"][0]
        assert [match["path"] for match in contribution["source_matches"]] == [
            "src/component.jsx",
            "src/implementation.py",
        ]
        assert all(".venv311" not in match["path"] and ".tox" not in match["path"] for match in contribution["source_matches"])

    def test_FAILURE__configured_escape_and_symlink_are_rejected(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        (root / "src").mkdir()
        (root / "outside.py").write_text("escaped.contribution\n", encoding="utf-8")
        (root / "src" / "linked.py").symlink_to(root / "outside.py")
        write_json(
            root / "functorial-kit.json",
            {
                "version": "functorial-kit-config.v1",
                "core_paths": ["../outside.py", "src/linked.py"],
                "shell_paths": [],
                "test_paths": [],
                "registries_dir": "registries",
                "sketches": "sketches.json",
            },
        )
        catalog = root / "catalog.py"
        catalog.write_text(
            '''from functorial_kit import ContributionCatalog, ContributionObject, ContributionSpec, define_contribution
contribution = define_contribution(ContributionSpec(
    id="escaped.contribution",
    owner="owner",
    objects=(ContributionObject("escaped.object", "Field", "owner"),),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        code, result = run("--catalog", str(catalog), "--root", str(root))

        assert code == 1
        assert {"path": "../outside.py", "message": "search path '../outside.py' must remain inside the project root"} in result["issues"]
        assert {"path": "src/linked.py", "message": "search path 'src/linked.py' is a symlink"} in result["issues"]
        assert all(match["path"] not in {"outside.py", "src/linked.py"} for match in result["contributions"][0]["source_matches"])
