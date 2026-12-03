/** Contribution core and projection-shell acceptance. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { defineCodec, defineFailureFamily, defineVocabulary, isFailure, parseRegistry } from '../src/index.ts';
import { composeContributions, defineContribution, type Contribution, type ContributionCatalog } from '../src/contribution.ts';
import { checkContributions, syncContributions, type SyncWriter } from '../src/contribution-sync.ts';
import { runContributionCli } from '../src/contribution-cli.ts';
import { validateSketches } from '../src/sketch.ts';

interface RuntimeContext {
  readonly events: string[];
}

interface WireA {
  readonly kind: 'a.v1' | 'a.v2';
  readonly value: string;
}

const codecA = defineCodec<WireA, 'a.v1'>({
  name: 'GeneratedCodec',
  discriminant: 'a.v1',
  keys: ['kind', 'value'],
  parse: (raw) => ({ kind: 'a.v1', value: raw['value'] as string }),
});
const vocabularyA = defineVocabulary('GeneratedVocabulary', ['enabled', 'disabled'] as const);
const failureA = defineFailureFamily('GeneratedFailure', ['GENERATED_INVALID'] as const);

function generatedContribution(factoryCalls?: { count: number }): Contribution<RuntimeContext, string> {
  return defineContribution<RuntimeContext, string>({
    id: 'generated',
    owner: 'projection-team',
    objects: [
      { id: 'generated.wire', kind: 'Codec', owner: 'projection-team' },
      { id: 'generated.vocabulary', kind: 'Vocabulary', owner: 'projection-team' },
      { id: 'generated.failure', kind: 'FailureFamily', owner: 'projection-team' },
      { id: 'generated.port', kind: 'Port', owner: 'projection-team' },
    ],
    codecs: [codecA],
    vocabularies: [vocabularyA],
    failures: [failureA],
    ports: [{ name: 'GeneratedPort' }],
    sketches: [
      {
        objectId: 'generated.wire',
        entry: {
          shape: 'codec',
          objects: [],
          operations: [],
          equations: [{ claim: 'generated projection remains inert', class: 'heuristic', witness: 'DEVIATION: no equation asserted' }],
          failures: [],
          axes: { open: 'interpreters', closed: 'wire' },
          derived: {},
          change: { kind: 'extension', declared_loss: [] },
        },
      },
    ],
    ...(factoryCalls === undefined
      ? {}
      : {
          factory: (context: RuntimeContext) => {
            factoryCalls.count += 1;
            context.events.push('generated');
            return 'generated-binding';
          },
        }),
  });
}

function consumerContribution(): Contribution<RuntimeContext, number> {
  return defineContribution<RuntimeContext, number>({
    id: 'consumer',
    owner: 'runtime-team',
    dependsOn: ['generated'],
    objects: [{ id: 'runtime.binding', kind: 'RuntimeBinding', owner: 'runtime-team', references: ['generated.port'] }],
    factory: (context) => {
      context.events.push('consumer');
      return 7;
    },
  });
}

function issuesOf(value: unknown): { code: string; path: string }[] {
  assert.ok(isFailure(value));
  const issues = (value as { context?: { issues?: unknown } }).context?.['issues'];
  assert.ok(Array.isArray(issues));
  return issues as { code: string; path: string }[];
}

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, sortedJson((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), 'functorial-contributions-'));
}

function legacyProject(root: string): void {
  mkdirSync(join(root, 'registries'), { recursive: true });
  writeFileSync(
    join(root, 'registries', 'codecs.json'),
    `${JSON.stringify(
      { version: 'kit-registry.codecs.v1', project_meta: 'keep', entries: [{ name: 'LegacyCodec', discriminant: 'legacy.v1', authored: true }] },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(root, 'registries', 'vocabularies.json'),
    `${JSON.stringify(
      { version: 'kit-registry.vocabularies.v1', project_meta: 'keep', entries: [{ name: 'LegacyVocabulary', members: ['legacy'], authored: true }] },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(root, 'registries', 'failures.json'),
    `${JSON.stringify(
      { version: 'kit-registry.failures.v1', project_meta: 'keep', entries: [{ name: 'LegacyFailure', codes: ['LEGACY'], authored: true }] },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(root, 'registries', 'ports.json'),
    `${JSON.stringify({ version: 'kit-registry.ports.v1', project_meta: 'keep', entries: [{ name: 'LegacyPort', authored: true }] }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, 'sketches.json'),
    `${JSON.stringify({
      version: 'kit-sketches.v1',
      authored_meta: 'keep',
      entries: [{ shape: 'anchor', authored: true, change: { kind: 'extension', declared_loss: [] } }],
    }, null, 2)}\n`,
  );
}

describe('contribution core', () => {
  it('[IDENTITY] empty composition is valid and assembles to no bindings', () => {
    const composed = composeContributions([]);
    assert.ok(!isFailure(composed));
    assert.deepEqual(composed.contributions, []);
    assert.deepEqual(composed.objects, []);
    assert.deepEqual(composed.registries.codecs.entries, []);
    assert.deepEqual(composed.registries.vocabularies.entries, []);
    assert.deepEqual(composed.registries.failures.entries, []);
    assert.deepEqual(composed.registries.ports.entries, []);
    assert.deepEqual(composed.sketches, []);
    assert.deepEqual(composed.assemble({ events: [] }), []);
  });

  it('[ORDER] composition and assembly preserve supplied contribution order', () => {
    const factoryCalls = { count: 0 };
    const generated = generatedContribution(factoryCalls);
    const consumer = consumerContribution();
    const composed = composeContributions<RuntimeContext, string | number>([generated, consumer]);
    assert.ok(!isFailure(composed));
    assert.deepEqual(composed.contributions.map((contribution) => contribution.id), ['generated', 'consumer']);
    const context: RuntimeContext = { events: [] };
    assert.deepEqual(composed.assemble(context), ['generated-binding', 7]);
    assert.deepEqual(context.events, ['generated', 'consumer']);
    assert.equal(factoryCalls.count, 1);
  });

  it('[INVARIANT] declaration and composition never invoke factories', () => {
    const factoryCalls = { count: 0 };
    const generated = generatedContribution(factoryCalls);
    const composed = composeContributions([generated]);
    assert.ok(!isFailure(composed));
    assert.equal(factoryCalls.count, 0);
  });

  it('[SUBSTITUTION] object references may be forward references while executable dependencies are ordered', () => {
    const generated = generatedContribution();
    const consumer = consumerContribution();
    const composed = composeContributions<RuntimeContext, string | number>([generated, consumer]);
    assert.ok(!isFailure(composed));
    assert.deepEqual(composed.objects.map((object) => object.id), [
      'generated.wire',
      'generated.vocabulary',
      'generated.failure',
      'generated.port',
      'runtime.binding',
    ]);
    const reversed = composeContributions<RuntimeContext, string | number>([consumer, generated]);
    assert.ok(isFailure(reversed));
    assert.ok(issuesOf(reversed).some((issue) => issue.code === 'dependency_order'));
  });

  it('[ONE_REPRESENTATION] exact shared registry declarations deduplicate', () => {
    const first = defineContribution({
      id: 'first',
      owner: 'first-team',
      codecs: [codecA],
      vocabularies: [vocabularyA],
      failures: [failureA],
      ports: [{ name: 'SharedPort' }],
    });
    const second = defineContribution({
      id: 'second',
      owner: 'second-team',
      dependsOn: ['first'],
      codecs: [codecA],
      vocabularies: [vocabularyA],
      failures: [failureA],
      ports: [{ name: 'SharedPort' }],
    });
    const composed = composeContributions([first, second]);
    assert.ok(!isFailure(composed));
    assert.deepEqual(composed.registries.codecs.entries, [{ name: 'GeneratedCodec', discriminant: 'a.v1' }]);
    assert.deepEqual(composed.registries.vocabularies.entries, [{ name: 'GeneratedVocabulary', members: ['enabled', 'disabled'] }]);
    assert.deepEqual(composed.registries.failures.entries, [{ name: 'GeneratedFailure', codes: ['GENERATED_INVALID'] }]);
    assert.deepEqual(composed.registries.ports.entries, [{ name: 'SharedPort' }]);
  });

  it('[FAILURE_PRESERVED] composition aggregates every validation conflict', () => {
    const conflictingVocabulary = defineVocabulary('GeneratedVocabulary', ['other'] as const);
    const conflictingDiscriminant = defineCodec<WireA, 'a.v1'>({
      name: 'OtherCodec',
      discriminant: 'a.v1',
      keys: ['kind', 'value'],
      parse: (raw) => ({ kind: 'a.v1', value: raw['value'] as string }),
    });
    const first = defineContribution({
      id: 'same',
      owner: 'team',
      objects: [{ id: 'object', kind: 'Type', owner: 'team', references: ['missing'] }],
      codecs: [codecA],
      vocabularies: [vocabularyA],
    });
    const second = defineContribution({
      id: 'same',
      owner: 'team',
      dependsOn: ['missing'],
      objects: [{ id: 'object', kind: 'Type', owner: 'other-team' }],
      codecs: [conflictingDiscriminant],
      vocabularies: [conflictingVocabulary],
    });
    const composed = composeContributions([first, second]);
    assert.ok(isFailure(composed));
    const codes = new Set(issuesOf(composed).map((item) => item.code));
    for (const code of [
      'duplicate_contribution',
      'dependency_order',
      'duplicate_object',
      'missing_object_reference',
      'registry_conflict',
      'codec_discriminant_conflict',
    ]) {
      assert.ok(codes.has(code), `missing aggregated issue ${code}`);
    }
  });

  it('[INVARIANT] authored sketches retain kit shape and stable object ownership', () => {
    const composed = composeContributions([generatedContribution()]);
    assert.ok(!isFailure(composed));
    assert.equal(composed.sketches.length, 1);
    assert.equal(composed.sketchOwnership[0]?.objectId, 'generated.wire');
    assert.deepEqual(validateSketches(JSON.stringify({ version: 'kit-sketches.v1', entries: composed.sketches }), () => true), []);
    assert.equal(JSON.stringify(composed.registries).includes('factory'), false);
  });
});

describe('contribution projection sync', () => {
  let root = '';

  before(() => {
    root = tempProject();
    legacyProject(root);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('[INVARIANT] sync preserves unmanaged entries and authored fields', () => {
    const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
    const report = syncContributions(catalog, root, { testIdExists: () => true });
    assert.equal(report.ok, true);
    assert.deepEqual([...report.changedPaths].sort(), [
      '.functorial/contributions.json',
      'registries/codecs.json',
      'registries/failures.json',
      'registries/ports.json',
      'registries/vocabularies.json',
      'sketches.json',
    ]);
    const codec = parseRegistry('codecs', readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'));
    assert.ok(!isFailure(codec));
    assert.deepEqual(codec.entries, [
      { name: 'LegacyCodec', discriminant: 'legacy.v1', authored: true },
      { name: 'GeneratedCodec', discriminant: 'a.v1' },
    ]);
    const rawCodec = JSON.parse(readFileSync(join(root, 'registries', 'codecs.json'), 'utf8')) as { project_meta?: string; entries: { authored?: boolean }[] };
    assert.equal(rawCodec.project_meta, 'keep');
    assert.equal(rawCodec.entries[0]?.authored, true);
    const sketches = JSON.parse(readFileSync(join(root, 'sketches.json'), 'utf8')) as { authored_meta?: string; entries: unknown[] };
    assert.equal(sketches.authored_meta, 'keep');
    assert.equal(sketches.entries.length, 2);
    assert.ok(existsSync(join(root, '.functorial', 'contributions.json')));
  });

  it('[IDEMPOTENCE] repeated sync and clean check are byte-unchanged', () => {
    const before = readFileSync(join(root, 'registries', 'codecs.json'), 'utf8');
    const stateBefore = readFileSync(join(root, '.functorial', 'contributions.json'), 'utf8');
    const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
    const syncReport = syncContributions(catalog, root, { testIdExists: () => true });
    assert.equal(syncReport.ok, true);
    assert.deepEqual(syncReport.changedPaths, []);
    assert.equal(readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'), before);
    assert.equal(readFileSync(join(root, '.functorial', 'contributions.json'), 'utf8'), stateBefore);
    const checkReport = checkContributions(catalog, root, { testIdExists: () => true });
    assert.equal(checkReport.ok, true);
    assert.deepEqual(checkReport.changedPaths, []);
  });

  it('[FAILURE_PRESERVED] drift check reports changes without writing', () => {
    const path = join(root, 'registries', 'vocabularies.json');
    const before = readFileSync(path, 'utf8');
    writeFileSync(path, before.replace('"enabled"', '"changed"'));
    const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
    const report = checkContributions(catalog, root, { testIdExists: () => true });
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('GeneratedVocabulary')));
    assert.equal(readFileSync(path, 'utf8'), before.replace('"enabled"', '"changed"'));
    writeFileSync(path, before);
  });

  it('[MIGRATION] declaration updates managed entries without touching legacy entries', () => {
    const updatedCodec = defineCodec<WireA, 'a.v2'>({
      name: 'GeneratedCodec',
      discriminant: 'a.v2',
      keys: ['kind', 'value'],
      parse: (raw) => ({ kind: 'a.v2', value: raw['value'] as string }),
    });
    const updated = defineContribution<RuntimeContext, string>({
      id: 'generated',
      owner: 'projection-team',
      objects: [
        { id: 'generated.wire', kind: 'Codec', owner: 'projection-team' },
        { id: 'generated.vocabulary', kind: 'Vocabulary', owner: 'projection-team' },
        { id: 'generated.failure', kind: 'FailureFamily', owner: 'projection-team' },
        { id: 'generated.port', kind: 'Port', owner: 'projection-team' },
      ],
      codecs: [updatedCodec],
      vocabularies: [vocabularyA],
      failures: [failureA],
      ports: [{ name: 'GeneratedPort' }],
      sketches: [generatedContribution().sketches[0]!],
      factory: () => 'updated-binding',
    });
    const report = syncContributions({ contributions: [updated] }, root, { testIdExists: () => true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.ok(report.changedPaths.includes('registries/codecs.json'));
    const codec = parseRegistry('codecs', readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'));
    assert.ok(!isFailure(codec));
    assert.deepEqual(codec.entries, [
      { name: 'LegacyCodec', discriminant: 'legacy.v1', authored: true },
      { name: 'GeneratedCodec', discriminant: 'a.v2' },
    ]);
  });

  it('[MIGRATION] removed declarations are removed while unmanaged content remains', () => {
    const report = syncContributions({ contributions: [] }, root, { testIdExists: () => true });
    assert.equal(report.ok, true);
    const codec = parseRegistry('codecs', readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'));
    assert.ok(!isFailure(codec));
    assert.deepEqual(codec.entries, [{ name: 'LegacyCodec', discriminant: 'legacy.v1', authored: true }]);
    const sketches = JSON.parse(readFileSync(join(root, 'sketches.json'), 'utf8')) as { entries: unknown[]; authored_meta?: string };
    assert.equal(sketches.entries.length, 1);
    assert.equal(sketches.authored_meta, 'keep');
  });
});

describe('contribution sync safety', () => {
  it('[FAILURE_PRESERVED] unmanaged same-name conflict causes no partial writes', () => {
    const root = tempProject();
    try {
      legacyProject(root);
      const codecPath = join(root, 'registries', 'codecs.json');
      const before = readFileSync(codecPath, 'utf8').replace('LegacyCodec', 'GeneratedCodec');
      writeFileSync(codecPath, before);
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('GeneratedCodec')));
      assert.deepEqual(report.changedPaths, []);
      assert.equal(readFileSync(codecPath, 'utf8'), before);
      assert.equal(existsSync(join(root, '.functorial', 'contributions.json')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] a hand-modified managed entry blocks all writes without takeover', () => {
    const root = tempProject();
    try {
      legacyProject(root);
      const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
      assert.equal(syncContributions(catalog, root, { testIdExists: () => true }).ok, true);
      const codecPath = join(root, 'registries', 'codecs.json');
      const statePath = join(root, '.functorial', 'contributions.json');
      const codecBefore = readFileSync(codecPath, 'utf8').replace('a.v1', 'hand-edited.v1');
      const stateBefore = readFileSync(statePath, 'utf8');
      writeFileSync(codecPath, codecBefore);
      const updatedCodec = defineCodec<WireA, 'a.v2'>({
        name: 'GeneratedCodec',
        discriminant: 'a.v2',
        keys: ['kind', 'value'],
        parse: (raw) => ({ kind: 'a.v2', value: raw['value'] as string }),
      });
      const updated = defineContribution({
        id: 'generated',
        owner: 'projection-team',
        codecs: [updatedCodec],
        vocabularies: [vocabularyA],
        failures: [failureA],
        ports: [{ name: 'GeneratedPort' }],
      });
      const report = syncContributions({ contributions: [updated] }, root, { testIdExists: () => true });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('changed since the last generated content')));
      assert.deepEqual(report.changedPaths, []);
      assert.equal(readFileSync(codecPath, 'utf8'), codecBefore);
      assert.equal(readFileSync(statePath, 'utf8'), stateBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] escaping and symlink registry targets are rejected before writes', () => {
    const root = tempProject();
    try {
      const escaped = syncContributions(
        { contributions: [], registriesDir: '../outside-registries' },
        root,
        { testIdExists: () => true },
      );
      assert.equal(escaped.ok, false);
      assert.ok(escaped.issues.some((issue) => issue.code === 'path' && issue.message.includes('escapes project root')));
      symlinkSync(join(root, 'outside-target'), join(root, 'linked-registries'));
      const linked = syncContributions({ contributions: [], registriesDir: 'linked-registries' }, root, { testIdExists: () => true });
      assert.equal(linked.ok, false);
      assert.ok(linked.issues.some((issue) => issue.code === 'path' && issue.message.includes('symlink target')));
      assert.equal(existsSync(join(root, '.functorial', 'contributions.json')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] a hand-modified managed sketch conflicts instead of appending', () => {
    const root = tempProject();
    try {
      const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
      assert.equal(syncContributions(catalog, root, { testIdExists: () => true }).ok, true);
      const path = join(root, 'sketches.json');
      const doc = JSON.parse(readFileSync(path, 'utf8')) as { entries: Record<string, unknown>[] };
      doc.entries[0]!['human_note'] = 'preserve me';
      const changed = `${JSON.stringify(doc, null, 2)}\n`;
      writeFileSync(path, changed);
      const report = syncContributions(catalog, root, { testIdExists: () => true });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('generated.wire') && issue.message.includes('changed')));
      assert.equal(readFileSync(path, 'utf8'), changed);
      assert.equal((JSON.parse(readFileSync(path, 'utf8')) as { entries: unknown[] }).entries.length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] identical sketches owned by different objectIds remain separately claimed', () => {
    const root = tempProject();
    try {
      const entry = generatedContribution().sketches[0]!.entry;
      const contribution = defineContribution({
        id: 'two-sketches',
        owner: 'owner',
        objects: [
          { id: 'object.a', kind: 'Field', owner: 'owner' },
          { id: 'object.b', kind: 'Field', owner: 'owner' },
        ],
        sketches: [
          { objectId: 'object.a', entry },
          { objectId: 'object.b', entry },
        ],
      });
      const first = syncContributions({ contributions: [contribution] }, root, { testIdExists: () => true });
      const second = syncContributions({ contributions: [contribution] }, root, { testIdExists: () => true });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(second.ok, true, JSON.stringify(second));
      const sketches = JSON.parse(readFileSync(join(root, 'sketches.json'), 'utf8')) as { entries: unknown[] };
      const state = JSON.parse(readFileSync(join(root, '.functorial', 'contributions.json'), 'utf8')) as {
        sketches: Record<string, { entry_index: number }>;
      };
      assert.equal(sketches.entries.length, 2);
      assert.notEqual(state.sketches['object.a']?.entry_index, state.sketches['object.b']?.entry_index);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] a missing managed sketch conflicts instead of regenerating silently', () => {
    const root = tempProject();
    try {
      const catalog: ContributionCatalog = { contributions: [generatedContribution()] };
      assert.equal(syncContributions(catalog, root, { testIdExists: () => true }).ok, true);
      rmSync(join(root, 'sketches.json'));
      const report = syncContributions(catalog, root, { testIdExists: () => true });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('generated.wire') && issue.message.includes('missing')));
      assert.equal(existsSync(join(root, 'sketches.json')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[DETERMINISM] the common ownership record reads and writes recursively sorted stable JSON', () => {
    const root = tempProject();
    try {
      mkdirSync(join(root, '.functorial'), { recursive: true });
      const entry = generatedContribution().sketches[0]!.entry;
      const state = {
        registries: { codecs: {}, vocabularies: {}, failures: {}, ports: {} },
        sketches: { 'z.object': { content: entry, entry_index: 0 } },
        version: 'kit.contributions.sync.v1',
      };
      const stable = `${JSON.stringify(sortedJson(state), null, 2)}\n`;
      writeFileSync(join(root, '.functorial', 'contributions.json'), stable);
      writeFileSync(join(root, 'sketches.json'), `${JSON.stringify({ entries: [entry], version: 'kit-sketches.v1' }, null, 2)}\n`);
      const contribution = defineContribution({
        id: 'common-state',
        owner: 'owner',
        objects: [{ id: 'z.object', kind: 'Field', owner: 'owner' }],
        sketches: [{ objectId: 'z.object', entry }],
      });
      const report = syncContributions({ contributions: [contribution] }, root, { testIdExists: () => true });
      assert.equal(report.ok, true, JSON.stringify(report));
      assert.equal(readFileSync(join(root, '.functorial', 'contributions.json'), 'utf8'), stable);
      const output = JSON.parse(readFileSync(join(root, 'sketches.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(JSON.stringify(Object.keys(output)), JSON.stringify(['entries', 'version']));
      assert.equal(output['version'], 'kit-sketches.v1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] an injected replacement failure rolls back every completed file', () => {
    const root = tempProject();
    try {
      const writer: SyncWriter = {
        write(path, text) {
          writeFileSync(path, text, 'utf8');
        },
        replace(stagePath, targetPath) {
          if (targetPath.endsWith('vocabularies.json')) throw new Error('injected replacement failure');
          renameSync(stagePath, targetPath);
        },
      };
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true, writer });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'write' && issue.message.includes('injected replacement failure')));
      for (const path of [
        'registries/codecs.json',
        'registries/vocabularies.json',
        'registries/failures.json',
        'registries/ports.json',
        'sketches.json',
        '.functorial/contributions.json',
      ]) {
        assert.equal(existsSync(join(root, path)), false, `${path} was not rolled back`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] an exception after an actual replacement rolls back explicit completed writes', () => {
    const root = tempProject();
    try {
      legacyProject(root);
      const codecBefore = readFileSync(join(root, 'registries', 'codecs.json'), 'utf8');
      const vocabularyBefore = readFileSync(join(root, 'registries', 'vocabularies.json'), 'utf8');
      const writer: SyncWriter = {
        write(path, text) {
          writeFileSync(path, text, 'utf8');
        },
        replace(stagePath, targetPath) {
          renameSync(stagePath, targetPath);
          if (targetPath.endsWith('vocabularies.json')) throw new Error('injected post-replacement failure');
        },
      };
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true, writer });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'write' && issue.message.includes('injected post-replacement failure')));
      assert.equal(readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'), codecBefore);
      assert.equal(readFileSync(join(root, 'registries', 'vocabularies.json'), 'utf8'), vocabularyBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] a bad readback rolls back every completed replacement', () => {
    const root = tempProject();
    try {
      legacyProject(root);
      const codecBefore = readFileSync(join(root, 'registries', 'codecs.json'), 'utf8');
      const vocabularyBefore = readFileSync(join(root, 'registries', 'vocabularies.json'), 'utf8');
      const writer: SyncWriter = {
        write(path, text) {
          writeFileSync(path, path.includes('vocabularies.json') ? `${text}\n` : text, 'utf8');
        },
        replace(stagePath, targetPath) {
          renameSync(stagePath, targetPath);
        },
      };
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true, writer });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'write' && issue.message.includes('did not read back exactly')));
      assert.equal(readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'), codecBefore);
      assert.equal(readFileSync(join(root, 'registries', 'vocabularies.json'), 'utf8'), vocabularyBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] concurrent source mutation stops before replacement', async () => {
    const root = tempProject();
    try {
      legacyProject(root);
      const codecPath = join(root, 'registries', 'codecs.json');
      const before = readFileSync(codecPath, 'utf8');
      const writer: SyncWriter = {
        write(path, text) {
          writeFileSync(path, text, 'utf8');
          if (path.includes('vocabularies.json') && path.includes('.tmp')) {
            // The target is not the staged path; mutate the source checked before replacement.
            writeFileSync(join(root, 'registries', 'ports.json'), JSON.stringify({ version: 'kit-registry.ports.v1', entries: [] }, null, 2));
          }
        },
        replace(stagePath, targetPath) {
          renameSync(stagePath, targetPath);
        },
      };
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true, writer });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'write' && issue.message.includes('changed during synchronization')), JSON.stringify(report));
      assert.equal(readFileSync(codecPath, 'utf8'), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[FAILURE_PRESERVED] post-sync drift fails without overwriting concurrent output', () => {
    const root = tempProject();
    try {
      const base: ContributionCatalog = { contributions: [generatedContribution()] };
      let plannerAccesses = 0;
      const codecPath = join(root, 'registries', 'codecs.json');
      const catalog: ContributionCatalog = {
        get contributions() {
          plannerAccesses += 1;
          if (plannerAccesses === 2) {
            const doc = JSON.parse(readFileSync(codecPath, 'utf8')) as { entries: { name?: string; discriminant?: string }[] };
            const generated = doc.entries.find((entry) => entry.name === 'GeneratedCodec');
            generated!.discriminant = 'postwrite-drift.v1';
            writeFileSync(codecPath, `${JSON.stringify(doc, null, 2)}\n`);
          }
          return base.contributions;
        },
      };
      const report = syncContributions(catalog, root, { testIdExists: () => true });
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((issue) => issue.code === 'conflict' && issue.message.includes('GeneratedCodec') && issue.message.includes('changed')));
      assert.ok(report.issues.some((issue) => issue.code === 'write' && issue.message.includes('post-sync validation')));
      assert.ok(report.changedPaths.includes('registries/codecs.json'));
      const current = JSON.parse(readFileSync(codecPath, 'utf8')) as { entries: { name?: string; discriminant?: string }[] };
      assert.equal(current.entries.find((entry) => entry.name === 'GeneratedCodec')?.discriminant, 'postwrite-drift.v1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] an imported inert catalog does not invoke its business factory', async () => {
    const root = tempProject();
    try {
      const catalogPath = join(root, 'contribution.catalog.ts');
      writeFileSync(
        catalogPath,
        `import { defineContribution } from '${new URL('..', import.meta.url).pathname}/src/index.ts';\nexport const contributionCatalog = { contributions: [defineContribution({ id: 'inert', owner: 'test', factory: () => { globalThis.businessFactoryCalls = Number(globalThis.businessFactoryCalls ?? 0) + 1; return 'binding'; } })] };\n`,
      );
      const imported = (await import(catalogPath)) as { contributionCatalog?: ContributionCatalog };
      assert.ok(imported.contributionCatalog);
      assert.equal((globalThis as { businessFactoryCalls?: number }).businessFactoryCalls ?? 0, 0);
      const cli = await runContributionCli(['check', '--catalog', catalogPath, '--root', root]);
      assert.equal(cli.status, 1); // missing outputs are drift, but not a factory execution
      assert.equal((globalThis as { businessFactoryCalls?: number }).businessFactoryCalls ?? 0, 0);
      assert.deepEqual(JSON.parse(JSON.stringify(imported.contributionCatalog.contributions.map((contribution) => contribution.id))), ['inert']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] empty projection skips unrelated registry and existing sketch bytes', () => {
    const root = tempProject();
    try {
      mkdirSync(join(root, 'registries'), { recursive: true });
      const unrelated = 'not json, but no contribution asks this kind to be managed\n';
      const unrelatedSketches = 'not JSON sketches, preserved byte-for-byte\n';
      writeFileSync(join(root, 'registries', 'codecs.json'), unrelated);
      writeFileSync(join(root, 'sketches.json'), unrelatedSketches);
      const report = syncContributions({ contributions: [] }, root, { testIdExists: () => true });
      assert.equal(report.ok, true, JSON.stringify(report));
      assert.deepEqual(report.changedPaths, ['.functorial/contributions.json']);
      assert.equal(readFileSync(join(root, 'registries', 'codecs.json'), 'utf8'), unrelated);
      assert.equal(readFileSync(join(root, 'sketches.json'), 'utf8'), unrelatedSketches);
      for (const path of ['registries/vocabularies.json', 'registries/failures.json', 'registries/ports.json']) {
        assert.equal(existsSync(join(root, path)), false, `${path} should not be created`);
      }
      const state = JSON.parse(readFileSync(join(root, '.functorial', 'contributions.json'), 'utf8')) as {
        registries: Record<string, Record<string, unknown>>;
        sketches: Record<string, unknown>;
      };
      assert.deepEqual(Object.keys(state.registries).sort(), ['codecs', 'failures', 'ports', 'vocabularies']);
      assert.deepEqual(state.registries.codecs, {});
      assert.deepEqual(state.sketches, {});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] sync honors functorial-kit.json output paths', () => {
    const root = tempProject();
    try {
      writeFileSync(
        join(root, 'functorial-kit.json'),
        `${JSON.stringify(
          {
            version: 'functorial-kit-config.v1',
            core_paths: ['src/core'],
            shell_paths: ['src/shell'],
            test_paths: ['tests'],
            registries_dir: 'generated/registries',
            sketches: 'generated/sketches.json',
          },
          null,
          2,
        )}\n`,
      );
      const report = syncContributions({ contributions: [generatedContribution()] }, root, { testIdExists: () => true });
      assert.equal(report.ok, true, JSON.stringify(report));
      assert.ok(report.changedPaths.includes('generated/registries/codecs.json'));
      assert.ok(report.changedPaths.includes('generated/sketches.json'));
      assert.equal(existsSync(join(root, 'registries')), false);
      assert.equal(existsSync(join(root, 'sketches.json')), false);
      assert.ok(existsSync(join(root, 'generated', 'registries', 'codecs.json')));
      assert.ok(existsSync(join(root, 'generated', 'sketches.json')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('[INVARIANT] CLI usage exits 2 and reports JSON validation drift as 1', async () => {
    const usage = await runContributionCli(['unknown']);
    assert.equal(usage.status, 2);
    assert.match(usage.output, /usage: functorial-kit contributions/);
    const root = tempProject();
    try {
      const catalogPath = join(root, 'catalog.ts');
      writeFileSync(catalogPath, 'export const contributionCatalog = { contributions: [] };\n');
      const drift = await runContributionCli(['check', '--catalog', catalogPath, '--root', root]);
      assert.equal(drift.status, 1);
      assert.equal(JSON.parse(drift.output).ok, false);
      const clean = await runContributionCli(['sync', '--catalog', catalogPath, '--root', root]);
      assert.equal(clean.status, 0);
      assert.equal(JSON.parse(clean.output).ok, true);
      assert.equal(existsSync(join(root, 'sketches.json')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});


it('export CLI needs no owner labels or string-witness registration', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-export-without-labels-'));
  try {
    const modulePath = join(root, 'catalog.mjs');
    writeFileSync(modulePath, `import { defineContribution } from '${new URL('../src/contribution.ts', import.meta.url).pathname}';
export const contributionCatalog = { contributions: [defineContribution({
  id: 'plain', objects: [{ id: 'value', kind: 'Value' }],
  sketches: [{ objectId: 'value', entry: { shape: 'codec', equations: [{ claim: 'roundtrip', class: 'testable', witness: 'test:no-source-registration' }] } }],
})] };`);
    const synced = await runContributionCli(['sync', '--catalog', modulePath, '--root', root]);
    assert.equal(synced.status, 0, JSON.stringify(synced));
    const checked = await runContributionCli(['check', '--catalog', modulePath, '--root', root]);
    assert.equal(checked.status, 0, JSON.stringify(checked));
    assert.equal(existsSync(join(root, 'tests')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
