import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRegistry, ratchet, scanArchitecture, violationKey, type GateName, type ScanInput, type SourceFile } from '../src/index.ts';

function reg<K extends 'codecs' | 'vocabularies' | 'failures' | 'ports'>(kind: K, entries: unknown[]) {
  const r = parseRegistry(kind, JSON.stringify({ version: `kit-registry.${kind}.v1`, entries }));
  if ('failure' in r) throw new Error(r.message);
  return r;
}

const config = {
  version: 'functorial-kit-config.v1' as const,
  core_paths: ['src/core'],
  shell_paths: ['src/shell'],
  test_paths: ['tests'],
  registries_dir: 'registries',
  sketches: 'sketches.json',
};

const clean: ScanInput = {
  config,
  sources: [
    { path: 'src/core/status.ts', text: `import { defineVocabulary } from 'functorial-kit';\nexport const status = defineVocabulary('status', ['active', 'blocked'] as const);\nexport interface Counter { read(): Promise<number> }\nexport function buildView(x: number): NonAuthoritative<'view', number> { return derived('view', x); }\n` },
    { path: 'src/shell/fake.ts', text: `export class InMemoryCounter { async read() { return 1; } }\n` },
  ],
  tests: [{ path: 'tests/counter.test.ts', text: `describePortLaws('Counter', () => new InMemoryCounter(), { idempotent: [{ name: 'read is idempotent', run: (c) => c.read() }] });\n` }],
  registries: {
    codecs: reg('codecs', []),
    vocabularies: reg('vocabularies', [{ name: 'status', members: ['active', 'blocked'] }]),
    failures: reg('failures', []),
    ports: reg('ports', [{ name: 'Counter' }]),
  },
  sketchesText: JSON.stringify({
    version: 'kit-sketches.v1',
    entries: [{ shape: 'capability-interface', equations: [{ claim: 'c', class: 'testable', witness: 'test:read is idempotent' }], change: { kind: 'extension' } }],
  }),
};

function gates(input: ScanInput): GateName[] {
  return [...new Set(scanArchitecture(input).filter((v) => v.severity === 'fail').map((v) => v.gate))].sort();
}

function withSource(extra: readonly SourceFile[], tests: readonly SourceFile[] = clean.tests): ScanInput {
  return { ...clean, sources: [...clean.sources, ...extra], tests };
}

describe('architecture gates (pure scan)', () => {
  it('[INVARIANT] clean project has no failing violations', () => {
    assert.deepEqual(gates(clean), []);
  });
  it('[INVARIANT] core importing shell fails import-direction', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/bad.ts', text: `import { x } from '../shell/fake.ts';\nexport const y = x;\n` }])), ['import-direction']);
  });
  it('[INVARIANT] type-only imports do not count', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/ok.ts', text: `import type { X } from '../shell/fake.ts';\nexport type Y = X;\n` }])), []);
  });
  it('[INVARIANT] throw in core fails no-throw-in-core; kit:boundary marker exempts', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/t.ts', text: `export function f() { throw new Error('x'); }\n` }])), ['no-throw-in-core']);
    assert.deepEqual(gates(withSource([{ path: 'src/core/t.ts', text: `export function f() {\n  // kit:boundary\n  throw new Error('x');\n}\n` }])), []);
  });
  it('[INVARIANT] unregistered vocabulary fails registry-complete', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/v.ts', text: `export const mode = defineVocabulary('mode', ['a'] as const);\n` }])), ['registry-complete']);
  });
  it('[INVARIANT] registered vocabulary with differing members fails registry-complete', () => {
    const input: ScanInput = { ...clean, registries: { ...clean.registries, vocabularies: reg('vocabularies', [{ name: 'status', members: ['active', 'blocked', 'open'] }]) } };
    assert.deepEqual(gates(input), ['registry-complete']);
  });
  it('[INVARIANT] unregistered codec discriminant fails registry-complete', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/c.ts', text: `export const c = defineCodec({ name: 'rec', discriminant: 'rec.v1', keys: ['kind'], parse: (r) => r });\n` }])), ['registry-complete']);
  });
  it('[INVARIANT] second enum with the same members fails one-representation', () => {
    const input = withSource([{ path: 'src/core/dup.ts', text: `export const state = defineVocabulary('state', ['blocked', 'active'] as const);\n` }]);
    const input2: ScanInput = { ...input, registries: { ...input.registries, vocabularies: reg('vocabularies', [{ name: 'status', members: ['active', 'blocked'] }, { name: 'state', members: ['active', 'blocked'] }]) } };
    assert.deepEqual(gates(input2), ['one-representation']);
  });
  it('[INVARIANT] fake without a port law call fails fakes-run-laws', () => {
    assert.deepEqual(gates(withSource([], [])), ['fakes-run-laws', 'sketch-valid']);
  });
  it('[INVARIANT] unmarked build* export fails derived-marked', () => {
    assert.deepEqual(gates(withSource([{ path: 'src/core/p.ts', text: `export function buildPlan(x: number): number {\n  return x;\n}\n` }])), ['derived-marked']);
  });
  it('[INVARIANT] sketch with missing test witness fails sketch-valid', () => {
    const input: ScanInput = { ...clean, sketchesText: JSON.stringify({ version: 'kit-sketches.v1', entries: [{ shape: 'codec', equations: [{ claim: 'c', class: 'testable', witness: 'test:nope' }] }] }) };
    assert.deepEqual(gates(input), ['sketch-valid']);
  });
  it('[INVARIANT] loss without declared_loss fails sketch-valid', () => {
    const input: ScanInput = { ...clean, sketchesText: JSON.stringify({ version: 'kit-sketches.v1', entries: [{ shape: 'codec', change: { kind: 'loss', declared_loss: [] } }] }) };
    assert.deepEqual(gates(input), ['sketch-valid']);
  });
  it('[INVARIANT] duplicate helpers are reported, not failed', () => {
    const files: SourceFile[] = ['a', 'b', 'c'].map((n) => ({ path: `src/shell/${n}.ts`, text: `function isRecord(x: unknown) { return !!x; }\nexport const ${n} = isRecord;\n` }));
    const all = scanArchitecture(withSource(files));
    assert.deepEqual(gates(withSource(files)), []);
    assert.ok(all.some((v) => v.severity === 'report' && v.message.includes("helper 'isRecord'")));
  });
  it('[INVARIANT] ratchet tolerates baselined violations and flags stale entries', () => {
    const input = withSource([{ path: 'src/core/t.ts', text: `export function f() { throw new Error('x'); }\n` }]);
    const violations = scanArchitecture(input);
    const r = ratchet(violations, [...violations.map(violationKey), 'no-throw-in-core|src/core/gone.ts|throw in core path']);
    assert.deepEqual(r.new_violations, []);
    assert.deepEqual(r.stale_baseline, ['no-throw-in-core|src/core/gone.ts|throw in core path']);
  });
});
