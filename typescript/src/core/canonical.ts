/** Canonical form: JCS restricted to the safe-integer subset (see CONVENTIONS.md). */

import { createHash } from 'node:crypto';
import { defineFailureFamily, type Failure } from './failure.ts';

export const codecFailures = defineFailureFamily('kit.codec', [
  'CODEC_NOT_OBJECT',
  'CODEC_UNKNOWN_DISCRIMINANT',
  'CODEC_INVALID_KEYS',
  'CODEC_INVALID_FIELD',
  'CANONICAL_UNSUPPORTED_VALUE',
] as const);

export type CodecFailure = Failure<(typeof codecFailures.codes)[number]>;

/** Compare strings by UTF-16 code units (JCS key order). JS `<` on strings already does. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalize(value: unknown, path = '$'): string | CodecFailure {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isSafeInteger(value)) {
        return codecFailures.fail('CANONICAL_UNSUPPORTED_VALUE', `non-safe-integer number at ${path}`, { path });
      }
      return value === 0 ? '0' : String(value);
    case 'object': {
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (let i = 0; i < value.length; i += 1) {
          const part = canonicalize(value[i], `${path}[${i}]`);
          if (typeof part !== 'string') return part;
          parts.push(part);
        }
        return `[${parts.join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort(compareCodeUnits);
      const parts: string[] = [];
      for (const key of keys) {
        const part = canonicalize(record[key], `${path}.${key}`);
        if (typeof part !== 'string') return part;
        parts.push(`${JSON.stringify(key)}:${part}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      return codecFailures.fail('CANONICAL_UNSUPPORTED_VALUE', `unsupported ${typeof value} at ${path}`, { path });
  }
}

export function sha256Hex(utf8: string): string {
  return createHash('sha256').update(utf8, 'utf8').digest('hex');
}

export function digestOf(value: unknown): string | CodecFailure {
  const canonical = canonicalize(value);
  return typeof canonical === 'string' ? sha256Hex(canonical) : canonical;
}
