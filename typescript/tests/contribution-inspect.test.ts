import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'node:test';
import { defineContribution } from '../src/contribution.ts';
import { inspectContributions } from '../src/contribution-inspect.ts';
import { runContributionCli } from '../src/contribution-cli.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'kit-inspect-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'tests'), { recursive: true });
  config(root, ['src'], ['src'], ['tests']);
  writeFileSync(join(root, 'src', 'model.ts'), "const id = 'demo.Document';\nexport function createDocument() {}\n");
  writeFileSync(join(root, 'tests', 'document.test.ts'), "// document_law and demo.Document\n");
  return root;
}

function config(root: string, core: string[], shell: string[], tests: string[]): void {
  writeFileSync(join(root, 'functorial-kit.json'), JSON.stringify({
    version: 'functorial-kit-config.v1', core_paths: core, shell_paths: shell, test_paths: tests,
    registries_dir: 'registries', sketches: 'sketches.json',
  }));
}

function catalog(calls: string[] = []) {
  function createDocument() { calls.push('called'); return {}; }
  return { contributions: [
    defineContribution({
      id: 'demo.types', owner: 'domain-owner', objects: [{ id: 'demo.Document', kind: 'type', owner: 'domain-owner' }],
      sketches: [{ objectId: 'demo.Document', entry: { equations: [{ witness: 'test:document_law' }] } }], factory: createDocument,
    }),
    defineContribution({ id: 'demo.read', owner: 'reader', dependsOn: ['demo.types'], objects: [{ id: 'demo.Reader', kind: 'Field', owner: 'reader', references: ['demo.Document'] }] }),
  ] };
}

it('locates a coherent contribution, declared dependents and candidate witnesses without writes or factories', () => {
  const root = fixture();
  const calls: string[] = [];
  const before = readdirSync(root, { recursive: true }).sort();
  const result = inspectContributions(catalog(calls), root, 'demo.Document');
  assert.equal(result.ok, true);
  assert.equal(result.contributions.length, 1);
  const item = result.contributions[0]!;
  assert.equal(item.id, 'demo.types');
  assert.equal(item.owner, 'domain-owner');
  assert.deepEqual(item.dependents, ['demo.read']);
  assert.deepEqual(item.objects[0]!.referenced_by, ['demo.Reader']);
  assert.deepEqual(item.factory, { symbol: 'createDocument' });
  assert.deepEqual(item.witnesses, ['test:document_law']);
  assert.deepEqual(item.source_matches, [
    { path: 'src/model.ts', line: 1, terms: ['demo.Document'] },
    { path: 'src/model.ts', line: 2, terms: ['createDocument'] },
  ]);
  assert.deepEqual(item.test_matches, [{ path: 'tests/document.test.ts', line: 1, terms: ['demo.Document', 'document_law'] }]);
  assert.equal(result.search_scope.complete_dependency_graph, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before);
  assert.equal(readFileSync(join(root, 'src/model.ts'), 'utf8'), "const id = 'demo.Document';\nexport function createDocument() {}\n");
});

it('includes reverse object references without an explicit executable dependency', () => {
  const root = fixture();
  const value = catalog();
  value.contributions[1] = defineContribution({ id: 'other', owner: 'reader', objects: [{ id: 'reader', kind: 'Field', owner: 'reader', references: ['demo.Document'] }] });
  assert.deepEqual(inspectContributions(value, root, 'demo.types').contributions[0]!.dependents, ['other']);
});

it('rejects unknown, ambiguous IDs and invalid compositions', () => {
  const root = fixture();
  assert.equal(inspectContributions(catalog(), root, 'absent').ok, false);
  const collision = defineContribution({ id: 'demo.Document', owner: 'other' });
  assert.match(inspectContributions({ contributions: [...catalog().contributions, collision] }, root, 'demo.Document').issues[0]!.message, /ambiguous/u);
  const duplicate = catalog().contributions[0]!;
  assert.equal(inspectContributions({ contributions: [duplicate, duplicate] }, root).ok, false);
});

it('bounds candidate output and excludes generated and environment trees', () => {
  const root = fixture();
  for (const name of ['node_modules', '.venv311', 'dist', 'build']) {
    mkdirSync(join(root, 'src', name));
    writeFileSync(join(root, 'src', name, 'ignored.ts'), '// demo.Document');
  }
  writeFileSync(join(root, 'src', 'many.py'), Array.from({ length: 105 }, () => '# demo.Document').join('\n'));
  const result = inspectContributions(catalog(), root, 'demo.types');
  assert.equal(result.ok, true);
  assert.equal(result.contributions[0]!.source_match_count, 107);
  assert.equal(result.contributions[0]!.source_matches.length, 100);
  assert.equal(result.contributions[0]!.source_matches_truncated, true);
});

it('rejects outside roots and symlinks, and reports missing search paths', () => {
  const root = fixture();
  config(root, ['../outside'], [], ['tests']);
  assert.equal(inspectContributions(catalog(), root).ok, false);
  config(root, [root], [], ['tests']);
  assert.equal(inspectContributions(catalog(), root).ok, false);
  config(root, ['missing'], [], ['tests']);
  assert.deepEqual(inspectContributions(catalog(), root).search_scope.missing_paths, ['missing']);
  symlinkSync(join(root, 'tests'), join(root, 'alias'));
  config(root, ['alias'], [], ['tests']);
  assert.match(inspectContributions(catalog(), root).issues[0]!.message, /symlink/u);
});

it('rejects malformed config and unreadable source text', () => {
  const root = fixture();
  writeFileSync(join(root, 'src', 'bad.ts'), Buffer.from([0xff, 0xff]));
  assert.equal(inspectContributions(catalog(), root).ok, false);
  writeFileSync(join(root, 'functorial-kit.json'), '{}');
  assert.equal(inspectContributions(catalog(), root).ok, false);
});

it('exposes CLI inspect and rejects inspect flags on mutating commands', async () => {
  const root = fixture();
  const file = join(root, 'catalog.mjs');
  writeFileSync(file, 'export const contributionCatalog = { contributions: [] };\n');
  const args = ['--catalog', file, '--root', root];
  const result = await runContributionCli(['inspect', ...args]);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.output).version, 'kit.contributions.inspect.v1');
  assert.equal((await runContributionCli(['inspect', ...args, '--id', 'absent'])).status, 1);
  assert.equal((await runContributionCli(['sync', ...args, '--id', 'absent'])).status, 2);
});
