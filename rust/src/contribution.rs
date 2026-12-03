//! Typed native contributions and inert catalog projections.
//!
//! Rules keep their source, definition, context, and binding types. Catalog
//! erasure is limited to serializable projections and witness declarations.

use crate::core::authority::{derived, DerivedKind, NonAuthoritative};
use crate::core::canonical::{canonicalize, sha256_hex};
use crate::core::failure::{Failure, FailureCode};
use crate::core::fold::fold_ordered;
use crate::verification::{plan_verification, VerificationCheck, VerificationPlan, WitnessSpec};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

crate::failure_family! {
    pub enum NativeContributionFailure: "kit.native_contribution" {
        InvalidDeclaration = "NATIVE_CONTRIBUTION_INVALID",
        DuplicateId = "NATIVE_CONTRIBUTION_DUPLICATE_ID",
        InvalidReference = "NATIVE_CONTRIBUTION_INVALID_REFERENCE",
        OwnerConflict = "NATIVE_CONTRIBUTION_OWNER_CONFLICT",
        ManagedFileModified = "NATIVE_CONTRIBUTION_MANAGED_FILE_MODIFIED",
        InvalidManagedFile = "NATIVE_CONTRIBUTION_MANAGED_FILE_INVALID",
        Io = "NATIVE_CONTRIBUTION_IO",
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ContributionDeclaration {
    pub id: String,
    pub version: String,
    pub owner: String,
    pub meaning: String,
    pub references: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContributionProjection {
    pub id: String,
    pub version: String,
    pub owner: String,
    pub meaning: String,
    pub references: Vec<String>,
}

impl ContributionDeclaration {
    /// Start with the actual identity; descriptions and export labels are optional.
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            ..Self::default()
        }
    }
}

impl From<&ContributionDeclaration> for ContributionProjection {
    fn from(value: &ContributionDeclaration) -> Self {
        Self {
            id: value.id.clone(),
            version: value.version.clone(),
            owner: value.owner.clone(),
            meaning: value.meaning.clone(),
            references: value.references.clone(),
        }
    }
}

/// Native rule contract. The GATs preserve borrowing without requiring `Clone`
/// or `'static`; `assemble` remains a distinct operation from project/check.
pub trait NativeContributionRule {
    type Source: ?Sized;
    type Definition<'source>
    where
        Self: 'source;
    type Context: ?Sized;
    type Binding<'context>
    where
        Self: 'context;

    fn declaration(&self) -> &ContributionDeclaration;

    fn lower<'source>(
        &self,
        source: &'source Self::Source,
    ) -> Result<Self::Definition<'source>, Failure>
    where
        Self: 'source;

    fn project<'source>(
        &self,
        definition: &Self::Definition<'source>,
    ) -> Result<ContributionProjection, Failure>
    where
        Self: 'source,
    {
        let _ = definition;
        Ok(ContributionProjection::from(self.declaration()))
    }

    fn construct<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        context: &'context Self::Context,
    ) -> Result<Self::Binding<'context>, Failure>
    where
        Self: 'source + 'context;

    fn check<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        context: &'context Self::Context,
    ) -> Result<(), Failure>
    where
        Self: 'source + 'context,
    {
        let _ = (definition, context);
        Ok(())
    }

    fn assemble<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        context: &'context Self::Context,
    ) -> Result<Self::Binding<'context>, Failure>
    where
        Self: 'source + 'context,
    {
        self.construct(definition, context)
    }

    fn validate_binding<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        binding: &Self::Binding<'context>,
    ) -> Result<(), Failure>
    where
        Self: 'source + 'context,
    {
        let _ = (definition, binding);
        Ok(())
    }

    /// Inert witness declarations derived from this exact lowered definition.
    fn verification<'source>(
        &self,
        definition: &Self::Definition<'source>,
    ) -> Result<Vec<WitnessSpec>, Failure>
    where
        Self: 'source,
    {
        let _ = definition;
        Ok(Vec::new())
    }
}

pub struct NativeContribution<'rule, 'source, R>
where
    R: NativeContributionRule + 'rule + 'source,
    'rule: 'source,
{
    rule: &'rule R,
    definition: R::Definition<'source>,
    projection: ContributionProjection,
    witnesses: Vec<WitnessSpec>,
}

impl<'rule, 'source, R> NativeContribution<'rule, 'source, R>
where
    R: NativeContributionRule + 'rule + 'source,
    'rule: 'source,
{
    /// Lowers exactly once, then derives projection and verification from the
    /// resulting native definition.
    pub fn lower(rule: &'rule R, source: &'source R::Source) -> Result<Self, Failure> {
        let definition = rule.lower(source)?;
        let projection = rule.project(&definition)?;
        validate_projection(&projection)?;
        let witnesses = rule.verification(&definition)?;
        Ok(Self {
            rule,
            definition,
            projection,
            witnesses,
        })
    }

    pub fn definition(&self) -> &R::Definition<'source> {
        &self.definition
    }

    pub fn projection(&self) -> &ContributionProjection {
        &self.projection
    }

    pub fn construct<'context>(
        &self,
        context: &'context R::Context,
    ) -> Result<R::Binding<'context>, Failure>
    where
        R: 'context,
    {
        self.rule.construct(&self.definition, context)
    }

    pub fn check<'context>(&self, context: &'context R::Context) -> Result<(), Failure>
    where
        R: 'context,
    {
        self.rule.check(&self.definition, context)
    }

    pub fn validate_binding<'context>(&self, binding: &R::Binding<'context>) -> Result<(), Failure>
    where
        R: 'context,
    {
        self.rule.validate_binding(&self.definition, binding)
    }

    /// Explicitly assembles and validates a binding against this exact
    /// definition before returning a handle that retains both native values.
    pub fn assemble<'a, 'context>(
        &'a self,
        context: &'context R::Context,
    ) -> Result<NativeBinding<'a, 'source, 'context, R>, Failure>
    where
        R: 'context,
        'source: 'a,
    {
        let binding = self.rule.assemble(&self.definition, context)?;
        self.rule.validate_binding(&self.definition, &binding)?;
        Ok(NativeBinding {
            rule: self.rule,
            definition: &self.definition,
            binding,
        })
    }
}

pub struct NativeBinding<'a, 'source, 'context, R>
where
    R: NativeContributionRule + 'source + 'context,
{
    rule: &'a R,
    definition: &'a R::Definition<'source>,
    binding: R::Binding<'context>,
}

impl<'source, 'context, R> NativeBinding<'_, 'source, 'context, R>
where
    R: NativeContributionRule + 'source + 'context,
{
    pub fn definition(&self) -> &R::Definition<'source> {
        self.definition
    }

    pub fn binding(&self) -> &R::Binding<'context> {
        &self.binding
    }

    pub fn validate(&self) -> Result<(), Failure> {
        self.rule.validate_binding(self.definition, &self.binding)
    }
}

pub trait NativeCatalogEntry {
    fn projection(&self) -> &ContributionProjection;
    fn witnesses(&self) -> &[WitnessSpec];
}

impl<'rule, 'source, R> NativeCatalogEntry for NativeContribution<'rule, 'source, R>
where
    R: NativeContributionRule + 'rule + 'source,
    'rule: 'source,
    R::Definition<'source>: Sized,
{
    fn projection(&self) -> &ContributionProjection {
        &self.projection
    }

    fn witnesses(&self) -> &[WitnessSpec] {
        &self.witnesses
    }
}

/// Heterogeneous catalog stores references to native entries but exposes only
/// structural projections. It never stores or reconstructs bindings.
#[derive(Default)]
pub struct NativeCatalog<'a> {
    entries: Vec<&'a dyn NativeCatalogEntry>,
}

impl<'a> NativeCatalog<'a> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn include<E: NativeCatalogEntry + 'a>(&mut self, entry: &'a E) -> Result<(), Failure> {
        validate_projection(entry.projection())?;
        let id = &entry.projection().id;
        if self
            .entries
            .iter()
            .any(|known| known.projection().id == *id)
        {
            return Err(NativeContributionFailure::DuplicateId
                .fail(format!("duplicate contribution id '{id}'")));
        }
        self.entries.push(entry);
        Ok(())
    }

    pub fn compose(mut self, other: Self) -> Result<Self, Failure> {
        for entry in other.entries {
            let id = &entry.projection().id;
            if self
                .entries
                .iter()
                .any(|known| known.projection().id == *id)
            {
                return Err(NativeContributionFailure::DuplicateId
                    .fail(format!("duplicate contribution id '{id}'")));
            }
            self.entries.push(entry);
        }
        self.validate_references()?;
        Ok(self)
    }

    pub fn projections(&self) -> Result<Vec<ContributionProjection>, Failure> {
        self.validate_entries()?;
        let entries = self
            .entries
            .iter()
            .map(|entry| entry.projection().clone())
            .collect::<Vec<_>>();
        fold_ordered(
            entries,
            |entry| entry.id.clone(),
            |mut acc, entry| {
                acc.push(entry);
                acc
            },
            Vec::new(),
        )
    }

    pub fn validate_references(&self) -> Result<(), Failure> {
        self.validate_entries()?;
        let ids = self
            .entries
            .iter()
            .map(|entry| entry.projection().id.as_str())
            .collect::<BTreeSet<_>>();
        let mut seen = BTreeSet::new();
        for entry in &self.entries {
            for reference in &entry.projection().references {
                if !seen.insert((entry.projection().id.as_str(), reference.as_str())) {
                    return Err(NativeContributionFailure::InvalidReference.fail(format!(
                        "duplicate reference '{reference}' in '{}'",
                        entry.projection().id
                    )));
                }
                if !ids.contains(reference.as_str()) {
                    return Err(NativeContributionFailure::InvalidReference.fail(format!(
                        "unknown reference '{reference}' in '{}'",
                        entry.projection().id
                    )));
                }
            }
        }
        Ok(())
    }

    fn validate_entries(&self) -> Result<(), Failure> {
        let mut ids = BTreeSet::new();
        for entry in &self.entries {
            let projection = entry.projection();
            validate_projection(projection)?;
            if !ids.insert(projection.id.as_str()) {
                return Err(NativeContributionFailure::DuplicateId
                    .fail(format!("duplicate contribution id '{}'", projection.id)));
            }
        }
        Ok(())
    }

    pub fn verification_plan(&self) -> Result<VerificationPlan, Failure> {
        self.validate_references()?;
        let mut checks = Vec::new();
        for entry in &self.entries {
            for witness in entry.witnesses() {
                checks.push(VerificationCheck {
                    contribution_id: entry.projection().id.clone(),
                    witness: witness.clone(),
                });
            }
        }
        plan_verification(checks)
    }

    pub fn non_authoritative_projection(
        &self,
    ) -> Result<NonAuthoritative<ManagedCatalog>, Failure> {
        let entries = self.projections()?;
        let digest = projection_digest(&entries)?;
        Ok(derived(
            DerivedKind::Plan,
            ManagedCatalog {
                version: "kit.native-catalog.v1".into(),
                entries,
                digest,
            },
        ))
    }

    /// Synchronizes only a digest-verified managed file. Entries absent from
    /// this inclusion are retained; manual edits are rejected. Owner labels are descriptive.
    pub fn sync(&self, path: &Path) -> Result<SyncReport, Failure> {
        self.validate_references()?;
        let desired = self.projections()?;
        let mut current = read_managed(path)?;
        let existed = current.is_some();
        let mut snapshot = current.take().unwrap_or_else(|| ManagedCatalog {
            version: "kit.native-catalog.v1".into(),
            entries: Vec::new(),
            digest: String::new(),
        });
        let mut by_id = snapshot
            .entries
            .drain(..)
            .map(|entry| (entry.id.clone(), entry))
            .collect::<BTreeMap<_, _>>();
        for entry in &desired {
            by_id.insert(entry.id.clone(), entry.clone());
        }
        snapshot.entries = by_id.into_values().collect();
        snapshot.digest = projection_digest(&snapshot.entries)?;
        let bytes = serde_json::to_vec_pretty(&snapshot).map_err(|error| {
            NativeContributionFailure::InvalidManagedFile.fail(error.to_string())
        })?;
        let changed = !existed || fs::read(path).map_err(|error| io_failure(&error))? != bytes;
        if changed {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|error| io_failure(&error))?;
            }
            fs::write(path, &bytes).map_err(|error| io_failure(&error))?;
        }
        Ok(SyncReport {
            changed,
            entries: snapshot.entries.len(),
            digest: snapshot.digest,
        })
    }

    pub fn check(&self, path: &Path) -> Result<CatalogCheck, Failure> {
        self.validate_references()?;
        let desired = self.projections()?;
        let Some(actual) = read_managed(path)? else {
            return Ok(CatalogCheck {
                in_sync: false,
                missing: desired.iter().map(|entry| entry.id.clone()).collect(),
                mismatched: Vec::new(),
            });
        };
        let actual_by_id = actual
            .entries
            .iter()
            .map(|entry| (entry.id.as_str(), entry))
            .collect::<BTreeMap<_, _>>();
        let mut missing = Vec::new();
        let mut mismatched = Vec::new();
        for entry in &desired {
            match actual_by_id.get(entry.id.as_str()) {
                None => missing.push(entry.id.clone()),
                Some(found) if **found != *entry => mismatched.push(entry.id.clone()),
                Some(_) => {}
            }
        }
        Ok(CatalogCheck {
            in_sync: missing.is_empty() && mismatched.is_empty(),
            missing,
            mismatched,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedCatalog {
    pub version: String,
    pub entries: Vec<ContributionProjection>,
    pub digest: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncReport {
    pub changed: bool,
    pub entries: usize,
    pub digest: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CatalogCheck {
    pub in_sync: bool,
    pub missing: Vec<String>,
    pub mismatched: Vec<String>,
}

fn validate_projection(projection: &ContributionProjection) -> Result<(), Failure> {
    if projection.id.is_empty() {
        return Err(
            NativeContributionFailure::InvalidDeclaration.fail("projection id must be non-empty")
        );
    }
    let mut refs = BTreeSet::new();
    if projection
        .references
        .iter()
        .any(|reference| reference.is_empty() || !refs.insert(reference))
    {
        return Err(NativeContributionFailure::InvalidReference
            .fail("references must be non-empty and unique"));
    }
    Ok(())
}

fn projection_digest(entries: &[ContributionProjection]) -> Result<String, Failure> {
    let canonical =
        canonicalize(&serde_json::to_value(entries).map_err(|error| {
            NativeContributionFailure::InvalidManagedFile.fail(error.to_string())
        })?)
        .map_err(|error| NativeContributionFailure::InvalidManagedFile.fail(error.to_string()))?;
    Ok(sha256_hex(&canonical))
}

fn read_managed(path: &Path) -> Result<Option<ManagedCatalog>, Failure> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_failure(&error)),
    };
    let snapshot: ManagedCatalog = serde_json::from_slice(&bytes)
        .map_err(|error| NativeContributionFailure::InvalidManagedFile.fail(error.to_string()))?;
    if snapshot.version != "kit.native-catalog.v1"
        || projection_digest(&snapshot.entries)? != snapshot.digest
    {
        return Err(NativeContributionFailure::ManagedFileModified
            .fail("managed catalog version or digest does not match its contents"));
    }
    let mut ids = BTreeSet::new();
    for entry in &snapshot.entries {
        validate_projection(entry)?;
        if !ids.insert(entry.id.as_str()) {
            return Err(NativeContributionFailure::DuplicateId
                .fail(format!("duplicate managed id '{}'", entry.id)));
        }
    }
    Ok(Some(snapshot))
}

fn io_failure(error: &std::io::Error) -> Failure {
    NativeContributionFailure::Io.fail(error.to_string())
}
