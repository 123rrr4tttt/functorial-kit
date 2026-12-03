use functorial_kit::contribution::{
    ContributionDeclaration, ContributionProjection, NativeCatalog, NativeCatalogEntry,
    NativeContribution, NativeContributionFailure, NativeContributionRule,
};
use functorial_kit::core::{Failure, FailureCode};
use functorial_kit::verification::{VerificationPrecondition, WitnessSpec};
use std::cell::Cell;
use tempfile::tempdir;

#[derive(Debug)]
struct FieldSource {
    name: String,
    owner: String,
    values: Vec<i32>,
}

struct FieldDefinition<'a> {
    name: &'a str,
    owner: &'a str,
    values: &'a [i32],
}

struct OwnerContext {
    owner: String,
}

struct FieldBinding<'a> {
    owner: &'a str,
}

struct FieldRule {
    declaration: ContributionDeclaration,
    lower_calls: Cell<usize>,
    assemble_calls: Cell<usize>,
}

impl FieldRule {
    fn new(id: &str, owner: &str, references: Vec<String>) -> Self {
        Self {
            declaration: ContributionDeclaration {
                id: id.into(),
                version: "1.0.0".into(),
                owner: owner.into(),
                meaning: "ordered measured field".into(),
                references,
            },
            lower_calls: Cell::new(0),
            assemble_calls: Cell::new(0),
        }
    }
}

impl NativeContributionRule for FieldRule {
    type Source = FieldSource;
    type Definition<'source> = FieldDefinition<'source>;
    type Context = OwnerContext;
    type Binding<'context> = FieldBinding<'context>;

    fn declaration(&self) -> &ContributionDeclaration {
        &self.declaration
    }

    fn lower<'source>(
        &self,
        source: &'source Self::Source,
    ) -> Result<Self::Definition<'source>, Failure>
    where
        Self: 'source,
    {
        self.lower_calls.set(self.lower_calls.get() + 1);
        Ok(FieldDefinition {
            name: &source.name,
            owner: &source.owner,
            values: &source.values,
        })
    }

    fn project<'source>(
        &self,
        definition: &Self::Definition<'source>,
    ) -> Result<ContributionProjection, Failure>
    where
        Self: 'source,
    {
        if definition.values.is_empty() {
            return Err(
                NativeContributionFailure::InvalidDeclaration.fail("field must contain values")
            );
        }
        Ok(ContributionProjection::from(&self.declaration))
    }

    fn construct<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        context: &'context Self::Context,
    ) -> Result<Self::Binding<'context>, Failure>
    where
        Self: 'source + 'context,
    {
        if definition.owner != self.declaration.owner || definition.name.is_empty() {
            return Err(NativeContributionFailure::InvalidDeclaration
                .fail("field definition does not match rule"));
        }
        Ok(FieldBinding {
            owner: &context.owner,
        })
    }

    fn check<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        context: &'context Self::Context,
    ) -> Result<(), Failure>
    where
        Self: 'source + 'context,
    {
        if definition.owner != context.owner {
            return Err(NativeContributionFailure::OwnerConflict
                .fail("context owner differs from field owner"));
        }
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
        self.assemble_calls.set(self.assemble_calls.get() + 1);
        if definition.owner != context.owner {
            return Err(NativeContributionFailure::OwnerConflict
                .fail("cannot assemble under another owner"));
        }
        Ok(FieldBinding {
            owner: &context.owner,
        })
    }

    fn validate_binding<'source, 'context>(
        &self,
        definition: &Self::Definition<'source>,
        binding: &Self::Binding<'context>,
    ) -> Result<(), Failure>
    where
        Self: 'source + 'context,
    {
        if definition.owner != binding.owner {
            return Err(NativeContributionFailure::OwnerConflict
                .fail("binding owner differs from exact definition"));
        }
        Ok(())
    }

    fn verification<'source>(
        &self,
        definition: &Self::Definition<'source>,
    ) -> Result<Vec<WitnessSpec>, Failure>
    where
        Self: 'source,
    {
        Ok(vec![
            WitnessSpec {
                id: format!("{}:nonempty", self.declaration.id),
                dependencies: Vec::new(),
                preconditions: vec![VerificationPrecondition {
                    id: format!("{}:lowered", self.declaration.id),
                    satisfied: !definition.values.is_empty(),
                    reason: "field definition was lowered".into(),
                }],
            },
            WitnessSpec {
                id: format!("{}:owner", self.declaration.id),
                dependencies: vec![format!("{}:nonempty", self.declaration.id)],
                preconditions: Vec::new(),
            },
        ])
    }
}

struct ExtraEntry(ContributionProjection);

impl NativeCatalogEntry for ExtraEntry {
    fn projection(&self) -> &ContributionProjection {
        &self.0
    }

    fn witnesses(&self) -> &[WitnessSpec] {
        &[]
    }
}

fn source(name: &str, owner: &str, values: &[i32]) -> FieldSource {
    FieldSource {
        name: name.into(),
        owner: owner.into(),
        values: values.to_vec(),
    }
}

#[test]
fn native_rule_lowers_once_and_keeps_construction_separate_from_assembly() {
    let rule = FieldRule::new("field:temperature", "climate", vec![]);
    let input = source("temperature", "climate", &[17, 18, 19]);
    let native = NativeContribution::lower(&rule, &input).unwrap();
    assert_eq!(rule.lower_calls.get(), 1);
    let initial_context = OwnerContext {
        owner: "climate".into(),
    };
    native.check(&initial_context).unwrap();
    let binding = native.construct(&initial_context).unwrap();
    native.validate_binding(&binding).unwrap();
    assert_eq!(rule.assemble_calls.get(), 0);

    let context = OwnerContext {
        owner: "climate".into(),
    };
    let handle = native.assemble(&context).unwrap();
    assert_eq!(handle.definition().name, "temperature");
    assert_eq!(handle.binding().owner, "climate");
    handle.validate().unwrap();
    assert_eq!(rule.assemble_calls.get(), 1);
    assert_eq!(rule.lower_calls.get(), 1);
}

#[test]
fn native_catalog_uses_same_declarations_for_projection_and_verification() {
    let primary = FieldRule::new("field:temperature", "climate", vec![]);
    let alternate = FieldRule::new(
        "field:pressure",
        "climate",
        vec!["field:temperature".into()],
    );
    let first_source = source("temperature", "climate", &[17, 18]);
    let second_source = source("pressure", "climate", &[100, 101]);
    let first = NativeContribution::lower(&primary, &first_source).unwrap();
    let second = NativeContribution::lower(&alternate, &second_source).unwrap();
    assert!(std::ptr::eq(
        first.definition().name,
        first_source.name.as_str()
    ));
    let mut catalog = NativeCatalog::new();
    catalog.include(&first).unwrap();
    catalog.include(&second).unwrap();
    catalog.validate_references().unwrap();

    let projections = catalog.projections().unwrap();
    assert_eq!(
        projections
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        ["field:pressure", "field:temperature"]
    );
    let plan = catalog.verification_plan().unwrap();
    assert_eq!(plan.checks().len(), 4);
    assert_eq!(plan.checks()[0].contribution_id, first.projection().id);

    let mut catalog2 = NativeCatalog::new();
    catalog2.include(&second).unwrap();
    let composed = catalog2
        .compose({
            let mut first_only = NativeCatalog::new();
            first_only.include(&first).unwrap();
            first_only
        })
        .unwrap();
    assert_eq!(composed.projections().unwrap(), projections);
}

#[test]
fn invalid_binding_duplicate_ids_and_references_are_rejected() {
    let rule = FieldRule::new("field:temperature", "climate", vec![]);
    let input = source("temperature", "climate", &[17]);
    let native = NativeContribution::lower(&rule, &input).unwrap();
    let wrong_context = OwnerContext {
        owner: "other".into(),
    };
    let wrong_binding = FieldBinding {
        owner: &wrong_context.owner,
    };
    assert_eq!(
        native.validate_binding(&wrong_binding).unwrap_err().code,
        "NATIVE_CONTRIBUTION_OWNER_CONFLICT"
    );
    assert!(native.assemble(&wrong_context).is_err());

    let mut duplicate = NativeCatalog::new();
    duplicate.include(&native).unwrap();
    assert_eq!(
        duplicate.include(&native).unwrap_err().code,
        "NATIVE_CONTRIBUTION_DUPLICATE_ID"
    );

    let bad_reference = ExtraEntry(ContributionProjection {
        id: "field:other".into(),
        version: "1.0.0".into(),
        owner: "climate".into(),
        meaning: "another field".into(),
        references: vec!["field:absent".into()],
    });
    let mut bad_catalog = NativeCatalog::new();
    bad_catalog.include(&bad_reference).unwrap();
    assert_eq!(
        bad_catalog.validate_references().unwrap_err().code,
        "NATIVE_CONTRIBUTION_INVALID_REFERENCE"
    );

    let duplicate_reference = ExtraEntry(ContributionProjection {
        id: "field:duplicate-ref".into(),
        version: "1.0.0".into(),
        owner: "climate".into(),
        meaning: "duplicate reference probe".into(),
        references: vec!["field:temperature".into(), "field:temperature".into()],
    });
    let mut duplicate_reference_catalog = NativeCatalog::new();
    duplicate_reference_catalog.include(&native).unwrap();
    assert_eq!(
        duplicate_reference_catalog
            .include(&duplicate_reference)
            .unwrap_err()
            .code,
        "NATIVE_CONTRIBUTION_INVALID_REFERENCE"
    );

    let invalid_projection = ExtraEntry(ContributionProjection {
        id: String::new(),
        version: "1.0.0".into(),
        owner: "climate".into(),
        meaning: "empty id".into(),
        references: Vec::new(),
    });
    let mut invalid_catalog = NativeCatalog::new();
    assert_eq!(
        invalid_catalog
            .include(&invalid_projection)
            .unwrap_err()
            .code,
        "NATIVE_CONTRIBUTION_INVALID"
    );
}

#[test]
fn sync_is_idempotent_labels_are_not_permissions_and_manual_edits_are_preserved() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("generated/native-catalog.json");
    let rule = FieldRule::new("field:temperature", "climate", vec![]);
    let input = source("temperature", "climate", &[17]);
    let native = NativeContribution::lower(&rule, &input).unwrap();
    let mut catalog = NativeCatalog::new();
    catalog.include(&native).unwrap();

    let first = catalog.sync(&path).unwrap();
    assert!(first.changed);
    assert!(catalog.check(&path).unwrap().in_sync);
    assert!(!catalog.sync(&path).unwrap().changed);
    let original = std::fs::read(&path).unwrap();

    let mut manual: serde_json::Value = serde_json::from_slice(&original).unwrap();
    manual["entries"][0]["meaning"] = serde_json::Value::String("manual edit".into());
    let manual = serde_json::to_vec_pretty(&manual).unwrap();
    std::fs::write(&path, &manual).unwrap();
    assert_eq!(
        catalog.sync(&path).unwrap_err().code,
        "NATIVE_CONTRIBUTION_MANAGED_FILE_MODIFIED"
    );
    assert_eq!(std::fs::read(&path).unwrap(), manual);

    std::fs::write(&path, &original).unwrap();
    let conflicting_rule = FieldRule::new("field:temperature", "other-owner", vec![]);
    let conflicting_input = source("temperature", "other-owner", &[1]);
    let conflicting = NativeContribution::lower(&conflicting_rule, &conflicting_input).unwrap();
    let mut conflicting_catalog = NativeCatalog::new();
    conflicting_catalog.include(&conflicting).unwrap();
    assert!(conflicting_catalog.sync(&path).unwrap().changed);
    assert!(conflicting_catalog.check(&path).unwrap().in_sync);
}

struct ScaleRule(ContributionDeclaration);
impl NativeContributionRule for ScaleRule {
    type Source = i32;
    type Definition<'a> = i32;
    type Context = i32;
    type Binding<'a> = i32;
    fn declaration(&self) -> &ContributionDeclaration {
        &self.0
    }
    fn lower<'a>(&self, source: &'a i32) -> Result<i32, Failure>
    where
        Self: 'a,
    {
        Ok(*source)
    }
    fn construct<'a, 'b>(&self, definition: &i32, context: &'b i32) -> Result<i32, Failure>
    where
        Self: 'a + 'b,
    {
        Ok(definition * context)
    }
}

#[test]
fn native_construction_needs_no_duplicate_validator_or_metadata() {
    let rule = ScaleRule(ContributionDeclaration::new("scale"));
    let native = NativeContribution::lower(&rule, &3).unwrap();
    assert_eq!(*native.assemble(&7).unwrap().binding(), 21);
    let mut catalog = NativeCatalog::new();
    catalog.include(&native).unwrap();
    assert!(catalog.projections().is_ok());
    let root = tempdir().unwrap();
    std::fs::write(
        root.path().join("functorial-kit.json"),
        r#"{
        "version":"functorial-kit-config.v1", "core_paths":[], "shell_paths":[],
        "test_paths":[], "registries_dir":"registries", "sketches":"sketches.json"
    }"#,
    )
    .unwrap();
    std::fs::write(root.path().join("sketches.json"), "not JSON").unwrap();
    let scan = functorial_kit::arch::scan_project_with_catalog(root.path(), &catalog).unwrap();
    assert!(scan.violations.is_empty());
}
