/**
 * The Go language adapter. So far it parses Go source, finds a project's
 * modules, packages and files, resolves each import to a folder in the
 * project or a module that go.mod requires, states the facts about which
 * declaration each name refers to, lowers a function's body to paths,
 * evaluates values, and runs a pack declared with `@suss/recognize` over
 * the facts through the fact source. The CLI does not call it yet.
 */

export { goClientUnits } from "./clientCalls.js";
export { copingAt } from "./defaulted.js";
export {
  bindGoProject,
  factSourceOf,
  goFactSource,
  goNodeAt,
} from "./factSource.js";
export {
  assumedPackageName,
  emitGoFacts,
  packageScopesOf,
  readGoFiles,
} from "./facts/modules.js";
export {
  isNameRead,
  localNameKey,
  nameKey,
  nodeKey,
  rangeMember,
  readName,
  typeKeyOf,
} from "./facts/names.js";
export {
  compareModuleVersions,
  importsIn,
  parseModFile,
  readModFile,
  resolveImport,
  unquoteGoString,
} from "./modules.js";
export {
  goDeclaredEffectsAt,
  goDeclaredUnits,
  goModuleOps,
  goReadSites,
  goRequestsAt,
  goRouteSets,
} from "./pack.js";
export {
  GO_GRAMMAR_PATH,
  parseGo,
  parseGoSync,
  preloadGoGrammar,
  syntaxErrors,
} from "./parser.js";
export {
  bodyReadingIn,
  goBodyPaths,
  unitConditionReader,
} from "./paths/bodyPaths.js";
export { errorResultOf, goExitsOf, returnOutcomeOn } from "./paths/exits.js";
export { operandsOf, predicateOf } from "./paths/predicates.js";
export { discoverGoProject, testCodeIn } from "./project.js";
export { goRequestBodies } from "./requestBodies.js";
export {
  readAt,
  responsePlaces,
  withResponseReads,
} from "./responseReads.js";
export { goResponseBranches } from "./responses.js";
export { GO_ENVIRONMENT, goEnvironmentReads } from "./stdlib/dispatch.js";
export { ENVIRONMENT, GO_ENV_RECOGNITION } from "./stdlib/environment.js";
export { environmentReadAt } from "./stdlib/environmentRead.js";
export {
  fieldTagOf,
  jsonFieldsOf,
  jsonTagOf,
  lookupStructTag,
  parseStructTag,
} from "./tags.js";
export {
  listItemsOf,
  literalKindOf,
  shapeOfType,
  writtenShapeOf,
} from "./typeShapes.js";
export {
  bindGoEvaluator,
  evaluatedValue,
  forksAt,
  soundValueOf,
  stringValueOf,
} from "./values/evaluator.js";
export {
  HTTP_STATUS,
  httpStatusNumber,
  NET_HTTP,
} from "./values/httpStatus.js";
export {
  calledFunctionKey,
  everyWrittenAs,
  mayGiveNil,
  writtenAs,
  writtenAsUnder,
} from "./values/resolve.js";

export type { GoClientOptions } from "./clientCalls.js";
export type { Coping, CopingReading, GoCoping } from "./defaulted.js";
export type {
  DecodedInto,
  FillingMethod,
  GoFactSource,
} from "./factSource.js";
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
export type {
  GoDeclaredUnit,
  GoPack,
  GoPackFile,
  GoRequestRead,
  GoRoutePattern,
  GoRouteSet,
} from "./pack.js";
export type { GoNode, GoTree } from "./parser.js";
export type {
  GoBodyPaths,
  GoBodyReading,
  GoExitPath,
  GoExitPaths,
  GoRun,
} from "./paths/bodyPaths.js";
export type {
  ErrorResult,
  GoExit,
  GoExitKind,
  ReturnOutcome,
  ReturnReading,
} from "./paths/exits.js";
export type { GuardInputs } from "./paths/predicates.js";
export type {
  GoPackage,
  GoProject,
  GoSourceFile,
  ImportsByFile,
  TestCodeReason,
  UnreadManifest,
} from "./project.js";
export type {
  GoRequestBody,
  GoRequestBodyReading,
} from "./requestBodies.js";
export type { GoRead, ResponseReads } from "./responseReads.js";
export type { GoResponseReading, GoResponses } from "./responses.js";
export type { GoEnvironmentRead } from "./stdlib/dispatch.js";
export type {
  JsonField,
  JsonFields,
  JsonTag,
  ResolveType,
  StructTagPair,
} from "./tags.js";
export type { GoResponsePatterns } from "./terminals.js";
export type { GoEvaluatedProject } from "./values/evaluator.js";
