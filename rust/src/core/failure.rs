//! Closed failure family. A failure is a plain value; core never panics with it.

use serde::{Deserialize, Serialize};
use std::fmt;

/// A failure value: family + code drawn from a closed union, plus message and optional context.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Failure {
    pub family: String,
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<serde_json::Value>,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}: {}", self.family, self.code, self.message)
    }
}

impl std::error::Error for Failure {}

/// A closed failure family declared as an enum through [`failure_family!`].
pub trait FailureCode: Copy + fmt::Debug {
    const FAMILY: &'static str;
    const CODES: &'static [&'static str];
    fn code(self) -> &'static str;

    fn fail(self, message: impl Into<String>) -> Failure {
        Failure {
            family: Self::FAMILY.to_string(),
            code: self.code().to_string(),
            message: message.into(),
            context: None,
        }
    }

    fn fail_with(self, message: impl Into<String>, context: serde_json::Value) -> Failure {
        Failure {
            family: Self::FAMILY.to_string(),
            code: self.code().to_string(),
            message: message.into(),
            context: Some(context),
        }
    }

    fn matches(failure: &Failure) -> bool {
        failure.family == Self::FAMILY && Self::CODES.contains(&failure.code.as_str())
    }
}

/// Declare a closed failure family. The architecture scanner reads this form.
///
/// ```ignore
/// failure_family! { pub enum StoreError: "store" { Conflict = "CONFLICT", Missing = "MISSING" } }
/// ```
#[macro_export]
macro_rules! failure_family {
    ($vis:vis enum $name:ident : $family:literal { $($variant:ident = $code:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        $vis enum $name { $($variant),+ }
        impl $crate::core::failure::FailureCode for $name {
            const FAMILY: &'static str = $family;
            const CODES: &'static [&'static str] = &[$($code),+];
            fn code(self) -> &'static str { match self { $(Self::$variant => $code),+ } }
        }
        impl From<$name> for $crate::core::failure::Failure {
            fn from(code: $name) -> Self { $crate::core::failure::FailureCode::fail(code, "") }
        }
    };
}
