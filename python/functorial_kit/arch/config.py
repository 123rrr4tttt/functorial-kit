"""Project config `functorial-kit.json` — exact version literal, relative paths."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass

from ..core.failure import Failure, define_failure_family

CONFIG_VERSION = "functorial-kit-config.v1"
config_failures = define_failure_family("kit.config", ("CONFIG_UNREADABLE", "CONFIG_BAD_VERSION", "CONFIG_MALFORMED"))


@dataclass(frozen=True, slots=True)
class KitConfig:
    core_paths: tuple[str, ...]
    shell_paths: tuple[str, ...]
    test_paths: tuple[str, ...]
    registries_dir: str
    sketches: str
    baseline: str | None = None


def _strings(v: object) -> bool:
    return isinstance(v, list) and all(isinstance(s, str) for s in v)


def parse_config(text: str) -> KitConfig | Failure:
    try:
        raw = json.loads(text)
    except ValueError:
        return config_failures.fail("CONFIG_UNREADABLE", "functorial-kit.json is not JSON")
    if not isinstance(raw, Mapping):
        return config_failures.fail("CONFIG_MALFORMED", "config is not an object")
    if raw.get("version") != CONFIG_VERSION:
        return config_failures.fail("CONFIG_BAD_VERSION", f"expected {CONFIG_VERSION}", {"actual": raw.get("version")})
    baseline = raw.get("baseline")
    if (
        not _strings(raw.get("core_paths"))
        or not _strings(raw.get("shell_paths"))
        or not _strings(raw.get("test_paths"))
        or not isinstance(raw.get("registries_dir"), str)
        or not isinstance(raw.get("sketches"), str)
        or not (baseline is None or isinstance(baseline, str))
    ):
        return config_failures.fail("CONFIG_MALFORMED", "config fields malformed")
    return KitConfig(
        tuple(raw["core_paths"]),
        tuple(raw["shell_paths"]),
        tuple(raw["test_paths"]),
        raw["registries_dir"],
        raw["sketches"],
        baseline,
    )
