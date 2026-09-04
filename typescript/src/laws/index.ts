/** Law-suite templates: exported functions parameterized by the implementation. node:test + fast-check. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { anchorOf, driftOf } from '../core/anchor.ts';
import { compareCodeUnits } from '../core/canonical.ts';
import type { Codec } from '../core/codec.ts';
import { isFailure } from '../core/failure.ts';
import { foldOrdered, foldFailures } from '../core/fold.ts';

const RUNS = Number(process.env['KIT_LAW_RUNS'] ?? 100);
const SEED = process.env['KIT_LAW_SEED'] === undefined ? undefined : Number(process.env['KIT_LAW_SEED']);
const params = { numRuns: RUNS, ...(SEED === undefined ? {} : { seed: SEED }), verbose: 1 as const };

function reorderKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderKeys);
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).reverse()) out[key] = reorderKeys(record[key]);
    return out;
  }
  return value;
}

export interface Deviation {
  readonly law: string;
  readonly reason: string;
}

function declareDeviations(deviations: readonly Deviation[] | undefined): void {
  for (const d of deviations ?? []) {
    it(`DEVIATION_DECLARED ${d.law}: ${d.reason}`, () => {
      assert.ok(d.reason.length > 0);
    });
  }
}

export function describeCodecLaws<T>(codec: Codec<T>, arbitrary: fc.Arbitrary<T>, deviations?: readonly Deviation[]): void {
  describe(`codec laws: ${codec.name}`, () => {
    it('[ROUNDTRIP] parse(JSON.parse(serialize(x))) = x', () => {
      fc.assert(
        fc.property(arbitrary, (x) => {
          const wire = codec.serialize(x);
          assert.equal(typeof wire, 'string');
          const back = codec.parse(JSON.parse(wire as string));
          assert.ok(!isFailure(back), `parse failed: ${JSON.stringify(back)}`);
          // Equality at the codec's observation boundary: canonical form.
          assert.equal(codec.serialize(back as T), wire);
        }),
        params,
      );
    });
    it('[DETERMINISM] digest is stable and key-order-insensitive', () => {
      fc.assert(
        fc.property(arbitrary, (x) => {
          const a = codec.digest(x);
          const b = codec.digest(reorderKeys(x) as T);
          assert.equal(a, b);
        }),
        params,
      );
    });
    it('[FAILURE_PRESERVED] foreign discriminant → CODEC_UNKNOWN_DISCRIMINANT', () => {
      fc.assert(
        fc.property(arbitrary, (x) => {
          const wire = JSON.parse(codec.serialize(x) as string) as Record<string, unknown>;
          wire[codec.discriminantKey] = `${codec.discriminant}.not`;
          const r = codec.parse(wire);
          assert.ok(isFailure(r) && r.code === 'CODEC_UNKNOWN_DISCRIMINANT');
        }),
        params,
      );
    });
    it('[INVARIANT] extra key → CODEC_INVALID_KEYS', () => {
      fc.assert(
        fc.property(arbitrary, (x) => {
          const wire = JSON.parse(codec.serialize(x) as string) as Record<string, unknown>;
          wire['__extra'] = 1;
          const r = codec.parse(wire);
          assert.ok(isFailure(r) && r.code === 'CODEC_INVALID_KEYS');
        }),
        params,
      );
    });
    declareDeviations(deviations);
  });
}

export interface FoldSpec<Item, Acc> {
  readonly name: string;
  readonly totalKey: (item: Item) => string;
  readonly step: (acc: Acc, item: Item) => Acc;
  readonly empty: Acc;
  /** Items with pairwise-distinct keys. */
  readonly arbitraryItems: fc.Arbitrary<readonly Item[]>;
}

export function describeFoldLaws<Item, Acc>(spec: FoldSpec<Item, Acc>, deviations?: readonly Deviation[]): void {
  describe(`fold laws: ${spec.name}`, () => {
    it('[DETERMINISM] permutation invariance', () => {
      fc.assert(
        fc.property(spec.arbitraryItems.chain((items) => fc.shuffledSubarray([...items], { minLength: items.length }).map((s) => [items, s] as const)), ([items, shuffled]) => {
          const a = foldOrdered(items, spec.totalKey, spec.step, spec.empty);
          const b = foldOrdered(shuffled, spec.totalKey, spec.step, spec.empty);
          assert.deepEqual(a, b);
        }),
        params,
      );
    });
    it('[INVARIANT] duplicate key → FOLD_KEY_NOT_TOTAL', () => {
      fc.assert(
        fc.property(spec.arbitraryItems.filter((items) => items.length > 0), (items) => {
          const r = foldOrdered([...items, items[0]!], spec.totalKey, spec.step, spec.empty);
          assert.ok(foldFailures.is(r) && r.code === 'FOLD_KEY_NOT_TOTAL');
        }),
        params,
      );
    });
    declareDeviations(deviations);
  });
}

export function describeAnchorLaws(arbitraryIds: fc.Arbitrary<readonly string[]> = fc.array(fc.string())): void {
  describe('anchor laws', () => {
    it('[DETERMINISM] anchorOf is permutation- and duplicate-insensitive', () => {
      fc.assert(
        fc.property(arbitraryIds, (ids) => {
          const a = anchorOf(ids);
          const b = anchorOf([...ids].reverse().concat(ids.slice(0, 1)));
          assert.deepEqual(a, b);
        }),
        params,
      );
    });
    it('[IDEMPOTENCE] driftOf(anchorOf(ids), ids) = NONE', () => {
      fc.assert(
        fc.property(arbitraryIds, (ids) => {
          assert.deepEqual(driftOf(anchorOf(ids), ids), { kind: 'NONE' });
        }),
        params,
      );
    });
    it('[INVARIANT] drift reports added and removed, sorted', () => {
      fc.assert(
        fc.property(arbitraryIds, fc.string(), (ids, extra) => {
          const anchor = anchorOf(ids);
          const d = driftOf(anchor, [...ids, `${extra}+`]);
          if (anchor.ids.includes(`${extra}+`)) return;
          assert.equal(d.kind, 'DRIFT');
          if (d.kind === 'DRIFT') {
            assert.deepEqual(d.added, [`${extra}+`]);
            assert.deepEqual(d.removed, []);
            assert.deepEqual([...d.added].sort(compareCodeUnits), d.added);
          }
        }),
        params,
      );
    });
  });
}

export interface PortLawSpec<Impl> {
  /** `run` twice; observations must agree. */
  readonly idempotent?: readonly { name: string; run: (impl: Impl) => Promise<unknown> }[];
  /** Two paths whose observations must agree (commutes: true) or must differ (commutes: false). */
  readonly ordered?: readonly {
    name: string;
    first: (impl: Impl) => Promise<void>;
    second: (impl: Impl) => Promise<void>;
    observe: (impl: Impl) => Promise<unknown>;
    commutes: boolean;
  }[];
  /** Operations that must return (not throw) a member of the port's failure family. */
  readonly failures?: readonly { name: string; codes: readonly string[]; run: (impl: Impl) => Promise<unknown> }[];
  readonly deviations?: readonly Deviation[];
}

export function describePortLaws<Impl>(portName: string, makeImpl: () => Impl | Promise<Impl>, spec: PortLawSpec<Impl>): void {
  describe(`port laws: ${portName}`, () => {
    for (const law of spec.idempotent ?? []) {
      it(`[IDEMPOTENCE] ${law.name}`, async () => {
        const impl = await makeImpl();
        const a = await law.run(impl);
        const b = await law.run(impl);
        assert.deepEqual(b, a);
      });
    }
    for (const law of spec.ordered ?? []) {
      it(`[${law.commutes ? 'COMMUTATIVITY' : 'ORDERED_COMPOSITION'}] ${law.name}`, async () => {
        const x = await makeImpl();
        await law.first(x);
        await law.second(x);
        const y = await makeImpl();
        await law.second(y);
        await law.first(y);
        const [ox, oy] = [await law.observe(x), await law.observe(y)];
        if (law.commutes) assert.deepEqual(ox, oy);
        else assert.notDeepEqual(ox, oy);
      });
    }
    for (const law of spec.failures ?? []) {
      it(`[FAILURE_PRESERVED] ${law.name}`, async () => {
        const impl = await makeImpl();
        const r = await law.run(impl);
        assert.ok(isFailure(r), 'expected a failure value, not a thrown error or success');
        assert.ok(law.codes.includes(r.code), `code ${r.code} not in ${law.codes.join(',')}`);
      });
    }
    declareDeviations(spec.deviations);
  });
}

export function describeVectorLaws<T>(codec: Codec<T>, vectorsDir: string): void {
  describe(`vector laws: ${codec.name}`, () => {
    const files = readdirSync(vectorsDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      it(`[ROUNDTRIP] vector ${file}`, () => {
        const vector = JSON.parse(readFileSync(join(vectorsDir, file), 'utf8')) as {
          input: unknown;
          canonical_utf8: string;
          sha256: string;
        };
        const parsed = codec.parse(vector.input);
        assert.ok(!isFailure(parsed), `vector input must parse: ${JSON.stringify(parsed)}`);
        assert.equal(codec.serialize(parsed), vector.canonical_utf8);
        assert.equal(codec.digest(parsed), vector.sha256);
        assert.deepEqual(codec.parse(JSON.parse(vector.canonical_utf8)), parsed);
      });
    }
  });
}
