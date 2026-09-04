export { defineFailureFamily, isFailure, FailureError, type Failure, type FailureFamily } from './failure.ts';
export { defineVocabulary, type Vocabulary, type VocabularyMember } from './vocab.ts';
export { derived, derivedKinds, isNonAuthoritative, type DerivedKind, type NonAuthoritative } from './authority.ts';
export { canonicalize, codecFailures, compareCodeUnits, digestOf, sha256Hex, type CodecFailure } from './canonical.ts';
export { defineCodec, type Codec, type CodecSpec } from './codec.ts';
export { anchorOf, driftOf, type Anchor, type Drift } from './anchor.ts';
export { foldOrdered, foldFailures, type FoldFailure } from './fold.ts';
export {
  completeness,
  parseRegistry,
  registryFailures,
  registryKinds,
  REGISTRY_VERSIONS,
  type CodecEntry,
  type Completeness,
  type FailureEntry,
  type PortEntry,
  type Registry,
  type RegistryEntries,
  type RegistryFailure,
  type RegistryKind,
  type VocabularyEntry,
} from './registry.ts';
