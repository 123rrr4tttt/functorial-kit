"""Native catalogs supplement source scanning without trusting persisted registries."""
from dataclasses import replace
import json

from functorial_kit import (
    Codec, ContributionCatalog, ContributionSpec, KitConfig, Registries, ScanInput,
    SourceFile, define_contribution, define_failure_family, define_vocabulary,
    scan_architecture,
)
from functorial_kit.arch.gates import architecture_gate_tests, scan_project
from functorial_kit.core.registry import Registry


def native_catalog(*, discriminant="sample.v1", factory=None):
    codec = Codec("Sample", discriminant, "format", ("format",), lambda value: value, lambda value: value)
    return ContributionCatalog((define_contribution(ContributionSpec(
        "sample", "sample-owner", codecs=(codec,),
        vocabularies=(define_vocabulary("sample-status", ("ready",)),),
        failures=(define_failure_family("sample-failures", ("INVALID",)),),
        ports=({"name": "SamplePort"},), factory=factory,
    )),))


def scan_input(catalog=None):
    return ScanInput(
        KitConfig(("src",), (), ("tests",), "registries", "sketches.json"),
        (), (),
        Registries(
            Registry("codecs", ({"name": "Sample", "discriminant": "sample.v1"},)),
            Registry("vocabularies", ({"name": "sample-status", "members": ["ready"]},)),
            Registry("failures", ({"name": "sample-failures", "codes": ["INVALID"]},)),
            Registry("ports", ({"name": "SamplePort"},)),
        ),
        None, catalog,
    )


def test_native_catalog_is_independent_declaration_not_factory_execution():
    calls = []
    inp = scan_input(native_catalog(factory=lambda context: calls.append(context)))
    assert scan_architecture(inp) == []
    assert calls == []
    assert scan_architecture(replace(inp, catalog=None))


def test_unused_export_copies_do_not_gate_native_consumers():
    inp = scan_input(native_catalog())
    for entries in (
        ({"name": "Sample", "discriminant": "changed"},),
        (),
        ({"name": "Sample", "discriminant": "sample.v1"}, {"name": "Ghost", "discriminant": "ghost.v1"}),
    ):
        result = scan_architecture(replace(inp, registries=replace(inp.registries, codecs=Registry("codecs", entries))))
        assert result == []


def test_native_catalog_does_not_reconstruct_lexical_copies():
    inp = scan_input(native_catalog())
    same = SourceFile("src/code.py", 'codec = define_codec(name="Sample", discriminant="sample.v1", parse=parse)')
    assert scan_architecture(replace(inp, sources=(same,))) == []
    different = replace(same, text=same.text.replace("sample.v1", "other.v1"))
    assert scan_architecture(replace(inp, sources=(different,))) == []


def test_invalid_catalog_and_duplicate_identity_are_not_accepted():
    catalog = native_catalog()
    for invalid in ("bad", ContributionCatalog(catalog.contributions * 2)):
        result = scan_architecture(scan_input(invalid))
        assert any(v.gate == "registry-complete" and v.file == "(catalog)" for v in result)


def test_native_declarations_do_not_suppress_other_gates():
    inp = scan_input(native_catalog())
    result = scan_architecture(replace(inp, sources=(SourceFile("src/code.py", "raise ValueError('x')"),)))
    assert any(v.gate == "no-throw-in-core" for v in result)


def test_project_and_test_runner_consume_same_explicit_catalog(tmp_path):
    inp = scan_input(native_catalog())
    (tmp_path / "functorial-kit.json").write_text(json.dumps({
        "version": "functorial-kit-config.v1", "core_paths": ["src"],
        "shell_paths": [], "test_paths": ["tests"],
        "registries_dir": "registries", "sketches": "sketches.json",
    }))
    directory = tmp_path / "registries"
    directory.mkdir()
    for kind in ("codecs", "vocabularies", "failures", "ports"):
        registry = getattr(inp.registries, kind)
        (directory / f"{kind}.json").write_text(json.dumps({
            "version": f"kit-registry.{kind}.v1", "entries": registry.entries,
        }))
    assert scan_project(tmp_path, catalog=inp.catalog).violations == ()
    assert scan_project(tmp_path).violations
    tests = architecture_gate_tests(tmp_path, catalog=inp.catalog)()
    for name in dir(tests):
        if name.startswith("test_INVARIANT__"):
            getattr(tests, name)()
