/** Native definitions are authoritative; projections never carry execution capabilities. */
import {
  contributionFailures,
  defineContribution,
  type Contribution,
  type ContributionCodecs,
  type ContributionFailure,
  type ContributionSpec,
} from './contribution.ts';
import { isFailure } from './core/failure.ts';

export type ProjectedContributionSpec<Codecs extends ContributionCodecs = ContributionCodecs> =
  Omit<ContributionSpec<never, never, Codecs>, 'factory'> & { readonly factory?: never };

export type ContributionProjection<Codecs extends ContributionCodecs = ContributionCodecs> =
  Omit<Contribution<never, never, Codecs>, 'factory'> & { readonly factory?: never };

export interface NativeBindingIssue {
  readonly path: string;
  readonly message: string;
}

export type BindingValidation<Binding> =
  | { readonly ok: true; readonly binding: Binding }
  | { readonly ok: false; readonly issues: readonly NativeBindingIssue[] };

export interface NativeContributionSpec<Definition, Context, Binding, Codecs extends ContributionCodecs = ContributionCodecs> {
  readonly definition: Definition;
  /** Deterministic projection only; must not perform domain effects. */
  readonly project: (definition: Definition) => ProjectedContributionSpec<Codecs> | ContributionFailure;
  readonly assemble: (definition: Definition, context: Context) => Binding | ContributionFailure;
  /** Check identities, types and capabilities at the project's native boundary. */
  readonly validateBinding: (definition: Definition, candidate: unknown) => BindingValidation<Binding>;
}

export interface NativeContribution<Definition, Context, Binding, Codecs extends ContributionCodecs = ContributionCodecs> {
  readonly kind: 'kit.native-contribution.v1';
  readonly definition: Definition;
  readonly projection: ContributionProjection<Codecs>;
  assemble(context: Context): Binding | ContributionFailure;
}

export function defineNativeContribution<Definition, Context, Binding, Codecs extends ContributionCodecs = ContributionCodecs>(
  spec: NativeContributionSpec<Definition, Context, Binding, Codecs>,
): NativeContribution<Definition, Context, Binding, Codecs> | ContributionFailure {
  const projected = spec.project(spec.definition);
  if (isFailure(projected)) return projected;
  // Even an undefined factory is rejected: the projection has no execution slot.
  if ('factory' in projected) {
    return contributionFailures.fail('CONTRIBUTION_INVALID', 'native projection must not contain a factory', {
      issues: [{ code: 'invalid_spec', path: '$.project.factory', message: 'native projection must be factory-free' }],
    });
  }
  const { factory: _factory, ...projection } = defineContribution(projected);
  return {
    kind: 'kit.native-contribution.v1',
    definition: spec.definition,
    projection,
    assemble(context) {
      const candidate = spec.assemble(spec.definition, context);
      if (isFailure(candidate)) return candidate;
      const result = spec.validateBinding(spec.definition, candidate);
      if (result.ok) return result.binding;
      return contributionFailures.fail('CONTRIBUTION_INVALID', 'native binding does not match its definition', {
        issues: result.issues.map((item) => ({ code: 'binding_mismatch', ...item })),
      });
    },
  };
}
