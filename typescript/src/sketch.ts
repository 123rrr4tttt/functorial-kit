/** Sketch registry (`sketches.json`) validator. Pure. */

import { defineVocabulary } from './core/vocab.ts';

export const SKETCHES_VERSION = 'kit-sketches.v1';

export const shapes = defineVocabulary('kit.shape', [
  'map-in-context',
  'natural-transformation',
  'independent-requests',
  'dependent-sequence',
  'traverse',
  'views-fold',
  'command-adt',
  'capability-interface',
  'codec',
  'anchor',
  'resource-discipline',
  'parameter-family',
  'core-upgrade',
] as const);

export const claimClasses = defineVocabulary('kit.claim_class', ['strict', 'testable', 'heuristic'] as const);
export const changeKinds = defineVocabulary('kit.change_kind', ['extension', 'refinement', 'loss'] as const);

export interface SketchIssue {
  readonly entry: number;
  readonly message: string;
}

export function validateSketches(text: string, testIdExists: (id: string) => boolean): SketchIssue[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [{ entry: -1, message: 'sketches: not JSON' }];
  }
  if (typeof raw !== 'object' || raw === null) return [{ entry: -1, message: 'sketches: not an object' }];
  const doc = raw as Record<string, unknown>;
  if (doc['version'] !== SKETCHES_VERSION) return [{ entry: -1, message: `sketches: expected version ${SKETCHES_VERSION}` }];
  if (!Array.isArray(doc['entries'])) return [{ entry: -1, message: 'sketches: entries must be an array' }];
  const issues: SketchIssue[] = [];
  doc['entries'].forEach((e: unknown, i: number) => {
    if (typeof e !== 'object' || e === null) return issues.push({ entry: i, message: `entry ${i}: not an object` });
    const entry = e as Record<string, unknown>;
    if (!shapes.is(entry['shape'])) issues.push({ entry: i, message: `entry ${i}: unknown shape ${String(entry['shape'])}` });
    const equations = entry['equations'];
    if (equations !== undefined) {
      if (!Array.isArray(equations)) issues.push({ entry: i, message: `entry ${i}: equations must be an array` });
      else
        equations.forEach((q: unknown, j: number) => {
          const eq = (q ?? {}) as Record<string, unknown>;
          const cls = eq['class'];
          const witness = eq['witness'];
          if (!claimClasses.is(cls)) issues.push({ entry: i, message: `entry ${i} equation ${j}: class must be strict|testable|heuristic` });
          if (typeof witness !== 'string' || !/^(type:|test:|DEVIATION:)/.test(witness)) {
            issues.push({ entry: i, message: `entry ${i} equation ${j}: witness must start with type:, test:, or DEVIATION:` });
          } else if (cls === 'testable' && !witness.startsWith('test:')) {
            issues.push({ entry: i, message: `entry ${i} equation ${j}: testable claim needs a test: witness` });
          } else if (witness.startsWith('test:') && !testIdExists(witness.slice('test:'.length).trim())) {
            issues.push({ entry: i, message: `entry ${i} equation ${j}: test id '${witness.slice(5).trim()}' not found in test files` });
          }
        });
    }
    const change = entry['change'];
    if (change !== undefined) {
      const c = (change ?? {}) as Record<string, unknown>;
      if (!changeKinds.is(c['kind'])) issues.push({ entry: i, message: `entry ${i}: change.kind must be extension|refinement|loss` });
      else if (c['kind'] === 'loss' && (!Array.isArray(c['declared_loss']) || c['declared_loss'].length === 0)) {
        issues.push({ entry: i, message: `entry ${i}: change.kind=loss requires non-empty declared_loss` });
      }
    }
    return undefined;
  });
  return issues;
}
