/** Non-authoritative marker for derived values (views, plans, preflights, simulations). */

import { defineVocabulary, type VocabularyMember } from './vocab.ts';

export const derivedKinds = defineVocabulary('kit.derived_kind', [
  'view',
  'plan',
  'preflight',
  'simulation',
  'external_claim',
] as const);

export type DerivedKind = VocabularyMember<typeof derivedKinds>;

export interface NonAuthoritative<Kind extends DerivedKind, T> {
  readonly authoritative: false;
  readonly derived_as: Kind;
  readonly value: T;
}

export function derived<Kind extends DerivedKind, T>(kind: Kind, value: T): NonAuthoritative<Kind, T> {
  return { authoritative: false, derived_as: kind, value };
}

export function isNonAuthoritative(value: unknown): value is NonAuthoritative<DerivedKind, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { authoritative?: unknown }).authoritative === false &&
    derivedKinds.is((value as { derived_as?: unknown }).derived_as)
  );
}
