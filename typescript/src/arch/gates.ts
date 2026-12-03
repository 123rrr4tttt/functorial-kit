/** Effect shell for the architecture gates: reads the project, runs the pure scan, registers tests. */

import type { ContributionCatalog } from '../contribution.ts';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { isFailure } from '../core/failure.ts';
import { parseRegistry, registryKinds, type RegistryKind } from '../core/registry.ts';
import { parseConfig, type KitConfig } from './config.ts';
import { gateNames, ratchet, scanArchitecture, violationKey, type GateName, type Registries, type ScanInput, type SourceFile, type Violation } from './scan.ts';

const SOURCE_EXT = /\.(?:ts|mts|cts|tsx)$/;
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git']);

function walk(root: string, dir: string, out: SourceFile[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (IGNORED_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(root, full, out);
    else if (SOURCE_EXT.test(name)) out.push({ path: relative(root, full).split('\\').join('/'), text: readFileSync(full, 'utf8') });
  }
}

function readRegistries(root: string, config: KitConfig): Registries {
  const read = <K extends RegistryKind>(kind: K) => {
    const path = join(root, config.registries_dir, `${kind}.json`);
    const text = existsSync(path) ? readFileSync(path, 'utf8') : `{"version":"kit-registry.${kind}.v1","entries":[]}`;
    const parsed = parseRegistry(kind, text);
    if (isFailure(parsed)) throw new Error(`${parsed.code}: ${parsed.message}`); // kit:boundary
    return parsed;
  };
  return { codecs: read('codecs'), vocabularies: read('vocabularies'), failures: read('failures'), ports: read('ports') };
}

export interface ProjectScan {
  readonly config: KitConfig;
  readonly violations: readonly Violation[];
  readonly baseline: readonly string[];
}

export function scanProject(root: string, catalog?: ContributionCatalog): ProjectScan {
  const configText = readFileSync(join(root, 'functorial-kit.json'), 'utf8');
  const config = parseConfig(configText);
  if (isFailure(config)) throw new Error(`${config.code}: ${config.message}`); // kit:boundary
  const sources: SourceFile[] = [];
  for (const p of [...config.core_paths, ...config.shell_paths]) walk(root, join(root, p), sources);
  const tests: SourceFile[] = [];
  for (const p of config.test_paths) walk(root, join(root, p), tests);
  const sketchesPath = join(root, config.sketches);
  const input: ScanInput = {
    config,
    sources,
    tests,
    registries: catalog === undefined ? readRegistries(root, config) : {
      codecs: { kind: 'codecs', entries: [] }, vocabularies: { kind: 'vocabularies', entries: [] },
      failures: { kind: 'failures', entries: [] }, ports: { kind: 'ports', entries: [] },
    },
    sketchesText: catalog === undefined && existsSync(sketchesPath) ? readFileSync(sketchesPath, 'utf8') : null,
    ...(catalog === undefined ? {} : { catalog }),
  };
  const baselinePath = config.baseline === undefined ? null : join(root, config.baseline);
  const baseline = baselinePath !== null && existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as string[]) : [];
  return { config, violations: scanArchitecture(input), baseline };
}

/** Register one node:test per gate. Set KIT_ARCH_BASELINE_WRITE=1 to (re)write the baseline instead. */
export function describeArchitectureGates(root: string, catalog?: ContributionCatalog): void {
  describe('architecture gates', () => {
    const scan = scanProject(root, catalog);
    if (process.env['KIT_ARCH_BASELINE_WRITE'] === '1' && scan.config.baseline !== undefined) {
      const keys = [...new Set(scan.violations.filter((v) => v.severity === 'fail').map(violationKey))].sort();
      writeFileSync(join(root, scan.config.baseline), `${JSON.stringify(keys, null, 2)}\n`);
    }
    const result = ratchet(scan.violations, scan.baseline);
    for (const gate of gateNames.members) {
      it(`[INVARIANT] ${gate}`, () => {
        const hits = result.new_violations.filter((v) => v.gate === gate);
        assert.deepEqual(hits, [], `${gate}: ${hits.length} new violation(s)\n${hits.map((h) => `  ${h.file}:${h.line} ${h.message}`).join('\n')}`);
      });
    }
    it('[INVARIANT] baseline has no stale entries', () => {
      assert.deepEqual(result.stale_baseline, [], `remove from baseline: ${result.stale_baseline.join(', ')}`);
    });
    for (const r of result.reports) {
      it(`report: ${r.gate} ${r.message}`, () => {
        assert.ok(true);
      });
    }
  });
}

export function gatesOf(violations: readonly Violation[]): ReadonlySet<GateName> {
  return new Set(violations.map((v) => v.gate));
}
