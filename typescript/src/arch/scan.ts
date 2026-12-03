/** Pure architecture scans over in-memory source files. Regex-based; heuristic gates by design. */

import { composeContributions, type ContributionCatalog } from '../contribution.ts';
import { isFailure } from '../core/failure.ts';
import { completeness, type Registry } from '../core/registry.ts';
import { defineVocabulary, type VocabularyMember } from '../core/vocab.ts';
import type { KitConfig } from './config.ts';
import { validateSketches, type SketchIssue } from '../sketch.ts';

export interface SourceFile {
  /** Path relative to project root, using `/`. */
  readonly path: string;
  readonly text: string;
}

export const gateNames = defineVocabulary('kit.arch_gate', [
  'import-direction',
  'no-throw-in-core',
  'registry-complete',
  'one-representation',
  'sketch-valid',
] as const);
export type GateName = VocabularyMember<typeof gateNames>;

export interface Violation {
  readonly gate: GateName;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  /** `fail` blocks; `report` is informational. */
  readonly severity: 'fail' | 'report';
}

export interface Declarations {
  readonly vocabularies: ReadonlyMap<string, readonly string[]>;
  readonly failures: ReadonlyMap<string, readonly string[]>;
  readonly codecs: ReadonlyMap<string, string>;
  readonly ports: ReadonlySet<string>;
}

export interface Registries {
  readonly codecs: Registry<'codecs'>;
  readonly vocabularies: Registry<'vocabularies'>;
  readonly failures: Registry<'failures'>;
  readonly ports: Registry<'ports'>;
}

export interface ScanInput {
  readonly config: KitConfig;
  readonly sources: readonly SourceFile[];
  readonly tests: readonly SourceFile[];
  readonly registries: Registries;
  readonly sketchesText: string | null;
  /** Native consumers use this catalog directly; no persisted registry comparison. */
  readonly catalog?: ContributionCatalog;
}

const under = (path: string, roots: readonly string[]): boolean => roots.some((r) => path === r || path.startsWith(`${r.replace(/\/$/, '')}/`));

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

const RE_IMPORT = /^\s*(?:import|export)\s+(?!type\s)[^'"]*?from\s+['"]([^'"]+)['"]/gm;
const RE_THROW = /\bthrow\b/g;
const RE_VOCAB = /defineVocabulary\(\s*['"]([^'"]+)['"]\s*,\s*\[([^\]]*)\]/g;
const RE_FAMILY = /defineFailureFamily\(\s*['"]([^'"]+)['"]\s*,\s*\[([^\]]*)\]/g;
const RE_CODEC = /defineCodec(?:<[^(]*>)?\(\s*\{([\s\S]*?)\bparse\b/g;
const RE_PORT = /^\s*export\s+(?:interface|type)\s+([A-Z]\w*)/gm;
const RE_HELPER = /^\s*(?:export\s+)?function\s+([a-z]\w*)\s*\(/gm;

function literals(list: string): string[] {
  return [...list.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!).sort();
}

/** Resolve a relative import specifier against the importing file's directory. */
function resolveImport(fromPath: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const parts = fromPath.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

export function collectDeclarations(sources: readonly SourceFile[]): Declarations {
  const vocabularies = new Map<string, string[]>();
  const failures = new Map<string, string[]>();
  const codecs = new Map<string, string>();
  const ports = new Set<string>();
  for (const f of sources) {
    for (const m of f.text.matchAll(RE_VOCAB)) vocabularies.set(m[1]!, literals(m[2]!));
    for (const m of f.text.matchAll(RE_FAMILY)) failures.set(m[1]!, literals(m[2]!));
    for (const m of f.text.matchAll(RE_CODEC)) {
      const name = /\bname\s*:\s*['"]([^'"]+)['"]/.exec(m[1]!);
      const disc = /\bdiscriminant\s*:\s*['"]([^'"]+)['"]/.exec(m[1]!);
      if (name && disc) codecs.set(name[1]!, disc[1]!);
    }
    for (const m of f.text.matchAll(RE_PORT)) ports.add(m[1]!);
  }
  return { vocabularies, failures, codecs, ports };
}

function importDirection(input: ScanInput): Violation[] {
  const out: Violation[] = [];
  const shellMarkers = ['/shell/', '/adapters/', '/features/'];
  for (const f of input.sources) {
    if (!under(f.path, input.config.core_paths)) continue;
    for (const m of f.text.matchAll(RE_IMPORT)) {
      const resolved = resolveImport(f.path, m[1]!);
      if (resolved === null) continue;
      const target = `/${resolved}`;
      if (under(resolved, input.config.shell_paths) || shellMarkers.some((s) => target.includes(s))) {
        out.push({ gate: 'import-direction', file: f.path, line: lineOf(f.text, m.index), message: `core imports ${m[1]}`, severity: 'fail' });
      }
    }
  }
  return out;
}

function noThrowInCore(input: ScanInput): Violation[] {
  const out: Violation[] = [];
  for (const f of input.sources) {
    if (!under(f.path, input.config.core_paths)) continue;
    const lines = f.text.split('\n');
    for (const m of f.text.matchAll(RE_THROW)) {
      const line = lineOf(f.text, m.index);
      const window = lines.slice(Math.max(0, line - 2), line).join('\n');
      if (window.includes('kit:boundary')) continue;
      out.push({ gate: 'no-throw-in-core', file: f.path, line, message: 'throw in core path', severity: 'fail' });
    }
  }
  return out;
}

function registryComplete(input: ScanInput, decl: Declarations): Violation[] {
  const out: Violation[] = [];
  const regPath = `${input.config.registries_dir}/`;
  const report = (kind: string, c: ReturnType<typeof completeness>) => {
    for (const n of c.missing_from_registry) out.push({ gate: 'registry-complete', file: `${regPath}${kind}.json`, line: 0, message: `${kind}: '${n}' declared in source but not registered`, severity: 'fail' });
    for (const n of c.missing_from_source) out.push({ gate: 'registry-complete', file: `${regPath}${kind}.json`, line: 0, message: `${kind}: '${n}' registered but not declared in source`, severity: 'fail' });
    for (const n of c.members_differ) out.push({ gate: 'registry-complete', file: `${regPath}${kind}.json`, line: 0, message: `${kind}: '${n}' members differ between source and registry`, severity: 'fail' });
  };
  report('vocabularies', completeness(new Map(input.registries.vocabularies.entries.map((e) => [e.name, e.members])), decl.vocabularies));
  report('failures', completeness(new Map(input.registries.failures.entries.map((e) => [e.name, e.codes])), decl.failures));
  report('codecs', completeness(new Map(input.registries.codecs.entries.map((e) => [e.name, [e.discriminant]])), new Map([...decl.codecs].map(([n, d]) => [n, [d]]))));
  // Ports: one direction only — every registered port must have an exported interface/type.
  for (const e of input.registries.ports.entries) {
    if (!decl.ports.has(e.name)) out.push({ gate: 'registry-complete', file: `${regPath}ports.json`, line: 0, message: `ports: '${e.name}' registered but no exported interface/type declares it`, severity: 'fail' });
  }
  return out;
}

function oneRepresentation(input: ScanInput, decl: Declarations): Violation[] {
  const out: Violation[] = [];
  const byDisc = new Map<string, string[]>();
  for (const [name, disc] of decl.codecs) byDisc.set(disc, [...(byDisc.get(disc) ?? []), name]);
  for (const [disc, names] of byDisc) {
    if (names.length > 1) out.push({ gate: 'one-representation', file: '(source)', line: 0, message: `discriminant '${disc}' shared by codecs ${names.sort().join(', ')}`, severity: 'fail' });
  }
  const helperFiles = new Map<string, Set<string>>();
  for (const f of input.sources) {
    for (const m of f.text.matchAll(RE_HELPER)) {
      const set = helperFiles.get(m[1]!) ?? new Set<string>();
      set.add(f.path);
      helperFiles.set(m[1]!, set);
    }
  }
  for (const [name, files] of helperFiles) {
    if (files.size >= 3) out.push({ gate: 'one-representation', file: '(source)', line: 0, message: `helper '${name}' defined in ${files.size} files (extract to core)`, severity: 'report' });
  }
  return out;
}

function sketchValid(input: ScanInput): Violation[] {
  if (input.sketchesText === null) return [];
  const issues: readonly SketchIssue[] = validateSketches(input.sketchesText);
  return issues.map((i) => ({ gate: 'sketch-valid', file: input.config.sketches, line: 0, message: i.message, severity: 'fail' }));
}

export function scanArchitecture(input: ScanInput): readonly Violation[] {
  const violations = [...importDirection(input), ...noThrowInCore(input)];
  // A native catalog is already the consumer's declaration. Composition checks its
  // actual references and conflicts; lexical reconstruction and JSON copies add no facts.
  if (input.catalog !== undefined) {
    const composed = composeContributions(input.catalog.contributions);
    if (isFailure(composed)) violations.push({
      gate: 'registry-complete', file: '(catalog)', line: 0,
      message: composed.message, severity: 'fail',
    });
  } else {
    const decl = collectDeclarations(input.sources);
    violations.push(...registryComplete(input, decl), ...oneRepresentation(input, decl), ...sketchValid(input));
  }
  return violations.sort((a, b) => a.gate.localeCompare(b.gate) || a.file.localeCompare(b.file) || a.line - b.line || a.message.localeCompare(b.message));
}

export function violationKey(v: Violation): string {
  return `${v.gate}|${v.file}|${v.message}`;
}

export interface Ratchet {
  readonly new_violations: readonly Violation[];
  readonly stale_baseline: readonly string[];
  readonly reports: readonly Violation[];
}

/** Apply a baseline: known violations tolerated; baseline entries that no longer hit are stale. */
export function ratchet(violations: readonly Violation[], baseline: readonly string[]): Ratchet {
  const known = new Set(baseline);
  const present = new Set(violations.map(violationKey));
  return {
    new_violations: violations.filter((v) => v.severity === 'fail' && !known.has(violationKey(v))),
    stale_baseline: baseline.filter((k) => !present.has(k)).sort(),
    reports: violations.filter((v) => v.severity === 'report'),
  };
}
