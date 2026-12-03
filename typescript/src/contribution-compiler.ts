/** Compile a project-owned semantic source into the existing native contribution boundary. */
import {
  contributionFailures,
  type ContributionCodecs,
  type ContributionFailure,
  type ContributionIssue,
} from './contribution.ts';
import {
  defineNativeContribution,
  type NativeContribution,
  type NativeContributionSpec,
} from './native-contribution.ts';
import { isFailure } from './core/failure.ts';

export interface NativeContributionRule<
  Source,
  Definition,
  Context,
  Binding,
  Codecs extends ContributionCodecs = ContributionCodecs,
> {
  /** Lower one semantic source to its authoritative native definition; no projection effects. */
  readonly lower: (source: Source) => Definition | ContributionFailure;
  readonly project: NativeContributionSpec<Definition, Context, Binding, Codecs>['project'];
  readonly assemble: NativeContributionSpec<Definition, Context, Binding, Codecs>['assemble'];
  readonly validateBinding?: NativeContributionSpec<Definition, Context, Binding, Codecs>['validateBinding'];
  readonly verification?: NativeContributionSpec<Definition, Context, Binding, Codecs>['verification'];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ruleIssues(rule: unknown): readonly ContributionIssue[] {
  if (!isRecord(rule)) {
    return [{ code: 'invalid_spec', path: '$.rule', message: 'must be an object' }];
  }

  const issues: ContributionIssue[] = [];
  if (rule['verification'] !== undefined && typeof rule['verification'] !== 'function') {
    issues.push({ code: 'invalid_spec', path: '$.rule.verification', message: 'must be a callable function' });
  }
  for (const property of ['lower', 'project', 'assemble'] as const) {
    if (typeof rule[property] !== 'function') {
      issues.push({
        code: 'invalid_spec',
        path: `$.rule.${property}`,
        message: 'must be a callable function',
      });
    }
  }
  if (rule['validateBinding'] !== undefined && typeof rule['validateBinding'] !== 'function') {
    issues.push({ code: 'invalid_spec', path: '$.rule.validateBinding', message: 'must be a callable function' });
  }
  return issues;
}

export function compileNativeContribution<
  Source,
  Definition,
  Context,
  Binding,
  Codecs extends ContributionCodecs = ContributionCodecs,
>(
  source: Source,
  rule: NativeContributionRule<Source, Definition, Context, Binding, Codecs>,
): NativeContribution<Definition, Context, Binding, Codecs> | ContributionFailure {
  const shapeIssues = ruleIssues(rule);
  if (shapeIssues.length > 0) {
    return contributionFailures.fail('CONTRIBUTION_INVALID', 'native contribution rule is invalid', {
      issues: shapeIssues,
    });
  }

  const definition = rule.lower(source);
  if (isFailure(definition)) return definition;

  return defineNativeContribution({
    definition,
    project: rule.project,
    assemble: rule.assemble,
    ...(rule.validateBinding === undefined ? {} : { validateBinding: rule.validateBinding }),
    ...(rule.verification === undefined ? {} : { verification: rule.verification }),
  });
}
