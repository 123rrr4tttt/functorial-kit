//! Ordered fold: sort by a total key, then fold left. Permutation-invariant by construction.

use super::canonical::code_units;
use super::failure::{Failure, FailureCode};

crate::failure_family! {
    pub enum FoldFailure: "kit.fold" {
        KeyNotTotal = "FOLD_KEY_NOT_TOTAL",
    }
}

pub fn fold_ordered<Item, Acc>(
    items: impl IntoIterator<Item = Item>,
    total_key: impl Fn(&Item) -> String,
    step: impl Fn(Acc, Item) -> Acc,
    empty: Acc,
) -> Result<Acc, Failure> {
    let mut keyed: Vec<(String, Item)> = items.into_iter().map(|i| (total_key(&i), i)).collect();
    keyed.sort_by_cached_key(|(k, _)| code_units(k));
    for pair in keyed.windows(2) {
        if pair[0].0 == pair[1].0 {
            return Err(FoldFailure::KeyNotTotal.fail_with(
                format!("duplicate key {}", pair[0].0),
                serde_json::json!({ "key": pair[0].0 }),
            ));
        }
    }
    Ok(keyed
        .into_iter()
        .fold(empty, |acc, (_, item)| step(acc, item)))
}
