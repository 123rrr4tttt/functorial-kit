/** Callable law witness contract and Node runner integration. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isFailure } from '../src/core/failure.ts';
import {
  defineLawWitness,
  lawWitnessReference,
  registerLawWitnesses,
} from '../src/law-witness.ts';

function issuesOf(value: unknown): readonly { code: string; path: string }[] {
  assert.ok(isFailure(value));
  const issues = value.context?.['issues'];
  assert.ok(Array.isArray(issues));
  return issues as readonly { code: string; path: string }[];
}

describe('callable law witnesses', () => {
  it('[IDENTITY] declaration and reference derivation do not execute the witness', () => {
    let calls = 0;
    const witness = defineLawWitness({
      id: 'counter/read-idempotent',
      run: () => { calls += 1; },
    });
    assert.ok(!isFailure(witness));
    assert.equal(calls, 0);
    assert.equal(lawWitnessReference(witness), 'test:counter/read-idempotent');
    assert.equal(calls, 0);

    const names: string[] = [];
    const registered = registerLawWitnesses([witness], (name) => names.push(name));
    assert.ok(!isFailure(registered));
    assert.deepEqual(registered, { registered: 1 });
    assert.deepEqual(names, ['test:counter/read-idempotent']);
    assert.equal(calls, 0);
  });

  it('[INVARIANT] a comment or string mentioning run cannot replace the callable', () => {
    const declared = defineLawWitness({
      id: 'comment-only',
      comment: 'run: () => assert.ok(true)',
    });
    assert.ok(isFailure(declared));
    assert.deepEqual(issuesOf(declared).map(({ code }) => code), ['missing_callable']);
  });

  it('[FAILURE_PRESERVED] missing callables and duplicate IDs aggregate before registration', () => {
    const first = defineLawWitness({ id: 'duplicate', run: () => undefined });
    const second = defineLawWitness({ id: 'duplicate', run: () => undefined });
    assert.ok(!isFailure(first));
    assert.ok(!isFailure(second));

    let registrations = 0;
    const result = registerLawWitnesses(
      [first, { id: 'missing' }, second, { id: 'also-missing', run: 'not callable' }],
      () => { registrations += 1; },
    );
    assert.ok(isFailure(result));
    assert.equal(registrations, 0);
    assert.deepEqual(
      issuesOf(result).map(({ code }) => code),
      ['missing_callable', 'duplicate_id', 'missing_callable'],
    );
  });

  const executed = defineLawWitness({
    id: 'node-runner/executes-registered-callback',
    run: () => assert.equal(2 + 2, 4),
  });
  assert.ok(!isFailure(executed));
  const registration = registerLawWitnesses([executed], (name, run) => it(name, run));
  assert.ok(!isFailure(registration));
  assert.equal(registration.registered, 1);

  it('[FAILURE_PRESERVED] Node reports thrown and rejected witness callbacks as failed tests', () => {
    const root = mkdtempSync(join(tmpdir(), 'functorial-law-witness-'));
    try {
      const moduleUrl = pathToFileURL(
        new URL('../src/law-witness.ts', import.meta.url).pathname,
      ).href;
      const childTest = join(root, 'negative-law-witness.test.mjs');
      writeFileSync(childTest, `
import { it } from 'node:test';
import { defineLawWitness, registerLawWitnesses } from ${JSON.stringify(moduleUrl)};

const thrown = defineLawWitness({
  id: 'negative/throws',
  run: () => { throw new Error('expected thrown witness failure'); },
});
const rejected = defineLawWitness({
  id: 'negative/rejects',
  run: async () => { throw new Error('expected rejected witness failure'); },
});
const result = registerLawWitnesses([thrown, rejected], (name, run) => it(name, run));
if (result.failure === true) throw new Error(result.message);
`, 'utf8');

      const childEnvironment = { ...process.env };
      delete childEnvironment['NODE_TEST_CONTEXT'];
      const child = spawnSync(process.execPath, ['--test', childTest], {
        encoding: 'utf8',
        env: childEnvironment,
      });
      const output = `${child.stdout}\n${child.stderr}`;
      assert.notEqual(child.status, 0, output);
      assert.match(output, /test:negative\/throws/u);
      assert.match(output, /expected thrown witness failure/u);
      assert.match(output, /test:negative\/rejects/u);
      assert.match(output, /expected rejected witness failure/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
