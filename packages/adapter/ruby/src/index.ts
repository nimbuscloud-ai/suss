/**
 * The Ruby language adapter.
 *
 * It discovers units, writes a summary for each one in the shared IR, and
 * emits facts. Reachability, cross-boundary checking and the CLI work on
 * those without knowing the language, once a summary has a
 * `BoundaryBinding`. The Python and TypeScript adapters meet the same
 * contract.
 *
 * The packs supply the call names, keywords and base classes a library
 * defines.
 */

export {
  ancestryOf,
  inheritedStatements,
  methodInAncestry,
  reachDefinition,
} from "./ancestry.js";
export {
  bodyStatements,
  booleanLiteralValue,
  children,
  field,
  hashKeySymbolName,
  nestedStatements,
  pairValue,
  readCallArgs,
  runStatements,
  stringLiteralValue,
  symbolValue,
} from "./ast.js";
export {
  type ConstantFileCache,
  createConstantFileCache,
  resolveConstantFile,
  underscoreConstantPath,
} from "./constantPath.js";
export {
  createFileCache,
  type DiscoveryOptions,
  discoverUnits,
  type FileCache,
} from "./discovery.js";
// What one file says about the environment, stated beside its other facts
// for a caller that builds a file's facts on its own.
export { emitEnvFacts } from "./envReads.js";
export { rubyFactSource } from "./factSource.js";
export {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
// The names a file writes more than once, for a check that runs programs
// and compares what each read got.
export {
  emitValueFacts,
  nodeId,
  readKey,
  rewrittenNamesOf,
} from "./facts/values.js";
export { RubyWhySession } from "./facts/why.js";
export { readGemfileLock } from "./gemfileLock.js";
export { pluralize, singularize } from "./inflect.js";
export {
  parseRuby,
  parseRubySync,
  preloadRubyGrammar,
} from "./parser.js";
export {
  extractRubyProject,
  factsForFile,
  filesAddedInFile,
  findRubyFiles,
  keptRubyParses,
  moduleOpsForFile,
  parseRubyAhead,
} from "./project.js";
export {
  graphqlTypeNameFromQualified,
  qualifyConstantRef,
  walkClasses,
  walkDefinitions,
} from "./scope.js";
// The environment chain this adapter runs on every body, and the reads
// it reports, for a test that runs each language's own chain.
export { stdlibReads } from "./stdlib/dispatch.js";
export { ENVIRONMENT } from "./stdlib/environment.js";
export {
  pooledStorage,
  type RbStorageOptions,
  storageClaims,
  storageEffects,
} from "./storage.js";
export { rubyStubEvidence } from "./stubEvidence.js";
export { typeShapeFromNode } from "./typeShape.js";
export {
  bindEvaluator,
  evaluatedValue,
  methodDefinitionsIn,
  type ParameterBindings,
  stringValueOf,
} from "./values/evaluator.js";
export { ADAPTER_VERSION } from "./version.js";

export type {
  AncestorEntry,
  AncestorLookup,
  Ancestry,
  MethodLookup,
  ReachedBody,
} from "./ancestry.js";
export type { CallArgs, Range } from "./ast.js";
export type { ConstantPathConvention } from "./constantPath.js";
export type { FileConstants } from "./facts/constants.js";
export type {
  RubyValueHandle,
  RubyWhySessionOptions,
} from "./facts/why.js";
export type { NamedFileList } from "./fileLists.js";
export type { GemfileLock } from "./gemfileLock.js";
export type {
  ControllerActions,
  ControllerRoute,
  DeclaredRoute,
  GraphqlObjectFields,
  LibraryException,
  RbAddressingCall,
  RbArgumentPlace,
  RbBodyBlock,
  RbExpectations,
  RbFactories,
  RbFactoryBuilder,
  RbFormatSwitch,
  RbGraphqlNullability,
  RbGraphqlTypeWrapper,
  RbInflections,
  RbJobClasses,
  RbJobPattern,
  RbMailers,
  RbPredicateMatcher,
  RbQueueDeclaration,
  RbRawSqlPattern,
  RbResolverHooks,
  RbRowCall,
  RbStatusCall,
  RbStoragePattern,
  RbSuppressingCall,
  RbTestCases,
  RbTestClasses,
  RoutingReads,
  RubyDiscoveryPattern,
  RubyPack,
} from "./pack.js";
export type { RbNode, RbTree } from "./parser.js";
export type {
  ExtractRubyOptions,
  ExtractRubyResult,
  FileFactsOptions,
  KeptRubyParses,
} from "./project.js";
export type { ClassInfo, GraphqlTypeNameConvention } from "./scope.js";
export type {
  RubyExtendsSite,
  RubyRequireSite,
  RubyStubEvidence,
  RubyStubEvidenceOptions,
} from "./stubEvidence.js";
export type { TypeReadContext } from "./typeShape.js";
export type { EvaluatedFile, ProjectNodes } from "./values/evaluator.js";
export type { FolderSetting } from "./values/folderRows.js";
