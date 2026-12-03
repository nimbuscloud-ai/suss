/**
 * The Rust language adapter. So far it parses Rust source, finds a
 * project's Cargo workspaces, packages and crates, walks each crate's
 * module tree, and resolves the first segment of a `use` path. The CLI
 * does not call it yet.
 */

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
  parseRust,
  parseRustSync,
  preloadRustGrammar,
  RUST_GRAMMAR_PATH,
} from "./parser.js";
export {
  crateNameOf,
  discoverRustProject,
  isTestTarget,
} from "./project.js";

export type { CfgPredicate, ModPlace } from "./attributes.js";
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
export type { RustNode, RustTree } from "./parser.js";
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
