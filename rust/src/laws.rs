//! Law-suite templates as macros generating `#[test]` functions. Requires the `laws` feature.
//!
//! Test paths carry the law tag as the module name: `counter::idempotence::read_is_idempotent`.
//! Expressions passed to the macros are evaluated inside a child module that does `use super::*;`.

pub use proptest;
pub use serde_json;

/// proptest configuration honoring `KIT_LAW_RUNS`.
pub fn config() -> proptest::test_runner::Config {
    let cases = std::env::var("KIT_LAW_RUNS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(100);
    proptest::test_runner::Config {
        cases,
        ..proptest::test_runner::Config::default()
    }
}

/// Type-guided application so closure parameter types are inferred from the implementation.
pub fn apply<I, R>(implementation: &mut I, f: impl FnOnce(&mut I) -> R) -> R {
    f(implementation)
}

#[macro_export]
macro_rules! codec_laws {
    ($modname:ident, codec = $codec:expr, strategy = $strategy:expr) => {
        mod $modname {
            #[allow(unused_imports)]
            use super::*;
            use $crate::laws::proptest::prelude::*;
            proptest! {
                #![proptest_config($crate::laws::config())]
                #[test]
                fn roundtrip_parse_serialize(x in $strategy) {
                    let codec = $codec;
                    let wire = codec.serialize(&x).expect("serialize");
                    let value: $crate::laws::serde_json::Value = $crate::laws::serde_json::from_str(&wire).expect("json");
                    let back = codec.parse(&value).expect("parse");
                    prop_assert_eq!(codec.serialize(&back).expect("serialize back"), wire);
                }
                #[test]
                fn determinism_digest_stable_through_wire(x in $strategy) {
                    let codec = $codec;
                    let back = codec.parse(&codec.to_wire(&x).expect("wire")).expect("parse");
                    prop_assert_eq!(codec.digest(&x).expect("digest"), codec.digest(&back).expect("digest back"));
                }
                #[test]
                fn failure_preserved_foreign_discriminant(x in $strategy) {
                    let codec = $codec;
                    let mut wire = codec.to_wire(&x).expect("wire");
                    wire[codec.discriminant_key] = $crate::laws::serde_json::Value::String(format!("{}.not", codec.discriminant));
                    let err = codec.parse(&wire).err().expect("must fail");
                    prop_assert_eq!(err.code, "CODEC_UNKNOWN_DISCRIMINANT");
                }
                #[test]
                fn invariant_extra_key_rejected(x in $strategy) {
                    let codec = $codec;
                    let mut wire = codec.to_wire(&x).expect("wire");
                    wire["__extra"] = $crate::laws::serde_json::json!(1);
                    let err = codec.parse(&wire).err().expect("must fail");
                    prop_assert_eq!(err.code, "CODEC_INVALID_KEYS");
                }
            }
        }
    };
}

#[macro_export]
macro_rules! fold_laws {
    ($modname:ident, key = $key:expr, step = $step:expr, empty = $empty:expr, items = $items:expr) => {
        mod $modname {
            #[allow(unused_imports)]
            use super::*;
            use $crate::laws::proptest::prelude::*;
            proptest! {
                #![proptest_config($crate::laws::config())]
                #[test]
                fn determinism_permutation_invariance((items, shuffled) in ($items).prop_flat_map(|v| (Just(v.clone()), Just(v).prop_shuffle()))) {
                    let a = $crate::core::fold::fold_ordered(items, $key, $step, $empty);
                    let b = $crate::core::fold::fold_ordered(shuffled, $key, $step, $empty);
                    prop_assert_eq!(a, b);
                }
                #[test]
                fn invariant_duplicate_key_rejected(items in ($items).prop_filter("non-empty", |v| !v.is_empty())) {
                    let mut with_dup = items.clone();
                    with_dup.push(items[0].clone());
                    let err = $crate::core::fold::fold_ordered(with_dup, $key, $step, $empty).err().expect("must fail");
                    prop_assert_eq!(err.code, "FOLD_KEY_NOT_TOTAL");
                }
            }
        }
    };
}

#[macro_export]
macro_rules! anchor_laws {
    ($modname:ident) => {
        $crate::anchor_laws!($modname, ids = $crate::laws::proptest::collection::vec($crate::laws::proptest::prelude::any::<String>(), 0..8));
    };
    ($modname:ident, ids = $ids:expr) => {
        mod $modname {
            #[allow(unused_imports)]
            use super::*;
            use $crate::laws::proptest::prelude::*;
            use $crate::core::anchor::{anchor_of, drift_of, Drift};
            proptest! {
                #![proptest_config($crate::laws::config())]
                #[test]
                fn determinism_permutation_and_duplicate_insensitive(ids in $ids) {
                    let mut other: Vec<String> = ids.iter().rev().cloned().collect();
                    other.extend(ids.iter().take(1).cloned());
                    prop_assert_eq!(anchor_of(&ids), anchor_of(&other));
                }
                #[test]
                fn idempotence_drift_of_own_ids_is_none(ids in $ids) {
                    prop_assert_eq!(drift_of(&anchor_of(&ids), &ids), Drift::None);
                }
                #[test]
                fn invariant_drift_reports_added(ids in $ids, extra in any::<String>()) {
                    let anchor = anchor_of(&ids);
                    let new = format!("{extra}+");
                    prop_assume!(!anchor.ids.contains(&new));
                    let mut current = ids.clone();
                    current.push(new.clone());
                    prop_assert_eq!(drift_of(&anchor, &current), Drift::Drift { added: vec![new], removed: vec![] });
                }
            }
        }
    };
}

/// Port laws. All sections are required; use `[]` for none.
///
/// ```ignore
/// functorial_kit::port_laws! {
///     counter, "Counter", make = || InMemoryCounter::default(),
///     idempotent: [ (read_is_idempotent, "read is idempotent", |c| c.read()) ],
///     commuting: [ (increments_commute, "increments commute", |c| c.increment(2), |c| c.increment(3), |c| c.read()) ],
///     ordered: [],
///     failures: [],
///     deviations: [],
/// }
/// ```
#[macro_export]
macro_rules! port_laws {
    (
        $modname:ident, $port:literal, make = $make:expr,
        idempotent: [ $( ($idem_id:ident, $idem_name:literal, $idem_run:expr) ),* $(,)? ],
        commuting: [ $( ($com_id:ident, $com_name:literal, $com_first:expr, $com_second:expr, $com_observe:expr) ),* $(,)? ],
        ordered: [ $( ($ord_id:ident, $ord_name:literal, $ord_first:expr, $ord_second:expr, $ord_observe:expr) ),* $(,)? ],
        failures: [ $( ($fail_id:ident, $fail_name:literal, [ $($fail_code:literal),* ], $fail_run:expr) ),* $(,)? ],
        deviations: [ $( ($dev_id:ident, $dev_law:literal, $dev_reason:literal) ),* $(,)? ] $(,)?
    ) => {
        mod $modname {
            #[allow(unused_imports)]
            use super::*;
            pub const PORT: &str = $port;
            mod idempotence {
                #[allow(unused_imports)]
                use super::*;
                $(
                    #[test]
                    fn $idem_id() {
                        let mut x = ($make)();
                        let a = $crate::laws::apply(&mut x, $idem_run);
                        let b = $crate::laws::apply(&mut x, $idem_run);
                        assert_eq!(a, b, "{}: {}", PORT, $idem_name);
                    }
                )*
            }
            mod commutativity {
                #[allow(unused_imports)]
                use super::*;
                $(
                    #[test]
                    fn $com_id() {
                        let mut x = ($make)();
                        $crate::laws::apply(&mut x, $com_first);
                        $crate::laws::apply(&mut x, $com_second);
                        let mut y = ($make)();
                        $crate::laws::apply(&mut y, $com_second);
                        $crate::laws::apply(&mut y, $com_first);
                        assert_eq!($crate::laws::apply(&mut x, $com_observe), $crate::laws::apply(&mut y, $com_observe), "{}: {}", PORT, $com_name);
                    }
                )*
            }
            mod ordered_composition {
                #[allow(unused_imports)]
                use super::*;
                $(
                    #[test]
                    fn $ord_id() {
                        let mut x = ($make)();
                        $crate::laws::apply(&mut x, $ord_first);
                        $crate::laws::apply(&mut x, $ord_second);
                        let mut y = ($make)();
                        $crate::laws::apply(&mut y, $ord_second);
                        $crate::laws::apply(&mut y, $ord_first);
                        assert_ne!($crate::laws::apply(&mut x, $ord_observe), $crate::laws::apply(&mut y, $ord_observe), "{}: {} must not commute", PORT, $ord_name);
                    }
                )*
            }
            mod failure_preserved {
                #[allow(unused_imports)]
                use super::*;
                $(
                    #[test]
                    fn $fail_id() {
                        let mut x = ($make)();
                        let r = $crate::laws::apply(&mut x, $fail_run);
                        let err = r.err().expect("expected a failure value, not a panic or success");
                        let codes: &[&str] = &[$($fail_code),*];
                        assert!(codes.contains(&err.code.as_str()), "{}: {} code {} not in {:?}", PORT, $fail_name, err.code, codes);
                    }
                )*
            }
            mod deviation_declared {
                $(
                    #[test]
                    fn $dev_id() {
                        assert!(!$dev_reason.is_empty(), "DEVIATION_DECLARED {}: {}", $dev_law, $dev_reason);
                    }
                )*
            }
        }
    };
}

#[macro_export]
macro_rules! vector_laws {
    ($modname:ident, codec = $codec:expr, dir = $dir:expr) => {
        mod $modname {
            #[allow(unused_imports)]
            use super::*;
            #[test]
            fn roundtrip_vectors() {
                let codec = $codec;
                let dir = ::std::path::PathBuf::from($dir);
                let mut files: Vec<_> = ::std::fs::read_dir(&dir)
                    .expect("vectors dir")
                    .filter_map(Result::ok)
                    .map(|e| e.path())
                    .filter(|p| p.extension().is_some_and(|e| e == "json"))
                    .collect();
                files.sort();
                assert!(!files.is_empty(), "no vectors in {}", dir.display());
                for file in files {
                    let text = ::std::fs::read_to_string(&file).expect("read vector");
                    let vector: $crate::laws::serde_json::Value =
                        $crate::laws::serde_json::from_str(&text).expect("vector json");
                    let parsed = codec
                        .parse(&vector["input"])
                        .unwrap_or_else(|e| panic!("{}: input must parse: {e}", file.display()));
                    assert_eq!(
                        codec.serialize(&parsed).expect("serialize"),
                        vector["canonical_utf8"].as_str().expect("canonical_utf8"),
                        "{}",
                        file.display()
                    );
                    assert_eq!(
                        codec.digest(&parsed).expect("digest"),
                        vector["sha256"].as_str().expect("sha256"),
                        "{}",
                        file.display()
                    );
                    let canonical: $crate::laws::serde_json::Value =
                        $crate::laws::serde_json::from_str(
                            vector["canonical_utf8"].as_str().expect("canonical_utf8"),
                        )
                        .expect("canonical json");
                    assert_eq!(
                        codec.parse(&canonical).expect("parse canonical"),
                        parsed,
                        "{}",
                        file.display()
                    );
                }
            }
        }
    };
}
