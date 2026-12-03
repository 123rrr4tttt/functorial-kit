//! functorial-kit: core primitives, law-suite templates, architecture gates, and scaffold.

pub mod arch;
pub mod contribution;
pub mod core;
pub mod example;
pub mod init;
pub mod sketch;
pub mod verification;

#[cfg(feature = "laws")]
pub mod laws;

pub use core::*;
