//! Closed vocabulary: one owner, exhaustive matching everywhere else.

/// A closed vocabulary declared as an enum through [`vocabulary!`].
pub trait Vocabulary: Copy + Sized + 'static {
    const NAME: &'static str;
    const MEMBERS: &'static [&'static str];
    fn as_str(self) -> &'static str;
    fn parse(s: &str) -> Option<Self>;
    fn has(s: &str) -> bool {
        Self::MEMBERS.contains(&s)
    }
}

/// Declare a closed vocabulary. The architecture scanner reads this form.
///
/// ```ignore
/// vocabulary! { pub enum Status: "status" { Active = "active", Blocked = "blocked" } }
/// ```
#[macro_export]
macro_rules! vocabulary {
    ($vis:vis enum $name:ident : $vocab:literal { $($variant:ident = $member:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, ::serde::Serialize, ::serde::Deserialize)]
        $vis enum $name { $(#[serde(rename = $member)] $variant),+ }
        impl $crate::core::vocab::Vocabulary for $name {
            const NAME: &'static str = $vocab;
            const MEMBERS: &'static [&'static str] = &[$($member),+];
            fn as_str(self) -> &'static str { match self { $(Self::$variant => $member),+ } }
            fn parse(s: &str) -> Option<Self> { match s { $($member => Some(Self::$variant),)+ _ => None } }
        }
    };
}
