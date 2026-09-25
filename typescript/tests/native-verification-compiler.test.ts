import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileNativeContribution,
  contributionFailures,
  isFailure,
  planContributionVerification,
  registerVerificationPlan,
  type LawWitnessRun,
  type NativeContributionRule,
} from '../src/index.ts';

interface Source {
  readonly id: string;
  readonly field: string;
  readonly owner: string;
  readonly kernel: (value: number) => number;
  readonly example: { readonly input: number; readonly expected: number };
}
interface Context { readonly writer: string }
interface Binding { readonly field: string; readonly writer: string; readonly run: (value: number) => number }

function rule(events: string[]): NativeContributionRule<Source, Source, Context, Binding> {
  return {
    lower(source) { events.push('lower'); return source; },
    project(definition) {
      return {
        id: definition.id,
        owner: definition.owner,
        objects: [{ id: definition.field, kind: 'Field', owner: definition.owner }],
      };
    },
    assemble(definition, context) {
      events.push('assemble');
      return { field: definition.field, writer: context.writer, run: definition.kernel };
    },
    validateBinding(definition, candidate) {
      if (typeof candidate !== 'object' || candidate === null
        || !('field' in candidate) || candidate.field !== definition.field
        || !('writer' in candidate) || candidate.writer !== definition.owner
        || !('run' in candidate) || candidate.run !== definition.kernel) {
        return { ok: false, issues: [{ path: '$.binding', message: 'crossed Field, writer or kernel' }] };
      }
      return { ok: true, binding: { field: definition.field, writer: definition.owner, run: definition.kernel } };
    },
    verification(definition, native) {
      assert.equal(native.definition, definition);
      return {
        ruleId: 'toy.transform',
        inputs: ['toy/rule.ts', definition.id],
        complete: true,
        checks: [{
          witness: {
            id: `${definition.id}:example`,
            run() {
              const binding = native.assemble({ writer: definition.owner });
              assert.ok(!isFailure(binding));
              assert.equal(binding.field, definition.field);
              // An authored semantic example is independent of projection and assembly.
              assert.equal(binding.run(definition.example.input), definition.example.expected);
              const crossed = native.assemble({ writer: 'unauthorized' });
              assert.ok(isFailure(crossed));
            },
          },
        }],
      };
    },
  };
}

test('compiler derives fresh verification and assembly from each native source without eager execution', async () => {
  const events: string[] = [];
  const first = compileNativeContribution({
    id: 'toy.first', field: 'field:first', owner: 'writer:first', kernel: (x) => (x + 1) * 2,
    example: { input: 2, expected: 6 },
  }, rule(events));
  const second = compileNativeContribution({
    id: 'toy.second', field: 'field:second', owner: 'writer:second', kernel: (x) => x * 2 + 1,
    example: { input: 2, expected: 5 },
  }, rule(events));
  assert.ok(!isFailure(first) && !isFailure(second));
  assert.deepEqual(events, ['lower', 'lower']);
  const plan = planContributionVerification([first, second]);
  assert.ok(!isFailure(plan));
  const callbacks: LawWitnessRun[] = [];
  const registered = registerVerificationPlan(plan, (_name, run) => callbacks.push(run));
  assert.ok(!isFailure(registered));
  assert.equal(registered.report().passed, false);
  assert.deepEqual(events, ['lower', 'lower']);
  for (const run of callbacks) await run();
  assert.equal(registered.report().passed, true);
  assert.equal(events.filter((event) => event === 'assemble').length, 4);
});

test('verification construction failure propagates without exposing an executable contribution', () => {
  const events: string[] = [];
  const rejected = contributionFailures.fail('CONTRIBUTION_INVALID', 'missing independent oracle');
  const result = compileNativeContribution({
    id: 'toy.bad', field: 'field:bad', owner: 'writer:bad', kernel: (x) => x,
    example: { input: 2, expected: 2 },
  }, { ...rule(events), verification: () => rejected });
  assert.equal(result, rejected);
  assert.deepEqual(events, ['lower']);
});
