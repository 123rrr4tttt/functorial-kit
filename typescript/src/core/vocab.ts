/** Closed vocabulary: one owner, exhaustive matching everywhere else. */

export interface Vocabulary<M extends string> {
  readonly name: string;
  readonly members: readonly M[];
  is(value: unknown): value is M;
  /** Exhaustiveness helper: call in the `default` branch of a switch over members. */
  assertNever(value: never): never;
}

export type VocabularyMember<V> = V extends Vocabulary<infer M> ? M : never;

export function defineVocabulary<const M extends string>(name: string, members: readonly M[]): Vocabulary<M> {
  const set: ReadonlySet<string> = new Set(members);
  return {
    name,
    members,
    is(value): value is M {
      return typeof value === 'string' && set.has(value);
    },
    assertNever(value: never): never {
      // kit:boundary — reached only when exhaustive matching was violated at compile time.
      throw new Error(`vocabulary ${name}: unexpected member ${String(value)}`);
    },
  };
}
