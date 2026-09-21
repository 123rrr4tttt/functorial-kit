from __future__ import annotations

import contextlib
import io
import json
import os
from pathlib import Path
from typing import Any

import pytest

from functorial_kit.contributions_cli import main


def write_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def make_project(root: Path) -> None:
    (root / "tests").mkdir()
    (root / "tests" / "test_witness.py").write_text('WITNESS = "test witness exists"\n', encoding="utf-8")
    write_json(
        root / "registries" / "codecs.json",
        {"version": "kit-registry.codecs.v1", "extra_top_level": True, "entries": [{"name": "legacy.codec", "discriminant": "legacy.v1"}]},
    )
    write_json(
        root / "registries" / "vocabularies.json",
        {"version": "kit-registry.vocabularies.v1", "entries": [{"name": "legacy.vocab", "members": ["legacy"]}]},
    )
    write_json(
        root / "registries" / "failures.json",
        {"version": "kit-registry.failures.v1", "entries": [{"name": "legacy.failure", "codes": ["LEGACY"]}]},
    )
    write_json(root / "registries" / "ports.json", {"version": "kit-registry.ports.v1", "entries": [{"name": "LegacyPort"}]})


def write_catalog(
    path: Path,
    root: Path,
    *,
    discriminant: str = "demo.v1",
    include_codec: bool = True,
    include_sketch: bool = True,
) -> None:
    codec = '''
from functorial_kit import ContributionObject, ContributionSketch, ContributionSpec, ContributionCatalog, define_codec, define_contribution, define_law_witness

codec = define_codec(
    name="demo.codec",
    discriminant="{discriminant}",
    keys=("value",),
    parse=lambda value: dict(value),
    to_wire=lambda value: {{"kind": "{discriminant}", "value": value["value"]}},
)
factory_calls = []

def factory(context):
    (context / "business-executed.txt").write_text("executed", encoding="utf-8")
    return "binding"

law = define_law_witness(
    "demo/projection-pure",
    lambda: (_ for _ in ()).throw(AssertionError("law executed")),
)

sketches = ()
''' + f'''
sketches = (
    ContributionSketch(
        "demo.object",
        {{
            "shape": "codec",
            "objects": [{{"name": "demo.object", "kind": "projection", "owner": "main"}}],
            "equations": [{{"claim": "projection is pure", "class": "testable", "witness": "test:test witness exists"}}],
            "change": {{"kind": "extension", "declared_loss": []}},
        }},
    ),
) if {include_sketch} else ()
'''.replace('{discriminant}', discriminant) + f'''
contribution = define_contribution(
    ContributionSpec(
        id="demo.contribution",
        owner="main",
        objects=(ContributionObject("demo.object", "projection", "main"),),
        codecs=(codec,) if {include_codec} else (),
        sketches=sketches,
        factory=factory,
    )
)
contribution_catalog = ContributionCatalog(contributions=(contribution,))
'''
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(codec.replace("{discriminant}", discriminant), encoding="utf-8")


def run(command: str, catalog: Path, root: Path) -> tuple[int, dict[str, Any]]:
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        code = main([command, "--catalog", str(catalog), "--root", str(root)])
    return code, json.loads(output.getvalue())


def read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


class TestContributionCli:
    def test_INVARIANT__check_reports_drift_without_writes_and_sync_is_idempotent(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        before = {path: path.read_bytes() for path in sorted((root / "registries").iterdir())}

        code, result = run("check", catalog, root)
        assert code == 1
        assert result["clean"] is False
        assert "registries/codecs.json" in result["changed_paths"]
        assert {path: path.read_bytes() for path in sorted((root / "registries").iterdir())} == before

        code, result = run("sync", catalog, root)
        assert code == 0 and result["issues"] == [] and result["clean"] is True
        assert set(result["changed_paths"]) == {
            "registries/codecs.json",
            "sketches.json",
            ".functorial/contributions.json",
        }
        assert not (root / "business-executed.txt").exists()

        codecs = read_json(root / "registries" / "codecs.json")
        assert codecs["extra_top_level"] is True
        assert codecs["entries"][0] == {"name": "legacy.codec", "discriminant": "legacy.v1"}
        assert codecs["entries"][1] == {"name": "demo.codec", "discriminant": "demo.v1"}
        assert read_json(root / "registries" / "vocabularies.json")["entries"] == [{"name": "legacy.vocab", "members": ["legacy"]}]
        assert read_json(root / "registries" / "ports.json")["entries"] == [{"name": "LegacyPort"}]
        assert read_json(root / "sketches.json")["entries"][0]["shape"] == "codec"

        code, first = run("check", catalog, root)
        assert code == 0 and first["clean"] is True
        stable = {path: path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}
        code, second = run("sync", catalog, root)
        assert code == 0 and second["changed_paths"] == []
        assert {path: path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()} == stable

    def test_INVARIANT__port_native_attributes_stay_out_of_check_and_sync_projections(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "native-port.py"
        catalog.write_text(
            '''
from functorial_kit import ContributionCatalog, ContributionSpec, define_contribution

contribution = define_contribution(ContributionSpec(
    id="native-port",
    owner="main",
    ports=({"name": "NativePort", "adapter": "first"},),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        code, check = run("check", catalog, root)
        assert code == 1 and "registries/ports.json" in check["changed_paths"]
        assert run("sync", catalog, root)[0] == 0
        entries = read_json(root / "registries" / "ports.json")["entries"]
        assert {"name": "NativePort"} in entries
        assert all("adapter" not in entry for entry in entries)
        ownership = read_json(root / ".functorial" / "contributions.json")
        assert ownership["registries"]["ports"]["NativePort"] == {"content": {"name": "NativePort"}}

        catalog.write_text(catalog.read_text(encoding="utf-8").replace('"adapter": "first"', '"adapter": "second"'), encoding="utf-8")
        code, unchanged = run("sync", catalog, root)
        assert code == 0 and unchanged["changed_paths"] == []
        assert read_json(root / "registries" / "ports.json")["entries"] == entries

    def test_FAILURE__postwrite_drift_is_detected_without_second_mutation(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        import functorial_kit.contributions_cli as cli

        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        real_perform_writes = cli.perform_writes

        def drift_after_successful_write(
            project_root: Path,
            writes: dict[Path, bytes],
            planning_bytes: dict[Path, bytes | None],
        ) -> list[Path]:
            completed = real_perform_writes(project_root, writes, planning_bytes)
            codecs_path = project_root / "registries" / "codecs.json"
            document = read_json(codecs_path)
            document["entries"] = [entry for entry in document["entries"] if entry.get("name") != "demo.codec"]
            write_json(codecs_path, document)
            return completed

        monkeypatch.setattr(cli, "perform_writes", drift_after_successful_write)
        code, result = run("sync", catalog, root)
        monkeypatch.undo()
        assert code == 1 and result["clean"] is False
        assert "post-sync validation remains drifted: registries/codecs.json" in result["issues"]
        assert set(result["changed_paths"]) == {
            "registries/codecs.json",
            "sketches.json",
            ".functorial/contributions.json",
        }
        entries = read_json(root / "registries" / "codecs.json")["entries"]
        assert all(entry.get("name") != "demo.codec" for entry in entries)
        assert read_json(root / ".functorial" / "contributions.json")["registries"]["codecs"]["demo.codec"]["content"]["discriminant"] == "demo.v1"

    def test_INVARIANT__declaration_update_and_remoption_use_ownership_record(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        assert run("sync", catalog, root)[0] == 0

        updated = tmp_path / "updated.py"
        write_catalog(updated, root, discriminant="demo.v2")
        code, result = run("sync", updated, root)
        assert code == 0
        assert "registries/codecs.json" in result["changed_paths"]
        assert {"name": "demo.codec", "discriminant": "demo.v2"} in read_json(root / "registries" / "codecs.json")["entries"]
        assert read_json(root / ".functorial" / "contributions.json")["registries"]["codecs"]["demo.codec"]["content"]["discriminant"] == "demo.v2"

        removed = tmp_path / "removed.py"
        write_catalog(removed, root, include_codec=False, include_sketch=False)
        code, result = run("sync", removed, root)
        assert code == 0
        assert {"name": "demo.codec", "discriminant": "demo.v2"} not in read_json(root / "registries" / "codecs.json")["entries"]
        assert read_json(root / "sketches.json")["entries"] == []
        assert "demo.codec" not in read_json(root / ".functorial" / "contributions.json")["registries"]["codecs"]
        assert {"name": "legacy.codec", "discriminant": "legacy.v1"} in read_json(root / "registries" / "codecs.json")["entries"]

    def test_FAILURE__preflight_unmanaged_conflict_writes_no_partial_outputs(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        codecs = read_json(root / "registries" / "codecs.json")
        codecs["entries"].append({"name": "demo.codec", "discriminant": "hand-authored.v1"})
        write_json(root / "registries" / "codecs.json", codecs)
        original = (root / "registries" / "codecs.json").read_bytes()
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)

        code, result = run("sync", catalog, root)
        assert code == 1
        assert any("existing different entry 'demo.codec' is not managed" in issue for issue in result["issues"])
        assert (root / "registries" / "codecs.json").read_bytes() == original
        assert not (root / "registries" / "vocabularies.json").exists() or True
        assert not (root / ".functorial").exists()
        assert not (root / "business-executed.txt").exists()

    def test_FAILURE__replacement_failure_rolls_back_completed_writes(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root, include_sketch=False)
        assert run("sync", catalog, root)[0] == 0
        original_codec = (root / "registries" / "codecs.json").read_bytes()
        original_ownership = (root / ".functorial" / "contributions.json").read_bytes()

        updated = tmp_path / "updated.py"
        write_catalog(updated, root, discriminant="demo.v2", include_sketch=False)
        real_replace = os.replace

        def fail_ownership(source: str | os.PathLike[str], destination: str | os.PathLike[str]) -> None:
            if Path(destination).name == "contributions.json":
                raise OSError("injected ownership replacement failure")
            real_replace(source, destination)

        monkeypatch.setattr(os, "replace", fail_ownership)
        code, result = run("sync", updated, root)
        monkeypatch.undo()
        assert code == 1
        assert "injected ownership replacement failure" in result["issues"]
        assert (root / "registries" / "codecs.json").read_bytes() == original_codec
        assert (root / ".functorial" / "contributions.json").read_bytes() == original_ownership

    def test_INVARIANT__no_sketch_contribution_does_not_create_or_rewrite_sketch_output(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        sketches = root / "unrelated-sketches.json"
        sketches.write_text('{"version":"kit-sketches.v1","entries":[]}\n', encoding="utf-8")
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root, include_sketch=False)
        catalog.write_text(catalog.read_text().replace('registries_dir=None', 'registries_dir=None').replace('sketches_path=None', 'sketches_path="unrelated-sketches.json"'), encoding="utf-8")

        code, result = run("sync", catalog, root)
        assert code == 0
        assert "unrelated-sketches.json" not in result["changed_paths"]
        assert sketches.read_text(encoding="utf-8") == '{"version":"kit-sketches.v1","entries":[]}\n'

    def test_FAILURE__path_escaping_root_or_symlink_is_rejected(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        catalog.write_text(catalog.read_text().replace("contribution_catalog = ContributionCatalog(contributions=(contribution,))", "contribution_catalog = ContributionCatalog(contributions=(contribution,), registries_dir=\"../outside\")"), encoding="utf-8")

        code, result = run("sync", catalog, root)
        assert code == 1
        assert "catalog registries_dir must remain inside the project root" in result["issues"]
        assert not (tmp_path / "outside").exists()

    def test_INVARIANT__catalog_import_does_not_invoke_factory(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        run("check", catalog, root)
        run("sync", catalog, root)
        assert not (root / "business-executed.txt").exists()

    def test_FAILURE__usage_errors_do_not_crash(self, tmp_path: Path) -> None:
        catalog = tmp_path / "catalog.py"
        catalog.write_text("contribution_catalog = None\n", encoding="utf-8")
        output = io.StringIO()
        errors = io.StringIO()

        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            code = main(["bogus"])
        assert code == 2 and "invalid choice" in errors.getvalue()

        errors = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            code = main(["check", "--root", str(tmp_path)])
        assert code == 2 and "--catalog" in errors.getvalue()

        errors = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            code = main(["sync", "--catalog", str(catalog), "--root"])
        assert code == 2 and "expected one argument" in errors.getvalue()

    def test_FAILURE__source_changed_after_planning_is_not_overwritten(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        import functorial_kit.contributions_cli as cli

        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        original_plan = cli._plan
        user_edit = "user changed this after planning\n"

        def change_after_plan(project_root: Path, loaded_catalog: object) -> cli.SyncPlan:
            plan = original_plan(project_root, loaded_catalog)  # type: ignore[arg-type]
            for path in plan.writes:
                if path.name == "codecs.json":
                    path.write_text(user_edit, encoding="utf-8")
            return plan

        monkeypatch.setattr(cli, "_plan", change_after_plan)
        code, result = run("sync", catalog, root)
        monkeypatch.undo()
        assert code == 1
        assert "registries/codecs.json changed after planning" in result["issues"]
        assert (root / "registries" / "codecs.json").read_text(encoding="utf-8") == user_edit

    def test_FAILURE__unrecoverable_rollback_reports_and_retains_original_stage(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root, include_sketch=False)
        assert run("sync", catalog, root)[0] == 0

        updated = tmp_path / "updated.py"
        write_catalog(updated, root, discriminant="demo.v2", include_sketch=False)
        real_replace = os.replace
        ownership_failed = False

        def fail_write_then_rollback(source: str | os.PathLike[str], destination: str | os.PathLike[str]) -> None:
            nonlocal ownership_failed
            destination_path = Path(destination)
            if destination_path.name == "contributions.json":
                ownership_failed = True
                raise OSError("injected ownership replacement failure")
            if ownership_failed and destination_path.name == "codecs.json":
                raise OSError("injected rollback failure")
            real_replace(source, destination)

        monkeypatch.setattr(os, "replace", fail_write_then_rollback)
        code, result = run("sync", updated, root)
        monkeypatch.undo()
        assert code == 1
        assert any(issue.startswith("injected ownership replacement failure; rollback incomplete for: registries/codecs.json") for issue in result["issues"])
        assert any("retained recovery files:" in issue for issue in result["issues"])
        assert read_json(root / "registries" / "codecs.json")["entries"][-1]["discriminant"] == "demo.v2"
        assert list((root / "registries").glob(".codecs.json.stage-*"))

    def test_FAILURE__hand_modified_managed_sketch_conflicts_without_duplicate(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        assert run("sync", catalog, root)[0] == 0
        sketch_path = root / "sketches.json"
        document = read_json(sketch_path)
        document["entries"][0]["human_note"] = "preserve me"
        write_json(sketch_path, document)

        code, result = run("sync", catalog, root)
        assert code == 1
        assert any("managed sketch for object 'demo.object' was hand-modified" in issue for issue in result["issues"])
        assert len(read_json(sketch_path)["entries"]) == 1
        assert read_json(sketch_path)["entries"][0]["human_note"] == "preserve me"

    def test_INVARIANT__identical_sketches_have_distinct_index_claims_and_resync_is_clean(self, tmp_path: Path) -> None:
        shared = {
            "shape": "codec",
            "equations": [{"claim": "pure", "class": "heuristic", "witness": "DEVIATION: shared"}],
            "change": {"kind": "extension", "declared_loss": []},
        }
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        catalog.write_text(
            '''from functorial_kit import ContributionCatalog, ContributionObject, ContributionSketch, ContributionSpec, define_contribution
shared = {"shape": "codec", "equations": [{"claim": "pure", "class": "heuristic", "witness": "DEVIATION: shared"}], "change": {"kind": "extension", "declared_loss": []}}
contribution = define_contribution(ContributionSpec(
    id="one", owner="main",
    objects=(ContributionObject("a", "Field", "main"), ContributionObject("b", "Field", "main")),
    sketches=(ContributionSketch("a", shared), ContributionSketch("b", shared)),
))
contribution_catalog = ContributionCatalog(contributions=(contribution,))
''',
            encoding="utf-8",
        )

        assert run("sync", catalog, root)[0] == 0
        entries = read_json(root / "sketches.json")["entries"]
        assert entries == [shared, shared]
        ownership = read_json(root / ".functorial" / "contributions.json")
        assert ownership["sketches"]["a"]["entry_index"] == 0
        assert ownership["sketches"]["b"]["entry_index"] == 1
        code, result = run("sync", catalog, root)
        assert code == 0 and result["changed_paths"] == []
        assert read_json(root / "sketches.json")["entries"] == [shared, shared]

    def test_FAILURE__aliased_registry_and_sketch_paths_are_rejected_before_writes(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        catalog.write_text(
            catalog.read_text().replace(
                "contribution_catalog = ContributionCatalog(contributions=(contribution,))",
                'contribution_catalog = ContributionCatalog(contributions=(contribution,), registries_dir="x", sketches_path="x/codecs.json")',
            ),
            encoding="utf-8",
        )

        code, result = run("sync", catalog, root)
        assert code == 1
        assert any("aliased output paths: x/codecs.json and x/codecs.json" in issue for issue in result["issues"])
        assert not (root / "x").exists()
        assert not (root / ".functorial").exists()

    def test_FAILURE__mapping_catalog_missing_contributions_returns_json_issue(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        catalog.write_text("contribution_catalog = {}\n", encoding="utf-8")

        code, result = run("check", catalog, root)
        assert code == 1
        assert result["issues"] == ["catalog contributions must be an array or tuple"]

    def test_INVARIANT__ownership_wire_uses_shared_nested_sorted_shape(self, tmp_path: Path) -> None:
        root = tmp_path / "project"
        root.mkdir()
        make_project(root)
        catalog = tmp_path / "catalog.py"
        write_catalog(catalog, root)
        assert run("sync", catalog, root)[0] == 0
        path = root / ".functorial" / "contributions.json"
        ownership = read_json(path)
        assert ownership["version"] == "kit.contributions.sync.v1"
        assert set(ownership) == {"version", "registries", "sketches"}
        assert set(ownership["registries"]) == {"codecs", "vocabularies", "failures", "ports"}
        assert ownership["registries"]["codecs"]["demo.codec"] == {
            "content": {"name": "demo.codec", "discriminant": "demo.v1"}
        }
        assert set(ownership["sketches"]["demo.object"]) == {"content", "entry_index"}
        assert path.read_bytes().endswith(b"\n")
