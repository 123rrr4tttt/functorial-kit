import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  anchorOf,
  canonicalize,
  defineFailureFamily,
  defineVocabulary,
  derived,
  describeAnchorLaws,
  describeCodecLaws,
  describeFoldLaws,
  describeVectorLaws,
  digestOf,
  driftOf,
  foldOrdered,
  isFailure,
  isNonAuthoritative,
  kitExampleCodec,
  parseRegistry,
  type KitExample,
} from '../src/index.ts';

const VECTORS = new URL('../../fixtures/vectors/kit-example.v1', import.meta.url).pathname;

const arbitrary: fc.Arbitrary<KitExample> = fc.record({
  kind: fc.constant('kit-example.v1' as const),
  id: fc.string(),
  tags: fc.array(fc.string()),
  count: fc.integer(),
  nested: fc.record({ flag: fc.boolean(), note: fc.option(fc.string(), { nil: null }) }),
});

describe('canonical form', () => {
  it('[INVARIANT] sorts keys by UTF-16 code units and renders integers plainly', () => {
    assert.equal(canonicalize({ b: 1, a: [true, null, 'x'], '\uFFFF': 0, '😀': -0 }), '{"a":[true,null,"x"],"b":1,"😀":0,"\uFFFF":0}'); // surrogate D83D sorts before FFFF
  });
  it('[FAILURE_PRESERVED] non-integers and unsafe integers fail with CANONICAL_UNSUPPORTED_VALUE', () => {
    for (const v of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, undefined]) {
      const r = canonicalize({ v });
      assert.ok(isFailure(r) && r.code === 'CANONICAL_UNSUPPORTED_VALUE', String(v));
    }
  });
  it('[DETERMINISM] digestOf agrees with sha256 of canonical form', () => {
    assert.equal(digestOf([]), '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  });
});

describeCodecLaws(kitExampleCodec, arbitrary);
describeVectorLaws(kitExampleCodec, VECTORS);
describeAnchorLaws();
describeFoldLaws({
  name: 'sum by id',
  totalKey: (x: { id: string; n: number }) => x.id,
  step: (acc: number, x) => acc * 31 + x.n,
  empty: 7,
  arbitraryItems: fc.uniqueArray(fc.record({ id: fc.string(), n: fc.integer({ min: -1000, max: 1000 }) }), { selector: (x) => x.id }),
});

describe('primitives', () => {
  it('[INVARIANT] failure family guards only its own codes', () => {
    const fam = defineFailureFamily('t', ['A', 'B'] as const);
    const f = fam.fail('A', 'msg', { k: 1 });
    assert.ok(fam.is(f) && isFailure(f));
    assert.ok(!fam.is({ failure: true, family: 't', code: 'C', message: '' }));
    assert.ok(!fam.is({ failure: true, family: 'u', code: 'A', message: '' }));
  });
  it('[INVARIANT] vocabulary predicate is exact', () => {
    const v = defineVocabulary('t', ['x', 'y'] as const);
    assert.ok(v.is('x') && !v.is('z') && !v.is(1));
  });
  it('[INVARIANT] derived values are marked non-authoritative', () => {
    const d = derived('view', { n: 1 });
    assert.equal(d.authoritative, false);
    assert.ok(isNonAuthoritative(d) && !isNonAuthoritative({ authoritative: true }));
  });
  it('[INVARIANT] drift reports sorted added and removed', () => {
    assert.deepEqual(driftOf(anchorOf(['b', 'a', 'a']), ['c', 'a', 'd']), { kind: 'DRIFT', added: ['c', 'd'], removed: ['b'] });
  });
  it('[FAILURE_PRESERVED] fold rejects non-total keys', () => {
    const r = foldOrdered([{ k: 'a' }, { k: 'a' }], (x) => x.k, (acc: number) => acc + 1, 0);
    assert.ok(isFailure(r) && r.code === 'FOLD_KEY_NOT_TOTAL');
  });
  it('[FAILURE_PRESERVED] registry rejects unknown version', () => {
    const r = parseRegistry('codecs', JSON.stringify({ version: 'kit-registry.codecs.v2', entries: [] }));
    assert.ok(isFailure(r) && r.code === 'REGISTRY_BAD_VERSION');
    const ok = parseRegistry('codecs', JSON.stringify({ version: 'kit-registry.codecs.v1', entries: [{ name: 'a', discriminant: 'a.v1' }] }));
    assert.ok(!isFailure(ok) && ok.entries.length === 1);
  });
});
