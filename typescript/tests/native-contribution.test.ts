import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codecFailures, defineCodec, isFailure, type Codec } from '../src/index.ts';
import { composeContributions, contributionFailures, defineContribution } from '../src/contribution.ts';
import { defineNativeContribution, type BindingValidation, type ProjectedContributionSpec } from '../src/native-contribution.ts';
import { checkContributions, syncContributions } from '../src/contribution-sync.ts';

// A complete small domain: native value, Field, writer permission and operation.
interface Evidence { readonly kind: 'evidence.v1'; readonly text: string }
interface Writer { readonly owner: string; write(value: Evidence): void }
interface Definition {
  readonly id: string;
  readonly field: string;
  readonly owner: string;
  readonly operation: string;
  readonly codec: Codec<Evidence, 'evidence.v1'>;
}
interface Binding {
  readonly field: string;
  readonly operation: string;
  readonly codec: Definition['codec'];
  readonly writer: Writer;
  readonly execute: (value: Evidence) => void;
}
const definition: Definition = Object.freeze({
  id: 'evidence', field: 'evidence.field', owner: 'evidence.writer', operation: 'record',
  codec: defineCodec<Evidence, 'evidence.v1'>({
    name: 'EvidenceCodec', discriminant: 'evidence.v1', keys: ['kind', 'text'],
    parse: (raw) => typeof raw['text'] === 'string'
      ? { kind: 'evidence.v1', text: raw['text'] }
      : codecFailures.fail('CODEC_INVALID_FIELD', 'text must be a string'),
  }),
});
function validateBinding(d: Definition, value: unknown): BindingValidation<Binding> {
  if (typeof value !== 'object' || value === null || !('writer' in value)
    || typeof value.writer !== 'object' || value.writer === null
    || !('write' in value.writer) || typeof value.writer.write !== 'function'
    || !('execute' in value) || typeof value.execute !== 'function') {
    return { ok: false, issues: [{ path: 'binding', message: 'missing native writer or operation' }] };
  }
  const binding = value as Binding;
  const issues = [
    ...(binding.field !== d.field ? [{ path: 'field', message: 'wrong Field' }] : []),
    ...(binding.operation !== d.operation ? [{ path: 'operation', message: 'wrong operation' }] : []),
    ...(binding.codec !== d.codec ? [{ path: 'codec', message: 'wrong native codec' }] : []),
    ...(binding.writer.owner !== d.owner ? [{ path: 'writer.owner', message: 'wrong writer authority' }] : []),
  ];
  return issues.length ? { ok: false, issues } : { ok: true, binding };
}
function native(d: Definition, calls: string[], wrongOperation = false) {
  return defineNativeContribution({
    definition: d,
    project: (value) => ({
      id: value.id, owner: value.owner,
      codecs: [value.codec], ports: [{ name: value.owner }],
      objects: [
        { id: value.field, kind: 'Field', owner: value.owner },
        { id: value.operation, kind: 'Operation', owner: value.owner, references: [value.field] },
      ],
    }),
    assemble: (value, writer: Writer): Binding => {
      calls.push('assemble');
      return { field: value.field, operation: wrongOperation ? 'wrong' : value.operation,
        codec: value.codec, writer, execute: (evidence) => writer.write(evidence) };
    },
    validateBinding: (value, binding) => {
      calls.push('validate');
      return validateBinding(value, binding);
    },
  });
}

test('fresh domain registers once, projects inertly and explicitly assembles its native operation', () => {
  const calls: string[] = [];
  const entry = native(definition, calls);
  assert.ok(!isFailure(entry));
  const entries = [entry] as const;
  const catalog = { contributions: entries.map((item) => item.projection) };
  const composed = composeContributions(catalog.contributions);
  assert.ok(!isFailure(composed));
  assert.deepEqual(composed.objects.map((item) => item.id), [definition.field, definition.operation]);
  assert.deepEqual(composed.assemble(undefined as never), []);
  const root = mkdtempSync(join(tmpdir(), 'kit-native-'));
  try {
    assert.equal(syncContributions(catalog, root).ok, true);
    assert.equal(checkContributions(catalog, root).ok, true);
    assert.deepEqual(syncContributions(catalog, root).changedPaths, []);
    assert.deepEqual([...calls], []);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const writer: Writer = { owner: definition.owner, write: (value) => calls.push(value.text) };
  const binding = entry.assemble(writer);
  assert.ok(!isFailure(binding));
  assert.deepEqual([...calls], ['assemble', 'validate']);
  binding.execute({ kind: 'evidence.v1', text: 'written' });
  assert.deepEqual([...calls], ['assemble', 'validate', 'written']);
});

test('one authoritative Field/operation change reaches projection and binding', () => {
  const changed = { ...definition, field: 'evidence.revised.field', operation: 'record.revised' };
  const entry = native(changed, []);
  assert.ok(!isFailure(entry));
  assert.equal(entry.projection.objects[0]?.id, changed.field);
  assert.deepEqual(entry.projection.objects[1]?.references, [changed.field]);
  const binding = entry.assemble({ owner: changed.owner, write() {} });
  assert.ok(!isFailure(binding));
  assert.equal(binding.field, changed.field);
  assert.equal(binding.operation, changed.operation);
});

test('native assembly rejects operation drift and wrong writer before exposing execution', () => {
  const calls: string[] = [];
  const entry = native(definition, calls, true);
  assert.ok(!isFailure(entry));
  assert.ok(!isFailure(composeContributions([entry.projection])));
  const result = entry.assemble({ owner: 'unauthorized.writer', write: () => calls.push('forbidden') });
  assert.ok(isFailure(result));
  assert.equal(result.code, 'CONTRIBUTION_INVALID');
  assert.deepEqual(result.context?.['issues'], [
    { code: 'binding_mismatch', path: 'operation', message: 'wrong operation' },
    { code: 'binding_mismatch', path: 'writer.owner', message: 'wrong writer authority' },
  ]);
  assert.deepEqual([...calls], ['assemble', 'validate']);
  assert.ok(isFailure(definition.codec.parse({ kind: 'evidence.v1', text: 42 })));
});

test('runtime factory injection is rejected even if TypeScript was bypassed', () => {
  const projected = { id: 'bad', owner: 'owner', factory: undefined };
  const result = defineNativeContribution({
    definition: {}, project: () => projected as unknown as ProjectedContributionSpec,
    assemble: () => 1, validateBinding: () => ({ ok: true, binding: 1 }),
  });
  assert.ok(isFailure(result));
});

test('pure projection validation returns its structured failure without assembly', () => {
  let assembled = false;
  const failure = contributionFailures.fail('CONTRIBUTION_INVALID', 'native definition is inconsistent');
  const result = defineNativeContribution({
    definition: {}, project: () => failure,
    assemble: () => { assembled = true; return 1; },
    validateBinding: () => ({ ok: true, binding: 1 }),
  });
  assert.equal(result, failure);
  assert.equal(assembled, false);
});

test('native projections resolve dependencies at whole-catalog composition, not one entry at a time', () => {
  const entry = defineNativeContribution({
    definition: 'dependent',
    project: (id) => ({ id, owner: 'writer', dependsOn: ['base'],
      objects: [{ id: 'dependent.field', kind: 'Field', owner: 'writer', references: ['base.type'] }] }),
    assemble: () => 1,
    validateBinding: (_definition, value) => value === 1
      ? { ok: true, binding: 1 }
      : { ok: false, issues: [{ path: 'binding', message: 'wrong binding' }] },
  });
  assert.ok(!isFailure(entry));
  assert.ok(isFailure(composeContributions([entry.projection])));
  const base = defineContribution({ id: 'base', owner: 'writer',
    objects: [{ id: 'base.type', kind: 'Type', owner: 'writer' }] });
  assert.ok(!isFailure(composeContributions([base, entry.projection])));
});


interface Count { readonly kind: 'count.v1'; readonly count: number }
const countCodec = defineCodec<Count, 'count.v1'>({
  name: 'CountCodec', discriminant: 'count.v1', keys: ['kind', 'count'],
  parse: (raw) => typeof raw['count'] === 'number'
    ? { kind: 'count.v1', count: raw['count'] }
    : codecFailures.fail('CODEC_INVALID_FIELD', 'count must be a number'),
});
type MultiCodecs = readonly [
  Codec<Evidence, 'evidence.v1'>,
  Codec<Count, 'count.v1'>,
];
interface MultiDefinition { readonly codecs: MultiCodecs }
interface MultiContext { readonly owner: string }
interface MultiBinding {
  readonly evidenceCodec: Codec<Evidence, 'evidence.v1'>;
  readonly countCodec: Codec<Count, 'count.v1'>;
}
const multiDefinition: MultiDefinition = Object.freeze({ codecs: [definition.codec, countCodec] as const });

test('one native contribution registers heterogeneous codecs while keeping exact binding types', () => {
  const entry = defineNativeContribution({
    definition: multiDefinition,
    project: (value): ProjectedContributionSpec<MultiCodecs> => ({
      id: 'multi.native', owner: 'multi-team', codecs: value.codecs,
      ports: [{ name: 'multi-team' }],
    }),
    assemble: (value, context: MultiContext): MultiBinding => ({
      evidenceCodec: value.codecs[0], countCodec: value.codecs[1],
    }),
    validateBinding: (value, candidate): BindingValidation<MultiBinding> => {
      if (typeof candidate !== 'object' || candidate === null) {
        return { ok: false, issues: [{ path: 'binding', message: 'wrong binding' }] };
      }
      const binding = candidate as MultiBinding;
      return binding.evidenceCodec === value.codecs[0] && binding.countCodec === value.codecs[1]
        ? { ok: true, binding }
        : { ok: false, issues: [{ path: 'codecs', message: 'wrong native codecs' }] };
    },
  });
  assert.ok(!isFailure(entry));
  const composed = composeContributions([entry.projection]);
  assert.ok(!isFailure(composed));
  assert.deepEqual(composed.registries.codecs.entries, [
    { name: 'EvidenceCodec', discriminant: 'evidence.v1' },
    { name: 'CountCodec', discriminant: 'count.v1' },
  ]);
  const binding = entry.assemble({ owner: 'multi-team' });
  assert.ok(!isFailure(binding));
  const evidence = binding.evidenceCodec.parse({ kind: 'evidence.v1', text: 'exact' });
  const count = binding.countCodec.parse({ kind: 'count.v1', count: 7 });
  assert.ok(!isFailure(evidence));
  assert.ok(!isFailure(count));
  assert.deepEqual(evidence, { kind: 'evidence.v1', text: 'exact' });
  assert.equal(count.count, 7);
});

test('assembly failure is returned unchanged before binding validation', () => {
  const failure = contributionFailures.fail('CONTRIBUTION_INVALID', 'native assembly is unavailable');
  const calls: string[] = [];
  const entry = defineNativeContribution({
    definition: {}, project: () => ({ id: 'failure', owner: 'owner' }),
    assemble: () => {
      calls.push('assemble');
      return failure;
    },
    validateBinding: () => {
      calls.push('validate');
      return { ok: true, binding: {} };
    },
  });
  assert.ok(!isFailure(entry));
  const result = entry.assemble({});
  assert.equal(result, failure);
  assert.deepEqual(calls, ['assemble']);
});

// Compile-time negative examples are checked by the normal kit typecheck.
function typeBoundary() {
  const entry = native(definition, []);
  if (isFailure(entry)) return;
  // @ts-expect-error a writer capability is required
  entry.assemble({ owner: definition.owner });
  // @ts-expect-error Evidence's payload stays typed through the native codec
  const wrong: Evidence = { kind: 'evidence.v1', text: 42 };
  void wrong;
  // @ts-expect-error reversing codecs violates the exact native tuple
  const reversed: MultiCodecs = [countCodec, definition.codec];
  void reversed;
  const wrongProjection: ProjectedContributionSpec<MultiCodecs> = {
    id: 'wrong', owner: 'multi-team',
    // @ts-expect-error a heterogeneous projection cannot erase its payload order
    codecs: [countCodec, definition.codec],
  };
  void wrongProjection;
  const composed = composeContributions([entry.projection]);
  if (isFailure(composed)) return;
  const registryCodec = composed.registries.codecs.entries[0];
  if (registryCodec === undefined) return;
  // @ts-expect-error composed registries expose identity metadata, not an erased serializer
  registryCodec.serialize({ kind: 'evidence.v1', text: 'wrong boundary' });
}
void typeBoundary;


test('typed internal assembly needs neither owner labels nor a duplicate binding validator', () => {
  const definition = { factor: 3 };
  const native = defineNativeContribution({
    definition,
    project: () => ({ id: 'scale', objects: [{ id: 'scale.value', kind: 'Value' }] }),
    assemble: (d, value: number) => ({ definition: d, result: value * d.factor }),
  });
  assert.ok(!isFailure(native));
  const composed = composeContributions([native.projection]);
  assert.ok(!isFailure(composed));
  const binding = native.assemble(7);
  assert.ok(!isFailure(binding));
  assert.equal(binding.definition, definition);
  assert.equal(binding.result, 21);
});
