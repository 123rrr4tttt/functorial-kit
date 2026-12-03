pub mod anchor;
pub mod authority;
pub mod canonical;
pub mod codec;
pub mod failure;
pub mod fold;
pub mod registry;
pub mod vocab;

pub use anchor::{anchor_of, drift_of, Anchor, Drift};
pub use authority::{derived, DerivedKind, NonAuthoritative};
pub use canonical::{canonicalize, code_units, digest_of, sha256_hex, CodecFailure, SAFE_MAX};
pub use codec::{Codec, CodecSpec};
pub use failure::{Failure, FailureCode};
pub use fold::{fold_ordered, FoldFailure};
pub use registry::{
    completeness, parse_registry, Completeness, Entry, Registry, RegistryFailure, RegistryKind,
};
pub use vocab::Vocabulary;
