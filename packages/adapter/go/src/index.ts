/**
 * The Go language adapter. So far it parses Go source and finds a
 * project's modules, packages and files, and resolves each import to a
 * folder in the project or a module that go.mod requires. The CLI does
 * not call it yet.
 */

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
