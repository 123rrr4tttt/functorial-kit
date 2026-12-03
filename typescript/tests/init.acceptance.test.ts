/** Acceptance §8: `kit init` yields a project whose ordinary test command is green; seeded violations fail. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { writeScaffold } from '../src/init.ts';

const KIT = new URL('..', import.meta.url).pathname;

function runTests(dir: string): { status: number | null; out: string } {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT']; // otherwise the child runner refuses to run files
  const r = spawnSync(process.execPath, ['--test', 'tests/architecture.test.ts', 'tests/counter.laws.test.ts', 'tests/example-codec.laws.test.ts'], { cwd: dir, encoding: 'utf8', env });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

describe('kit init acceptance', () => {
  let dir = '';
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'functorial-kit-init-'));
    writeScaffold(dir, { kitSpec: `file:${KIT}` });
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(KIT.replace(/\/$/, ''), join(dir, 'node_modules', 'functorial-kit'));
    symlinkSync(join(KIT, 'node_modules', 'fast-check'), join(dir, 'node_modules', 'fast-check'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('[INVARIANT] scaffolded project is green with no project code beyond the example', () => {
    const r = runTests(dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[IDEMPOTENCE\] read is idempotent/);
    assert.match(r.out, /\[ROUNDTRIP\]/);
    assert.equal(existsSync(join(dir, 'registries')), false);
    assert.equal(existsSync(join(dir, 'sketches.json')), false);
  });

  it('[INVARIANT] a throw in core/ fails no-throw-in-core', () => {
    writeFileSync(join(dir, 'src/core/bad.ts'), `export function f(): never {\n  throw new Error('no');\n}\n`);
    const r = runTests(dir);
    rmSync(join(dir, 'src/core/bad.ts'));
    assert.notEqual(r.status, 0);
    assert.match(r.out, /no-throw-in-core: 1 new violation/);
  });

  it('[INVARIANT] a fake name does not impose a separate law registration', () => {
    writeFileSync(join(dir, 'src/shell/stub.ts'), `export class StubCounter { async increment() {} async read() { return 0; } }\n`);
    const r = runTests(dir);
    rmSync(join(dir, 'src/shell/stub.ts'));
    assert.equal(r.status, 0, r.out);
  });
});
