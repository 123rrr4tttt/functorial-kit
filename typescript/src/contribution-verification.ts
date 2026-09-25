/** Inert contribution verification planning and runner registration. */

import {
  composeContributions,
  contributionFailures,
  type ContributionFailure,
  type ContributionIssue,
} from './contribution.ts';
import { FailureError, isFailure } from './core/failure.ts';
import type { ContributionProjection } from './native-contribution.ts';
import {
  defineLawWitness,
  registerLawWitnesses,
  type LawWitness,
  type LawWitnessFailure,
  type LawWitnessIssue,
  type LawWitnessRegister,
} from './law-witness.ts';

export interface VerificationPrerequisite {
  readonly witness: LawWitness;
  readonly inputs: readonly string[];
}

export interface VerificationCheck {
  readonly witness: LawWitness;
  readonly inputs?: readonly string[];
  readonly prerequisites?: readonly VerificationPrerequisite[];
}

export interface ContributionVerification {
  readonly ruleId: string;
  readonly inputs: readonly string[];
  readonly complete?: boolean;
  readonly checks: readonly VerificationCheck[];
}

export interface VerificationSource {
  readonly projection: ContributionProjection;
  readonly verification?: ContributionVerification;
}

export interface VerificationChanges {
  readonly contributions?: readonly string[];
  readonly rules?: readonly string[];
  readonly inputs?: readonly string[];
  readonly unknown?: boolean;
}

export interface VerificationPlanPrerequisite {
  readonly id: string;
  readonly witness: LawWitness;
  readonly inputs: readonly string[];
}

export interface VerificationPlanCheck {
  readonly witness: LawWitness;
  readonly contributionId: string;
  readonly inputs: readonly string[];
  readonly prerequisites: readonly string[];
}

export interface VerificationSelection {
  readonly mode: 'full' | 'affected';
  readonly reasons: readonly string[];
  readonly contributionIds: readonly string[];
}

export interface VerificationPlan {
  readonly kind: 'kit.contribution-verification.plan.v1';
  readonly projections: readonly ContributionProjection[];
  readonly prerequisites: readonly VerificationPlanPrerequisite[];
  readonly checks: readonly VerificationPlanCheck[];
  readonly selection: VerificationSelection;
}

export type VerificationResultKind = 'prerequisite' | 'check';
export type VerificationResultStatus = 'not_run' | 'passed' | 'failed' | 'blocked';

export interface VerificationResult {
  readonly id: string;
  readonly kind: VerificationResultKind;
  readonly status: VerificationResultStatus;
  readonly blockedBy?: readonly string[];
  readonly error?: unknown;
}

export interface VerificationReport {
  readonly complete: boolean;
  readonly passed: boolean;
  readonly results: readonly VerificationResult[];
}

export interface VerificationRegistration {
  readonly registered: number;
  report(): VerificationReport;
}

export class VerificationBlockedError extends Error {
  readonly blockedBy: readonly string[];
  override readonly cause?: unknown;

  constructor(blockedBy: readonly string[], cause?: unknown) {
    super(`verification blocked by prerequisites: ${blockedBy.join(', ')}`, cause === undefined ? {} : { cause });
    this.name = 'VerificationBlockedError';
    this.blockedBy = blockedBy;
  }
}

class VerificationReturnedFailureError extends Error {
  readonly failure: unknown;

  constructor(failure: unknown) {
    super('law witness returned a Failure value instead of throwing or passing');
    this.name = 'VerificationReturnedFailureError';
    this.failure = failure;
  }
}

export const CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID = 'kit.structure:catalog';
export const CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID = 'kit.structure:catalog';

interface ParsedPrerequisite {
  readonly source: VerificationPrerequisite;
  readonly witness: LawWitness;
  readonly inputs: readonly string[];
}

interface ParsedCheck {
  readonly witness: LawWitness;
  readonly inputs: readonly string[];
  readonly prerequisites: readonly ParsedPrerequisite[];
}

interface ParsedVerification {
  readonly ruleId: string;
  readonly inputs: readonly string[];
  readonly complete: boolean;
  readonly checks: readonly ParsedCheck[];
}

interface ParsedChanges {
  readonly contributions: readonly string[];
  readonly rules: readonly string[];
  readonly inputs: readonly string[];
  readonly unknown: boolean;
}

interface WitnessOwner {
  readonly scope: 'check' | 'prerequisite';
  readonly witness: LawWitness;
  readonly prerequisite?: VerificationPrerequisite;
  readonly path: string;
}

function issue(path: string, message: string): ContributionIssue {
  return { code: 'invalid_spec', path, message };
}

function failure(issues: readonly ContributionIssue[]): ContributionFailure {
  return contributionFailures.fail('CONTRIBUTION_INVALID', `${issues.length} verification issue(s)`, {
    issues: [...issues],
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVerificationSource(value: unknown): value is VerificationSource {
  return isRecord(value) && 'projection' in value;
}

function stringArray(
  value: unknown,
  path: string,
  issues: ContributionIssue[],
): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    issues.push(issue(path, 'must be an array'));
    return undefined;
  }
  if (!value.every((item) => typeof item === 'string')) {
    issues.push(issue(path, 'every item must be a string'));
    return undefined;
  }
  return [...value];
}

function isLawWitnessIssue(value: unknown): value is LawWitnessIssue {
  return (
    isRecord(value)
    && typeof value['code'] === 'string'
    && typeof value['path'] === 'string'
    && typeof value['message'] === 'string'
  );
}

function lawWitnessIssues(
  result: LawWitnessFailure,
  witnessPath: string,
): readonly ContributionIssue[] {
  const rawIssues = result.context?.['issues'];
  if (!Array.isArray(rawIssues) || !rawIssues.every(isLawWitnessIssue)) {
    return [issue(witnessPath, result.message)];
  }
  return rawIssues.map((item) => issue(
    item.path === '$' ? witnessPath : `${witnessPath}${item.path.slice(1)}`,
    `${item.code}: ${item.message}`,
  ));
}

function isLawWitnessValue(value: unknown): value is LawWitness {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['run'] === 'function';
}

function isVerificationPrerequisiteValue(value: unknown): value is VerificationPrerequisite {
  return isRecord(value) && isLawWitnessValue(value['witness']);
}

function appendStrings(target: string[], values: readonly string[]): void {
  for (const value of values) {
    if (!target.includes(value)) target.push(value);
  }
}

function parsedPrerequisite(
  value: unknown,
  path: string,
  issues: ContributionIssue[],
): ParsedPrerequisite | undefined {
  if (!isRecord(value)) {
    issues.push(issue(path, 'must be an object'));
    return undefined;
  }
  const inputs = stringArray(value['inputs'], `${path}.inputs`, issues);
  const witnessResult = defineLawWitness(value['witness']);
  if (isFailure(witnessResult)) {
    issues.push(...lawWitnessIssues(witnessResult, `${path}.witness`));
    return undefined;
  }
  if (inputs === undefined) return undefined;
  return isVerificationPrerequisiteValue(value)
    ? { source: value, witness: value.witness, inputs }
    : undefined;
}

function parsedCheck(
  value: unknown,
  path: string,
  issues: ContributionIssue[],
): ParsedCheck | undefined {
  if (!isRecord(value)) {
    issues.push(issue(path, 'must be an object'));
    return undefined;
  }
  const witnessResult = defineLawWitness(value['witness']);
  if (isFailure(witnessResult)) {
    issues.push(...lawWitnessIssues(witnessResult, `${path}.witness`));
  }
  const inputs = value['inputs'] === undefined
    ? []
    : stringArray(value['inputs'], `${path}.inputs`, issues);
  const prerequisites = value['prerequisites'] === undefined
    ? []
    : value['prerequisites'];
  if (!Array.isArray(prerequisites)) {
    issues.push(issue(`${path}.prerequisites`, 'must be an array'));
    return undefined;
  }
  if (inputs === undefined) return undefined;

  const parsed: ParsedPrerequisite[] = [];
  const seen = new Set<VerificationPrerequisite>();
  for (const [prerequisiteIndex, prerequisite] of prerequisites.entries()) {
    if (seen.has(prerequisite)) continue;
    seen.add(prerequisite);
    const candidate = parsedPrerequisite(
      prerequisite,
      `${path}.prerequisites[${prerequisiteIndex}]`,
      issues,
    );
    if (candidate !== undefined) parsed.push(candidate);
  }
  if (isFailure(witnessResult)) return undefined;
  return {
    witness: isLawWitnessValue(value['witness']) ? value['witness'] : witnessResult,
    inputs,
    prerequisites: parsed,
  };
}

function parsedVerification(
  value: unknown,
  path: string,
  issues: ContributionIssue[],
): ParsedVerification | undefined {
  if (!isRecord(value)) {
    issues.push(issue(path, 'must be an object'));
    return undefined;
  }
  const ruleId = value['ruleId'];
  if (typeof ruleId !== 'string' || ruleId.length === 0) {
    issues.push(issue(`${path}.ruleId`, 'must be a non-empty string'));
  }
  const complete = value['complete'] === undefined ? false : value['complete'];
  if (typeof complete !== 'boolean') {
    issues.push(issue(`${path}.complete`, 'must be a boolean'));
  }
  const inputs = stringArray(value['inputs'], `${path}.inputs`, issues);
  const checks = value['checks'];
  if (!Array.isArray(checks)) {
    issues.push(issue(`${path}.checks`, 'must be an array'));
  }
  const parsedChecks = Array.isArray(checks)
    ? checks.map((check, index) => parsedCheck(check, `${path}.checks[${index}]`, issues))
    : [];

  if (
    typeof ruleId !== 'string'
    || ruleId.length === 0
    || typeof complete !== 'boolean'
    || inputs === undefined
    || !Array.isArray(checks)
    || parsedChecks.some((check) => check === undefined)
  ) {
    return undefined;
  }
  return { ruleId, inputs, complete, checks: parsedChecks.filter((check): check is ParsedCheck => check !== undefined) };
}

function parsedChanges(
  value: unknown,
  issues: ContributionIssue[],
): ParsedChanges | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    issues.push(issue('$.changes', 'must be an object'));
    return undefined;
  }
  const contributions = value['contributions'] === undefined
    ? []
    : stringArray(value['contributions'], '$.changes.contributions', issues);
  const rules = value['rules'] === undefined
    ? []
    : stringArray(value['rules'], '$.changes.rules', issues);
  const inputs = value['inputs'] === undefined
    ? []
    : stringArray(value['inputs'], '$.changes.inputs', issues);
  const unknown = value['unknown'] === undefined ? false : value['unknown'];
  if (typeof unknown !== 'boolean') {
    issues.push(issue('$.changes.unknown', 'must be a boolean'));
  }
  if (contributions === undefined || rules === undefined || inputs === undefined || typeof unknown !== 'boolean') {
    return undefined;
  }
  return { contributions, rules, inputs, unknown };
}

function reverseClosure(
  projections: readonly ContributionProjection[],
  initial: readonly number[],
): readonly number[] {
  const contributionDependents = new Map<string, number[]>();
  const objectDependents = new Map<string, number[]>();
  projections.forEach((projection, dependentIndex) => {
    for (const dependency of projection.dependsOn) {
      const values = contributionDependents.get(dependency) ?? [];
      values.push(dependentIndex);
      contributionDependents.set(dependency, values);
    }
    for (const object of projection.objects) {
      for (const reference of object.references ?? []) {
        const values = objectDependents.get(reference) ?? [];
        values.push(dependentIndex);
        objectDependents.set(reference, values);
      }
    }
  });

  const selected = new Set<number>(initial);
  const queue = [...initial];
  while (queue.length > 0) {
    const index = queue.shift();
    if (index === undefined) break;
    const projection = projections[index];
    if (projection === undefined) continue;
    const dependents = [
      ...(contributionDependents.get(projection.id) ?? []),
      ...projection.objects.flatMap((object) => objectDependents.get(object.id) ?? []),
    ];
    for (const dependent of dependents) {
      if (!selected.has(dependent)) {
        selected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return [...selected].sort((left, right) => left - right);
}

function collectWitnessConflicts(
  parsedVerifications: readonly (ParsedVerification | undefined)[],
  issues: ContributionIssue[],
): void {
  const owners = new Map<string, WitnessOwner>();
  parsedVerifications.forEach((verification, sourceIndex) => {
    if (verification === undefined) return;
    verification.checks.forEach((check, checkIndex) => {
      const path = `$.sources[${sourceIndex}].verification.checks[${checkIndex}].witness.id`;
      const owner: WitnessOwner = { scope: 'check', witness: check.witness, path };
      const existing = owners.get(check.witness.id);
      if (existing !== undefined) {
        issues.push(issue(path, `witness id '${check.witness.id}' conflicts with ${existing.path}`));
        return;
      }
      owners.set(check.witness.id, owner);
    });
    verification.checks.forEach((check, checkIndex) => {
      check.prerequisites.forEach((prerequisite, prerequisiteIndex) => {
        const path = `$.sources[${sourceIndex}].verification.checks[${checkIndex}].prerequisites[${prerequisiteIndex}].witness.id`;
        const owner: WitnessOwner = { scope: 'prerequisite', witness: prerequisite.witness, prerequisite: prerequisite.source, path };
        const existing = owners.get(prerequisite.witness.id);
        if (existing === undefined) {
          owners.set(prerequisite.witness.id, owner);
          return;
        }
        if (existing.scope === 'prerequisite' && existing.prerequisite === prerequisite.source) return;
        issues.push(issue(path, `witness id '${prerequisite.witness.id}' conflicts with ${existing.path}`));
      });
    });
  });

  const structureExisting = owners.get(CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID);
  if (structureExisting !== undefined) {
    issues.push(issue(
      '$.structure.witness.id',
      `witness id '${CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID}' is reserved for the catalog structure check`,
    ));
  }
}

function structureWitness(projections: readonly ContributionProjection[]): LawWitness | ContributionFailure {
  const result = defineLawWitness({
    id: CONTRIBUTION_STRUCTURE_VERIFICATION_WITNESS_ID,
    run: () => {
      const composed = composeContributions(projections);
      if (isFailure(composed)) throw new FailureError(composed);
    },
  });
  if (isFailure(result)) {
    return failure([issue('$.structure.witness', result.message)]);
  }
  return result;
}

export function planContributionVerification(
  sources: readonly VerificationSource[],
  changes?: VerificationChanges,
): VerificationPlan | ContributionFailure {
  const issues: ContributionIssue[] = [];
  if (!Array.isArray(sources)) {
    issues.push(issue('$.sources', 'must be an array'));
    return failure(issues);
  }

  const configuredSources: VerificationSource[] = [];
  sources.forEach((source, index) => {
    if (!isVerificationSource(source)) {
      issues.push(issue(`$.sources[${index}]`, 'must contain a contribution projection'));
      return;
    }
    configuredSources.push(source);
  });
  if (issues.length > 0) return failure(issues);

  const composedCatalog = composeContributions(configuredSources.map((source) => source.projection));
  if (isFailure(composedCatalog)) return composedCatalog;

  const parsedVerifications = configuredSources.map((source, index) => (
    source.verification === undefined
      ? undefined
      : parsedVerification(source.verification, `$.sources[${index}].verification`, issues)
  ));
  const parsed = parsedChanges(changes, issues);
  collectWitnessConflicts(parsedVerifications, issues);
  if (issues.length > 0) return failure(issues);

  const knownContributions = new Set(configuredSources.map((source) => source.projection.id));
  const knownRules = new Set<string>();
  const knownInputs = new Set<string>();
  parsedVerifications.forEach((verification) => {
    if (verification === undefined) return;
    knownRules.add(verification.ruleId);
    for (const input of verification.inputs) knownInputs.add(input);
    for (const check of verification.checks) {
      for (const input of check.inputs) knownInputs.add(input);
      for (const prerequisite of check.prerequisites) {
        for (const input of prerequisite.inputs) knownInputs.add(input);
      }
    }
  });

  const reasons: string[] = [];
  const allCovered = parsedVerifications.every((verification) => verification?.complete === true);
  const changedContributionIds = parsed?.contributions ?? [];
  const changedRuleIds = parsed?.rules ?? [];
  const changedInputIds = parsed?.inputs ?? [];
  const hasDeclaredChanges = parsed !== undefined
    && (parsed.unknown || changedContributionIds.length > 0 || changedRuleIds.length > 0 || changedInputIds.length > 0);

  const unmatchedContributions = changedContributionIds.filter((id) => !knownContributions.has(id));
  const unmatchedRules = changedRuleIds.filter((id) => !knownRules.has(id));
  const unmatchedInputs = changedInputIds.filter((id) => !knownInputs.has(id));

  if (!allCovered) {
    parsedVerifications.forEach((verification, index) => {
      if (verification === undefined) {
        reasons.push(`contribution '${configuredSources[index]?.projection.id ?? index}' has no verification declaration`);
        return;
      }
      if (verification.complete !== true) {
        reasons.push(`verification owner for contribution '${configuredSources[index]?.projection.id ?? index}' did not declare complete coverage`);
      }
    });
  }
  if (parsed === undefined) reasons.push('changes are unspecified');
  if (parsed?.unknown === true) reasons.push('changes include unknown content');
  for (const id of unmatchedContributions) reasons.push(`changed contribution '${id}' is not present in the configured source list`);
  for (const id of unmatchedRules) reasons.push(`changed rule '${id}' is not declared by the configured verifications`);
  for (const id of unmatchedInputs) reasons.push(`changed input '${id}' is not declared by the configured verifications`);

  const useFull = parsed === undefined
    || !allCovered
    || parsed.unknown
    || unmatchedContributions.length > 0
    || unmatchedRules.length > 0
    || unmatchedInputs.length > 0;

  let selectedIndexes: readonly number[];
  if (useFull) {
    selectedIndexes = configuredSources.map((_, index) => index);
  } else {
    if (!hasDeclaredChanges) reasons.push('changes declare no contribution, rule, or input');
    const initial = new Set<number>();
    configuredSources.forEach((source, index) => {
      const id = source.projection.id;
      if (changedContributionIds.includes(id)) initial.add(index);
      const verification = parsedVerifications[index];
      if (verification === undefined) return;
      if (changedRuleIds.includes(verification.ruleId)) initial.add(index);
      const declaredInputs = [
        ...verification.inputs,
        ...verification.checks.flatMap((check) => [
          ...check.inputs,
          ...check.prerequisites.flatMap((prerequisite) => prerequisite.inputs),
        ]),
      ];
      if (declaredInputs.some((input) => changedInputIds.includes(input))) initial.add(index);
    });
    selectedIndexes = reverseClosure(configuredSources.map((source) => source.projection), [...initial]);
  }

  const plannedPrerequisites = new Map<VerificationPrerequisite, VerificationPlanPrerequisite>();
  const plannedPrerequisiteList: VerificationPlanPrerequisite[] = [];
  const plannedChecks: VerificationPlanCheck[] = [];
  for (const selectedIndex of selectedIndexes) {
    const source = configuredSources[selectedIndex];
    const verification = parsedVerifications[selectedIndex];
    if (source === undefined || verification === undefined) continue;

    for (const check of verification.checks) {
      for (const prerequisite of check.prerequisites) {
        if (!plannedPrerequisites.has(prerequisite.source)) {
          const planned = {
            id: prerequisite.witness.id,
            witness: prerequisite.witness,
            inputs: [...prerequisite.inputs],
          };
          plannedPrerequisites.set(prerequisite.source, planned);
          plannedPrerequisiteList.push(planned);
        }
      }

      const combinedInputs: string[] = [];
      appendStrings(combinedInputs, verification.inputs);
      appendStrings(combinedInputs, check.inputs);
      for (const prerequisite of check.prerequisites) {
        appendStrings(combinedInputs, prerequisite.inputs);
      }
      const prerequisiteIds: string[] = [];
      for (const prerequisite of check.prerequisites) {
        const planned = plannedPrerequisites.get(prerequisite.source);
        if (planned !== undefined && !prerequisiteIds.includes(planned.id)) prerequisiteIds.push(planned.id);
      }
      plannedChecks.push({
        witness: check.witness,
        contributionId: source.projection.id,
        inputs: combinedInputs,
        prerequisites: prerequisiteIds,
      });
    }
  }

  const structure = structureWitness(configuredSources.map((source) => source.projection));
  if (isFailure(structure)) return structure;
  plannedChecks.push({
    witness: structure,
    contributionId: CONTRIBUTION_STRUCTURE_VERIFICATION_CONTRIBUTION_ID,
    inputs: [],
    prerequisites: [],
  });

  return Object.freeze({
    kind: 'kit.contribution-verification.plan.v1',
    projections: [...configuredSources.map((source) => source.projection)],
    prerequisites: plannedPrerequisiteList,
    checks: plannedChecks,
    selection: Object.freeze({
      mode: useFull ? 'full' : 'affected',
      reasons: Object.freeze([...reasons]),
      contributionIds: Object.freeze([
        ...(useFull
          ? configuredSources.map((source) => source.projection.id)
          : selectedIndexes.flatMap((index) => {
              const id = configuredSources[index]?.projection.id;
              return id === undefined ? [] : [id];
            })),
      ]),
    }),
  });
}

interface MutableVerificationResult {
  id: string;
  kind: VerificationResultKind;
  status: VerificationResultStatus;
  blockedBy?: readonly string[];
  error?: unknown;
}

function publicResult(result: MutableVerificationResult): VerificationResult {
  return Object.freeze({
    id: result.id,
    kind: result.kind,
    status: result.status,
    ...(result.blockedBy === undefined ? {} : { blockedBy: Object.freeze([...result.blockedBy]) }),
    ...(result.error === undefined ? {} : { error: result.error }),
  });
}

function markPassed(result: MutableVerificationResult): void {
  result.status = 'passed';
  delete result.blockedBy;
  delete result.error;
}

function markFailed(result: MutableVerificationResult, error: unknown): void {
  result.status = 'failed';
  delete result.blockedBy;
  result.error = error;
}

function markBlocked(result: MutableVerificationResult, blockedBy: readonly string[], error: unknown): void {
  result.status = 'blocked';
  result.blockedBy = [...blockedBy];
  result.error = error;
}

function registrationLawFailure(result: LawWitnessFailure): ContributionFailure {
  return contributionFailures.fail('CONTRIBUTION_INVALID', result.message, {
    issues: lawWitnessIssues(result, '$.plan'),
  });
}

export function registerVerificationPlan(
  plan: VerificationPlan,
  register: LawWitnessRegister,
): VerificationRegistration | ContributionFailure {
  const issues: ContributionIssue[] = [];
  if (!Array.isArray(plan.prerequisites) || !Array.isArray(plan.checks)) {
    issues.push(issue('$.plan', 'prerequisites and checks must be arrays'));
    return failure(issues);
  }

  const prerequisiteIds = new Set<string>();
  const checkIds = new Set<string>();
  for (const [index, prerequisite] of plan.prerequisites.entries()) {
    const path = `$.plan.prerequisites[${index}]`;
    if (typeof prerequisite.id !== 'string' || prerequisite.id.length === 0) {
      issues.push(issue(`${path}.id`, 'must be a non-empty string'));
      continue;
    }
    if (prerequisiteIds.has(prerequisite.id)) {
      issues.push(issue(`${path}.id`, `duplicate prerequisite id '${prerequisite.id}'`));
      continue;
    }
    prerequisiteIds.add(prerequisite.id);
  }
  for (const [index, check] of plan.checks.entries()) {
    const path = `$.plan.checks[${index}]`;
    if (typeof check.witness.id !== 'string' || check.witness.id.length === 0) {
      issues.push(issue(`${path}.witness.id`, 'must be a non-empty string'));
      continue;
    }
    if (checkIds.has(check.witness.id)) {
      issues.push(issue(`${path}.witness.id`, `duplicate check id '${check.witness.id}'`));
      continue;
    }
    if (prerequisiteIds.has(check.witness.id)) {
      issues.push(issue(`${path}.witness.id`, `check id '${check.witness.id}' conflicts with a prerequisite id`));
      continue;
    }
    checkIds.add(check.witness.id);
    for (const [referenceIndex, reference] of check.prerequisites.entries()) {
      if (!prerequisiteIds.has(reference)) {
        issues.push(issue(
          `${path}.prerequisites[${referenceIndex}]`,
          `missing prerequisite '${reference}'`,
        ));
      }
    }
  }
  if (issues.length > 0) return failure(issues);

  const results: MutableVerificationResult[] = [
    ...plan.prerequisites.map((prerequisite) => ({
      id: prerequisite.id,
      kind: 'prerequisite' as const,
      status: 'not_run' as const,
    })),
    ...plan.checks.map((check) => ({
      id: check.witness.id,
      kind: 'check' as const,
      status: 'not_run' as const,
    })),
  ];
  const resultById = new Map<string, MutableVerificationResult>();
  for (const result of results) resultById.set(result.id, result);

  const prerequisiteExecutions = new Map<string, Promise<void>>();
  async function runPrerequisite(prerequisite: VerificationPlanPrerequisite): Promise<void> {
    const existing = prerequisiteExecutions.get(prerequisite.id);
    if (existing !== undefined) return existing;

    const result = resultById.get(prerequisite.id);
    const execution = (async () => {
      try {
        const returned = await prerequisite.witness.run();
        if (isFailure(returned)) {
          const error = new VerificationReturnedFailureError(returned);
          if (result !== undefined) markFailed(result, error);
          throw error;
        }
        if (result !== undefined) markPassed(result);
      } catch (error: unknown) {
        if (result !== undefined && result.status === 'not_run') markFailed(result, error);
        throw error;
      }
    })();
    prerequisiteExecutions.set(prerequisite.id, execution);
    return execution;
  }

  async function runCheck(check: VerificationPlanCheck): Promise<void> {
    const result = resultById.get(check.witness.id);
    if (result !== undefined) {
      result.status = 'not_run';
      delete result.blockedBy;
      delete result.error;
    }
    for (const prerequisiteId of check.prerequisites) {
      const prerequisite = plan.prerequisites.find((item) => item.id === prerequisiteId);
      if (prerequisite === undefined) continue;
      try {
        await runPrerequisite(prerequisite);
      } catch (error: unknown) {
        const blocked = new VerificationBlockedError([prerequisiteId], error);
        if (result !== undefined) markBlocked(result, blocked.blockedBy, error);
        throw blocked;
      }
    }

    try {
      const returned = await check.witness.run();
      if (isFailure(returned)) {
        const error = new VerificationReturnedFailureError(returned);
        if (result !== undefined) markFailed(result, error);
        throw error;
      }
      if (result !== undefined) markPassed(result);
    } catch (error: unknown) {
      if (result !== undefined) markFailed(result, error);
      throw error;
    }
  }

  const originalWitnesses = [
    ...plan.prerequisites.map((prerequisite) => prerequisite.witness),
    ...plan.checks.map((check) => check.witness),
  ];
  const originalValidation = registerLawWitnesses(originalWitnesses, () => undefined);
  if (isFailure(originalValidation)) return registrationLawFailure(originalValidation);

  const wrapperCandidates = [
    ...plan.prerequisites.map((prerequisite) => ({
      id: prerequisite.id,
      run: (): Promise<void> => runPrerequisite(prerequisite),
    })),
    ...plan.checks.map((check) => ({
      id: check.witness.id,
      run: (): Promise<void> => runCheck(check),
    })),
  ];
  const wrappedWitnesses: LawWitness[] = [];
  for (const candidate of wrapperCandidates) {
    const witness = defineLawWitness(candidate);
    if (isFailure(witness)) return registrationLawFailure(witness);
    wrappedWitnesses.push(witness);
  }

  const registration = registerLawWitnesses(wrappedWitnesses, register);
  if (isFailure(registration)) return registrationLawFailure(registration);

  return Object.freeze({
    registered: registration.registered,
    report(): VerificationReport {
      return Object.freeze({
        complete: results.every((result) => result.status !== 'not_run'),
        passed: results.length > 0 && results.every((result) => result.status === 'passed'),
        results: Object.freeze(results.map(publicResult)),
      });
    },
  });
}
