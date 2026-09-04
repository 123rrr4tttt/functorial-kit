/** Append-only single-file registries with exact version literals. Pure: takes file text. */

import { defineFailureFamily, type Failure } from './failure.ts';
import { defineVocabulary, type VocabularyMember } from './vocab.ts';

export const registryFailures = defineFailureFamily('kit.registry', [
  'REGISTRY_UNREADABLE',
  'REGISTRY_BAD_VERSION',
  'REGISTRY_MALFORMED',
] as const);

export type RegistryFailure = Failure<(typeof registryFailures.codes)[number]>;

export const registryKinds = defineVocabulary('kit.registry_kind', ['codecs', 'vocabularies', 'failures', 'ports'] as const);
export type RegistryKind = VocabularyMember<typeof registryKinds>;

export const REGISTRY_VERSIONS: Readonly<Record<RegistryKind, string>> = {
  codecs: 'kit-registry.codecs.v1',
  vocabularies: 'kit-registry.vocabularies.v1',
  failures: 'kit-registry.failures.v1',
  ports: 'kit-registry.ports.v1',
};

export interface CodecEntry {
  readonly name: string;
  readonly discriminant: string;
}
export interface VocabularyEntry {
  readonly name: string;
  readonly members: readonly string[];
}
export interface FailureEntry {
  readonly name: string;
  readonly codes: readonly string[];
}
export interface PortEntry {
  readonly name: string;
}

export interface RegistryEntries {
  codecs: CodecEntry;
  vocabularies: VocabularyEntry;
  failures: FailureEntry;
  ports: PortEntry;
}

export interface Registry<K extends RegistryKind> {
  readonly kind: K;
  readonly entries: readonly RegistryEntries[K][];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function validEntry(kind: RegistryKind, entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const e = entry as Record<string, unknown>;
  if (typeof e['name'] !== 'string') return false;
  switch (kind) {
    case 'codecs':
      return typeof e['discriminant'] === 'string';
    case 'vocabularies':
      return isStringArray(e['members']);
    case 'failures':
      return isStringArray(e['codes']);
    case 'ports':
      return true;
    default:
      return registryKinds.assertNever(kind);
  }
}

export function parseRegistry<K extends RegistryKind>(kind: K, text: string): Registry<K> | RegistryFailure {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return registryFailures.fail('REGISTRY_UNREADABLE', `${kind}: not JSON`);
  }
  if (typeof raw !== 'object' || raw === null) {
    return registryFailures.fail('REGISTRY_MALFORMED', `${kind}: not an object`);
  }
  const obj = raw as Record<string, unknown>;
  if (obj['version'] !== REGISTRY_VERSIONS[kind]) {
    return registryFailures.fail('REGISTRY_BAD_VERSION', `${kind}: expected ${REGISTRY_VERSIONS[kind]}`, {
      actual: obj['version'],
    });
  }
  if (!Array.isArray(obj['entries']) || !obj['entries'].every((entry) => validEntry(kind, entry))) {
    return registryFailures.fail('REGISTRY_MALFORMED', `${kind}: malformed entries`);
  }
  return { kind, entries: obj['entries'] as RegistryEntries[K][] };
}

export interface Completeness {
  readonly missing_from_registry: readonly string[];
  readonly missing_from_source: readonly string[];
  readonly members_differ: readonly string[];
}

/** Bidirectional completeness between declarations found in source and registry entries. */
export function completeness(
  registered: ReadonlyMap<string, readonly string[]>,
  declared: ReadonlyMap<string, readonly string[]>,
): Completeness {
  const missing_from_registry = [...declared.keys()].filter((k) => !registered.has(k)).sort();
  const missing_from_source = [...registered.keys()].filter((k) => !declared.has(k)).sort();
  const members_differ = [...declared.keys()]
    .filter((k) => {
      const a = registered.get(k);
      if (a === undefined) return false;
      const b = declared.get(k)!;
      const sa = [...a].sort().join('\u0000');
      const sb = [...b].sort().join('\u0000');
      return sa !== sb;
    })
    .sort();
  return { missing_from_registry, missing_from_source, members_differ };
}
