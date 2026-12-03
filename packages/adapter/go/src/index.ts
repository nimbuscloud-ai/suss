/**
 * The Go language adapter. So far it parses Go source, finds a project's
 * modules, packages and files, resolves each import to a folder in the
 * project or a module that go.mod requires, and states the facts about
 * which declaration each name refers to. The CLI does not call it yet.
 */

export {
  assumedPackageName,
  emitGoFacts,
  packageScopesOf,
  readGoFiles,
} from "./facts/modules.js";
export { isNameRead, nodeKey, readName } from "./facts/names.js";
export {
  compareModuleVersions,
  importsIn,
  parseModFile,
  readModFile,
  resolveImport,
  unquoteGoString,
} from "./modules.js";
export {
  GO_GRAMMAR_PATH,
  parseGo,
  parseGoSync,
  preloadGoGrammar,
  syntaxErrors,
} from "./parser.js";
export { discoverGoProject, testCodeIn } from "./project.js";

export type {
  GoFacts,
  GoFilesRead,
  GoPackageScope,
  GoParse,
  GoParsedFile,
  UnreadGoFile,
} from "./facts/modules.js";
export type {
  GoFileNames,
  GoImportBinding,
  GoPackageNames,
  NameRead,
} from "./facts/names.js";
export type {
  GoImport,
  GoModule,
  GoWorkspace,
  ImportTarget,
  ModFile,
  ModFileRead,
  ModuleGraph,
  Replacement,
  ReplacementTarget,
} from "./modules.js";
export type { GoNode, GoTree } from "./parser.js";
export type {
  GoPackage,
  GoProject,
  GoSourceFile,
  ImportsByFile,
  TestCodeReason,
  UnreadManifest,
} from "./project.js";
