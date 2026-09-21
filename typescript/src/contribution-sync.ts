/** Contribution registry projection and transactional project synchronization. */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { canonicalize, compareCodeUnits } from './core/canonical.ts';
import { isFailure, type Failure } from './core/failure.ts';
import { parseRegistry, REGISTRY_VERSIONS, type RegistryKind } from './core/registry.ts';
import { parseConfig } from './arch/config.ts';
import { validateSketches } from './sketch.ts';
import {
  composeContributions,
  type ComposedContribution,
  type Contribution,
  type ContributionCatalog,
  type ContributionIssue,
} from './contribution.ts';

export interface ProjectionIssue {
  readonly code: 'validation' | 'path' | 'registry' | 'state' | 'conflict' | 'sketch' | 'write';
  readonly message: string;
  readonly path: string;
}

export interface ContributionCheckResult {
  readonly ok: boolean;
  readonly changedPaths: readonly string[];
  readonly issues: readonly ProjectionIssue[];
}

export interface SyncWriter {
  write(path: string, text: string): void;
  replace(stagePath: string, targetPath: string): void;
}

export interface ProjectionOptions {
  readonly testIdExists?: (id: string) => boolean;
  readonly writer?: SyncWriter;
}

interface StateRecord {
  readonly content: unknown;
  readonly entry_index?: number;
}

interface StateDocument {
  version: string;
  registries: Record<RegistryKind, Record<string, StateRecord>>;
  sketches: Record<string, StateRecord>;
  [key: string]: unknown;
}

interface FilePlan {
  readonly relativePath: string;
  readonly targetPath: string;
  readonly before: string | null;
  readonly after: string;
}

const REGISTRY_KINDS: readonly RegistryKind[] = ['codecs', 'vocabularies', 'failures', 'ports'];
const STATE_VERSION = 'kit.contributions.sync.v1';
const DEFAULT_REGISTRIES_DIR = 'registries';
const DEFAULT_SKETCHES_PATH = 'sketches.json';
const statePathRelative = '.functorial/contributions.json';

function projectionIssue(code: ProjectionIssue['code'], path: string, message: string): ProjectionIssue {
  return { code, message, path };
}

function fromValidation(issues: readonly ContributionIssue[]): ProjectionIssue[] {
  return issues.map((item) => projectionIssue('validation', item.path, `${item.code}: ${item.message}`));
}

function sortedJson(value: unknown): unknown {
  if (!Array.isArray(value) && isRecord(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareCodeUnits).map((key) => [key, sortedJson(value[key])]));
  }
  if (Array.isArray(value)) return value.map(sortedJson);
  return value;
}

function serialize(value: unknown): string {
  return `${JSON.stringify(sortedJson(value), null, 2)}\n`;
}

function parseObject(text: string, path: string, code: ProjectionIssue['code']): Record<string, unknown> | ProjectionIssue {
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return projectionIssue(code, path, 'must be a JSON object');
    return raw as Record<string, unknown>;
  } catch {
    return projectionIssue(code, path, 'is not valid JSON');
  }
}

function canonicalOf(value: unknown, path: string, code: ProjectionIssue['code']): string | ProjectionIssue {
  const canonical = canonicalize(value);
  return isFailure(canonical) ? projectionIssue(code, path, 'contains a non-canonical value') : canonical;
}

function isProjectionIssue(value: unknown): value is ProjectionIssue {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['code'] === 'string' &&
    typeof (value as Record<string, unknown>)['message'] === 'string' &&
    typeof (value as Record<string, unknown>)['path'] === 'string'
  );
}

function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function emptyState(): StateDocument {
  return {
    version: STATE_VERSION,
    registries: { codecs: {}, vocabularies: {}, failures: {}, ports: {} },
    sketches: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseState(text: string | null, path: string): StateDocument | ProjectionIssue {
  if (text === null) return emptyState();
  const raw = parseObject(text, path, 'state');
  if (isProjectionIssue(raw)) return raw;
  if (raw['version'] !== STATE_VERSION) return projectionIssue('state', path, `expected version ${STATE_VERSION}`);
  if (!isRecord(raw['registries']) || !isRecord(raw['sketches'])) return projectionIssue('state', path, 'registries and sketches must be objects');
  const registries: Partial<Record<RegistryKind, Record<string, StateRecord>>> = {};
  for (const kind of REGISTRY_KINDS) {
    const source = raw['registries'][kind];
    if (!isRecord(source)) return projectionIssue('state', `${path}.registries.${kind}`, 'must be an object');
    const records: Record<string, StateRecord> = {};
    for (const [name, value] of Object.entries(source)) {
      if (!isRecord(value) || !('content' in value)) return projectionIssue('state', `${path}.registries.${kind}.${name}`, 'must contain content');
      records[name] = { content: value['content'] };
    }
    registries[kind] = records;
  }
  const sketches: Record<string, StateRecord> = {};
  for (const [objectId, value] of Object.entries(raw['sketches'])) {
    if (!isRecord(value) || !('content' in value)) return projectionIssue('state', `${path}.sketches.${objectId}`, 'must contain content');
    const index = value['entry_index'];
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
      return projectionIssue('state', `${path}.sketches.${objectId}.entry_index`, 'must be a non-negative safe integer');
    }
    sketches[objectId] = { content: value['content'], entry_index: index };
  }
  return { version: STATE_VERSION, registries: registries as StateDocument['registries'], sketches };
}

function safeTarget(root: string, userPath: string, label: string): string | ProjectionIssue {
  const rootResolved = resolve(root);
  const target = resolve(rootResolved, userPath);
  const rel = relative(rootResolved, target);
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) return projectionIssue('path', label, 'target escapes project root');
  let current = rootResolved;
  for (const segment of rel.split('/')) {
    current = join(current, segment);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (stat.isSymbolicLink()) return projectionIssue('path', label, `symlink target '${current}' is not allowed`);
  }
  if (existsSync(target) && !lstatSync(target).isFile()) return projectionIssue('path', label, 'target is not a regular file');
  return target;
}

function planRegistry(
  kind: RegistryKind,
  desired: readonly Record<string, unknown>[],
  previous: Record<string, StateRecord>,
  targetPath: string,
  relativePath: string,
): { plan?: FilePlan | undefined; state: Record<string, StateRecord>; issues: ProjectionIssue[] } {
  if (desired.length === 0 && Object.keys(previous).length === 0) return { state: {}, issues: [] };
  const issues: ProjectionIssue[] = [];
  const before = readText(targetPath);
  const base =
    before === null
      ? { version: REGISTRY_VERSIONS[kind], entries: [] as unknown[] }
      : parseObject(before, relativePath, 'registry');
  if (isProjectionIssue(base)) return { state: previous, issues: [base] };
  const parsed = parseRegistry(kind, before ?? serialize(base));
  if (isFailure(parsed)) return { state: previous, issues: [projectionIssue('registry', relativePath, `${parsed.code}: ${parsed.message}`)] };
  if (!Array.isArray(base['entries'])) return { state: previous, issues: [projectionIssue('registry', relativePath, 'entries must be an array')] };
  const existingEntries = base['entries'].slice();
  const byName = new Map<string, number[]>();
  existingEntries.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') return;
    const indexes = byName.get(entry['name']) ?? [];
    indexes.push(index);
    byName.set(entry['name'], indexes);
  });
  for (const [name, indexes] of byName) {
    if (indexes.length > 1) issues.push(projectionIssue('conflict', relativePath, `duplicate existing registry name '${name}'`));
  }
  const desiredByName = new Map<string, Record<string, unknown>>();
  for (const entry of desired) {
    const nameValue = entry['name'];
    if (typeof nameValue !== 'string') continue;
    const name = nameValue;
    desiredByName.set(name, entry);
    const canonical = canonicalOf(entry, `${relativePath}.${name}`, 'registry');
    if (isProjectionIssue(canonical)) issues.push(canonical);
  }
  const nextState: Record<string, StateRecord> = {};
  const output = existingEntries.slice();
  const updates = new Map<number, Record<string, unknown>>();
  const removals: number[] = [];
  const processed = new Set<string>();
  for (const [name, indexes] of byName) {
    const at = indexes[0];
    if (at === undefined) continue;
    const current = existingEntries[at]!;
    const currentCanonical = canonicalOf(current, `${relativePath}.${name}`, 'registry');
    if (isProjectionIssue(currentCanonical)) {
      issues.push(currentCanonical);
      continue;
    }
    const prior = previous[name];
    const wanted = desiredByName.get(name);
    if (prior === undefined) {
      if (wanted === undefined) continue;
      const wantedCanonical = canonicalOf(wanted, `${relativePath}.${name}`, 'registry');
      if (isProjectionIssue(wantedCanonical)) {
        issues.push(wantedCanonical);
        continue;
      }
      if (currentCanonical !== wantedCanonical) issues.push(projectionIssue('conflict', relativePath, `unmanaged registry entry '${name}' differs from the contribution`));
      else nextState[name] = { content: wanted };
      processed.add(name);
      continue;
    }
    const priorCanonical = canonicalOf(prior.content, `${relativePath}.${name}`, 'state');
    if (isProjectionIssue(priorCanonical)) {
      issues.push(priorCanonical);
      continue;
    }
    if (currentCanonical !== priorCanonical) {
      issues.push(projectionIssue('conflict', relativePath, `managed registry entry '${name}' changed since the last generated content`));
      processed.add(name);
      continue;
    }
    if (wanted !== undefined) {
      updates.set(at, wanted);
      nextState[name] = { content: wanted };
    } else removals.push(at);
    processed.add(name);
  }
  for (const index of [...updates.keys()].sort((a, b) => b - a)) output[index] = updates.get(index)!;
  for (const index of [...new Set(removals)].sort((a, b) => b - a)) output.splice(index, 1);
  for (const [name, wanted] of desiredByName) {
    if (processed.has(name)) continue;
    output.push(wanted);
    nextState[name] = { content: wanted };
  }
  if (issues.length > 0) return { state: previous, issues };
  const nextDocument = { ...base, entries: output };
  const after = serialize(nextDocument);
  const plan = before === after ? undefined : { relativePath, targetPath, before, after };
  return { plan, state: nextState, issues };
}

interface SketchSlot {
  entry: unknown;
  owner?: string;
}

function planSketches(
  composed: ComposedContribution,
  previous: Record<string, StateRecord>,
  targetPath: string,
  relativePath: string,
  testIdExists: (id: string) => boolean,
): { plan?: FilePlan | undefined; state: Record<string, StateRecord>; issues: ProjectionIssue[] } {
  const issues: ProjectionIssue[] = [];
  const before = readText(targetPath);
  const desired = new Map(composed.sketchOwnership.map((ownership) => [ownership.objectId, ownership.entry]));
  if (desired.size === 0 && Object.keys(previous).length === 0) return { state: {}, issues };
  const base =
    before === null
      ? { version: 'kit-sketches.v1', entries: [] as unknown[] }
      : parseObject(before, relativePath, 'sketch');
  if (isProjectionIssue(base)) return { state: previous, issues: [base] };
  if (!Array.isArray(base['entries'])) return { state: previous, issues: [projectionIssue('sketch', relativePath, 'entries must be an array')] };
  const existingIssues = before === null ? [] : validateSketches(before, testIdExists);
  issues.push(...existingIssues.map((item) => projectionIssue('sketch', `${relativePath}[${item.entry}]`, item.message)));

  const slots: SketchSlot[] = base['entries'].map((entry) => ({ entry }));
  const claimedIndexes = new Map<number, string>();
  const removals = new Set<number>();
  const replacements = new Map<number, unknown>();
  const processed = new Set<string>();

  for (const [objectId, record] of Object.entries(previous)) {
    const index = record.entry_index;
    if (index === undefined || !Number.isSafeInteger(index) || index < 0 || index >= slots.length) {
      issues.push(projectionIssue('conflict', relativePath, `managed sketch '${objectId}' is missing at recorded entry_index ${String(index)}`));
      processed.add(objectId);
      continue;
    }
    const priorOwner = claimedIndexes.get(index);
    if (priorOwner !== undefined) {
      issues.push(projectionIssue('conflict', relativePath, `managed sketches '${priorOwner}' and '${objectId}' claim entry_index ${index}`));
      processed.add(objectId);
      continue;
    }
    claimedIndexes.set(index, objectId);
    const currentCanonical = canonicalOf(slots[index]?.entry, `${relativePath}[${index}]`, 'sketch');
    const priorCanonical = canonicalOf(record.content, `.functorial/contributions.json.sketches.${objectId}`, 'state');
    if (isProjectionIssue(currentCanonical) || isProjectionIssue(priorCanonical) || currentCanonical !== priorCanonical) {
      issues.push(projectionIssue('conflict', relativePath, `managed sketch '${objectId}' changed or is missing relative to last generated content`));
      processed.add(objectId);
      continue;
    }
    const wanted = desired.get(objectId);
    if (wanted === undefined) removals.add(index);
    else replacements.set(index, wanted);
    processed.add(objectId);
  }

  const outputSlots: SketchSlot[] = [];
  slots.forEach((slot, index) => {
    const owner = claimedIndexes.get(index);
    if (owner !== undefined && removals.has(index)) return;
    const replacement = replacements.get(index);
    outputSlots.push(replacement === undefined ? slot : { entry: replacement, owner: owner! });
  });

  const availableByCanonical = new Map<string, SketchSlot[]>();
  for (const slot of outputSlots) {
    if (slot.owner !== undefined) continue;
    const canonical = canonicalOf(slot.entry, relativePath, 'sketch');
    if (isProjectionIssue(canonical)) {
      issues.push(canonical);
      continue;
    }
    const values = availableByCanonical.get(canonical) ?? [];
    values.push(slot);
    availableByCanonical.set(canonical, values);
  }
  for (const [objectId, wanted] of desired) {
    if (processed.has(objectId)) continue;
    const wantedCanonical = canonicalOf(wanted, `${relativePath}.${objectId}`, 'sketch');
    if (isProjectionIssue(wantedCanonical)) {
      issues.push(wantedCanonical);
      continue;
    }
    const candidates = (availableByCanonical.get(wantedCanonical) ?? []).filter((slot) => slot.owner === undefined);
    const slot = candidates[0];
    if (slot !== undefined) {
      slot.entry = wanted;
      slot.owner = objectId;
    } else {
      outputSlots.push({ entry: wanted, owner: objectId });
    }
  }

  const nextState: Record<string, StateRecord> = {};
  outputSlots.forEach((slot, index) => {
    if (slot.owner !== undefined) nextState[slot.owner] = { content: slot.entry, entry_index: index };
  });
  if (issues.length > 0) return { state: previous, issues };
  const nextDocument = { ...base, entries: outputSlots.map((slot) => slot.entry) };
  const after = serialize(nextDocument);
  const plannedIssues = validateSketches(after, testIdExists);
  if (plannedIssues.length > 0) {
    issues.push(...plannedIssues.map((item) => projectionIssue('sketch', `${relativePath}[${item.entry}]`, item.message)));
    return { state: previous, issues };
  }
  const plan = before === after ? undefined : { relativePath, targetPath, before, after };
  return { plan, state: nextState, issues };
}

function configuredOutputPaths(
  root: string,
  catalog: ContributionCatalog,
): { registriesDir: string; sketchesPath: string; issues: ProjectionIssue[] } {
  const issues: ProjectionIssue[] = [];
  let registriesDir = DEFAULT_REGISTRIES_DIR;
  let sketchesPath = DEFAULT_SKETCHES_PATH;
  const configPath = join(root, 'functorial-kit.json');
  if (existsSync(configPath)) {
    const config = parseConfig(readFileSync(configPath, 'utf8'));
    if (isFailure(config)) {
      issues.push(projectionIssue('path', 'functorial-kit.json', `${config.code}: ${config.message}`));
    } else {
      registriesDir = config.registries_dir;
      sketchesPath = config.sketches;
    }
  }
  if (catalog.registriesDir !== undefined) registriesDir = catalog.registriesDir;
  if (catalog.sketchesPath !== undefined) sketchesPath = catalog.sketchesPath;
  return { registriesDir, sketchesPath, issues };
}

function buildPlans(
  catalog: ContributionCatalog,
  root: string,
  options: ProjectionOptions,
): { plans: FilePlan[]; state?: StateDocument; composed?: ComposedContribution; issues: ProjectionIssue[] } {
  const issues: ProjectionIssue[] = [];
  const composed = composeContributions(catalog.contributions);
  if (isFailure(composed)) return { plans: [], issues: fromValidation((composed.context?.['issues'] as ContributionIssue[] | undefined) ?? []) };
  const rootResolved = resolve(root);
  const configured = configuredOutputPaths(rootResolved, catalog);
  issues.push(...configured.issues);
  if (issues.length > 0) return { plans: [], issues };
  const registriesDir = configured.registriesDir;
  const sketchesPath = configured.sketchesPath;
  const registryTargets = new Map<RegistryKind, string | ProjectionIssue>();
  for (const kind of REGISTRY_KINDS) {
    const userPath = join(registriesDir, `${kind}.json`);
    const target = safeTarget(rootResolved, userPath, `registries.${kind}`);
    registryTargets.set(kind, target);
    if (isProjectionIssue(target)) issues.push(target);
  }
  const sketchTarget = safeTarget(rootResolved, sketchesPath, 'sketches');
  if (isProjectionIssue(sketchTarget)) issues.push(sketchTarget);
  const stateTarget = safeTarget(rootResolved, statePathRelative, 'state');
  if (isProjectionIssue(stateTarget)) issues.push(stateTarget);
  if (issues.length > 0) return { plans: [], issues };
  const fixedRegistryTargets = new Map(REGISTRY_KINDS.map((kind) => [kind, registryTargets.get(kind) as string]));
  const fixedSketchTarget = sketchTarget as string;
  const fixedStateTarget = stateTarget as string;
  const paths = [fixedSketchTarget, fixedStateTarget, ...fixedRegistryTargets.values()];
  if (new Set(paths).size !== paths.length) issues.push(projectionIssue('path', '$', 'contribution output targets must be distinct'));
  if (issues.length > 0) return { plans: [], issues };
  const statePath = fixedStateTarget;
  const state = parseState(readText(statePath), statePathRelative);
  if (isProjectionIssue(state)) return { plans: [], issues: [state] };
  const plans: FilePlan[] = [];
  const nextState: StateDocument = { ...state, registries: { ...state.registries }, sketches: { ...state.sketches } };
  for (const kind of REGISTRY_KINDS) {
    const target = fixedRegistryTargets.get(kind)!;
    const relativePath = relative(rootResolved, target).split('\\').join('/');
    const result = planRegistry(kind, composed.registries[kind].entries as unknown as readonly Record<string, unknown>[], state.registries[kind], target, relativePath);
    issues.push(...result.issues);
    if (result.plan !== undefined) plans.push(result.plan);
    nextState.registries[kind] = result.state;
  }
  const sketchRelative = relative(rootResolved, fixedSketchTarget).split('\\').join('/');
  const sketchResult = planSketches(composed, state.sketches, fixedSketchTarget, sketchRelative, options.testIdExists ?? (() => true));
  issues.push(...sketchResult.issues);
  if (sketchResult.plan !== undefined) plans.push(sketchResult.plan);
  nextState.sketches = sketchResult.state;
  if (issues.length > 0) return { plans: [], issues };
  const stateAfter = serialize(nextState);
  const stateBefore = readText(fixedStateTarget);
  if (stateBefore !== stateAfter) plans.push({ relativePath: statePathRelative, targetPath: fixedStateTarget, before: stateBefore, after: stateAfter });
  return { plans, state: nextState, composed, issues };
}

const defaultWriter: SyncWriter = {
  write(path, text) {
    writeFileSync(path, text, 'utf8');
  },
  replace(stagePath, targetPath) {
    renameSync(stagePath, targetPath);
  },
};

function stageName(targetPath: string): string {
  return join(dirname(targetPath), `.${basename(targetPath)}.kit-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`);
}

interface CompletedWrite {
  readonly plan: FilePlan;
  readonly written: string | null;
}

interface RestorationConflict {
  readonly path: string;
  readonly message: string;
}

interface ApplyResult {
  readonly issue?: ProjectionIssue;
  readonly completed: readonly CompletedWrite[];
  readonly restorationConflicts: readonly RestorationConflict[];
}

function applyPlans(plans: readonly FilePlan[], writer: SyncWriter): ApplyResult {
  const stages: string[] = [];
  const completed: CompletedWrite[] = [];
  const restorationConflicts: RestorationConflict[] = [];
  try {
    for (const plan of plans) mkdirSync(dirname(plan.targetPath), { recursive: true });
    for (const plan of plans) {
      const stage = stageName(plan.targetPath);
      stages.push(stage);
      writer.write(stage, plan.after);
    }
    for (const plan of plans) {
      const current = readText(plan.targetPath);
      if (current !== plan.before && current !== plan.after) {
        return {
          issue: projectionIssue('write', plan.relativePath, 'source output changed during synchronization'),
          completed,
          restorationConflicts,
        };
      }
      if (current === plan.after) continue;
      try {
        writer.replace(stages[plans.indexOf(plan)]!, plan.targetPath);
        const written = readText(plan.targetPath);
        completed.push({ plan, written });
      } catch (replaceError) {
        const current = readText(plan.targetPath);
        if (current === plan.after) {
          completed.push({ plan, written: current });
          return {
            issue: projectionIssue('write', plan.relativePath, replaceError instanceof Error ? replaceError.message : String(replaceError)),
            completed,
            restorationConflicts,
          };
        }
        if (current !== plan.before) {
          restorationConflicts.push({
            path: plan.relativePath,
            message: `replacement failed after the output changed; current bytes differ from planning and generated content`,
          });
        }
        return {
          issue: projectionIssue('write', plan.relativePath, replaceError instanceof Error ? replaceError.message : String(replaceError)),
          completed,
          restorationConflicts,
        };
      }
    }
    for (const plan of plans) {
      if (readText(plan.targetPath) !== plan.after) {
        return {
          issue: projectionIssue('write', plan.relativePath, 'written output did not read back exactly'),
          completed,
          restorationConflicts,
        };
      }
    }
    return { completed, restorationConflicts };
  } catch (error) {
    return {
      issue: projectionIssue('write', '$', error instanceof Error ? error.message : String(error)),
      completed,
      restorationConflicts,
    };
  } finally {
    for (const stage of stages) if (existsSync(stage)) rmSync(stage, { force: true });
  }
}

function rollback(completed: readonly CompletedWrite[]): RestorationConflict[] {
  const conflicts: RestorationConflict[] = [];
  for (const { plan, written } of [...completed].reverse()) {
    try {
      const current = readText(plan.targetPath);
      if (current !== written) {
        conflicts.push({
          path: plan.relativePath,
          message: 'output changed after replacement; current bytes were left untouched',
        });
        continue;
      }
      if (plan.before === null) {
        if (existsSync(plan.targetPath)) unlinkSync(plan.targetPath);
      } else {
        writeFileSync(plan.targetPath, plan.before, 'utf8');
      }
    } catch (error) {
      conflicts.push({
        path: plan.relativePath,
        message: `restoration failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return conflicts;
}

export function checkContributions(
  catalog: ContributionCatalog,
  root: string,
  options: ProjectionOptions = {},
): ContributionCheckResult {
  try {
    const built = buildPlans(catalog, root, options);
    return { ok: built.issues.length === 0 && built.plans.length === 0, changedPaths: built.plans.map((plan) => plan.relativePath), issues: built.issues };
  } catch (error) {
    return { ok: false, changedPaths: [], issues: [projectionIssue('write', '$', error instanceof Error ? error.message : String(error))] };
  }
}

export function syncContributions(
  catalog: ContributionCatalog,
  root: string,
  options: ProjectionOptions = {},
): ContributionCheckResult {
  try {
    const built = buildPlans(catalog, root, options);
    if (built.issues.length > 0) return { ok: false, changedPaths: built.plans.map((plan) => plan.relativePath), issues: built.issues };
    const applied = applyPlans(built.plans, options.writer ?? defaultWriter);
    if (applied.issue !== undefined || applied.restorationConflicts.length > 0) {
      const restoreConflicts = rollback(applied.completed);
      const issues: ProjectionIssue[] = [];
      if (applied.issue !== undefined) issues.push(applied.issue);
      for (const conflict of [...applied.restorationConflicts, ...restoreConflicts]) {
        issues.push(projectionIssue('write', conflict.path, conflict.message));
      }
      return { ok: false, changedPaths: [], issues };
    }
    const originalChangedPaths = built.plans.map((plan) => plan.relativePath);
    const postcheck = buildPlans(catalog, root, options);
    if (postcheck.issues.length > 0 || postcheck.plans.length > 0) {
      return {
        ok: false,
        changedPaths: originalChangedPaths,
        issues: [
          ...postcheck.issues,
          projectionIssue('write', '$', 'post-sync validation found remaining drift or issues'),
        ],
      };
    }
    return { ok: true, changedPaths: originalChangedPaths, issues: [] };
  } catch (error) {
    return { ok: false, changedPaths: [], issues: [projectionIssue('write', '$', error instanceof Error ? error.message : String(error))] };
  }
}

function walkFiles(root: string, dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkFiles(root, full, out);
    else if (/\.(?:ts|mts|cts|tsx)$/.test(name)) out.push(full);
  }
}

export function testIdExistsFromProject(root: string): (id: string) => boolean {
  const configPath = join(root, 'functorial-kit.json');
  let testPaths = ['tests'];
  if (existsSync(configPath)) {
    const config = parseConfig(readFileSync(configPath, 'utf8'));
    if (!isFailure(config)) testPaths = [...config.test_paths];
  }
  const files: string[] = [];
  for (const path of testPaths) walkFiles(root, resolve(root, path), files);
  const text = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  return (id: string) => text.includes(id);
}

