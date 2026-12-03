/** Declarative contributions and their ordered, factory-free projection. */

import { canonicalize } from './core/canonical.ts';
import { defineFailureFamily, isFailure, type Failure, type FailureFamily } from './core/failure.ts';
import {
  type CodecEntry,
  type FailureEntry,
  type PortEntry,
  type Registry,
  type RegistryKind,
  type VocabularyEntry,
} from './core/registry.ts';
import type { Vocabulary } from './core/vocab.ts';
import type { Codec } from './core/codec.ts';

export const contributionFailures = defineFailureFamily('kit.contribution', ['CONTRIBUTION_INVALID'] as const);
export type ContributionFailureCode = (typeof contributionFailures.codes)[number];
export type ContributionFailure = Failure<ContributionFailureCode>;

export type ContributionIssueCode =
  | 'binding_mismatch'
  | 'invalid_spec'
  | 'duplicate_contribution'
  | 'dependency_order'
  | 'duplicate_object'
  | 'missing_object_reference'
  | 'registry_conflict'
  | 'codec_discriminant_conflict'
  | 'duplicate_sketch_owner';

export interface ContributionIssue {
  readonly code: ContributionIssueCode;
  readonly message: string;
  readonly path: string;
}

export interface ContributionObject {
  readonly id: string;
  readonly kind: string;
  readonly owner?: string;
  readonly references?: readonly string[];
}

/** An authored kit-sketches.v1 entry plus the contributed object that owns its projection. */
export interface ContributionSketch {
  readonly objectId: string;
  readonly entry: Readonly<Record<string, unknown>>;
}

export type ContributionCodecs = readonly Pick<Codec<never, string>, 'name' | 'discriminant'>[];

export type AnyContribution = Contribution<any, any, ContributionCodecs>;

export interface ContributionCatalog {
  readonly contributions: readonly AnyContribution[];
  readonly registriesDir?: string;
  readonly sketchesPath?: string;
}

export interface ContributionSpec<
  Context = unknown,
  Binding = unknown,
  Codecs extends ContributionCodecs = ContributionCodecs,
> {
  readonly id: string;
  readonly owner?: string;
  readonly dependsOn?: readonly string[];
  readonly objects?: readonly ContributionObject[];
  readonly codecs?: Codecs;
  readonly vocabularies?: readonly Vocabulary<string>[];
  readonly failures?: readonly FailureFamily<string>[];
  readonly ports?: readonly PortEntry[];
  readonly sketches?: readonly ContributionSketch[];
  readonly factory?: (context: Context) => Binding;
}

export interface Contribution<
  Context = unknown,
  Binding = unknown,
  Codecs extends ContributionCodecs = ContributionCodecs,
> {
  readonly kind: 'kit.contribution.v1';
  readonly id: string;
  readonly owner?: string;
  readonly dependsOn: readonly string[];
  readonly objects: readonly ContributionObject[];
  readonly codecs: Codecs;
  readonly vocabularies: readonly Vocabulary<string>[];
  readonly failures: readonly FailureFamily<string>[];
  readonly ports: readonly PortEntry[];
  readonly sketches: readonly ContributionSketch[];
  readonly factory?: (context: Context) => Binding;
}

export type ComposedRegistryEntries = {
  readonly [K in RegistryKind]: Registry<K>;
};

export interface ComposedContribution<Context = unknown, Binding = unknown> {
  readonly kind: 'kit.contributions.composed.v1';
  readonly contributions: readonly Contribution<Context, Binding, ContributionCodecs>[];
  readonly objects: readonly ContributionObject[];
  readonly registries: ComposedRegistryEntries;
  readonly sketches: readonly Readonly<Record<string, unknown>>[];
  readonly sketchOwnership: readonly { readonly objectId: string; readonly entry: Readonly<Record<string, unknown>> }[];
  assemble(context: Context): readonly Binding[];
}

const noFactory = Symbol('kit.contribution.no_factory');

function issue(code: ContributionIssueCode, path: string, message: string): ContributionIssue {
  return { code, message, path };
}

function failWith(issues: readonly ContributionIssue[]): ContributionFailure {
  return contributionFailures.fail('CONTRIBUTION_INVALID', `${issues.length} contribution issue(s)`, { issues });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown, path: string, issues: ContributionIssue[]): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issues.push(issue('invalid_spec', path, 'must be an array'));
    return undefined;
  }
  if (!value.every((item) => typeof item === 'string')) {
    issues.push(issue('invalid_spec', path, 'every item must be a string'));
    return undefined;
  }
  return [...value];
}

function objects(value: unknown, path: string, issues: ContributionIssue[]): ContributionObject[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issues.push(issue('invalid_spec', path, 'must be an array'));
    return undefined;
  }
  const result: ContributionObject[] = [];
  value.forEach((raw, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(raw)) {
      issues.push(issue('invalid_spec', itemPath, 'must be an object'));
      return;
    }
    const id = raw['id'];
    const kind = raw['kind'];
    const owner = raw['owner'];
    if (typeof id !== 'string' || id.length === 0) issues.push(issue('invalid_spec', `${itemPath}.id`, 'must be a non-empty string'));
    if (typeof kind !== 'string' || kind.length === 0) issues.push(issue('invalid_spec', `${itemPath}.kind`, 'must be a non-empty string'));
    if (owner !== undefined && (typeof owner !== 'string' || owner.length === 0)) issues.push(issue('invalid_spec', `${itemPath}.owner`, 'must be a non-empty string'));
    const refs = stringArray(raw['references'], `${itemPath}.references`, issues);
    if (typeof id !== 'string' || typeof kind !== 'string' || (owner !== undefined && typeof owner !== 'string') || refs === undefined) return;
    result.push({ id, kind, ...(owner === undefined ? {} : { owner }), ...(refs.length === 0 ? {} : { references: refs }) });
  });
  return result;
}

function sketches(value: unknown, path: string, issues: ContributionIssue[]): ContributionSketch[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issues.push(issue('invalid_spec', path, 'must be an array'));
    return undefined;
  }
  const result: ContributionSketch[] = [];
  value.forEach((raw, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(raw) || !isRecord(raw['entry'])) {
      issues.push(issue('invalid_spec', itemPath, 'must contain an entry object'));
      return;
    }
    const objectId = raw['objectId'];
    if (typeof objectId !== 'string' || objectId.length === 0) {
      issues.push(issue('invalid_spec', `${itemPath}.objectId`, 'must be a non-empty string'));
      return;
    }
    result.push({ objectId, entry: raw['entry'] });
  });
  return result;
}

function validateSpec(spec: unknown, rootPath = '$'): ContributionIssue[] {
  const issues: ContributionIssue[] = [];
  if (!isRecord(spec)) return [issue('invalid_spec', rootPath, 'must be an object')];
  if (typeof spec['id'] !== 'string' || spec['id'].length === 0) issues.push(issue('invalid_spec', `${rootPath}.id`, 'must be a non-empty string'));
  if (spec['owner'] !== undefined && (typeof spec['owner'] !== 'string' || spec['owner'].length === 0)) issues.push(issue('invalid_spec', `${rootPath}.owner`, 'must be a non-empty string'));
  if (spec['factory'] !== undefined && typeof spec['factory'] !== 'function') issues.push(issue('invalid_spec', `${rootPath}.factory`, 'must be a function'));
  const deps = stringArray(spec['dependsOn'], `${rootPath}.dependsOn`, issues);
  const specs = objects(spec['objects'], `${rootPath}.objects`, issues);
  const authored = sketches(spec['sketches'], `${rootPath}.sketches`, issues);
  for (const [field, kind] of [
    ['codecs', 'Codec'],
    ['vocabularies', 'Vocabulary'],
    ['failures', 'FailureFamily'],
    ['ports', 'registry entry'],
  ] as const) {
    const value = spec[field];
    if (value === undefined) continue;
    if (!Array.isArray(value)) issues.push(issue('invalid_spec', `${rootPath}.${field}`, 'must be an array'));
    else if (!value.every((item) => isRecord(item) && typeof item['name'] === 'string')) {
      issues.push(issue('invalid_spec', `${rootPath}.${field}`, `every item must be a ${kind} with a name`));
    }
  }
  if (deps !== undefined && new Set(deps).size !== deps.length) issues.push(issue('invalid_spec', `${rootPath}.dependsOn`, 'contains duplicate IDs'));
  if (specs !== undefined && new Set(specs.map((object) => object.id)).size !== specs.length) {
    issues.push(issue('duplicate_object', `${rootPath}.objects`, 'contains duplicate object IDs'));
  }
  if (specs !== undefined && authored !== undefined) {
    const ids = new Set(specs.map((object) => object.id));
    const owners = new Set<string>();
    for (const sketch of authored) {
      if (!ids.has(sketch.objectId)) issues.push(issue('missing_object_reference', `${rootPath}.sketches`, `objectId '${sketch.objectId}' is not in this contribution`));
      if (owners.has(sketch.objectId)) issues.push(issue('duplicate_sketch_owner', `${rootPath}.sketches`, `objectId '${sketch.objectId}' owns more than one sketch`));
      owners.add(sketch.objectId);
    }
  }
  return issues;
}

/** Declaration is inert: all runtime validation is aggregated by composeContributions. */
export function defineContribution<
  Context = unknown,
  Binding = unknown,
  Codecs extends ContributionCodecs = ContributionCodecs,
>(spec: ContributionSpec<Context, Binding, Codecs>): Contribution<Context, Binding, Codecs> {
  const record = spec as unknown as Record<string, unknown>;
  const objectIssues: ContributionIssue[] = [];
  const parsedObjects = objects(record['objects'], '$.objects', objectIssues);
  const sketchIssues: ContributionIssue[] = [];
  const parsedSketches = sketches(record['sketches'], '$.sketches', sketchIssues);
  return {
    kind: 'kit.contribution.v1',
    id: spec.id,
    ...(spec.owner === undefined ? {} : { owner: spec.owner }),
    dependsOn: spec.dependsOn === undefined ? [] : Array.isArray(spec.dependsOn) ? [...spec.dependsOn] : (spec.dependsOn as never),
    objects: objectIssues.length > 0 || parsedObjects === undefined ? (record['objects'] as never) : parsedObjects,
    codecs: (spec.codecs === undefined ? [] : Array.isArray(spec.codecs) ? [...spec.codecs] : spec.codecs) as unknown as Codecs,
    vocabularies: spec.vocabularies === undefined ? [] : Array.isArray(spec.vocabularies) ? [...spec.vocabularies] : (spec.vocabularies as never),
    failures: spec.failures === undefined ? [] : Array.isArray(spec.failures) ? [...spec.failures] : (spec.failures as never),
    ports: spec.ports === undefined ? [] : Array.isArray(spec.ports) ? [...spec.ports] : (spec.ports as never),
    sketches: sketchIssues.length > 0 || parsedSketches === undefined ? (record['sketches'] as never) : parsedSketches,
    ...(spec.factory === undefined ? {} : { factory: spec.factory }),
  };
}

function projectedEntry(kind: RegistryKind, declaration: unknown): Record<string, unknown> | ContributionIssue {
  if (!isRecord(declaration) || typeof declaration['name'] !== 'string') {
    return issue('invalid_spec', `$.${kind}`, 'declaration must have a name');
  }
  if (kind === 'codecs') {
    if (typeof declaration['discriminant'] !== 'string') return issue('invalid_spec', '$.codecs', 'codec discriminant must be a string');
    return { name: declaration['name'], discriminant: declaration['discriminant'] };
  }
  if (kind === 'vocabularies') {
    const members = declaration['members'];
    if (!Array.isArray(members) || !members.every((member) => typeof member === 'string')) {
      return issue('invalid_spec', '$.vocabularies', 'vocabulary members must be strings');
    }
    return { name: declaration['name'], members: [...members] };
  }
  if (kind === 'failures') {
    const codes = declaration['codes'];
    if (!Array.isArray(codes) || !codes.every((code) => typeof code === 'string')) {
      return issue('invalid_spec', '$.failures', 'failure codes must be strings');
    }
    return { name: declaration['name'], codes: [...codes] };
  }
  return { name: declaration['name'] };
}

function isContributionIssue(value: Record<string, unknown> | ContributionIssue): value is ContributionIssue {
  return 'code' in value && 'message' in value && 'path' in value;
}

function canonicalProjection(value: Record<string, unknown>, path: string, issues: ContributionIssue[]): string | undefined {
  const canonical = canonicalize(value);
  if (isFailure(canonical)) {
    issues.push(issue('invalid_spec', path, 'projection is not canonicalizable'));
    return undefined;
  }
  return canonical;
}

export function composeContributions<Context = unknown, Binding = unknown>(
  contributions: readonly Contribution<Context, Binding, ContributionCodecs>[],
): ComposedContribution<Context, Binding> | ContributionFailure {
  const issues: ContributionIssue[] = [];
  const seenContributions = new Map<string, number>();
  const orderedContributions: Contribution<Context, Binding, ContributionCodecs>[] = [];
  contributions.forEach((contribution, index) => {
    const specIssues = validateSpec(contribution, `$.contributions[${index}]`);
    issues.push(...specIssues);
    if (specIssues.length > 0) return;
    if (seenContributions.has(contribution.id)) issues.push(issue('duplicate_contribution', `$.contributions[${index}].id`, `duplicate contribution '${contribution.id}'`));
    else seenContributions.set(contribution.id, index);
    for (const dependency of contribution.dependsOn) {
      const at = seenContributions.get(dependency);
      if (at === undefined) issues.push(issue('dependency_order', `$.contributions[${index}].dependsOn`, `dependency '${dependency}' is missing`));
      else if (at >= index) issues.push(issue('dependency_order', `$.contributions[${index}].dependsOn`, `dependency '${dependency}' appears later or in the same contribution`));
    }
    orderedContributions.push(contribution);
  });

  const allObjects = orderedContributions.flatMap((contribution) => contribution.objects);
  const objectIds = new Set<string>();
  for (const object of allObjects) {
    if (objectIds.has(object.id)) issues.push(issue('duplicate_object', '$.objects', `duplicate object '${object.id}'`));
    objectIds.add(object.id);
  }
  for (const object of allObjects) {
    for (const reference of object.references ?? []) {
      if (!objectIds.has(reference)) issues.push(issue('missing_object_reference', `$.objects.${object.id}.references`, `missing object '${reference}'`));
    }
  }

  const maps: {
    codecs: Map<string, { canonical: string; entry: CodecEntry }>;
    vocabularies: Map<string, { canonical: string; entry: VocabularyEntry }>;
    failures: Map<string, { canonical: string; entry: FailureEntry }>;
    ports: Map<string, { canonical: string; entry: PortEntry }>;
  } = { codecs: new Map(), vocabularies: new Map(), failures: new Map(), ports: new Map() };
  const discriminants = new Map<string, string>();
  for (const contribution of orderedContributions) {
    const declarations: ReadonlyArray<[RegistryKind, readonly unknown[]]> = [
      ['codecs', contribution.codecs],
      ['vocabularies', contribution.vocabularies],
      ['failures', contribution.failures],
      ['ports', contribution.ports],
    ];
    for (const [kind, values] of declarations) {
      for (const declaration of values) {
        const projected = projectedEntry(kind, declaration);
        if (isContributionIssue(projected)) {
          issues.push(projected);
          continue;
        }
        const nameValue = projected['name'];
        if (typeof nameValue !== 'string') continue;
        const name = nameValue;
        const path = `$.registries.${kind}.${name}`;
        const canonical = canonicalProjection(projected, path, issues);
        if (canonical === undefined) continue;
        const existing = maps[kind].get(name);
        if (existing === undefined) maps[kind].set(name, { canonical, entry: projected as never });
        else if (existing.canonical !== canonical) issues.push(issue('registry_conflict', path, `conflicting declarations for '${name}'`));
        if (kind === 'codecs') {
          const discriminant = (projected as { discriminant: string }).discriminant;
          const owner = discriminants.get(discriminant);
          if (owner !== undefined && owner !== name) issues.push(issue('codec_discriminant_conflict', path, `discriminant '${discriminant}' is also declared by '${owner}'`));
          discriminants.set(discriminant, name);
        }
      }
    }
  }

  const sketchOwnership: { objectId: string; entry: Readonly<Record<string, unknown>> }[] = [];
  const sketchOwners = new Set<string>();
  for (const contribution of orderedContributions) {
    for (const sketch of contribution.sketches) {
      if (sketchOwners.has(sketch.objectId)) issues.push(issue('duplicate_sketch_owner', '$.sketches', `objectId '${sketch.objectId}' owns more than one sketch`));
      sketchOwners.add(sketch.objectId);
      sketchOwnership.push({ objectId: sketch.objectId, entry: sketch.entry });
    }
  }

  if (issues.length > 0) return failWith(issues);
  return {
    kind: 'kit.contributions.composed.v1',
    contributions: orderedContributions,
    objects: allObjects,
    registries: {
      codecs: { kind: 'codecs', entries: [...maps.codecs.values()].map((value) => value.entry) },
      vocabularies: { kind: 'vocabularies', entries: [...maps.vocabularies.values()].map((value) => value.entry) },
      failures: { kind: 'failures', entries: [...maps.failures.values()].map((value) => value.entry) },
      ports: { kind: 'ports', entries: [...maps.ports.values()].map((value) => value.entry) },
    },
    sketches: sketchOwnership.map((ownership) => ownership.entry),
    sketchOwnership,
    assemble(context: Context): readonly Binding[] {
      return orderedContributions
        .map((contribution) => (contribution.factory === undefined ? noFactory : contribution.factory(context)))
        .filter((binding): binding is Binding => binding !== noFactory)
        .map((binding) => binding);
    },
  };
}
