"""Canonical form: JCS restricted to the safe-integer subset (see CONVENTIONS.md)."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence

from .failure import Failure, define_failure_family

codec_failures = define_failure_family(
    "kit.codec",
    (
        "CODEC_NOT_OBJECT",
        "CODEC_UNKNOWN_DISCRIMINANT",
        "CODEC_INVALID_KEYS",
        "CODEC_INVALID_FIELD",
        "CANONICAL_UNSUPPORTED_VALUE",
    ),
)

SAFE_MAX = 2**53 - 1

_SHORT = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def code_unit_key(s: str) -> bytes:
    """Sort key equal to UTF-16 code-unit order (JCS key order)."""
    return s.encode("utf-16-be", "surrogatepass")


def escape_string(s: str) -> str:
    out: list[str] = ['"']
    for ch in s:
        o = ord(ch)
        if ch in _SHORT:
            out.append(_SHORT[ch])
        elif o < 0x20 or 0xD800 <= o <= 0xDFFF:
            out.append(f"\\u{o:04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def canonicalize(value: object, path: str = "$") -> str | Failure:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if abs(value) > SAFE_MAX:
            return codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-safe-integer number at {path}", {"path": path})
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")) or not value.is_integer() or abs(value) > SAFE_MAX:
            return codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-safe-integer number at {path}", {"path": path})
        return str(int(value))
    if isinstance(value, str):
        return escape_string(value)
    if isinstance(value, Mapping):
        parts: list[str] = []
        for key in sorted(value.keys(), key=code_unit_key):
            if not isinstance(key, str):
                return codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-string key at {path}", {"path": path})
            part = canonicalize(value[key], f"{path}.{key}")
            if isinstance(part, Failure):
                return part
            parts.append(f"{escape_string(key)}:{part}")
        return "{" + ",".join(parts) + "}"
    if isinstance(value, Sequence):
        parts = []
        for i, item in enumerate(value):
            part = canonicalize(item, f"{path}[{i}]")
            if isinstance(part, Failure):
                return part
            parts.append(part)
        return "[" + ",".join(parts) + "]"
    return codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"unsupported {type(value).__name__} at {path}", {"path": path})


def sha256_hex(utf8: str) -> str:
    return hashlib.sha256(utf8.encode("utf-8")).hexdigest()


def digest_of(value: object) -> str | Failure:
    canonical = canonicalize(value)
    return canonical if isinstance(canonical, Failure) else sha256_hex(canonical)
