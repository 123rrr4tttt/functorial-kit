#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { lstat, mkdir, readFile, readdir, readlink, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..');
const MANIFEST_VERSION = 'functorial-test-suite.v2';
const EVIDENCE_VERSION = 'functorial-test-evidence.v1';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function insideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep));
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function taskPorts(task) {
  return task.ports ?? [];
}

function taskEvidence(task) {
  return task.evidence ?? { reuse: 'never', facets: [] };
}

function satisfied(status) {
  return status === 'passed' || status === 'kept';
}

export function portsCompatible(left, right) {
  for (const a of taskPorts(left)) {
    for (const b of taskPorts(right)) {
      if (a.name === b.name && (a.access === 'write' || b.access === 'write')) return false;
    }
  }
  return true;
}

function conflictingPortNames(left, right) {
  const names = new Set();
  for (const a of taskPorts(left)) {
    for (const b of taskPorts(right)) {
      if (a.name === b.name && (a.access === 'write' || b.access === 'write')) names.add(a.name);
    }
  }
  return [...names].sort();
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings`);
  }
}

async function visitMatchingFiles(directory, matches, consume) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await visitMatchingFiles(path, matches, consume);
    else if ((entry.isFile() || entry.isSymbolicLink()) && matches(entry.name)) await consume(path);
  }
}

export async function discoverCoveredFiles(root, rules) {
  const discovered = [];
  for (const [index, rule] of rules.entries()) {
    if (!isRecord(rule) || typeof rule.directory !== 'string' || typeof rule.prefix !== 'string' || typeof rule.suffix !== 'string') {
      throw new Error(`coverage[${index}] must declare directory, prefix, and suffix strings`);
    }
    const directory = resolve(root, rule.directory);
    if (!insideRoot(root, directory)) throw new Error(`coverage[${index}] escapes the suite root`);
    await visitMatchingFiles(
      directory,
      (name) => name.startsWith(rule.prefix) && name.endsWith(rule.suffix),
      async (path) => discovered.push(join(rule.directory, relative(directory, path)).split(sep).join('/')),
    );
  }
  return discovered.sort();
}

function validateProbe(probe, label, root) {
  if (!isRecord(probe)) throw new Error(`${label} must be an object`);
  assertStringArray(probe.command, `${label}.command`);
  if (probe.command.length === 0) throw new Error(`${label}.command must not be empty`);
  if (probe.cwd !== undefined && typeof probe.cwd !== 'string') throw new Error(`${label}.cwd must be a string`);
  if (!insideRoot(root, resolve(root, probe.cwd ?? '.'))) throw new Error(`${label}.cwd escapes the suite root`);
}

export async function validateManifest(manifest, root) {
  if (!isRecord(manifest) || manifest.version !== MANIFEST_VERSION) {
    throw new Error(`manifest version must be ${MANIFEST_VERSION}`);
  }
  if (!isRecord(manifest.ports)) throw new Error('manifest ports must be an object');
  if (!isRecord(manifest.facets)) throw new Error('manifest facets must be an object');
  if (!Array.isArray(manifest.coverage)) throw new Error('manifest coverage must be an array');
  if (!Array.isArray(manifest.tasks) || manifest.tasks.length === 0) throw new Error('manifest tasks must be a non-empty array');

  for (const [facetId, facet] of Object.entries(manifest.facets)) {
    if (!isRecord(facet)) throw new Error(`facet ${facetId} must be an object`);
    assertStringArray(facet.paths ?? [], `facet ${facetId}.paths`);
    if (!Array.isArray(facet.probes ?? [])) throw new Error(`facet ${facetId}.probes must be an array`);
    if (!Array.isArray(facet.checks ?? [])) throw new Error(`facet ${facetId}.checks must be an array`);
    for (const [index, path] of (facet.paths ?? []).entries()) {
      if (!insideRoot(root, resolve(root, path))) throw new Error(`facet ${facetId}.paths[${index}] escapes the suite root`);
    }
    for (const [index, probe] of (facet.probes ?? []).entries()) validateProbe(probe, `facet ${facetId}.probes[${index}]`, root);
    for (const [index, check] of (facet.checks ?? []).entries()) validateProbe(check, `facet ${facetId}.checks[${index}]`, root);
    if (facet.reflect !== undefined) validateProbe(facet.reflect, `facet ${facetId}.reflect`, root);
    if (facet.reflect !== undefined && (facet.checks ?? []).length === 0) {
      throw new Error(`facet ${facetId}.reflect requires at least one fast adequacy check`);
    }
  }

  const ids = new Set();
  const coveredBy = new Map();
  for (const [index, task] of manifest.tasks.entries()) {
    if (!isRecord(task) || typeof task.id !== 'string' || task.id.length === 0) throw new Error(`tasks[${index}] needs a non-empty id`);
    if (ids.has(task.id)) throw new Error(`duplicate task id: ${task.id}`);
    ids.add(task.id);
    if (typeof task.cwd !== 'string') throw new Error(`${task.id}.cwd must be a string`);
    if (!insideRoot(root, resolve(root, task.cwd))) throw new Error(`${task.id}.cwd escapes the suite root`);
    assertStringArray(task.command, `${task.id}.command`);
    if (task.command.length === 0) throw new Error(`${task.id}.command must not be empty`);
    assertStringArray(task.covers, `${task.id}.covers`);
    assertStringArray(task.dependsOn ?? [], `${task.id}.dependsOn`);
    if (!Array.isArray(task.ports ?? [])) throw new Error(`${task.id}.ports must be an array`);
    const claimedPorts = new Set();
    for (const port of taskPorts(task)) {
      if (!isRecord(port) || typeof port.name !== 'string' || !['read', 'write'].includes(port.access)) {
        throw new Error(`${task.id} has an invalid port claim`);
      }
      if (!(port.name in manifest.ports)) throw new Error(`${task.id} uses undeclared port ${port.name}`);
      if (claimedPorts.has(port.name)) throw new Error(`${task.id} claims port ${port.name} more than once`);
      claimedPorts.add(port.name);
    }
    const evidence = taskEvidence(task);
    if (!isRecord(evidence) || !['anchored', 'never'].includes(evidence.reuse)) throw new Error(`${task.id}.evidence.reuse must be anchored or never`);
    assertStringArray(evidence.facets ?? [], `${task.id}.evidence.facets`);
    for (const facet of evidence.facets ?? []) {
      if (!(facet in manifest.facets)) throw new Error(`${task.id} uses undeclared evidence facet ${facet}`);
    }
    if (evidence.reuse === 'anchored' && (evidence.facets ?? []).length === 0) {
      throw new Error(`${task.id} cannot reuse evidence without dependency facets`);
    }
    for (const file of task.covers) {
      const owners = coveredBy.get(file) ?? [];
      owners.push(task.id);
      coveredBy.set(file, owners);
    }
  }

  for (const task of manifest.tasks) {
    for (const dependency of task.dependsOn ?? []) {
      if (!ids.has(dependency)) throw new Error(`${task.id} depends on unknown task ${dependency}`);
      if (dependency === task.id) throw new Error(`${task.id} cannot depend on itself`);
    }
  }

  const visiting = new Set();
  const visited = new Set();
  const byId = new Map(manifest.tasks.map((task) => [task.id, task]));
  function visit(id) {
    if (visiting.has(id)) throw new Error(`dependency cycle includes ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of ids) visit(id);

  const discovered = await discoverCoveredFiles(root, manifest.coverage);
  const discoveredSet = new Set(discovered);
  const missing = discovered.filter((file) => !coveredBy.has(file));
  const duplicate = [...coveredBy].filter(([, owners]) => owners.length !== 1).map(([file, owners]) => `${file} (${owners.join(', ')})`);
  const unknown = [...coveredBy.keys()].filter((file) => !discoveredSet.has(file));
  if (missing.length || duplicate.length || unknown.length) {
    const parts = [];
    if (missing.length) parts.push(`unassigned tests: ${missing.join(', ')}`);
    if (duplicate.length) parts.push(`multiply assigned tests: ${duplicate.join(', ')}`);
    if (unknown.length) parts.push(`covered paths are not discovered tests: ${unknown.join(', ')}`);
    throw new Error(parts.join('; '));
  }
  return manifest;
}

async function snapshotPath(root, declaredPath, cache = new Map()) {
  const absolute = resolve(root, declaredPath);
  if (!insideRoot(root, absolute)) throw new Error(`evidence path escapes the suite root: ${declaredPath}`);
  async function snapshot(path, visiting) {
    let stat;
    try {
      stat = await lstat(path);
    } catch (error) {
      if (error?.code === 'ENOENT') return { type: 'missing', qualified: false };
      throw error;
    }
    if (stat.isSymbolicLink()) {
      const target = await readlink(path);
      const actualPath = resolve(dirname(path), target);
      if (visiting.has(actualPath)) return { type: 'symlink', target, qualified: false, cycle: true };
      const targetSnapshot = await snapshot(actualPath, new Set(visiting).add(actualPath));
      return {
        type: 'symlink',
        target,
        targetDigest: digest(targetSnapshot),
        qualified: targetSnapshot.qualified,
      };
    }
    if (cache.has(path) && !visiting.has(path)) return cache.get(path);
    let value;
    if (stat.isFile()) {
      value = { type: 'file', digest: createHash('sha256').update(await readFile(path)).digest('hex'), qualified: true };
    } else if (stat.isDirectory()) {
      const entries = await readdir(path, { withFileTypes: true });
      const children = [];
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const childPath = join(path, entry.name);
        children.push([entry.name, await snapshot(childPath, new Set(visiting).add(childPath))]);
      }
      value = { type: 'directory', children, qualified: children.every(([, child]) => child.qualified) };
    } else {
      value = { type: 'other', mode: stat.mode, qualified: false };
    }
    return value;
  }
  if (cache.has(absolute)) return { path: declaredPath.split(sep).join('/'), value: await cache.get(absolute) };
  const pending = snapshot(absolute, new Set([absolute]));
  cache.set(absolute, pending);
  return { path: declaredPath.split(sep).join('/'), value: await pending };
}

function runProbe(root, probe) {
  return new Promise((resolveProbe) => {
    const child = spawn(probe.command[0], probe.command.slice(1), {
      cwd: resolve(root, probe.cwd ?? '.'),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolveProbe({ command: probe.command, cwd: probe.cwd ?? '.', ...result });
    };
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (error) => finish({ ok: false, code: null, stdout: '', stderr: error.message }));
    child.on('close', (code, signal) => finish({
      ok: code === 0,
      code,
      signal: signal ?? null,
      stdout: Buffer.concat(stdout).toString('utf8').trim(),
      stderr: Buffer.concat(stderr).toString('utf8').trim(),
    }));
  });
}

export async function computeTaskAnchors(manifest, root) {
  const snapshots = new Map();
  const pathSnapshot = (path) => snapshotPath(root, path, snapshots);
  const facetEntries = await Promise.all(Object.entries(manifest.facets).map(async ([id, facet]) => {
    const [paths, probes, checks, reflected] = await Promise.all([
      Promise.all((facet.paths ?? []).map(pathSnapshot)),
      Promise.all((facet.probes ?? []).map((probe) => runProbe(root, probe))),
      Promise.all((facet.checks ?? []).map((check) => runProbe(root, check))),
      facet.reflect === undefined ? null : runProbe(root, facet.reflect),
    ]);
    let reflection = null;
    let reflectionQualified = true;
    if (reflected !== null) {
      reflectionQualified = reflected.ok;
      if (reflected.ok) {
        try {
          reflection = {
            command: reflected.command,
            cwd: reflected.cwd,
            output: stable(JSON.parse(reflected.stdout)),
          };
        } catch {
          reflectionQualified = false;
          reflection = { command: reflected.command, cwd: reflected.cwd, output: null };
        }
      } else {
        reflection = { command: reflected.command, cwd: reflected.cwd, output: null };
      }
    }
    const checkResults = checks.map((check) => ({ command: check.command, cwd: check.cwd, ok: check.ok }));
    const observation = { id, paths, probes, reflection, checks: checkResults };
    return [id, {
      digest: digest(observation),
      kind: reflected === null ? 'identity' : 'reflection',
      qualifiable: reflectionQualified
        && paths.every((snapshot) => snapshot.value.qualified)
        && probes.every((probe) => probe.ok)
        && checks.every((check) => check.ok),
    }];
  }));
  const facets = new Map(facetEntries);
  const anchors = new Map();
  for (const task of manifest.tasks) {
    const evidence = taskEvidence(task);
    const covered = await Promise.all(task.covers.map(pathSnapshot));
    const dependencies = (evidence.facets ?? []).map((id) => ({ id, ...facets.get(id) }));
    const identity = {
      schema: EVIDENCE_VERSION,
      task: {
        id: task.id,
        cwd: task.cwd,
        command: task.command,
        covers: task.covers,
        dependsOn: task.dependsOn ?? [],
        ports: task.ports ?? [],
        evidence,
      },
      host: { platform: process.platform, arch: process.arch },
      dependencies,
      covered,
    };
    anchors.set(task.id, {
      anchor: digest(identity),
      qualifiable: dependencies.every((facet) => facet.qualifiable)
        && covered.every((snapshot) => snapshot.value.qualified),
      facets: dependencies.map((facet) => ({ id: facet.id, kind: facet.kind, digest: facet.digest })),
    });
  }
  return anchors;
}

export function judgeTaskEvidence(tasks, anchors, ledger, fresh = false) {
  const judgments = new Map();
  for (const task of tasks) {
    const evidence = taskEvidence(task);
    const anchor = anchors.get(task.id);
    const prior = ledger.tasks?.[task.id];
    if (fresh) judgments.set(task.id, { status: 'affected', reason: 'fresh-run' });
    else if (evidence.reuse === 'never') judgments.set(task.id, { status: 'affected', reason: 'reuse-never' });
    else if (!anchor?.qualifiable) judgments.set(task.id, { status: 'unknown', reason: 'unqualified-reflection' });
    else if (prior?.status !== 'passed') judgments.set(task.id, { status: 'unknown', reason: 'no-prior-pass' });
    else if (prior.anchor !== anchor.anchor) judgments.set(task.id, { status: 'affected', reason: 'observation-changed' });
    else judgments.set(task.id, { status: 'transportable', reason: 'observation-equivalent' });
  }
  return judgments;
}

export function selectTaskIds(reflection, requested) {
  const requestedIds = requested instanceof Set ? requested : new Set(requested);
  const unknown = [...requestedIds].filter((id) => !reflection.nodes.has(id));
  if (unknown.length > 0) throw new Error(`unknown task id: ${unknown.join(', ')}`);
  const selected = new Set(requestedIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of selected) {
      for (const dependency of reflection.dependencies.get(id) ?? []) {
        if (!selected.has(dependency)) {
          selected.add(dependency);
          changed = true;
        }
      }
    }
  }
  return selected;
}

export function qualifyKeptTasks(tasks, anchors, ledger, fresh = false) {
  return new Set([...judgeTaskEvidence(tasks, anchors, ledger, fresh)]
    .filter(([, judgment]) => judgment.status === 'transportable')
    .map(([id]) => id));
}

export function reflectSuiteStructure(tasks, judgments = new Map()) {
  const nodes = new Map();
  const dependencies = new Map();
  const conflicts = new Map();
  const orderEdges = [];
  const conflictEdges = [];

  for (const task of tasks) {
    const judgment = judgments.get(task.id) ?? { status: 'affected', reason: 'not-judged' };
    nodes.set(task.id, { id: task.id, judgment });
    dependencies.set(task.id, new Set(task.dependsOn ?? []));
    conflicts.set(task.id, new Set());
    for (const before of task.dependsOn ?? []) orderEdges.push({ before, after: task.id });
  }

  for (let leftIndex = 0; leftIndex < tasks.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < tasks.length; rightIndex += 1) {
      const left = tasks[leftIndex];
      const right = tasks[rightIndex];
      const ports = conflictingPortNames(left, right);
      if (ports.length === 0) continue;
      conflicts.get(left.id).add(right.id);
      conflicts.get(right.id).add(left.id);
      conflictEdges.push({ left: left.id, right: right.id, ports });
    }
  }

  return { nodes, dependencies, conflicts, orderEdges, conflictEdges };
}

export async function loadEvidence(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    if (!isRecord(parsed) || parsed.version !== EVIDENCE_VERSION || !isRecord(parsed.tasks)) {
      return { ledger: { version: EVIDENCE_VERSION, tasks: {} }, warning: `ignored incompatible evidence at ${path}` };
    }
    return { ledger: parsed, warning: null };
  } catch (error) {
    if (error?.code === 'ENOENT') return { ledger: { version: EVIDENCE_VERSION, tasks: {} }, warning: null };
    return { ledger: { version: EVIDENCE_VERSION, tasks: {} }, warning: `ignored unreadable evidence at ${path}: ${error.message}` };
  }
}

export function updateEvidence(ledger, results, anchors, now = new Date().toISOString()) {
  const tasks = { ...(ledger.tasks ?? {}) };
  for (const result of results) {
    if (result.status === 'passed') {
      const anchor = anchors.get(result.id);
      tasks[result.id] = { status: 'passed', anchor: anchor.anchor, facets: anchor.facets, recordedAt: now };
    } else if (result.status === 'failed') {
      delete tasks[result.id];
    }
  }
  return { version: EVIDENCE_VERSION, tasks: stable(tasks) };
}

export async function writeEvidence(path, ledger) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(stable(ledger), null, 2)}\n`, 'utf8');
  await rename(temporary, path);
}

export function planWavesFromReflection(reflection, jobs, selected = new Set(reflection.nodes.keys())) {
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('jobs must be a positive integer');
  const unknown = [...selected].filter((id) => !reflection.nodes.has(id));
  if (unknown.length > 0) throw new Error(`unknown task id: ${unknown.join(', ')}`);
  const pending = new Set(selected);
  const completed = new Set();
  const waves = [];

  function closeTransportable() {
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of [...pending]) {
        if (reflection.nodes.get(id).judgment.status !== 'transportable') continue;
        if (![...reflection.dependencies.get(id)].every((dependency) => completed.has(dependency))) continue;
        pending.delete(id);
        completed.add(id);
        changed = true;
      }
    }
  }

  while (pending.size > 0) {
    closeTransportable();
    if (pending.size === 0) break;
    const wave = [];
    for (const id of reflection.nodes.keys()) {
      if (!pending.has(id)) continue;
      if (![...reflection.dependencies.get(id)].every((dependency) => completed.has(dependency))) continue;
      if (wave.length >= jobs) break;
      if (wave.every((selected) => !reflection.conflicts.get(id).has(selected))) wave.push(id);
    }
    if (wave.length === 0) throw new Error('no runnable task; dependency graph is cyclic or incomplete');
    waves.push(wave);
    for (const id of wave) {
      pending.delete(id);
      completed.add(id);
    }
  }
  return waves;
}

export function planWaves(tasks, jobs, precompleted = new Set()) {
  const judgments = new Map(tasks.map((task) => [task.id, precompleted.has(task.id)
    ? { status: 'transportable', reason: 'precompleted' }
    : { status: 'affected', reason: 'not-precompleted' }]));
  return planWavesFromReflection(reflectSuiteStructure(tasks, judgments), jobs);
}

function runTask(root, task) {
  const startedAt = Date.now();
  return new Promise((resolveTask) => {
    const child = spawn(task.command[0], task.command.slice(1), {
      cwd: resolve(root, task.cwd),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolveTask({ id: task.id, elapsedMs: Date.now() - startedAt, output: Buffer.concat(output).toString('utf8'), ...result });
    };
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    child.on('error', (error) => {
      output.push(Buffer.from(`${error.stack ?? error.message}\n`));
      finish({ status: 'failed', code: null });
    });
    child.on('close', (code, signal) => {
      if (signal) output.push(Buffer.from(`terminated by signal ${signal}\n`));
      finish({ status: code === 0 ? 'passed' : 'failed', code });
    });
  });
}

export async function runSuite(root, tasks, jobs, options = {}) {
  const write = options.write ?? ((text) => process.stdout.write(text));
  const onResult = options.onResult ?? (async () => {});
  const fallbackJudgments = new Map(tasks.map((task) => [task.id, options.keepable?.has(task.id)
    ? { status: 'transportable', reason: 'legacy-keepable' }
    : { status: 'affected', reason: 'legacy-execution' }]));
  const reflection = options.reflection ?? reflectSuiteStructure(tasks, fallbackJudgments);
  const selected = options.selected ?? new Set(reflection.nodes.keys());
  const unknownSelection = [...selected].filter((id) => !reflection.nodes.has(id));
  if (unknownSelection.length > 0) throw new Error(`unknown task id: ${unknownSelection.join(', ')}`);
  const pending = new Set(selected);
  const running = new Map();
  const results = new Map();

  function settlePending() {
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of [...pending]) {
        const dependencies = [...reflection.dependencies.get(id)];
        const blockedBy = dependencies.filter((dependency) => ['failed', 'blocked'].includes(results.get(dependency)?.status));
        if (blockedBy.length > 0) {
          pending.delete(id);
          results.set(id, { id, status: 'blocked', blockedBy, elapsedMs: 0, output: '' });
          changed = true;
        } else if (reflection.nodes.get(id).judgment.status === 'transportable'
          && dependencies.every((dependency) => satisfied(results.get(dependency)?.status))) {
          pending.delete(id);
          results.set(id, { id, status: 'kept', elapsedMs: 0, output: '' });
          write(`\n[KEPT] ${id}: prior local evidence transported across unchanged facets\n`);
          changed = true;
        }
      }
    }
  }

  while (pending.size > 0 || running.size > 0) {
    settlePending();
    let launched = false;
    for (const task of tasks) {
      if (running.size >= jobs || !pending.has(task.id)) continue;
      if (![...reflection.dependencies.get(task.id)].every((id) => satisfied(results.get(id)?.status))) continue;
      if (![...running.keys()].every((id) => !reflection.conflicts.get(task.id).has(id))) continue;
      pending.delete(task.id);
      write(`\n[START] ${task.id}: ${task.command.join(' ')}\n`);
      const promise = runTask(root, task).then((result) => ({ id: task.id, result }));
      running.set(task.id, promise);
      launched = true;
    }
    if (running.size === 0) {
      if (pending.size > 0) throw new Error(`scheduler stalled with pending tasks: ${[...pending].join(', ')}`);
      break;
    }
    if (!launched || running.size >= jobs) {
      const { id, result } = await Promise.race(running.values());
      running.delete(id);
      results.set(id, result);
      if (['passed', 'failed'].includes(result.status)) await onResult(result);
      write(`\n[${result.status.toUpperCase()}] ${id} (${(result.elapsedMs / 1000).toFixed(2)}s)\n`);
      if (result.output) write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
    }
  }
  for (const task of tasks) {
    if (!results.has(task.id)) results.set(task.id, { id: task.id, status: 'not_run', elapsedMs: 0, output: '' });
  }
  return tasks.map((task) => results.get(task.id));
}

function parseArgs(argv, defaultRoot = DEFAULT_ROOT) {
  const options = {
    manifest: join(defaultRoot, 'test-suite.json'),
    evidence: undefined,
    plan: false,
    fresh: false,
    jobs: undefined,
    only: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--plan') options.plan = true;
    else if (arg === '--fresh') options.fresh = true;
    else if (arg === '--manifest') options.manifest = resolve(argv[++i]);
    else if (arg === '--evidence') options.evidence = resolve(argv[++i]);
    else if (arg === '--jobs') options.jobs = Number(argv[++i]);
    else if (arg === '--only') options.only.push(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  const envJobs = process.env.FUNCTORIAL_TEST_JOBS === undefined ? undefined : Number(process.env.FUNCTORIAL_TEST_JOBS);
  options.jobs ??= envJobs ?? Math.min(availableParallelism(), 6);
  if (!Number.isInteger(options.jobs) || options.jobs < 1) throw new Error('--jobs/FUNCTORIAL_TEST_JOBS must be a positive integer');
  return options;
}

export async function main(argv = process.argv.slice(2), defaultRoot = DEFAULT_ROOT) {
  const options = parseArgs(argv, defaultRoot);
  const root = dirname(options.manifest);
  const evidencePath = options.evidence ?? join(root, '.functorial', 'test-evidence.v1.json');
  const manifest = JSON.parse(await readFile(options.manifest, 'utf8'));
  await validateManifest(manifest, root);
  const anchors = await computeTaskAnchors(manifest, root);
  const { ledger, warning } = await loadEvidence(evidencePath);
  if (warning) process.stderr.write(`[EVIDENCE] ${warning}\n`);
  const judgments = judgeTaskEvidence(manifest.tasks, anchors, ledger, options.fresh);
  const reflection = reflectSuiteStructure(manifest.tasks, judgments);
  const selected = selectTaskIds(reflection, new Set(options.only));
  const judgmentIds = (status) => [...judgments].filter(([, judgment]) => judgment.status === status).map(([id]) => id);

  if (options.plan) {
    for (const status of ['transportable', 'affected', 'unknown']) {
      const ids = judgmentIds(status);
      process.stdout.write(`external ${status}: ${ids.length > 0 ? ids.join(', ') : '(none)'}\n`);
    }
    process.stdout.write(`reflected order edges: ${reflection.orderEdges.length}\n`);
    process.stdout.write(`reflected conflict edges: ${reflection.conflictEdges.length}\n`);
    for (const [index, wave] of planWavesFromReflection(reflection, options.jobs, selected).entries()) {
      process.stdout.write(`execution wave ${index + 1}: ${wave.join(', ')}\n`);
    }
    return;
  }

  const startedAt = Date.now();
  process.stdout.write(`[JUDGMENT] ${judgmentIds('transportable').length} transportable, ${judgmentIds('affected').length} affected, ${judgmentIds('unknown').length} unknown\n`);
  let currentLedger = ledger;
  const results = await runSuite(root, manifest.tasks, options.jobs, {
    reflection,
    selected,
    onResult: async (result) => {
      if (!['passed', 'failed'].includes(result.status)) return;
      currentLedger = updateEvidence(currentLedger, [result], anchors, new Date().toISOString());
      await writeEvidence(evidencePath, currentLedger);
    },
  });
  await writeEvidence(evidencePath, updateEvidence(currentLedger, results, anchors));
  const passed = results.filter((result) => result.status === 'passed').length;
  const kept = results.filter((result) => result.status === 'kept').length;
  const failed = results.filter((result) => result.status === 'failed');
  const blocked = results.filter((result) => result.status === 'blocked');
  const notRun = results.filter((result) => result.status === 'not_run').length;
  process.stdout.write(`\n[SUMMARY] ${passed} passed, ${kept} kept, ${failed.length} failed, ${blocked.length} blocked, ${notRun} not run, ${((Date.now() - startedAt) / 1000).toFixed(2)}s elapsed\n`);
  for (const result of blocked) process.stdout.write(`[BLOCKED] ${result.id} by ${result.blockedBy.join(', ')}\n`);
  if (failed.length > 0 || blocked.length > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  });
}
