/** Bounded verification planning and runner adapter tests. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { defineContribution } from '../src/contribution.ts';
import { isFailure } from '../src/core/failure.ts';
import { defineLawWitness, type LawWitness, type LawWitnessRun } from '../src/law-witness.ts';
import type { ContributionProjection } from '../src/native-contribution.ts';
import {
  CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
  planContributionVerification,
  registerVerificationPlan,
  VerificationBlockedError,
  type VerificationPlan,
  type VerificationSource,
} from '../src/contribution-verification.ts';

function projection(
  id: string,
  options: { readonly dependsOn?: readonly string[]; readonly references?: readonly string[] } = {},
): ContributionProjection {
  const result = defineContribution({
    id,
    owner: `${id}.owner`,
    ...(options.dependsOn === undefined ? {} : { dependsOn: options.dependsOn }),
    objects: [
      { id: `${id}.object`, kind: 'Type', owner: `${id}.owner` },
      ...(options.references ?? []).map((reference) => ({
        id: `${id}.binding`,
        kind: 'Binding',
        owner: `${id}.owner`,
        references: [reference],
      })),
    ],
  });
  assert.ok(!isFailure(result));
  const { factory: _factory, ...projected } = result;
  return projected;
}

function witness(id: string, run: LawWitnessRun): LawWitness {
  const result = defineLawWitness({ id, run });
  assert.ok(!isFailure(result));
  return result;
}

function source(
  projectionValue: ContributionProjection,
  verification?: VerificationSource['verification'],
): VerificationSource {
  if (verification === undefined) return { projection: projectionValue };
  return { projection: projectionValue, verification };
}

function behaviorCheck(id: string, run: LawWitnessRun, inputs: readonly string[] = []): {
  readonly witness: LawWitness;
  readonly inputs: readonly string[];
} {
  return { witness: witness(id, run), inputs };
}

function issuesOf(value: unknown): readonly { code: string; path: string; message: string }[] {
  assert.ok(isFailure(value));
  const issues = value.context?.['issues'];
  assert.ok(Array.isArray(issues));
  return issues as readonly { code: string; path: string; message: string }[];
}

function selectedContributions(plan: VerificationPlan): readonly string[] {
  return plan.checks
    .filter((check) => check.contributionId !== CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID)
    .map((check) => check.contributionId);
}

describe('contribution verification planning', () => {
  it('[IDENTITY] collection is inert and adds one full-catalog structure check', async () => {
    let prerequisiteCalls = 0;
    let behaviorCalls = 0;
    const prerequisite = {
      witness: witness('verification/prerequisite', () => {
        prerequisiteCalls += 1;
      }),
      inputs: ['input/prerequisite'],
    };
    const check = {
      witness: witness('verification/behavior', () => {
        behaviorCalls += 1;
      }),
      inputs: ['input/check'],
      prerequisites: [prerequisite],
    };
    const entry = source(projection('catalog.entry'), {
      ruleId: 'toy.rule',
      inputs: ['input/rule'],
      complete: true,
      checks: [check],
    });

    const planned = planContributionVerification([entry], { contributions: ['catalog.entry'] });
    assert.ok(!isFailure(planned));
    assert.deepEqual(planned.prerequisites.map((item) => item.id), ['verification/prerequisite']);
    assert.deepEqual(planned.prerequisites[0]?.inputs, ['input/prerequisite']);
    assert.deepEqual(selectedContributions(planned), ['catalog.entry']);
    assert.deepEqual(planned.checks[0]?.inputs, ['input/rule', 'input/check', 'input/prerequisite']);
    assert.deepEqual(planned.checks[0]?.prerequisites, ['verification/prerequisite']);
    assert.equal(planned.checks.at(-1)?.witness.id, CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID);
    assert.deepEqual(planned.selection, {
      mode: 'affected',
      reasons: [],
      contributionIds: ['catalog.entry'],
    });
    assert.deepEqual([prerequisiteCalls, behaviorCalls], [0, 0]);

    const callbacks: LawWitnessRun[] = [];
    const registered = registerVerificationPlan(planned, (_name, run) => {
      callbacks.push(run);
    });
    assert.ok(!isFailure(registered));
    assert.equal(callbacks.length, 3);
    assert.deepEqual(registered.report(), {
      complete: false,
      passed: false,
      results: [
        { id: 'verification/prerequisite', kind: 'prerequisite', status: 'not_run' },
        { id: 'verification/behavior', kind: 'check', status: 'not_run' },
        { id: CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, kind: 'check', status: 'not_run' },
      ],
    });
    assert.deepEqual([prerequisiteCalls, behaviorCalls], [0, 0]);

    for (const run of callbacks) await run();
    assert.deepEqual(registered.report(), {
      complete: true,
      passed: true,
      results: [
        { id: 'verification/prerequisite', kind: 'prerequisite', status: 'passed' },
        { id: 'verification/behavior', kind: 'check', status: 'passed' },
        { id: CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, kind: 'check', status: 'passed' },
      ],
    });
    assert.deepEqual([prerequisiteCalls, behaviorCalls], [1, 1]);
  });

  it('[ORDER] declared changes propagate through dependencies and object references', () => {
    const base = projection('catalog.base');
    const consumer = projection('catalog.consumer', {
      dependsOn: ['catalog.base'],
      references: [`${base.objects[0]?.id ?? 'catalog.base.object'}`],
    });
    const unrelated = projection('catalog.unrelated');
    const sources = [
      source(base, {
        ruleId: 'rule.base',
        inputs: ['input/base'],
        complete: true,
        checks: [behaviorCheck('check/base', () => undefined)],
      }),
      source(consumer, {
        ruleId: 'rule.consumer',
        inputs: [],
        complete: true,
        checks: [behaviorCheck('check/consumer', () => undefined, ['input/consumer'])],
      }),
      source(unrelated, {
        ruleId: 'rule.unrelated',
        inputs: [],
        complete: true,
        checks: [behaviorCheck('check/unrelated', () => undefined)],
      }),
    ];

    const byBase = planContributionVerification(sources, { contributions: ['catalog.base'] });
    assert.ok(!isFailure(byBase));
    assert.equal(byBase.selection.mode, 'affected');
    assert.deepEqual(byBase.selection.contributionIds, ['catalog.base', 'catalog.consumer']);
    assert.deepEqual(selectedContributions(byBase), ['catalog.base', 'catalog.consumer']);

    const byConsumerRule = planContributionVerification(sources, { rules: ['rule.consumer'] });
    assert.ok(!isFailure(byConsumerRule));
    assert.deepEqual(byConsumerRule.selection.contributionIds, ['catalog.consumer']);

    const byBaseInput = planContributionVerification(sources, { inputs: ['input/base'] });
    assert.ok(!isFailure(byBaseInput));
    assert.deepEqual(byBaseInput.selection.contributionIds, ['catalog.base', 'catalog.consumer']);

    const byConsumerInput = planContributionVerification(sources, { inputs: ['input/consumer'] });
    assert.ok(!isFailure(byConsumerInput));
    assert.deepEqual(byConsumerInput.selection.contributionIds, ['catalog.consumer']);
  });

  it('[FAILURE_PRESERVED] unknown and undeclared changes conservatively select the full catalog', () => {
    const first = source(projection('covered.first'), {
      ruleId: 'rule.first',
      inputs: ['input/first'],
      complete: true,
      checks: [behaviorCheck('check/first', () => undefined)],
    });
    const second = source(projection('covered.second'), {
      ruleId: 'rule.second',
      inputs: ['input/second'],
      complete: true,
      checks: [behaviorCheck('check/second', () => undefined)],
    });

    for (const changes of [
      undefined,
      { unknown: true },
      { inputs: ['input/not-declared'] },
      { rules: ['rule/missing'] },
      { contributions: ['catalog/missing'] },
    ] as const) {
      const plan = planContributionVerification([first, second], changes);
      assert.ok(!isFailure(plan));
      assert.equal(plan.selection.mode, 'full', JSON.stringify(changes));
      assert.deepEqual(plan.selection.contributionIds, ['covered.first', 'covered.second']);
      assert.deepEqual(selectedContributions(plan), ['covered.first', 'covered.second']);
      assert.ok(plan.selection.reasons.length > 0, JSON.stringify(changes));
    }
  });

  it('[FAILURE_PRESERVED] incomplete owner coverage blocks affected selection even for empty changes', () => {
    const covered = source(projection('coverage.complete'), {
      ruleId: 'rule.complete',
      inputs: [],
      complete: true,
      checks: [behaviorCheck('check/complete', () => undefined)],
    });
    const incomplete = source(projection('coverage.incomplete'), {
      ruleId: 'rule.incomplete',
      inputs: [],
      checks: [behaviorCheck('check/incomplete', () => undefined)],
    });

    const empty = planContributionVerification([covered, incomplete], {});
    assert.ok(!isFailure(empty));
    assert.equal(empty.selection.mode, 'full');
    assert.deepEqual(selectedContributions(empty), ['coverage.complete', 'coverage.incomplete']);
    assert.ok(empty.selection.reasons.some((reason) => reason.includes('did not declare complete coverage')));

    const knownChange = planContributionVerification([covered, incomplete], { rules: ['rule.complete'] });
    assert.ok(!isFailure(knownChange));
    assert.equal(knownChange.selection.mode, 'full');
    assert.deepEqual(selectedContributions(knownChange), ['coverage.complete', 'coverage.incomplete']);

    const emptyComplete = planContributionVerification([covered], {});
    assert.ok(!isFailure(emptyComplete));
    assert.equal(emptyComplete.selection.mode, 'affected');
    assert.deepEqual(emptyComplete.selection.contributionIds, []);
    assert.deepEqual(emptyComplete.checks.map((check) => check.witness.id), [
      CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
    ]);
  });

  it('[ONE_REPRESENTATION] authored prerequisite object identity controls reuse and ID ownership', () => {
    let calls = 0;
    const sharedWitness = witness('prerequisite/shared', () => {
      calls += 1;
    });
    const shared = { witness: sharedWitness, inputs: ['input/shared'] };
    const first = {
      witness: witness('check/first', () => undefined),
      prerequisites: [shared],
    };
    const second = {
      witness: witness('check/second', () => undefined),
      prerequisites: [shared],
    };
    const plan = planContributionVerification([source(projection('prerequisite.reuse'), {
      ruleId: 'rule.reuse',
      inputs: [],
      complete: true,
      checks: [first, second],
    })]);
    assert.ok(!isFailure(plan));
    assert.deepEqual(plan.prerequisites.map((item) => item.id), ['prerequisite/shared']);
    assert.deepEqual(plan.checks.slice(0, 2).map((check) => check.prerequisites), [
      ['prerequisite/shared'],
      ['prerequisite/shared'],
    ]);
    assert.equal(calls, 0);

    const differentWrapper = { witness: sharedWitness, inputs: ['input/other'] };
    const conflict = planContributionVerification([source(projection('prerequisite.conflict'), {
      ruleId: 'rule.reuse',
      inputs: [],
      complete: true,
      checks: [{
        witness: witness('check/conflict', () => undefined),
        prerequisites: [shared, differentWrapper],
      }],
    })]);
    assert.ok(isFailure(conflict));
    const issues = issuesOf(conflict);
    assert.ok(issues.some((item) => item.code === 'invalid_spec' && item.path.includes('prerequisites[1]')));
  });

  it('[FAILURE_PRESERVED] witness, structure, and malformed metadata conflicts aggregate before planning', () => {
    const duplicate = witness('check/duplicate', () => undefined);
    const reserved = witness(CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, () => undefined);
    const result = planContributionVerification([
      source(projection('metadata.first'), {
        ruleId: 'rule.metadata.first',
        inputs: ['input/first'],
        complete: true,
        checks: [{ witness: duplicate, inputs: ['input/check'] }],
      }),
      source(projection('metadata.second'), {
        ruleId: 'rule.metadata.second',
        inputs: [],
        complete: true,
        checks: [{ witness: duplicate }, { witness: reserved }],
      }),
    ]);
    assert.ok(isFailure(result));
    const issues = issuesOf(result);
    const paths = issues.map((item) => item.path);
    assert.ok(paths.some((path) => path.endsWith('checks[0].witness.id')));
    assert.ok(paths.includes('$.structure.witness.id'));
  });
});

describe('contribution verification runner adapter', () => {
  it('[EFFECT] shared prerequisites execute once and failures block only dependents', async () => {
    let sharedCalls = 0;
    let dependentCalls = 0;
    const shared = {
      witness: witness('runner/shared-failure', () => {
        sharedCalls += 1;
        throw new Error('shared prerequisite failed');
      }),
      inputs: [],
    };
    const first = {
      witness: witness('runner/dependent-first', () => {
        dependentCalls += 1;
      }),
      prerequisites: [shared],
    };
    const second = {
      witness: witness('runner/dependent-second', () => {
        dependentCalls += 1;
      }),
      prerequisites: [shared],
    };
    const independent = behaviorCheck('runner/independent', () => {
      dependentCalls += 1;
    });
    const plan = planContributionVerification([source(projection('runner.shared'), {
      ruleId: 'rule.runner',
      inputs: [],
      complete: true,
      checks: [first, second, independent],
    })]);
    assert.ok(!isFailure(plan));

    const callbacks: LawWitnessRun[] = [];
    const registered = registerVerificationPlan(plan, (_name, run) => {
      callbacks.push(run);
    });
    assert.ok(!isFailure(registered));
    const [sharedRun, firstRun, secondRun, independentRun] = callbacks;
    assert.ok(sharedRun !== undefined && firstRun !== undefined && secondRun !== undefined && independentRun !== undefined);
    const outcomes = await Promise.allSettled([
      sharedRun(),
      firstRun(),
      secondRun(),
      independentRun(),
    ]);
    assert.deepEqual(outcomes.map((outcome) => outcome.status), ['rejected', 'rejected', 'rejected', 'fulfilled']);
    assert.equal(sharedCalls, 1);
    assert.equal(dependentCalls, 1);

    const firstError = outcomes[1];
    assert.ok(firstError.status === 'rejected');
    assert.ok(firstError.reason instanceof VerificationBlockedError);
    assert.deepEqual(firstError.reason.blockedBy, ['runner/shared-failure']);
    const secondError = outcomes[2];
    assert.ok(secondError.status === 'rejected');
    assert.ok(secondError.reason instanceof VerificationBlockedError);
    assert.deepEqual(secondError.reason.blockedBy, ['runner/shared-failure']);

    const statuses = registered.report().results.map((result) => [result.id, result.status, result.blockedBy]);
    assert.deepEqual(statuses, [
      ['runner/shared-failure', 'failed', undefined],
      ['runner/dependent-first', 'blocked', ['runner/shared-failure']],
      ['runner/dependent-second', 'blocked', ['runner/shared-failure']],
      ['runner/independent', 'passed', undefined],
      [CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID, 'not_run', undefined],
    ]);
  });

  it('[ORDER] a blocked check reports only the prerequisite that actually failed', async () => {
    const calls: string[] = [];
    const first = {
      witness: witness('runner/first-prerequisite', () => {
        calls.push('first');
      }),
      inputs: [],
    };
    const failing = {
      witness: witness('runner/second-prerequisite', () => {
        calls.push('second');
        throw new Error('second prerequisite failed');
      }),
      inputs: [],
    };
    const plan = planContributionVerification([source(projection('runner.precise'), {
      ruleId: 'rule.precise',
      inputs: [],
      complete: true,
      checks: [{
        witness: witness('runner/precise-check', () => {
          calls.push('behavior');
        }),
        prerequisites: [first, failing],
      }],
    })]);
    assert.ok(!isFailure(plan));
    const callbacks: LawWitnessRun[] = [];
    const registered = registerVerificationPlan(plan, (_name, run) => callbacks.push(run));
    assert.ok(!isFailure(registered));
    const behavior = callbacks[2];
    assert.ok(behavior !== undefined);
    await assert.rejects(async () => behavior(), (error: unknown) => {
      assert.ok(error instanceof VerificationBlockedError);
      assert.deepEqual(error.blockedBy, ['runner/second-prerequisite']);
      return true;
    });
    assert.deepEqual(calls, ['first', 'second']);
    const blocked = registered.report().results[2];
    assert.ok(blocked !== undefined);
    assert.equal(blocked.status, 'blocked');
    assert.deepEqual(blocked.blockedBy, ['runner/second-prerequisite']);
  });

  it('[IDENTITY] behavior failures are rethrown unchanged and later invocations replace stale pass state', async () => {
    let shouldFail = false;
    const original = new Error('exact behavior failure');
    const plan = planContributionVerification([source(projection('runner.errors'), {
      ruleId: 'rule.errors',
      inputs: [],
      complete: true,
      checks: [{
        witness: witness('runner/rethrow', () => {
          if (shouldFail) throw original;
        }),
      }],
    })]);
    assert.ok(!isFailure(plan));
    const callbacks: LawWitnessRun[] = [];
    const registered = registerVerificationPlan(plan, (_name, run) => callbacks.push(run));
    assert.ok(!isFailure(registered));
    const run = callbacks[0];
    assert.ok(run !== undefined);
    await run();
    assert.equal(registered.report().results[0]?.status, 'passed');
    shouldFail = true;
    let caught: unknown;
    try {
      await run();
      assert.fail('behavior failure was swallowed');
    } catch (error: unknown) {
      caught = error;
    }
    assert.equal(caught, original);
    assert.equal(registered.report().passed, false);
    assert.equal(registered.report().results[0]?.status, 'failed');
  });

  it('[INVARIANT] returned Failure values do not count as passing behavior', async () => {
    const plan = planContributionVerification([source(projection('runner.returned-failure'), {
      ruleId: 'rule.returned-failure',
      inputs: [],
      complete: true,
      checks: [{
        witness: witness('runner/returns-failure', () => undefined),
      }],
    })]);
    assert.ok(!isFailure(plan));
    const callbacks: LawWitnessRun[] = [];
    const registered = registerVerificationPlan(plan, (_name, run) => callbacks.push(run));
    assert.ok(!isFailure(registered));
    assert.equal(registered.report().passed, false);
    assert.equal(registered.report().results[0]?.status, 'not_run');
  });

  it('[IDENTITY] each registration receives independent outcomes', async () => {
    let calls = 0;
    const plan = planContributionVerification([source(projection('runner.reregistration'), {
      ruleId: 'rule.reregistration',
      inputs: [],
      complete: true,
      checks: [behaviorCheck('runner/reregistration', () => {
        calls += 1;
      })],
    })]);
    assert.ok(!isFailure(plan));
    const firstCallbacks: LawWitnessRun[] = [];
    const secondCallbacks: LawWitnessRun[] = [];
    const first = registerVerificationPlan(plan, (_name, run) => firstCallbacks.push(run));
    const second = registerVerificationPlan(plan, (_name, run) => secondCallbacks.push(run));
    assert.ok(!isFailure(first) && !isFailure(second));
    assert.equal(first.report().passed, false);
    assert.equal(second.report().passed, false);
    const firstBehavior = firstCallbacks[0];
    const secondBehavior = secondCallbacks[0];
    assert.ok(firstBehavior !== undefined && secondBehavior !== undefined);
    await firstBehavior();
    assert.equal(first.report().results[0]?.status, 'passed');
    assert.equal(second.report().results[0]?.status, 'not_run');
    await secondBehavior();
    assert.equal(first.report().results[0]?.status, 'passed');
    assert.equal(second.report().results[0]?.status, 'passed');
    const firstStructure = firstCallbacks[1];
    const secondStructure = secondCallbacks[1];
    assert.ok(firstStructure !== undefined && secondStructure !== undefined);
    await firstStructure();
    await secondStructure();
    assert.equal(first.report().passed, true);
    assert.equal(second.report().passed, true);
    assert.equal(calls, 2);
  });

  it('[FAILURE_PRESERVED] a real node:test runner exits nonzero for blocked and failed verification', () => {
    const root = mkdtempSync(join(tmpdir(), 'functorial-contribution-verification-'));
    try {
      const moduleUrl = pathToFileURL(
        new URL('../src/contribution-verification.ts', import.meta.url).pathname,
      ).href;
      const contributionUrl = pathToFileURL(
        new URL('../src/contribution.ts', import.meta.url).pathname,
      ).href;
      const lawWitnessUrl = pathToFileURL(
        new URL('../src/law-witness.ts', import.meta.url).pathname,
      ).href;
      const childTest = join(root, 'negative-verification.test.mjs');
      writeFileSync(childTest, `
import { it } from 'node:test';
import { defineContribution } from ${JSON.stringify(contributionUrl)};
import { defineLawWitness } from ${JSON.stringify(lawWitnessUrl)};
import { planContributionVerification, registerVerificationPlan } from ${JSON.stringify(moduleUrl)};

function witness(id, run) {
  const result = defineLawWitness({ id, run });
  if (result.failure === true) throw new Error(result.message);
  return result;
}
const projected = defineContribution({
  id: 'negative.catalog',
  owner: 'negative.owner',
  objects: [{ id: 'negative.object', kind: 'Type', owner: 'negative.owner' }],
});
if (projected.failure === true) throw new Error(projected.message);
const prerequisite = {
  witness: witness('negative/prerequisite', () => { throw new Error('expected prerequisite failure'); }),
  inputs: [],
};
const plan = planContributionVerification([{
  projection: projected,
  verification: {
    ruleId: 'negative.rule',
    inputs: [],
    complete: true,
    checks: [{
      witness: witness('negative/behavior', () => { throw new Error('unreachable behavior'); }),
      prerequisites: [prerequisite],
    }, {
      witness: witness('negative/returned-failure', () => ({
        failure: true, family: 'toy', code: 'TOY_INVALID', message: 'returned failure',
      })),
    }],
  },
}]);
if (plan.failure === true) throw new Error(plan.message);
const registration = registerVerificationPlan(plan, (name, run) => it(name, run));
if (registration.failure === true) throw new Error(registration.message);
`, 'utf8');

      const childEnvironment = { ...process.env };
      delete childEnvironment['NODE_TEST_CONTEXT'];
      const child = spawnSync(process.execPath, ['--test', childTest], {
        encoding: 'utf8',
        env: childEnvironment,
      });
      const output = `${child.stdout}\n${child.stderr}`;
      assert.notEqual(child.status, 0, output);
      assert.match(output, /test:negative\/prerequisite/u);
      assert.match(output, /expected prerequisite failure/u);
      assert.match(output, /test:negative\/behavior/u);
      assert.match(output, /verification blocked by prerequisites: negative\/prerequisite/u);
      assert.match(output, /test:negative\/returned-failure/u);
      assert.match(output, /returned a Failure value/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
