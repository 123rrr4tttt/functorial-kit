use functorial_kit::core::{
    anchor_of, canonicalize, derived, digest_of, drift_of, fold_ordered, parse_registry,
    DerivedKind, Drift, FailureCode, RegistryKind, Vocabulary,
};
use functorial_kit::example::{arb_kit_example, kit_example_codec};
use proptest::prelude::*;
use serde_json::json;

fn vectors_dir() -> String {
    format!(
        "{}/../fixtures/vectors/kit-example.v1",
        env!("CARGO_MANIFEST_DIR")
    )
}

functorial_kit::codec_laws!(
    kit_example,
    codec = kit_example_codec(),
    strategy = arb_kit_example()
);
functorial_kit::vector_laws!(
    kit_example_vectors,
    codec = kit_example_codec(),
    dir = vectors_dir()
);
functorial_kit::anchor_laws!(anchor);
functorial_kit::fold_laws!(
    sum_by_id,
    key = |x: &(String, i64)| x.0.clone(),
    step = |acc: i64, x: (String, i64)| acc.wrapping_mul(31).wrapping_add(x.1),
    empty = 7i64,
    items = proptest::collection::btree_map(any::<String>(), -1000i64..1000, 0..8)
        .prop_map(|m| m.into_iter().collect::<Vec<_>>())
);

functorial_kit::vocabulary! { pub enum Status: "status" { Active = "active", Blocked = "blocked" } }
functorial_kit::failure_family! { pub enum StoreError: "store" { Conflict = "CONFLICT", Missing = "MISSING" } }

#[test]
fn invariant_canonical_sorts_by_code_units_and_renders_integers() {
    let v = json!({ "b": 1, "a": [true, null, "x"], "\u{ffff}": 0, "😀": 0.0 });
    assert_eq!(
        canonicalize(&v).unwrap(),
        "{\"a\":[true,null,\"x\"],\"b\":1,\"😀\":0,\"\u{ffff}\":0}"
    );
}

#[test]
fn failure_preserved_unsupported_numbers() {
    for v in [
        json!(1.5),
        json!(f64::MAX),
        json!(1u64 << 53),
        json!(-(1i64 << 53)),
    ] {
        let err = canonicalize(&json!({ "v": v })).err().expect("must fail");
        assert_eq!(err.code, "CANONICAL_UNSUPPORTED_VALUE");
    }
}

#[test]
fn determinism_digest_matches_typescript() {
    assert_eq!(
        digest_of(&json!([])).unwrap(),
        "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"
    );
}

#[test]
fn invariant_escapes_match_json_stringify() {
    assert_eq!(
        canonicalize(&json!("a\"b\\c\n\t\u{1}\u{7f}")).unwrap(),
        "\"a\\\"b\\\\c\\n\\t\\u0001\u{7f}\""
    );
}

#[test]
fn invariant_vocabulary_and_failure_family() {
    assert_eq!(Status::MEMBERS, &["active", "blocked"]);
    assert_eq!(Status::parse("active"), Some(Status::Active));
    assert!(!Status::has("open"));
    let f = StoreError::Conflict.fail("msg");
    assert!(StoreError::matches(&f));
    assert_eq!(f.code, "CONFLICT");
    assert_eq!(
        serde_json::to_string(&Status::Blocked).unwrap(),
        "\"blocked\""
    );
}

#[test]
fn invariant_derived_marked() {
    let d = derived(DerivedKind::View, 1);
    assert!(!d.authoritative);
    assert_eq!(
        serde_json::to_value(&d).unwrap(),
        json!({ "authoritative": false, "derived_as": "view", "value": 1 })
    );
}

#[test]
fn invariant_drift_sorted() {
    let d = drift_of(&anchor_of(["b", "a", "a"]), ["c", "a", "d"]);
    assert_eq!(
        d,
        Drift::Drift {
            added: vec!["c".into(), "d".into()],
            removed: vec!["b".into()]
        }
    );
}

#[test]
fn failure_preserved_fold_non_total() {
    let err = fold_ordered(
        vec!["a", "a"],
        |x| (*x).to_string(),
        |acc: i64, _| acc + 1,
        0,
    )
    .err()
    .unwrap();
    assert_eq!(err.code, "FOLD_KEY_NOT_TOTAL");
}

#[test]
fn failure_preserved_registry_bad_version() {
    let err = parse_registry(
        RegistryKind::Codecs,
        r#"{"version":"kit-registry.codecs.v2","entries":[]}"#,
    )
    .err()
    .unwrap();
    assert_eq!(err.code, "REGISTRY_BAD_VERSION");
    let ok = parse_registry(
        RegistryKind::Codecs,
        r#"{"version":"kit-registry.codecs.v1","entries":[{"name":"a","discriminant":"a.v1"}]}"#,
    )
    .unwrap();
    assert_eq!(ok.entries.len(), 1);
}
