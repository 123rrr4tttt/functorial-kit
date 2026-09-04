/** Example objects shipped with the kit: used by scaffolds, law-suite examples, and golden vectors. */

import { codecFailures } from './core/canonical.ts';
import { defineCodec } from './core/codec.ts';
import { isFailure, type Failure } from './core/failure.ts';

export interface KitExample {
  readonly kind: 'kit-example.v1';
  readonly id: string;
  readonly tags: readonly string[];
  readonly count: number;
  readonly nested: { readonly flag: boolean; readonly note: string | null };
}

function field(name: string, ok: boolean): Failure | null {
  return ok ? null : codecFailures.fail('CODEC_INVALID_FIELD', `kit-example: invalid ${name}`, { field: name });
}

export const kitExampleCodec = defineCodec<KitExample, 'kit-example.v1'>({
  name: 'kit-example',
  discriminant: 'kit-example.v1',
  keys: ['kind', 'id', 'tags', 'count', 'nested'],
  parse(raw) {
    const nested = raw['nested'];
    const checks = [
      field('id', typeof raw['id'] === 'string'),
      field('tags', Array.isArray(raw['tags']) && raw['tags'].every((t) => typeof t === 'string')),
      field('count', Number.isSafeInteger(raw['count'])),
      field(
        'nested',
        typeof nested === 'object' &&
          nested !== null &&
          Object.keys(nested).sort().join(',') === 'flag,note' &&
          typeof (nested as { flag: unknown }).flag === 'boolean' &&
          ((nested as { note: unknown }).note === null || typeof (nested as { note: unknown }).note === 'string'),
      ),
    ];
    const failed = checks.find((c) => c !== null);
    if (failed) return failed;
    const n = nested as { flag: boolean; note: string | null };
    return {
      kind: 'kit-example.v1',
      id: raw['id'] as string,
      tags: raw['tags'] as string[],
      count: raw['count'] as number,
      nested: { flag: n.flag, note: n.note },
    };
  },
});

export function isKitExample(value: unknown): value is KitExample {
  return !isFailure(kitExampleCodec.parse(value));
}

/** Example port used by the scaffold's law suite. */
export interface Counter {
  increment(by: number): Promise<void>;
  read(): Promise<number>;
}

export class InMemoryCounter implements Counter {
  #value = 0;
  async increment(by: number): Promise<void> {
    this.#value += by;
  }
  async read(): Promise<number> {
    return this.#value;
  }
}
