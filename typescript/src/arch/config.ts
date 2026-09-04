/** Project config `functorial-kit.json` — exact version literal, relative paths. */

import { defineFailureFamily, type Failure } from '../core/failure.ts';

export const CONFIG_VERSION = 'functorial-kit-config.v1';

export interface KitConfig {
  readonly version: typeof CONFIG_VERSION;
  readonly core_paths: readonly string[];
  readonly shell_paths: readonly string[];
  readonly test_paths: readonly string[];
  readonly registries_dir: string;
  readonly sketches: string;
  readonly baseline?: string;
}

export const configFailures = defineFailureFamily('kit.config', ['CONFIG_UNREADABLE', 'CONFIG_BAD_VERSION', 'CONFIG_MALFORMED'] as const);
export type ConfigFailure = Failure<(typeof configFailures.codes)[number]>;

function strings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}

export function parseConfig(text: string): KitConfig | ConfigFailure {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return configFailures.fail('CONFIG_UNREADABLE', 'functorial-kit.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null) return configFailures.fail('CONFIG_MALFORMED', 'config is not an object');
  const c = raw as Record<string, unknown>;
  if (c['version'] !== CONFIG_VERSION) {
    return configFailures.fail('CONFIG_BAD_VERSION', `expected ${CONFIG_VERSION}`, { actual: c['version'] });
  }
  if (
    !strings(c['core_paths']) ||
    !strings(c['shell_paths']) ||
    !strings(c['test_paths']) ||
    typeof c['registries_dir'] !== 'string' ||
    typeof c['sketches'] !== 'string' ||
    (c['baseline'] !== undefined && typeof c['baseline'] !== 'string')
  ) {
    return configFailures.fail('CONFIG_MALFORMED', 'config fields malformed');
  }
  return {
    version: CONFIG_VERSION,
    core_paths: c['core_paths'],
    shell_paths: c['shell_paths'],
    test_paths: c['test_paths'],
    registries_dir: c['registries_dir'],
    sketches: c['sketches'],
    ...(c['baseline'] === undefined ? {} : { baseline: c['baseline'] }),
  };
}
