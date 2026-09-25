#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function jsonFiles(root, directory = root) {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await jsonFiles(root, path));
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(path);
  }
  return files;
}

function validateVector(path, value) {
  if (!isRecord(value) || !('input' in value) || typeof value.canonical_utf8 !== 'string' || typeof value.sha256 !== 'string') {
    throw new Error(`${path}: vector must contain input, canonical_utf8, and sha256`);
  }
  let canonical;
  try {
    canonical = JSON.parse(value.canonical_utf8);
  } catch (error) {
    throw new Error(`${path}: canonical_utf8 is not JSON: ${error.message}`);
  }
  const normalizedInput = JSON.stringify(stable(value.input));
  if (normalizedInput !== value.canonical_utf8) throw new Error(`${path}: canonical_utf8 does not canonically represent input`);
  if (JSON.stringify(stable(canonical)) !== value.canonical_utf8) throw new Error(`${path}: canonical_utf8 is not canonical`);
  if (sha256(value.canonical_utf8) !== value.sha256) throw new Error(`${path}: sha256 does not match canonical_utf8`);
}

export async function projectVectorSemantics(directory) {
  const root = resolve(directory);
  const files = await jsonFiles(root);
  if (files.length === 0) throw new Error(`${directory}: no JSON vectors found`);
  const vectors = [];
  for (const path of files) {
    const name = relative(root, path).split(sep).join('/');
    const value = JSON.parse(await readFile(path, 'utf8'));
    vectors.push({ path: name, value: stable(value) });
  }
  return { version: 'functorial-vector-semantics.v1', vectors };
}

export async function checkVectorSemantics(directory) {
  const projection = await projectVectorSemantics(directory);
  for (const vector of projection.vectors) validateVector(vector.path, vector.value);
}

async function main(argv) {
  const checkOnly = argv[0] === '--check';
  const directory = checkOnly ? argv[1] : argv[0];
  if (typeof directory !== 'string' || argv.length !== (checkOnly ? 2 : 1)) {
    throw new Error('usage: project-vector-semantics.mjs [--check] <vectors-directory>');
  }
  if (checkOnly) await checkVectorSemantics(directory);
  else process.stdout.write(`${JSON.stringify(await projectVectorSemantics(directory))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  });
}
