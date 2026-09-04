/** Ordered fold: sort by a total key, then fold left. Permutation-invariant by construction. */

import { compareCodeUnits } from './canonical.ts';
import { defineFailureFamily, type Failure } from './failure.ts';

export const foldFailures = defineFailureFamily('kit.fold', ['FOLD_KEY_NOT_TOTAL'] as const);

export type FoldFailure = Failure<(typeof foldFailures.codes)[number]>;

export function foldOrdered<Item, Acc>(
  items: Iterable<Item>,
  totalKey: (item: Item) => string,
  step: (acc: Acc, item: Item) => Acc,
  empty: Acc,
): Acc | FoldFailure {
  const keyed = [...items].map((item) => ({ key: totalKey(item), item }));
  keyed.sort((a, b) => compareCodeUnits(a.key, b.key));
  for (let i = 1; i < keyed.length; i += 1) {
    if (keyed[i]!.key === keyed[i - 1]!.key) {
      return foldFailures.fail('FOLD_KEY_NOT_TOTAL', `duplicate key ${keyed[i]!.key}`, { key: keyed[i]!.key });
    }
  }
  let acc = empty;
  for (const { item } of keyed) acc = step(acc, item);
  return acc;
}
