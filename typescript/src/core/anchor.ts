/** Anchor: "I read this id set; refuse if it is no longer this set." */

import { canonicalize, compareCodeUnits, sha256Hex } from './canonical.ts';

export interface Anchor {
  readonly ids: readonly string[];
  readonly digest: string;
}

export type Drift =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'DRIFT'; readonly added: readonly string[]; readonly removed: readonly string[] };

function sortedUnique(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort(compareCodeUnits);
}

export function anchorOf(ids: Iterable<string>): Anchor {
  const sorted = sortedUnique(ids);
  const canonical = canonicalize(sorted);
  // Strings always canonicalize; the failure branch is unreachable for string arrays.
  return { ids: sorted, digest: sha256Hex(typeof canonical === 'string' ? canonical : '[]') };
}

export function driftOf(anchor: Anchor, current: Iterable<string>): Drift {
  const now = sortedUnique(current);
  const before = new Set(anchor.ids);
  const after = new Set(now);
  const added = now.filter((id) => !before.has(id));
  const removed = anchor.ids.filter((id) => !after.has(id));
  return added.length === 0 && removed.length === 0 ? { kind: 'NONE' } : { kind: 'DRIFT', added, removed };
}
