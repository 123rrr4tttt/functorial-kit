//! Derived native witness plans and a fixed Rust test-runner adapter.

use crate::core::failure::{Failure, FailureCode};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

crate::failure_family! {
    pub enum VerificationFailure: "kit.verification" {
        EmptyPlan = "VERIFICATION_EMPTY_PLAN",
        DuplicateWitness = "VERIFICATION_DUPLICATE_WITNESS",
        DuplicateReference = "VERIFICATION_DUPLICATE_REFERENCE",
        UnknownDependency = "VERIFICATION_UNKNOWN_DEPENDENCY",
        DependencyCycle = "VERIFICATION_DEPENDENCY_CYCLE",
        DuplicateCallback = "VERIFICATION_DUPLICATE_CALLBACK",
        UnknownCallback = "VERIFICATION_UNKNOWN_CALLBACK",
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerificationPrecondition {
    pub id: String,
    pub satisfied: bool,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WitnessSpec {
    pub id: String,
    pub dependencies: Vec<String>,
    pub preconditions: Vec<VerificationPrecondition>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerificationCheck {
    pub contribution_id: String,
    pub witness: WitnessSpec,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerificationPlan {
    checks: Vec<VerificationCheck>,
    order: Vec<String>,
}

impl VerificationPlan {
    pub fn checks(&self) -> &[VerificationCheck] {
        &self.checks
    }

    pub fn order(&self) -> &[String] {
        &self.order
    }
}

pub fn plan_verification(checks: Vec<VerificationCheck>) -> Result<VerificationPlan, Failure> {
    if checks.is_empty() {
        return Err(
            VerificationFailure::EmptyPlan.fail("native verification plan has no witnesses")
        );
    }
    let mut by_id = BTreeMap::new();
    for (index, check) in checks.iter().enumerate() {
        if check.contribution_id.is_empty() || check.witness.id.is_empty() {
            return Err(VerificationFailure::DuplicateWitness
                .fail("contribution and witness ids must be non-empty"));
        }
        if by_id.insert(check.witness.id.as_str(), index).is_some() {
            return Err(VerificationFailure::DuplicateWitness
                .fail(format!("duplicate witness id '{}'", check.witness.id)));
        }
        let mut references = BTreeSet::new();
        for dependency in &check.witness.dependencies {
            if dependency.is_empty() || !references.insert(dependency.as_str()) {
                return Err(VerificationFailure::DuplicateReference.fail(format!(
                    "duplicate or empty dependency in '{}'",
                    check.witness.id
                )));
            }
        }
        for condition in &check.witness.preconditions {
            if condition.id.is_empty() || !references.insert(condition.id.as_str()) {
                return Err(VerificationFailure::DuplicateReference.fail(format!(
                    "duplicate or empty precondition in '{}'",
                    check.witness.id
                )));
            }
        }
    }
    for check in &checks {
        for dependency in &check.witness.dependencies {
            if !by_id.contains_key(dependency.as_str()) {
                return Err(VerificationFailure::UnknownDependency.fail(format!(
                    "witness '{}' depends on unknown witness '{dependency}'",
                    check.witness.id
                )));
            }
        }
    }
    let mut remaining = checks
        .iter()
        .map(|check| check.witness.id.clone())
        .collect::<BTreeSet<_>>();
    let mut complete = BTreeSet::new();
    let mut order = Vec::with_capacity(checks.len());
    while !remaining.is_empty() {
        let next = remaining
            .iter()
            .find(|id| {
                let check = &checks[by_id[id.as_str()]];
                check
                    .witness
                    .dependencies
                    .iter()
                    .all(|dependency| complete.contains(dependency))
            })
            .cloned();
        let Some(id) = next else {
            return Err(
                VerificationFailure::DependencyCycle.fail("witness dependencies contain a cycle")
            );
        };
        remaining.remove(&id);
        complete.insert(id.clone());
        order.push(id);
    }
    Ok(VerificationPlan { checks, order })
}

pub struct WitnessCallback<'a> {
    pub id: String,
    callback: Box<dyn FnMut() -> Result<(), Failure> + 'a>,
}

impl<'a> WitnessCallback<'a> {
    pub fn new(id: impl Into<String>, callback: impl FnMut() -> Result<(), Failure> + 'a) -> Self {
        Self {
            id: id.into(),
            callback: Box::new(callback),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WitnessStatus {
    Passed,
    Failed(Failure),
    Blocked { by: Vec<String> },
    NotRun,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WitnessResult {
    pub id: String,
    pub contribution_id: String,
    pub status: WitnessStatus,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerificationReport {
    pub complete: bool,
    pub passed: bool,
    pub results: Vec<WitnessResult>,
}

/// Execute callbacks registered by a fixed Rust `#[test]` function. Missing
/// callbacks remain `NotRun`; failed prerequisites and false conditions block
/// dependent checks without being reported as passed.
pub fn run_verification(
    plan: &VerificationPlan,
    callbacks: &mut [WitnessCallback<'_>],
) -> Result<VerificationReport, Failure> {
    let plan_ids = plan
        .checks
        .iter()
        .map(|check| check.witness.id.clone())
        .collect::<BTreeSet<_>>();
    let mut callback_indices = BTreeMap::new();
    for (index, callback) in callbacks.iter().enumerate() {
        if !plan_ids.contains(&callback.id) {
            return Err(VerificationFailure::UnknownCallback
                .fail(format!("callback '{}' is not in the plan", callback.id)));
        }
        if callback_indices
            .insert(callback.id.clone(), index)
            .is_some()
        {
            return Err(VerificationFailure::DuplicateCallback
                .fail(format!("duplicate callback '{}'", callback.id)));
        }
    }
    let checks_by_id = plan
        .checks
        .iter()
        .map(|check| (check.witness.id.clone(), check))
        .collect::<BTreeMap<_, _>>();
    let mut status_by_id = BTreeMap::new();
    for id in &plan.order {
        let check = checks_by_id[id];
        let mut blocked_by = check
            .witness
            .preconditions
            .iter()
            .filter(|condition| !condition.satisfied)
            .map(|condition| format!("precondition:{}", condition.id))
            .collect::<Vec<_>>();
        blocked_by.extend(
            check
                .witness
                .dependencies
                .iter()
                .filter(|dependency| {
                    !matches!(status_by_id.get(*dependency), Some(WitnessStatus::Passed))
                })
                .cloned(),
        );
        let status = if !blocked_by.is_empty() {
            WitnessStatus::Blocked { by: blocked_by }
        } else if let Some(index) = callback_indices.get(id).copied() {
            match (callbacks[index].callback)() {
                Ok(()) => WitnessStatus::Passed,
                Err(failure) => WitnessStatus::Failed(failure),
            }
        } else {
            WitnessStatus::NotRun
        };
        status_by_id.insert(id.clone(), status);
    }
    let results = plan
        .checks
        .iter()
        .map(|check| WitnessResult {
            id: check.witness.id.clone(),
            contribution_id: check.contribution_id.clone(),
            status: status_by_id
                .get(&check.witness.id)
                .cloned()
                .unwrap_or(WitnessStatus::NotRun),
        })
        .collect::<Vec<_>>();
    let complete = results
        .iter()
        .all(|result| !matches!(result.status, WitnessStatus::NotRun));
    let passed = complete
        && results
            .iter()
            .all(|result| matches!(result.status, WitnessStatus::Passed));
    Ok(VerificationReport {
        complete,
        passed,
        results,
    })
}

/// Declares one stable Cargo test name; witness IDs remain report data rather
/// than pretending to be dynamically generated test functions.
#[macro_export]
macro_rules! native_verification_test {
    ($test_name:ident, $plan:expr, $callbacks:expr) => {
        #[test]
        fn $test_name() {
            let plan = $plan;
            let mut callbacks = $callbacks;
            let report = $crate::verification::run_verification(&plan, &mut callbacks)
                .unwrap_or_else(|failure| panic!("native verification setup failed: {failure}"));
            assert!(
                report.passed,
                "native verification did not pass: {report:#?}"
            );
        }
    };
}
