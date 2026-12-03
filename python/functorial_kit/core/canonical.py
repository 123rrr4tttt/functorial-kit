"""Canonical form: JCS restricted to the safe-integer subset (see CONVENTIONS.md)."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterator, Mapping, Sequence
from json.encoder import encode_basestring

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

_SURROGATES = re.compile("[\ud800-\udfff]")
_STRING_CHUNK_SIZE = 64 * 1024


def code_unit_key(s: str) -> bytes:
    """Sort key equal to UTF-16 code-unit order (JCS key order)."""
    return s.encode("utf-16-be", "surrogatepass")


def escape_string(s: str) -> str:
    # The C JSON encoder preserves non-ASCII characters, including surrogates.
    # Escape each surrogate code point exactly as before, even paired ones.
    return _SURROGATES.sub(lambda match: f"\\u{ord(match[0]):04x}", encode_basestring(s))


def _iter_string(s: str) -> Iterator[str]:
    if len(s) <= _STRING_CHUNK_SIZE:
        yield escape_string(s)
        return
    yield '"'
    for start in range(0, len(s), _STRING_CHUNK_SIZE):
        yield escape_string(s[start : start + _STRING_CHUNK_SIZE])[1:-1]
    yield '"'


def iter_canonical(value: object, path: str = "$") -> Iterator[str | Failure]:
    """Yield canonical text in bounded string chunks, or the first Failure.

    A Failure terminates iteration; discard any preceding text in that case.
    Consumers must exhaust the iterator before publishing a successful result.
    Chunk boundaries are not part of the canonical form. Keep the input unchanged
    while consuming the iterator, as with other lazy views of mutable objects.
    """
    if value is None:
        yield "null"
        return
    if isinstance(value, bool):
        yield "true" if value else "false"
        return
    if isinstance(value, int):
        if abs(value) > SAFE_MAX:
            yield codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-safe-integer number at {path}", {"path": path})
        else:
            yield str(value)
        return
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")) or not value.is_integer() or abs(value) > SAFE_MAX:
            yield codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-safe-integer number at {path}", {"path": path})
        else:
            yield str(int(value))
        return
    if isinstance(value, str):
        yield from _iter_string(value)
        return
    if isinstance(value, Mapping):
        yield "{"
        for index, key in enumerate(sorted(value.keys(), key=code_unit_key)):
            if not isinstance(key, str):
                yield codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"non-string key at {path}", {"path": path})
                return
            if index:
                yield ","
            yield from _iter_string(key)
            yield ":"
            for chunk in iter_canonical(value[key], f"{path}.{key}"):
                yield chunk
                if isinstance(chunk, Failure):
                    return
        yield "}"
        return
    if isinstance(value, Sequence):
        yield "["
        for i, item in enumerate(value):
            if i:
                yield ","
            for chunk in iter_canonical(item, f"{path}[{i}]"):
                yield chunk
                if isinstance(chunk, Failure):
                    return
        yield "]"
        return
    yield codec_failures.fail("CANONICAL_UNSUPPORTED_VALUE", f"unsupported {type(value).__name__} at {path}", {"path": path})


def canonicalize(value: object, path: str = "$") -> str | Failure:
    parts: list[str] = []
    for chunk in iter_canonical(value, path):
        if isinstance(chunk, Failure):
            return chunk
        parts.append(chunk)
    return "".join(parts)


def sha256_hex(utf8: str) -> str:
    return hashlib.sha256(utf8.encode("utf-8")).hexdigest()


def digest_of(value: object) -> str | Failure:
    digest = hashlib.sha256()
    for chunk in iter_canonical(value):
        if isinstance(chunk, Failure):
            return chunk
        digest.update(chunk.encode("utf-8"))
    return digest.hexdigest()
