/** Callable test witnesses and their runner-neutral registration adapter. */

import { defineFailureFamily, type Failure } from './core/failure.ts';

export type LawWitnessRun = () => void | Promise<void>;

export interface LawWitness {
  readonly id: string;
  readonly run: LawWitnessRun;
}

export type LawWitnessIssueCode =
  | 'invalid_witness'
  | 'invalid_id'
  | 'missing_callable'
  | 'duplicate_id'
  | 'invalid_register';

export interface LawWitnessIssue {
  readonly code: LawWitnessIssueCode;
  readonly path: string;
  readonly message: string;
}

export const lawWitnessFailures = defineFailureFamily(
  'kit.law-witness',
  ['LAW_WITNESS_INVALID'] as const,
);

export type LawWitnessFailureCode = (typeof lawWitnessFailures.codes)[number];
export type LawWitnessFailure = Failure<LawWitnessFailureCode>;

export interface LawWitnessRegistration {
  readonly registered: number;
}

export type LawWitnessRegister = (name: string, run: LawWitnessRun) => unknown;

function issue(
  code: LawWitnessIssueCode,
  path: string,
  message: string,
): LawWitnessIssue {
  return { code, path, message };
}

function failure(issues: readonly LawWitnessIssue[]): LawWitnessFailure {
  return lawWitnessFailures.fail(
    'LAW_WITNESS_INVALID',
    `${issues.length} law witness issue(s)`,
    { issues },
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateWitness(value: unknown, path: string): LawWitnessIssue[] {
  if (!isRecord(value)) {
    return [issue('invalid_witness', path, 'must be an object')];
  }

  const issues: LawWitnessIssue[] = [];
  const id = value['id'];
  if (
    typeof id !== 'string'
    || id.length === 0
    || id.trim() !== id
    || /[\r\n]/u.test(id)
  ) {
    issues.push(issue(
      'invalid_id',
      `${path}.id`,
      'must be a non-empty, trimmed, single-line string',
    ));
  }
  if (typeof value['run'] !== 'function') {
    issues.push(issue('missing_callable', `${path}.run`, 'must be a callable function'));
  }
  return issues;
}

/** Define one inert witness. The run callback is retained, never invoked. */
export function defineLawWitness(value: unknown): LawWitness | LawWitnessFailure {
  const issues = validateWitness(value, '$');
  if (issues.length > 0) return failure(issues);

  const witness = value as Readonly<Record<string, unknown>>;
  return Object.freeze({
    id: witness['id'] as string,
    run: witness['run'] as LawWitnessRun,
  });
}

/** Legacy sketch-compatible reference derived from the callable witness identity. */
export function lawWitnessReference(witness: LawWitness): `test:${string}` {
  return `test:${witness.id}`;
}

/**
 * Register validated witnesses with Node, Vitest, or another test runner.
 *
 * Validation and duplicate detection finish before the first registration call. Registration
 * passes callbacks through without executing them; the selected runner owns execution.
 */
export function registerLawWitnesses(
  witnesses: readonly unknown[],
  register: LawWitnessRegister,
): LawWitnessRegistration | LawWitnessFailure {
  const issues: LawWitnessIssue[] = [];
  const validated: LawWitness[] = [];
  const firstById = new Map<string, number>();

  if (typeof register !== 'function') {
    issues.push(issue('invalid_register', '$.register', 'must be a callable function'));
  }

  witnesses.forEach((candidate, index) => {
    const path = `$.witnesses[${index}]`;
    const candidateIssues = validateWitness(candidate, path);
    issues.push(...candidateIssues);
    if (candidateIssues.length > 0) return;

    const witness = candidate as LawWitness;
    const previous = firstById.get(witness.id);
    if (previous !== undefined) {
      issues.push(issue(
        'duplicate_id',
        `${path}.id`,
        `duplicate witness id '${witness.id}' (first declared at index ${previous})`,
      ));
      return;
    }
    firstById.set(witness.id, index);
    validated.push(witness);
  });

  if (issues.length > 0) return failure(issues);

  for (const witness of validated) {
    register(lawWitnessReference(witness), witness.run);
  }
  return Object.freeze({ registered: validated.length });
}
