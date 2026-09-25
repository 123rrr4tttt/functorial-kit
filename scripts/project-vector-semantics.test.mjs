import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { checkVectorSemantics, projectVectorSemantics } from './project-vector-semantics.mjs';

function vector(input) {
  const canonical_utf8 = JSON.stringify(Object.fromEntries(Object.entries(input).sort(([left], [right]) => left.localeCompare(right))));
  return { input, canonical_utf8, sha256: 'replace-in-test' };
}

async function writeVector(path, value, formatting = 2) {
  const { createHash } = await import('node:crypto');
  value.sha256 = createHash('sha256').update(value.canonical_utf8).digest('hex');
  await writeFile(path, `${JSON.stringify(value, null, formatting)}\n`);
}

test('[REFLECTION] formatting and outer key order do not change vector semantics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-vector-reflection-'));
  await mkdir(join(root, 'set'));
  const path = join(root, 'set', 'one.json');
  const first = vector({ a: 1, b: 2 });
  await writeVector(path, first, 2);
  const before = await projectVectorSemantics(root);
  await writeFile(path, JSON.stringify({ sha256: first.sha256, canonical_utf8: first.canonical_utf8, input: { b: 2, a: 1 } }));
  const after = await projectVectorSemantics(root);
  assert.deepEqual(after, before);
});

test('[FAILURE_PRESERVED] an invalid semantic witness fails the fast adequacy check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'functorial-vector-reflection-invalid-'));
  const value = vector({ a: 1 });
  value.sha256 = 'not-the-digest';
  await writeFile(join(root, 'invalid.json'), JSON.stringify(value));
  await projectVectorSemantics(root);
  await assert.rejects(checkVectorSemantics(root), /sha256 does not match/);
});
