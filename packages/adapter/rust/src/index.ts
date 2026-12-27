/**
 * The Rust language adapter. So far it parses Rust source, finds a
 * project's Cargo workspaces, packages and crates, and walks each crate's
 * module tree. `emitRustFacts` states the facts of every file it reads:
 * the names each declares and reads, its expressions, macro calls and
 * attributes. It also reads the JSON shape serde gives a type, and
 * `rustBodyPaths` gives the conditions on each path to each exit of a
 * function, and whether each exit fails. `bindRustProject` readies the
 * evaluator, the fact source and the pack runner. `extractRustProject` does
 * it all for a project. The CLI does not call it yet.
 */

export { extractRustProject } from "./extractProject.js";
export {
  bindRustProject,
  factSourceOf,
  rustFactSource,
  rustNodeAt,
} from "./factSource.js";
export { fileLine, nodeKey, valueKeyOf } from "./facts/keys.js";
export { emitExpressionFacts } from "./facts/macros.js";
export { emitRustFacts, readRustFiles } from "./facts/modules.js";
export { ENDING_MACROS } from "./facts/values.js";
export {
  lockedVersion,
  parseLockFile,
  parseManifest,
  readLockFile,
  readManifest,
} from "./manifest.js";
export {
  crateModules,
  innerModule,
  moduleItemsIn,
  readModules,
  resolveUsePath,
  testCodeIn,
  usePathsIn,
} from "./modules.js";
export {
  rustDeclaredEffectsAt,
  rustDeclaredUnits,
  rustErrorReturnAt,
  rustModuleOps,
  rustPackRows,
  rustPackWords,
  rustReadSites,
  rustRequestsAt,
  rustRouteSets,
} from "./pack.js";
export {
  parseRust,
  parseRustSync,
  preloadRustGrammar,
  RUST_GRAMMAR_PATH,
} from "./parser.js";
export { bodyReadingIn, rustBodyPaths } from "./paths/bodyPaths.js";
export {
  exitOutcome,
  returnFamilyOf,
  returnTypeNameOf,
  unwrapsIn,
} from "./paths/exits.js";
export { lowerRustBody, pathKeyOf, returnsValue } from "./paths/lowering.js";
export { NO_NAMES } from "./paths/nameReading.js";
export { spawnedCallAt, spawnedCallsOf } from "./paths/spawned.js";
export {
  crateNameOf,
  discoverRustProject,
  isTestTarget,
  withoutTestFiles,
} from "./project.js";
export { rustResponseBranches } from "./responses/branches.js";
export { ResponsesSent } from "./responses/sent.js";
export { serdeShapes, shapeOfType } from "./serde.js";
export {
  calledDefinition,
  evaluatedValue,
  stringValueOf,
  writtenNodeOf,
} from "./values/evaluator.js";

export type { CfgPredicate, ModPlace } from "./attributes.js";
export type {
  ExtractRustOptions,
  ExtractRustResult,
} from "./extractProject.js";
export type { RustBoundProject, RustFactSource } from "./factSource.js";
export type { ExpressionFacts, FileExpressions } from "./facts/macros.js";
export type {
  RustFactOptions,
  RustFacts,
  RustFilesRead,
} from "./facts/modules.js";
export type { RustParsedFile } from "./facts/names.js";
export type { MacroRead } from "./facts/values.js";
export type { MacroDeclaration, MacroForm } from "./macros/forms.js";
export type {
  AutoTarget,
  CargoManifest,
  DependencyKind,
  DependencySpec,
  Inheritable,
  LockedPackage,
  LockRead,
  ManifestRead,
  PackageSpec,
  PathPatch,
  TargetSpec,
  WorkspaceSpec,
} from "./manifest.js";
export type {
  CrateModules,
  ExternCrate,
  ExternCrateDeclaration,
  InlineModule,
  ModDeclaration,
  ModuleItems,
  OneUseTarget,
  ProjectModules,
  ReadModulesOptions,
  RustModule,
  UnresolvedMod,
  UsePath,
  UseTarget,
} from "./modules.js";
export type {
  ErrorReturn,
  ErrorReturningMacro,
  LayerBuilder,
  LayerWords,
  RustDeclaredUnit,
  RustPack,
  RustPackFile,
  RustRequestRead,
  RustRoutePattern,
  RustRouteSet,
} from "./pack.js";
export type { RustNode, RustTree } from "./parser.js";
export type {
  RustBodyPaths,
  RustExitPaths,
  RustRun,
} from "./paths/bodyPaths.js";
export type {
  ReturnFamily,
  ReturnOutcome,
  RustExit,
  RustExitKind,
} from "./paths/exits.js";
export type {
  RustLowering,
  RustLoweringOptions,
  RustTerminal,
  UnplacedFlow,
} from "./paths/lowering.js";
export type { NameReading } from "./paths/nameReading.js";
export type { SpawnedCall } from "./paths/spawned.js";
export type {
  CargoPackage,
  CargoWorkspace,
  CarriedCrate,
  CrateTarget,
  Dependency,
  RustProject,
  RustSourceFile,
  TargetKind,
  TestCodeReason,
  UnreadManifest,
} from "./project.js";
export type { RustExtractor } from "./routes/extractors.js";
export type { FindType, SerdeShapes } from "./serde.js";
export type {
  LibraryPaths,
  ResponseBuilder,
  ResponseMaker,
  RustResponseWords,
  SentBody,
} from "./values/responses.js";
