/** CLI boundary for inert contribution catalogs. Factories are never invoked here. */

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { checkContributions, syncContributions, testIdExistsFromProject, type ContributionCheckResult } from './contribution-sync.ts';
import type { ContributionCatalog } from './contribution.ts';
import { inspectContributions } from './contribution-inspect.ts';

export const CONTRIBUTIONS_USAGE = 'usage: functorial-kit contributions check|sync|inspect --catalog <module-file> --root <project-root> [--id <contribution-or-object-id> (inspect only)]';

export interface ContributionCliResult {
  readonly status: 0 | 1 | 2;
  readonly output: string;
}

function result(status: 0 | 1 | 2, value: unknown): ContributionCliResult {
  return { status, output: `${JSON.stringify(value, null, 2)}\n` };
}

function parseArgs(argv: readonly string[]): { command?: 'check' | 'sync' | 'inspect'; catalog?: string; root?: string; id?: string; usage?: boolean } {
  const [command, ...rest] = argv;
  if (command !== 'check' && command !== 'sync' && command !== 'inspect') return { usage: true };
  const parsed: { command: 'check' | 'sync' | 'inspect'; catalog?: string; root?: string; id?: string } = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i]!;
    const value = rest[i + 1];
    if ((flag !== '--catalog' && flag !== '--root' && !(command === 'inspect' && flag === '--id')) || value === undefined || value.startsWith('--')) return { usage: true };
    if (flag === '--catalog') parsed.catalog = value;
    else if (flag === '--root') parsed.root = value;
    else parsed.id = value;
    i += 1;
  }
  return parsed;
}

async function loadCatalog(path: string): Promise<ContributionCatalog | string> {
  let imported: unknown;
  try {
    imported = await import(pathToFileURL(resolve(path)).href);
  } catch (error) {
    return `catalog import failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (typeof imported !== 'object' || imported === null) return 'catalog module must export contributionCatalog';
  const catalog = (imported as Record<string, unknown>)['contributionCatalog'];
  if (typeof catalog !== 'object' || catalog === null || !Array.isArray((catalog as Record<string, unknown>)['contributions'])) {
    return 'catalog must export contributionCatalog with a contributions array';
  }
  const record = catalog as Record<string, unknown>;
  if (record['registriesDir'] !== undefined && typeof record['registriesDir'] !== 'string') return 'catalog registriesDir must be a string';
  if (record['sketchesPath'] !== undefined && typeof record['sketchesPath'] !== 'string') return 'catalog sketchesPath must be a string';
  return catalog as ContributionCatalog;
}

export async function runContributionCli(argv: readonly string[]): Promise<ContributionCliResult> {
  const args = parseArgs(argv);
  if (args.usage === true || args.command === undefined || args.catalog === undefined || args.root === undefined) {
    return result(2, { command: 'contributions', usage: CONTRIBUTIONS_USAGE });
  }
  const catalog = await loadCatalog(args.catalog);
  if (typeof catalog === 'string') return result(1, { command: `contributions ${args.command}`, ok: false, changedPaths: [], issues: [{ code: 'validation', message: catalog, path: 'contributionCatalog' }] });
  if (args.command === 'inspect') {
    const report = inspectContributions(catalog, args.root, args.id, resolve(args.catalog));
    return result(report.ok ? 0 : 1, { ...report, catalog: resolve(args.catalog) });
  }
  const options = { testIdExists: testIdExistsFromProject(resolve(args.root)) };
  const report: ContributionCheckResult =
    args.command === 'check' ? checkContributions(catalog, resolve(args.root), options) : syncContributions(catalog, resolve(args.root), options);
  return result(report.ok ? 0 : 1, {
    command: `contributions ${args.command}`,
    catalog: resolve(args.catalog),
    root: resolve(args.root),
    ok: report.ok,
    changedPaths: report.changedPaths,
    issues: report.issues,
  });
}
