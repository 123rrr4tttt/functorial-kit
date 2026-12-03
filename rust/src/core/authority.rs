//! Non-authoritative marker for derived values (views, plans, preflights, simulations).

use serde::{Deserialize, Serialize};

crate::vocabulary! {
    pub enum DerivedKind: "kit.derived_kind" {
        View = "view",
        Plan = "plan",
        Preflight = "preflight",
        Simulation = "simulation",
        ExternalClaim = "external_claim",
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NonAuthoritative<T> {
    /// Always `false`; present on the wire so readers cannot mistake the value for a fact.
    pub authoritative: bool,
    pub derived_as: DerivedKind,
    pub value: T,
}

pub fn derived<T>(kind: DerivedKind, value: T) -> NonAuthoritative<T> {
    NonAuthoritative {
        authoritative: false,
        derived_as: kind,
        value,
    }
}
