import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  computeTaskAnchors,
  judgeTaskEvidence,
  planWaves,
  planWavesFromReflection,
  portsCompatible,
  qualifyKeptTasks,
  reflectSuiteStructure,
  runSuite,
  selectTaskIds,
  updateEvidence,
  validateManifest,
} from './test-suite-planner.mjs';

const read = (name) => ({ name, access: 'read' });
const write = (name) => ({ name, access: 'write' });

test('[ORDER] shared readers commute but a writer is isolated', () => {
  const first = { ports: [read('fixture')] };
  const second = { ports: [read('fixture')] };
  const writer = { ports: [write('fixture')] };
  assert.equal(portsCompatible(first, second), true);
  assert.equal(portsCompatible(first, writer), false);
  assert.equal(portsCompatible(writer, second), false);
});

test('[ORDER] dependencies and port conflicts determine deterministic waves', () => {
  const tasks = [
    { id: 'build', dependsOn: [], ports: [write('dist')] },
    { id: 'kernel', dependsOn: ['build'], ports: [read('dist')] },
    { id: 'acceptance', dependsOn: ['build'], ports: [read('dist')] },
    { id: 'independent', dependsOn: [], ports: [] },
  ];
  assert.deepEqual(planWaves(tasks, 3), [['build', 'independent'], ['kernel', 'acceptance']]);
});

test('[REFLECTION] external structure derives order and resource-conflict graphs', () => {
  const tasks = [
    { id: 'build', dependsOn: [], ports: [write('dist')] },
    { id: 'kernel', dependsOn: ['build'], ports: [read('dist')] },
    { id: 'acceptance', dependsOn: ['build'], ports: [read('dist')] },
    { id: 'independent', dependsOn: [], ports: [] },
  ];
  const reflection = reflectSuiteStructure(tasks);
  assert.deepEqual(reflection.orderEdges, [
    { before: 'build', after: 'kernel' },
    { before: 'build', after: 'acceptance' },
  ]);
  assert.deepEqual(reflection.conflictEdges, [
    { left: 'build', right: 'kernel', ports: ['dist'] },
    { left: 'build', right: 'acceptance', ports: ['dist'] },
  ]);
  assert.equal(reflection.conflicts.get('kernel').has('acceptance'), false);
  assert.deepEqual(planWavesFromReflection(reflection, 3), [['build', 'independent'], ['kernel', 'acceptance']]);
});

test('[REFLECTION] transported nodes close only after reflected prerequisites', () => {
  const tasks = [
    { id: 'prepare', dependsOn: [], ports: [] },
    { id: 'kept', dependsOn: ['prepare'], ports: [] },
    { id: 'consume', dependsOn: ['kept'], ports: [] },
  ];
  const judgments = new Map([
    ['prepare', { status: 'affected', reason: 'changed' }],
    ['kept', { status: 'transportable', reason: 'equivalent' }],
    ['consume', { status: 'affected', reason: 'changed' }],
  ]);
  assert.deepEqual(planWavesFromReflection(reflectSuiteStructure(tasks, judgments), 3), [['prepare'], ['consume']]);
});

test('[FAILURE_PRESERVED] coverage must assign every discovered test exactly once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-plan-'));
  await mkdir(join(root, 'tests', 'nested'), { recursive: true });
  await writeFile(join(root, 'tests', 'first.test.mjs'), '');
  await writeFile(join(root, 'tests', 'nested', 'second.test.mjs'), '');
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: { source: {} },
    facets: { source: { paths: ['src'] } },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }],
    tasks: [{
      id: 'first',
      cwd: '.',
      command: ['true'],
      covers: ['tests/first.test.mjs'],
      ports: [{ name: 'source', access: 'read' }],
      evidence: { reuse: 'anchored', facets: ['source'] },
    }],
  };
  await assert.rejects(validateManifest(manifest, root), /unassigned tests: tests\/nested\/second\.test\.mjs/);
});

test('[SELECTION] only closes prerequisites and preserves independent not_run facts', async () => {
  const tasks = [
    { id: 'prepare', cwd: '.', command: [process.execPath, '-e', ''], dependsOn: [], ports: [] },
    { id: 'selected', cwd: '.', command: [process.execPath, '-e', ''], dependsOn: ['prepare'], ports: [] },
    { id: 'independent', cwd: '.', command: [process.execPath, '-e', ''], dependsOn: [], ports: [] },
  ];
  const reflection = reflectSuiteStructure(tasks);
  const selected = selectTaskIds(reflection, new Set(['selected']));
  assert.deepEqual(selected, new Set(['prepare', 'selected']));
  assert.throws(() => selectTaskIds(reflection, new Set(['missing'])), /unknown task id: missing/);
  const results = await runSuite(process.cwd(), tasks, 2, { write: () => {}, selected });
  assert.deepEqual(results.map(({ id, status }) => [id, status]), [
    ['prepare', 'passed'],
    ['selected', 'passed'],
    ['independent', 'not_run'],
  ]);
});

test('[SELECTION] planner accepts repeated only values and rejects each unknown id', () => {
  const reflection = reflectSuiteStructure([{ id: 'present', dependsOn: [], ports: [] }]);
  assert.deepEqual([...selectTaskIds(reflection, new Set(['present']))], ['present']);
  assert.throws(() => selectTaskIds(reflection, new Set(['absent'])), /unknown task id: absent/);
});

test('[IDENTITY] unchanged dependency faces transport a pass; a local change invalidates it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-anchor-'));
  await mkdir(join(root, 'src'));
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'src', 'value.txt'), 'first');
  await writeFile(join(root, 'tests', 'local.test.mjs'), '');
  const task = {
    id: 'local', cwd: '.', command: ['true'], covers: ['tests/local.test.mjs'], ports: [],
    evidence: { reuse: 'anchored', facets: ['source'] },
  };
  const manifest = {
    version: 'functorial-test-suite.v2', ports: {}, facets: { source: { paths: ['src'] } },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }], tasks: [task],
  };
  await validateManifest(manifest, root);
  const first = await computeTaskAnchors(manifest, root);
  const ledger = updateEvidence({ tasks: {} }, [{ id: 'local', status: 'passed' }], first, '2026-01-01T00:00:00.000Z');
  assert.deepEqual([...qualifyKeptTasks([task], first, ledger)], ['local']);
  await writeFile(join(root, 'src', 'value.txt'), 'second');
  const changed = await computeTaskAnchors(manifest, root);
  assert.deepEqual([...qualifyKeptTasks([task], changed, ledger)], []);
});

test('[IDENTITY] missing covered tests and dangling symlink targets are unqualifiable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-missing-'));
  await mkdir(join(root, 'tests'));
  await symlink('../absent-target.test.mjs', join(root, 'tests', 'dangling.test.mjs'));
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: {},
    facets: { source: { paths: ['src/missing'] } },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }],
    tasks: [{
      id: 'local', cwd: '.', command: ['true'], covers: ['tests/dangling.test.mjs'], ports: [],
      evidence: { reuse: 'anchored', facets: ['source'] },
    }],
  };
  await validateManifest(manifest, root);
  const anchors = await computeTaskAnchors(manifest, root);
  assert.equal(anchors.get('local').qualifiable, false);
  assert.deepEqual(judgeTaskEvidence(manifest.tasks, anchors, { tasks: {} }).get('local'), {
    status: 'unknown', reason: 'unqualified-reflection',
  });
});

test('[IDENTITY] symlink qualification observes target bytes while preserving the link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-symlink-'));
  await mkdir(join(root, 'source'));
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'source', 'target.txt'), 'first');
  await symlink('../source/target.txt', join(root, 'tests', 'local.test.mjs'));
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: {},
    facets: { source: { paths: ['source/target.txt'] } },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }],
    tasks: [{
      id: 'local', cwd: '.', command: ['true'], covers: ['tests/local.test.mjs'], ports: [],
      evidence: { reuse: 'anchored', facets: ['source'] },
    }],
  };
  await validateManifest(manifest, root);
  const first = await computeTaskAnchors(manifest, root);
  assert.equal(first.get('local').qualifiable, true);
  await writeFile(join(root, 'source', 'target.txt'), 'second');
  const second = await computeTaskAnchors(manifest, root);
  assert.equal(second.get('local').qualifiable, true);
  assert.notEqual(first.get('local').anchor, second.get('local').anchor);
});

test('[LOCALITY] changing one face preserves an independent local witness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-locality-'));
  await mkdir(join(root, 'src'));
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'src', 'left.txt'), 'left-v1');
  await writeFile(join(root, 'src', 'right.txt'), 'right-v1');
  await writeFile(join(root, 'tests', 'left.test.mjs'), '');
  await writeFile(join(root, 'tests', 'right.test.mjs'), '');
  const tasks = [
    {
      id: 'left', cwd: '.', command: ['true'], covers: ['tests/left.test.mjs'], ports: [],
      evidence: { reuse: 'anchored', facets: ['left-source'] },
    },
    {
      id: 'right', cwd: '.', command: ['true'], covers: ['tests/right.test.mjs'], ports: [],
      evidence: { reuse: 'anchored', facets: ['right-source'] },
    },
  ];
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: {},
    facets: {
      'left-source': { paths: ['src/left.txt'] },
      'right-source': { paths: ['src/right.txt'] },
    },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }],
    tasks,
  };
  await validateManifest(manifest, root);
  const first = await computeTaskAnchors(manifest, root);
  const ledger = updateEvidence(
    { tasks: {} },
    tasks.map(({ id }) => ({ id, status: 'passed' })),
    first,
    '2026-01-01T00:00:00.000Z',
  );
  await writeFile(join(root, 'src', 'left.txt'), 'left-v2');
  const changed = await computeTaskAnchors(manifest, root);
  assert.deepEqual([...qualifyKeptTasks(tasks, changed, ledger)], ['right']);
});

test('[REFLECTION] abstract equivalence transports a pass while change and uncertainty rerun', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-reflection-'));
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'semantic.json'), '{"value":1}\n');
  await writeFile(join(root, 'check.txt'), 'ok');
  await writeFile(join(root, 'tests', 'local.test.mjs'), '');
  const reflectSource = "const fs=require('node:fs');process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync('semantic.json','utf8'))))";
  const checkSource = "const fs=require('node:fs');process.exit(fs.readFileSync('check.txt','utf8')==='ok'?0:1)";
  const task = {
    id: 'local', cwd: '.', command: ['true'], covers: ['tests/local.test.mjs'], ports: [],
    evidence: { reuse: 'anchored', facets: ['semantic'] },
  };
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: {},
    facets: {
      semantic: {
        reflect: { command: [process.execPath, '-e', reflectSource] },
        checks: [{ command: [process.execPath, '-e', checkSource] }],
      },
    },
    coverage: [{ directory: 'tests', prefix: '', suffix: '.test.mjs' }],
    tasks: [task],
  };
  await assert.rejects(
    validateManifest({ ...manifest, facets: { semantic: { reflect: manifest.facets.semantic.reflect } } }, root),
    /reflect requires at least one fast adequacy check/,
  );
  await validateManifest(manifest, root);
  const first = await computeTaskAnchors(manifest, root);
  const ledger = updateEvidence({ tasks: {} }, [{ id: 'local', status: 'passed' }], first, '2026-01-01T00:00:00.000Z');

  await writeFile(join(root, 'semantic.json'), '{\n  "value": 1\n}\n');
  const equivalent = await computeTaskAnchors(manifest, root);
  assert.equal(judgeTaskEvidence([task], equivalent, ledger).get('local').status, 'transportable');

  await writeFile(join(root, 'semantic.json'), '{"value":2}\n');
  const changed = await computeTaskAnchors(manifest, root);
  assert.deepEqual(judgeTaskEvidence([task], changed, ledger).get('local'), {
    status: 'affected', reason: 'observation-changed',
  });

  await writeFile(join(root, 'semantic.json'), '{"value":1}\n');
  await writeFile(join(root, 'check.txt'), 'not-ok');
  const unknown = await computeTaskAnchors(manifest, root);
  assert.deepEqual(judgeTaskEvidence([task], unknown, ledger).get('local'), {
    status: 'unknown', reason: 'unqualified-reflection',
  });
});

test('[FAILURE_PRESERVED] a failure blocks only dependents while independent tasks finish', async () => {
  const tasks = [
    { id: 'fails', cwd: '.', command: [process.execPath, '-e', 'process.exit(7)'], dependsOn: [], ports: [] },
    { id: 'blocked', cwd: '.', command: [process.execPath, '-e', 'process.exit(0)'], dependsOn: ['fails'], ports: [] },
    { id: 'independent', cwd: '.', command: [process.execPath, '-e', 'process.exit(0)'], dependsOn: [], ports: [] },
  ];
  const results = await runSuite(process.cwd(), tasks, 2, { write: () => {}, keepable: new Set(['blocked']) });
  assert.deepEqual(results.map(({ id, status }) => [id, status]), [
    ['fails', 'failed'],
    ['blocked', 'blocked'],
    ['independent', 'passed'],
  ]);
  assert.deepEqual(results[1].blockedBy, ['fails']);
});

test('[EVIDENCE] onResult observes a native failure before the next task and deletes its old pass', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-result-'));
  const log = join(root, 'events.log');
  const append = (id) => `fs.appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${id}\n`)});`;
  const tasks = [
    { id: 'fails', cwd: '.', command: [process.execPath, '-e', `${append('fails')};process.exit(7)`], dependsOn: [], covers: [], ports: [] },
    { id: 'next', cwd: '.', command: [process.execPath, '-e', append('next')], dependsOn: [], covers: [], ports: [] },
  ];
  const manifest = {
    version: 'functorial-test-suite.v2',
    ports: {},
    facets: {},
    coverage: [],
    tasks,
  };
  const anchors = await computeTaskAnchors(manifest, root);
  let ledger = updateEvidence({ tasks: {} }, [{ id: 'fails', status: 'passed' }], anchors, '2026-01-01T00:00:00.000Z');
  let observedBeforeNext;
  const results = await runSuite(root, tasks, 1, {
    write: () => {},
    onResult: async (result) => {
      if (result.id !== 'fails') return;
      observedBeforeNext = !(await readFile(log, 'utf8')).includes('next');
      ledger = updateEvidence(ledger, [result], anchors, '2026-01-02T00:00:00.000Z');
    },
  });
  assert.equal(results[0].status, 'failed');
  assert.equal(observedBeforeNext, true);
  assert.equal('fails' in ledger.tasks, false);
});

test('[IDENTITY] a qualified keep uses no command execution and remains distinguishable from pass', async () => {
  const tasks = [{ id: 'kept', cwd: '.', command: [process.execPath, '-e', 'process.exit(9)'], dependsOn: [], ports: [] }];
  const results = await runSuite(process.cwd(), tasks, 1, { write: () => {}, keepable: new Set(['kept']) });
  assert.equal(results[0].status, 'kept');
});

test('[REFLECTION] executor obeys reflected topology instead of task dependency fields', async () => {
  const reflectedTasks = [
    { id: 'fails', dependsOn: [], ports: [] },
    { id: 'downstream', dependsOn: ['fails'], ports: [] },
  ];
  const executableTasks = [
    { id: 'fails', cwd: '.', command: [process.execPath, '-e', 'process.exit(7)'], dependsOn: [], ports: [] },
    { id: 'downstream', cwd: '.', command: [process.execPath, '-e', 'process.exit(0)'], dependsOn: [], ports: [] },
  ];
  const reflection = reflectSuiteStructure(reflectedTasks);
  const results = await runSuite(process.cwd(), executableTasks, 2, { write: () => {}, reflection });
  assert.deepEqual(results.map(({ id, status }) => [id, status]), [
    ['fails', 'failed'],
    ['downstream', 'blocked'],
  ]);
});

test('[REFLECTION] executor obeys reflected conflicts instead of task port fields', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-suite-runtime-topology-'));
  const log = join(root, 'events.log');
  const command = (id) => [process.execPath, '-e', [
    "const fs = require('node:fs');",
    `const log = ${JSON.stringify(log)};`,
    `fs.appendFileSync(log, '${id}-start\\n');`,
    `setTimeout(() => { fs.appendFileSync(log, '${id}-end\\n'); }, 80);`,
  ].join('')];
  const reflectedTasks = [
    { id: 'left', dependsOn: [], ports: [write('shared')] },
    { id: 'right', dependsOn: [], ports: [write('shared')] },
  ];
  const executableTasks = [
    { id: 'left', cwd: '.', command: command('left'), dependsOn: [], ports: [] },
    { id: 'right', cwd: '.', command: command('right'), dependsOn: [], ports: [] },
  ];
  const reflection = reflectSuiteStructure(reflectedTasks);
  const results = await runSuite(root, executableTasks, 2, { write: () => {}, reflection });
  assert.deepEqual(results.map(({ status }) => status), ['passed', 'passed']);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), [
    'left-start', 'left-end', 'right-start', 'right-end',
  ]);
});
