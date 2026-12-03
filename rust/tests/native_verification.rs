use functorial_kit::core::{Failure, FailureCode};
use functorial_kit::native_verification_test;
use functorial_kit::verification::{
    plan_verification, run_verification, VerificationCheck, VerificationFailure,
    VerificationPrecondition, WitnessCallback, WitnessSpec, WitnessStatus,
};

fn check(
    id: &str,
    dependencies: &[&str],
    preconditions: Vec<VerificationPrecondition>,
) -> VerificationCheck {
    VerificationCheck {
        contribution_id: "field:temperature".into(),
        witness: WitnessSpec {
            id: id.into(),
            dependencies: dependencies
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
            preconditions,
        },
    }
}

fn passing_plan() -> functorial_kit::verification::VerificationPlan {
    plan_verification(vec![
        check(
            "field:temperature:range",
            &[],
            vec![VerificationPrecondition {
                id: "definition:lowered".into(),
                satisfied: true,
                reason: "the source was lowered".into(),
            }],
        ),
        check(
            "field:temperature:consumer",
            &["field:temperature:range"],
            vec![],
        ),
    ])
    .unwrap()
}

native_verification_test!(
    native_verification_runs_fixed_callbacks_in_dependency_order,
    passing_plan(),
    {
        let observed = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let first = observed.clone();
        let second = observed.clone();
        vec![
            WitnessCallback::new("field:temperature:consumer", move || {
                assert_eq!(*second.borrow(), ["range"]);
                second.borrow_mut().push("consumer");
                Ok(())
            }),
            WitnessCallback::new("field:temperature:range", move || {
                first.borrow_mut().push("range");
                Ok(())
            }),
        ]
    }
);

#[test]
fn verification_keeps_failed_blocked_and_not_run_distinct() {
    let plan = plan_verification(vec![
        check("root", &[], vec![]),
        check("dependent", &["root"], vec![]),
        check(
            "precondition-blocked",
            &[],
            vec![VerificationPrecondition {
                id: "input:ready".into(),
                satisfied: false,
                reason: "input is not ready".into(),
            }],
        ),
    ])
    .unwrap();
    let expected = Failure {
        family: "domain.field".into(),
        code: "RANGE_REJECTED".into(),
        message: "range out of bounds".into(),
        context: None,
    };
    let failure_copy = expected.clone();
    let mut callbacks = vec![WitnessCallback::new("root", move || {
        Err(failure_copy.clone())
    })];
    let report = run_verification(&plan, &mut callbacks).unwrap();
    assert!(report.complete);
    assert!(!report.passed);
    assert_eq!(report.results[0].status, WitnessStatus::Failed(expected));
    assert_eq!(
        report.results[1].status,
        WitnessStatus::Blocked {
            by: vec!["root".into()]
        }
    );
    assert_eq!(
        report.results[2].status,
        WitnessStatus::Blocked {
            by: vec!["precondition:input:ready".into()]
        }
    );
}

#[test]
fn verification_rejects_duplicate_ids_references_and_unknown_dependencies() {
    assert_eq!(
        plan_verification(vec![check("same", &[], vec![]), check("same", &[], vec![])])
            .unwrap_err()
            .code,
        "VERIFICATION_DUPLICATE_WITNESS"
    );
    assert_eq!(
        plan_verification(vec![
            check("root", &[], vec![]),
            check("child", &["missing"], vec![])
        ])
        .unwrap_err()
        .code,
        "VERIFICATION_UNKNOWN_DEPENDENCY"
    );
    assert_eq!(
        plan_verification(vec![check("root", &["root"], vec![])])
            .unwrap_err()
            .code,
        "VERIFICATION_DEPENDENCY_CYCLE"
    );
    assert_eq!(VerificationFailure::FAMILY, "kit.verification");
}

#[test]
fn verification_missing_witness_remains_not_run_and_never_passes() {
    let plan = passing_plan();
    let mut callbacks = vec![WitnessCallback::new("field:temperature:range", || Ok(()))];
    let report = run_verification(&plan, &mut callbacks).unwrap();
    assert!(!report.complete);
    assert!(!report.passed);
    assert_eq!(report.results[0].status, WitnessStatus::Passed);
    assert_eq!(report.results[1].status, WitnessStatus::NotRun);
}

#[test]
fn verification_failure_blocks_dependents_and_preserves_failure_value() {
    let plan = passing_plan();
    let failure = Failure {
        family: "domain.field".into(),
        code: "BAD_OWNER".into(),
        message: "owner mismatch".into(),
        context: None,
    };
    let returned = failure.clone();
    let mut callbacks = vec![WitnessCallback::new("field:temperature:range", move || {
        Err(returned.clone())
    })];
    let report = run_verification(&plan, &mut callbacks).unwrap();
    assert_eq!(report.results[0].status, WitnessStatus::Failed(failure));
    assert_eq!(
        report.results[1].status,
        WitnessStatus::Blocked {
            by: vec!["field:temperature:range".into()]
        }
    );
}
