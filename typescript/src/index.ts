export * from './core/index.ts';
export * from './laws/index.ts';
export { parseConfig, CONFIG_VERSION, configFailures, type KitConfig, type ConfigFailure } from './arch/config.ts';
export { scanArchitecture, collectDeclarations, ratchet, violationKey, gateNames, type GateName, type Violation, type ScanInput, type SourceFile, type Registries, type Declarations, type Ratchet } from './arch/scan.ts';
export { scanProject, describeArchitectureGates, gatesOf, type ProjectScan } from './arch/gates.ts';
export { validateSketches, shapes, claimClasses, changeKinds, SKETCHES_VERSION, type SketchIssue } from './sketch.ts';
export { kitExampleCodec, isKitExample, InMemoryCounter, type KitExample, type Counter } from './example.ts';
