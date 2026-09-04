/** Codec: one pair T ⇄ canonical bytes with an exact-literal discriminant. */

import { canonicalize, codecFailures, digestOf, type CodecFailure } from './canonical.ts';
import { isFailure, type Failure } from './failure.ts';

export interface CodecSpec<T, Discriminant extends string> {
  readonly name: string;
  readonly discriminant: Discriminant;
  /** Field holding the discriminant. Default `kind`. */
  readonly discriminantKey?: string;
  /** Exact key set of the wire object, including the discriminant key. */
  readonly keys: readonly string[];
  /** Field-level parse; receives an object whose key set and discriminant are already checked. */
  readonly parse: (raw: Readonly<Record<string, unknown>>) => T | Failure;
}

export interface Codec<T, Discriminant extends string = string> {
  readonly name: string;
  readonly discriminant: Discriminant;
  readonly discriminantKey: string;
  readonly keys: readonly string[];
  parse(input: unknown): T | Failure;
  serialize(value: T): string | CodecFailure;
  digest(value: T): string | CodecFailure;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function defineCodec<T, const Discriminant extends string>(spec: CodecSpec<T, Discriminant>): Codec<T, Discriminant> {
  const discriminantKey = spec.discriminantKey ?? 'kind';
  const expected = [...spec.keys].sort();
  return {
    name: spec.name,
    discriminant: spec.discriminant,
    discriminantKey,
    keys: spec.keys,
    parse(input) {
      if (!isPlainObject(input)) {
        return codecFailures.fail('CODEC_NOT_OBJECT', `${spec.name}: expected object`);
      }
      const actualDiscriminant = input[discriminantKey];
      if (actualDiscriminant !== spec.discriminant) {
        return codecFailures.fail('CODEC_UNKNOWN_DISCRIMINANT', `${spec.name}: expected ${spec.discriminant}`, {
          expected: spec.discriminant,
          actual: actualDiscriminant,
        });
      }
      const actual = Object.keys(input).sort();
      if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
        return codecFailures.fail('CODEC_INVALID_KEYS', `${spec.name}: key set mismatch`, { expected, actual });
      }
      const parsed = spec.parse(input);
      return isFailure(parsed) ? parsed : parsed;
    },
    serialize(value) {
      return canonicalize(value);
    },
    digest(value) {
      return digestOf(value);
    },
  };
}
