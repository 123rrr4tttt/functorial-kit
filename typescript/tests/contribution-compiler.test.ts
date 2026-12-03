import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  codecFailures,
  compileNativeContribution,
  composeContributions,
  contributionFailures,
  defineCodec,
  isFailure,
  type Codec,
  type ContributionIssue,
} from '../src/index.ts';
import type { BindingValidation, ProjectedContributionSpec } from '../src/native-contribution.ts';
import type { NativeContributionRule } from '../src/contribution-compiler.ts';
import { checkContributions, syncContributions } from '../src/contribution-sync.ts';

interface Measurement { readonly kind: 'toy.measurement.v1'; readonly value: number }
interface ToyKernel { readonly id: string; readonly transform: (value: number) => number }
interface SemanticSource {
  readonly contributionId: string;
  readonly owner: string;
  readonly typeName: string;
  readonly fieldName: string;
  readonly operationName: string;
  readonly references?: readonly string[];
  readonly dependsOn?: readonly string[];
}
interface ToySource {
  readonly semantic: SemanticSource;
  readonly kernels: readonly ToyKernel[];
}
type MeasurementCodec = Codec<Measurement, 'toy.measurement.v1'>;
type ToyCodecs = readonly [MeasurementCodec];
interface ToyDefinition {
  readonly semantic: SemanticSource;
  readonly kernels: readonly ToyKernel[];
  readonly kernelObjectIds: readonly string[];
  readonly codec: MeasurementCodec;
}
interface ToyContext {
  readonly owner: string;
  readonly journal: number[];
}
interface ToyBinding {
  readonly owner: string;
  readonly typeName: string;
  readonly fieldName: string;
  readonly operationName: string;
  readonly codec: MeasurementCodec;
  execute(value: Measurement): Measurement;
}

const measurementCodec = defineCodec<Measurement, 'toy.measurement.v1'>({
  name: 'ToyMeasurementCodec',
  discriminant: 'toy.measurement.v1',
  keys: ['kind', 'value'],
  parse: (raw) => typeof raw['value'] === 'number'
    ? { kind: 'toy.measurement.v1', value: raw['value'] }
    : codecFailures.fail('CODEC_INVALID_FIELD', 'measurement value must be a number'),
});
const increment = Object.freeze({
  id: 'increment',
  transform: (value: number): number => value + 1,
});
const double = Object.freeze({
  id: 'double',
  transform: (value: number): number => value * 2,
});
const semanticA = Object.freeze({
  contributionId: 'toy.pipeline.a',
  owner: 'toy.maintainer.a',
  typeName: 'toy.Measurement',
  fieldName: 'toy.measurement.value',
  operationName: 'toy.pipeline.a.run',
});
const semanticB = Object.freeze({
  contributionId: 'toy.pipeline.b',
  owner: 'toy.maintainer.b',
  typeName: 'toy.Reading',
  fieldName: 'toy.reading.value',
  operationName: 'toy.pipeline.b.run',
});
const incrementThenDouble = Object.freeze({
  semantic: semanticA,
  kernels: Object.freeze([increment, double]),
});
const doubleThenIncrement = Object.freeze({
  semantic: semanticB,
  kernels: Object.freeze([double, increment]),
});
const toyCodecs = Object.freeze([measurementCodec] as const);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidSemantic(semantic: SemanticSource): readonly ContributionIssue[] {
  const issues: ContributionIssue[] = [];
  const fields = [
    ['contributionId', semantic.contributionId],
    ['owner', semantic.owner],
    ['typeName', semantic.typeName],
    ['fieldName', semantic.fieldName],
    ['operationName', semantic.operationName],
  ] as const;
  for (const [name, value] of fields) {
    if (typeof value !== 'string' || value.length === 0) {
      issues.push({ code: 'invalid_spec', path: `$.semantic.${name}`, message: 'must be a non-empty string' });
    }
  }
  return issues;
}

function isToyBinding(value: unknown): value is ToyBinding {
  if (!isRecord(value)) return false;
  return typeof value['owner'] === 'string'
    && typeof value['typeName'] === 'string'
    && typeof value['fieldName'] === 'string'
    && typeof value['operationName'] === 'string'
    && isRecord(value['codec'])
    && typeof value['execute'] === 'function';
}

function validateToyBinding(definition: ToyDefinition, candidate: unknown): BindingValidation<ToyBinding> {
  if (!isToyBinding(candidate)) {
    return { ok: false, issues: [{ path: '$.binding', message: 'must contain the native measurement operation' }] };
  }
  const issues = [
    ...(candidate.owner !== definition.semantic.owner
      ? [{ path: '$.binding.owner', message: 'wrong runtime authority' }]
      : []),
    ...(candidate.typeName !== definition.semantic.typeName
      ? [{ path: '$.binding.typeName', message: 'wrong native Type' }]
      : []),
    ...(candidate.fieldName !== definition.semantic.fieldName
      ? [{ path: '$.binding.fieldName', message: 'wrong native Field' }]
      : []),
    ...(candidate.operationName !== definition.semantic.operationName
      ? [{ path: '$.binding.operationName', message: 'wrong native operation' }]
      : []),
    ...(candidate.codec !== definition.codec
      ? [{ path: '$.binding.codec', message: 'wrong native codec' }]
      : []),
  ];
  return issues.length === 0
    ? { ok: true, binding: candidate }
    : { ok: false, issues };
}

const calls: string[] = [];
const toyRule: NativeContributionRule<ToySource, ToyDefinition, ToyContext, ToyBinding, ToyCodecs> = {
  lower(source) {
    calls.push('lower');
    const issues = invalidSemantic(source.semantic);
    if (issues.length > 0) {
      return contributionFailures.fail('CONTRIBUTION_INVALID', 'toy semantic source is invalid', { issues });
    }
    return {
      semantic: source.semantic,
      kernels: source.kernels,
      kernelObjectIds: source.kernels.map((kernel) => `${source.semantic.operationName}:${kernel.id}`),
      codec: measurementCodec,
    };
  },
  project(definition): ProjectedContributionSpec<ToyCodecs> {
    calls.push('project');
    return {
      id: definition.semantic.contributionId,
      owner: definition.semantic.owner,
      ...(definition.semantic.dependsOn === undefined
        ? {}
        : { dependsOn: definition.semantic.dependsOn }),
      codecs: toyCodecs,
      objects: [
        { id: definition.semantic.typeName, kind: 'Type', owner: definition.semantic.owner },
        {
          id: definition.semantic.fieldName,
          kind: 'Field',
          owner: definition.semantic.owner,
          references: [definition.semantic.typeName],
        },
        {
          id: definition.semantic.operationName,
          kind: 'Operation',
          owner: definition.semantic.owner,
          references: [definition.semantic.fieldName, ...definition.semantic.references ?? []],
        },
        ...definition.kernelObjectIds.map((id, index) => ({
          id,
          kind: 'Kernel',
          owner: definition.semantic.owner,
          references: [definition.semantic.operationName],
        })),
      ],
    };
  },
  assemble(definition, context): ToyBinding {
    calls.push('assemble');
    return {
      owner: context.owner,
      typeName: definition.semantic.typeName,
      fieldName: definition.semantic.fieldName,
      operationName: definition.semantic.operationName,
      codec: definition.codec,
      execute(value) {
        context.journal.push(value.value);
        return {
          kind: 'toy.measurement.v1',
          value: definition.kernels.reduce((result, kernel) => kernel.transform(result), value.value),
        };
      },
    };
  },
  validateBinding(definition, candidate) {
    calls.push('validate');
    return validateToyBinding(definition, candidate);
  },
};

test('one reusable rule lowers two semantic sources through the native boundary', () => {
  calls.length = 0;
  const first = compileNativeContribution(incrementThenDouble, toyRule);
  const second = compileNativeContribution(doubleThenIncrement, toyRule);
  assert.ok(!isFailure(first));
  assert.ok(!isFailure(second));
  assert.equal(first.definition.semantic, semanticA);
  assert.equal(first.definition.kernels, incrementThenDouble.kernels);
  assert.equal(second.definition.semantic, semanticB);
  assert.equal(second.definition.kernels, doubleThenIncrement.kernels);
  assert.deepEqual(first.projection.objects.map((object) => [object.kind, object.id]), [
    ['Type', 'toy.Measurement'],
    ['Field', 'toy.measurement.value'],
    ['Operation', 'toy.pipeline.a.run'],
    ['Kernel', 'toy.pipeline.a.run:increment'],
    ['Kernel', 'toy.pipeline.a.run:double'],
  ]);
  assert.deepEqual(second.projection.objects.slice(3).map((object) => object.id), [
    'toy.pipeline.b.run:double',
    'toy.pipeline.b.run:increment',
  ]);
  assert.deepEqual(calls, ['lower', 'project', 'lower', 'project']);
});

test('explicit kernel order is preserved and the same kernels do not commute', () => {
  calls.length = 0;
  const first = compileNativeContribution(incrementThenDouble, toyRule);
  const second = compileNativeContribution(doubleThenIncrement, toyRule);
  assert.ok(!isFailure(first));
  assert.ok(!isFailure(second));
  const firstJournal: number[] = [];
  const secondJournal: number[] = [];
  const firstBinding = first.assemble({ owner: semanticA.owner, journal: firstJournal });
  const secondBinding = second.assemble({ owner: semanticB.owner, journal: secondJournal });
  assert.ok(!isFailure(firstBinding));
  assert.ok(!isFailure(secondBinding));
  const firstResult = firstBinding.execute({ kind: 'toy.measurement.v1', value: 3 });
  const secondResult = secondBinding.execute({ kind: 'toy.measurement.v1', value: 3 });
  assert.deepEqual(firstResult, { kind: 'toy.measurement.v1', value: 8 });
  assert.deepEqual(secondResult, { kind: 'toy.measurement.v1', value: 7 });
  assert.deepEqual(firstJournal, [3]);
  assert.deepEqual(secondJournal, [3]);
  assert.deepEqual(calls, [
    'lower', 'project', 'lower', 'project',
    'assemble', 'validate', 'assemble', 'validate',
  ]);
});

test('semantic source changes propagate from one rule to projection and binding', () => {
  const changedSource: ToySource = {
    semantic: {
      ...semanticA,
      contributionId: 'toy.pipeline.a.revised',
      typeName: 'toy.RevisedMeasurement',
      fieldName: 'toy.revised.value',
      operationName: 'toy.pipeline.a.revised.run',
    },
    kernels: incrementThenDouble.kernels,
  };
  const result = compileNativeContribution(changedSource, toyRule);
  assert.ok(!isFailure(result));
  assert.deepEqual(result.projection.objects.slice(0, 3).map((object) => object.id), [
    'toy.RevisedMeasurement', 'toy.revised.value', 'toy.pipeline.a.revised.run',
  ]);
  const binding = result.assemble({
    owner: changedSource.semantic.owner,
    journal: [],
  });
  assert.ok(!isFailure(binding));
  assert.equal(binding.typeName, changedSource.semantic.typeName);
  assert.equal(binding.fieldName, changedSource.semantic.fieldName);
  assert.equal(binding.operationName, changedSource.semantic.operationName);
});

test('compile validates rule callables before invoking lower exactly once', () => {
  calls.length = 0;
  const invalidRule = { ...toyRule };
  assert.equal(Reflect.set(invalidRule, 'assemble', null), true);
  const result = compileNativeContribution(incrementThenDouble, invalidRule);
  assert.ok(isFailure(result));
  assert.equal(result.code, 'CONTRIBUTION_INVALID');
  assert.deepEqual(result.context?.['issues'], [{
    code: 'invalid_spec',
    path: '$.rule.assemble',
    message: 'must be a callable function',
  }]);
  assert.deepEqual(calls, []);
});

test('lowering failures are returned unchanged before project and assembly callbacks', () => {
  calls.length = 0;
  const failure = contributionFailures.fail('CONTRIBUTION_INVALID', 'toy semantic source is invalid', {
    issues: [{ code: 'invalid_spec', path: '$.semantic.typeName', message: 'must be a non-empty string' }],
  });
  const failingLowerRule = { ...toyRule, lower: () => failure };
  const result = compileNativeContribution(incrementThenDouble, failingLowerRule);
  assert.equal(result, failure);
  assert.deepEqual(calls, []);
});

test('assembly failures and binding mismatches are propagated through one compiled entry', () => {
  calls.length = 0;
  const assemblyFailure = contributionFailures.fail('CONTRIBUTION_INVALID', 'toy runtime is unavailable');
  const failingAssemblyRule = { ...toyRule, assemble: () => assemblyFailure };
  const unavailable = compileNativeContribution(incrementThenDouble, failingAssemblyRule);
  assert.ok(!isFailure(unavailable));
  const unavailableBinding = unavailable.assemble({ owner: semanticA.owner, journal: [] });
  assert.equal(unavailableBinding, assemblyFailure);

  calls.length = 0;
  const compiled = compileNativeContribution(incrementThenDouble, toyRule);
  assert.ok(!isFailure(compiled));
  const mismatch = compiled.assemble({ owner: 'toy.other.owner', journal: [] });
  assert.ok(isFailure(mismatch));
  assert.equal(mismatch.code, 'CONTRIBUTION_INVALID');
  assert.deepEqual(mismatch.context?.['issues'], [{
    code: 'binding_mismatch',
    path: '$.binding.owner',
    message: 'wrong runtime authority',
  }]);
  assert.deepEqual(calls, ['lower', 'project', 'assemble', 'validate']);
});

test('catalog composition rejects missing and duplicate dependencies', () => {
  const base = compileNativeContribution(incrementThenDouble, toyRule);
  assert.ok(!isFailure(base));
  const dependentSource: ToySource = {
    semantic: {
      ...semanticB,
      contributionId: 'toy.dependent',
      dependsOn: ['toy.pipeline.a'],
      references: ['toy.measurement.value'],
    },
    kernels: doubleThenIncrement.kernels,
  };
  const dependent = compileNativeContribution(dependentSource, toyRule);
  assert.ok(!isFailure(dependent));
  assert.ok(isFailure(composeContributions([dependent.projection])));
  assert.ok(!isFailure(composeContributions([base.projection, dependent.projection])), JSON.stringify(composeContributions([base.projection, dependent.projection])));

  const duplicateDependencySource: ToySource = {
    ...dependentSource,
    semantic: {
      ...dependentSource.semantic,
      contributionId: 'toy.duplicate-dependency',
      dependsOn: ['toy.pipeline.a', 'toy.pipeline.a'],
    },
  };
  const duplicateDependency = compileNativeContribution(duplicateDependencySource, toyRule);
  assert.ok(!isFailure(duplicateDependency));
  const duplicate = composeContributions([base.projection, duplicateDependency.projection]);
  assert.ok(isFailure(duplicate));
  const issues = duplicate.context?.['issues'];
  assert.ok(Array.isArray(issues));
  assert.ok(issues.some((issue) => issue.code === 'invalid_spec' && issue.path.includes('dependsOn')));
});

test('compiled projections stay inert and synchronize idempotently until drift', () => {
  calls.length = 0;
  const compiled = compileNativeContribution(incrementThenDouble, toyRule);
  assert.ok(!isFailure(compiled));
  const composed = composeContributions([compiled.projection]);
  assert.ok(!isFailure(composed), JSON.stringify(composed));
  const root = mkdtempSync(join(tmpdir(), 'functorial-compiler-'));
  try {
    const firstSync = syncContributions({ contributions: [compiled.projection] }, root);
    assert.equal(firstSync.ok, true);
    const firstCheck = checkContributions({ contributions: [compiled.projection] }, root);
    assert.equal(firstCheck.ok, true);
    assert.deepEqual(firstCheck.changedPaths, []);
    const secondSync = syncContributions({ contributions: [compiled.projection] }, root);
    assert.equal(secondSync.ok, true);
    assert.deepEqual(secondSync.changedPaths, []);
    assert.deepEqual(calls, ['lower', 'project']);

    const codecPath = join(root, 'registries', 'codecs.json');
    const generated = readFileSync(codecPath, 'utf8');
    writeFileSync(codecPath, generated.replaceAll('toy.measurement.v1', 'toy.drifted.v1'));
    const drift = checkContributions({ contributions: [compiled.projection] }, root);
    assert.equal(drift.ok, false);
    assert.equal(readFileSync(codecPath, 'utf8'), generated.replaceAll('toy.measurement.v1', 'toy.drifted.v1'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// These assertions are checked by the normal TypeScript typecheck.
function compilerTypeBoundary() {
  const result = compileNativeContribution(incrementThenDouble, toyRule);
  if (isFailure(result)) return;
  // @ts-expect-error the semantic Source remains associated with its rule
  compileNativeContribution(7, toyRule);
  // @ts-expect-error the runtime journal is required by the compiled Context
  result.assemble({ owner: semanticA.owner });
  // @ts-expect-error the owner remains a string in the compiled Context
  result.assemble({ owner: 7, journal: [] });
  const binding = result.assemble({ owner: semanticA.owner, journal: [] });
  // @ts-expect-error Measurement's value remains typed through the compiled Binding
  binding.execute({ kind: 'toy.measurement.v1', value: '3' });
  // @ts-expect-error the operation still returns a Measurement
  const wrongResult: { kind: 'toy.other.v1'; value: number } = binding.execute({
    kind: 'toy.measurement.v1', value: 3,
  });
  void wrongResult;
}
void compilerTypeBoundary;


test('compiled typed construction does not require a redundant validator', () => {
  const native = compileNativeContribution(4, {
    lower: (factor: number) => ({ factor }),
    project: () => ({ id: 'multiply' }),
    assemble: (definition, value: number) => value * definition.factor,
  });
  assert.ok(!isFailure(native));
  assert.equal(native.assemble(6), 24);
});
