/** Read-only navigation over explicit declarations and bounded source references. */
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import { parseConfig } from './arch/config.ts';
import { composeContributions, type AnyContribution, type ContributionCatalog } from './contribution.ts';
import { isFailure } from './core/failure.ts';

export interface InspectMatch {
  readonly path: string;
  readonly line: number;
  readonly terms: readonly string[];
}

export interface InspectIssue {
  readonly path: string;
  readonly message: string;
}

export interface InspectedContribution {
  readonly id: string;
  readonly owner?: string;
  readonly depends_on: readonly string[];
  readonly dependents: readonly string[];
  readonly objects: readonly {
    id: string; kind: string; owner?: string; references: readonly string[]; referenced_by: readonly string[];
  }[];
  readonly registries: {
    codecs: readonly { name: string; discriminant: string }[];
    vocabularies: readonly { name: string; members: readonly string[] }[];
    failures: readonly { name: string; codes: readonly string[] }[];
    ports: readonly { name: string }[];
  };
  readonly factory: { symbol: string | null };
  readonly witnesses: readonly string[];
  readonly source_matches: readonly InspectMatch[];
  readonly test_matches: readonly InspectMatch[];
  readonly source_match_count: number;
  readonly test_match_count: number;
  readonly source_matches_truncated: boolean;
  readonly test_matches_truncated: boolean;
}

export interface ContributionInspection {
  readonly command: 'contributions inspect';
  readonly version: 'kit.contributions.inspect.v1';
  readonly root: string;
  readonly ok: boolean;
  readonly query: string | null;
  readonly contributions: readonly InspectedContribution[];
  readonly issues: readonly InspectIssue[];
  readonly search_scope: {
    method: 'literal-references';
    core_paths: readonly string[];
    shell_paths: readonly string[];
    test_paths: readonly string[];
    complete_dependency_graph: false;
    match_limit: number;
    missing_paths: readonly string[];
  };
}

const LIMIT = 100;
const IGNORED = new Set(['node_modules', '.git', '.venv', '.tox', 'venv', 'dist', 'build', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache']);
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx|jsx|py)$/u;

function stringsIn(value: unknown, result: Set<string>): void {
  if (typeof value === 'string') {
    if (value.startsWith('test:')) result.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) stringsIn(item, result);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) stringsIn(item, result);
  }
}

function inside(root: string, path: string): boolean {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

function readablePath(root: string, candidate: string, issues: InspectIssue[]): string | undefined {
  const path = resolve(root, candidate);
  if (!inside(root, path)) {
    issues.push({ path: candidate, message: 'inspection path escapes project root' });
    return undefined;
  }
  let current = root;
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      issues.push({ path: relative(root, current).split(sep).join('/'), message: 'inspection does not follow symlinks' });
      return undefined;
    }
  }
  return path;
}

interface SourceFile { path: string; lines: readonly string[]; test: boolean }

function collectFiles(
  root: string,
  sourcePaths: readonly string[],
  testPaths: readonly string[],
  catalogPath: string | undefined,
  issues: InspectIssue[],
  missing: Set<string>,
): readonly SourceFile[] {
  const paths = new Map<string, boolean>();
  function walk(path: string, test: boolean): void {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      issues.push({ path: relative(root, path).split(sep).join('/'), message: 'inspection does not follow symlinks' });
      return;
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (!IGNORED.has(name) && !name.startsWith('.venv')) walk(join(path, name), test);
      }
    } else if (stat.isFile() && SOURCE_EXTENSION.test(path)) {
      paths.set(path, (paths.get(path) ?? false) || test);
    }
  }
  for (const [items, test] of [[sourcePaths, false], [testPaths, true]] as const) {
    for (const item of items) {
      if (isAbsolute(item)) {
        issues.push({ path: item, message: 'configured inspection paths must be relative' });
        continue;
      }
      const target = readablePath(root, item, issues);
      if (target === undefined) continue;
      if (!existsSync(target)) { missing.add(item); continue; }
      try { walk(target, test); }
      catch (error) { issues.push({ path: item, message: error instanceof Error ? error.message : String(error) }); }
    }
  }
  if (catalogPath !== undefined && inside(root, resolve(catalogPath))) {
    const target = readablePath(root, relative(root, resolve(catalogPath)), issues);
    if (target !== undefined && existsSync(target)) paths.set(target, paths.get(target) ?? false);
  }
  const files: SourceFile[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const [path, test] of [...paths].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    try { files.push({ path: relative(root, path).split(sep).join('/'), lines: decoder.decode(readFileSync(path)).split(/\r?\n/u), test }); }
    catch (error) { issues.push({ path, message: error instanceof Error ? error.message : String(error) }); }
  }
  return files;
}

function describeContribution(item: AnyContribution, all: readonly AnyContribution[], files: readonly SourceFile[]): InspectedContribution {
  const ids = new Set(item.objects.map((object) => object.id));
  const dependents = all.filter((other) => other.id !== item.id && (
    other.dependsOn.includes(item.id) || other.objects.some((object) => object.references?.some((ref) => ids.has(ref)))
  )).map((other) => other.id);
  const witnesses = new Set<string>();
  for (const sketch of item.sketches) stringsIn(sketch.entry, witnesses);
  const symbol = item.factory?.name || null;
  const registries = {
    codecs: item.codecs.map(({ name, discriminant }) => ({ name, discriminant })),
    vocabularies: item.vocabularies.map(({ name, members }) => ({ name, members })),
    failures: item.failures.map(({ name, codes }) => ({ name, codes })),
    ports: item.ports.map(({ name }) => ({ name })),
  };
  const terms = [...new Set([
    item.id, ...ids, ...(symbol === null ? [] : [symbol]),
    ...Object.values(registries).flatMap((entries) => entries.map((entry) => entry.name)),
    ...[...witnesses].map((witness) => witness.slice(5)),
  ])].filter(Boolean).sort();
  const source: InspectMatch[] = [];
  const tests: InspectMatch[] = [];
  for (const file of files) {
    file.lines.forEach((line, index) => {
      const hits = terms.filter((term) => line.includes(term));
      if (hits.length > 0) (file.test ? tests : source).push({ path: file.path, line: index + 1, terms: hits });
    });
  }
  return {
    id: item.id, ...(item.owner === undefined ? {} : { owner: item.owner }), depends_on: item.dependsOn, dependents,
    objects: item.objects.map((object) => ({ ...object, references: object.references ?? [], referenced_by: all.flatMap((contribution) => contribution.objects.filter((other) => other.references?.includes(object.id)).map((other) => other.id)) })),
    registries, factory: { symbol }, witnesses: [...witnesses].sort(),
    source_matches: source.slice(0, LIMIT), test_matches: tests.slice(0, LIMIT),
    source_match_count: source.length, test_match_count: tests.length,
    source_matches_truncated: source.length > LIMIT, test_matches_truncated: tests.length > LIMIT,
  };
}

export function inspectContributions(catalog: ContributionCatalog, root: string, query?: string, catalogPath?: string): ContributionInspection {
  root = resolve(root);
  const issues: InspectIssue[] = [];
  const missing = new Set<string>();
  let core: readonly string[] = ['src'];
  let shell: readonly string[] = [];
  let tests: readonly string[] = ['tests'];
  let selected: readonly AnyContribution[] = [];
  const configPath = join(root, 'functorial-kit.json');
  try {
    const safe = readablePath(root, 'functorial-kit.json', issues);
    if (safe !== undefined && existsSync(configPath)) {
      const config = parseConfig(readFileSync(configPath, 'utf8'));
      if (isFailure(config)) issues.push({ path: 'functorial-kit.json', message: config.message });
      else { core = config.core_paths; shell = config.shell_paths; tests = config.test_paths; }
    }
    const composed = composeContributions(catalog.contributions);
    if (isFailure(composed)) {
      const detail = composed.context?.['issues'];
      if (Array.isArray(detail)) {
        for (const item of detail) {
          if (item !== null && typeof item === 'object' && typeof item.path === 'string' && typeof item.message === 'string') {
            issues.push({ path: item.path, message: item.message });
          }
        }
      }
      if (issues.length === 0) issues.push({ path: 'contributionCatalog', message: composed.message });
    }
    else {
      selected = query === undefined ? composed.contributions : composed.contributions.filter((item) => item.id === query || item.objects.some((object) => object.id === query));
      if (query !== undefined && selected.length !== 1) issues.push({ path: '--id', message: selected.length === 0 ? `unknown contribution or object ID: ${query}` : `ambiguous contribution or object ID: ${query}` });
    }
    if (!existsSync(root) || !lstatSync(root).isDirectory()) issues.push({ path: root, message: 'project root is not a directory' });
    const files = issues.length === 0 ? collectFiles(root, [...core, ...shell], tests, catalogPath, issues, missing) : [];
    return {
      command: 'contributions inspect', version: 'kit.contributions.inspect.v1', root, ok: issues.length === 0, query: query ?? null,
      contributions: issues.length === 0 ? selected.map((item) => describeContribution(item, catalog.contributions, files)) : [],
      issues, search_scope: { method: 'literal-references', core_paths: core, shell_paths: shell, test_paths: tests, complete_dependency_graph: false, match_limit: LIMIT, missing_paths: [...missing].sort() },
    };
  } catch (error) {
    issues.push({ path: root, message: error instanceof Error ? error.message : String(error) });
    return { command: 'contributions inspect', version: 'kit.contributions.inspect.v1', root, ok: false, query: query ?? null, contributions: [], issues, search_scope: { method: 'literal-references', core_paths: core, shell_paths: shell, test_paths: tests, complete_dependency_graph: false, match_limit: LIMIT, missing_paths: [...missing].sort() } };
  }
}
