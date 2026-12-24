/**
 * The Python language adapter. It discovers units, writes summaries in
 * the shared IR, and records facts for the shared rules.
 *
 * Reachability, checking across a boundary and the CLI do not depend on
 * the language. They work on a Python summary as soon as it has a
 * `BoundaryBinding`, the same as they do on a TypeScript one.
 *
 * A body is lowered into the shared path engine, so a route gets one
 * transition for each place it returns or raises. The adapter reads the
 * source and never runs Python.
 */

export { annotationToShape, shapeFromName } from "./annotations.js";
// One file as the module ops a declared reader asks, for a test that
// asks the same questions of each language.
export { pythonModuleOps } from "./declaredDiscovery.js";
export { classifyDecorator } from "./decorators.js";
export { discoverUnits } from "./discovery.js";
// What one file says about the environment, stated beside its other facts
// for a caller that builds a file's facts on its own.
export { bindEnvFacts, envFactsIn } from "./envReads.js";
export { pythonFactSource } from "./factSource.js";
export {
  containedValues,
  objectReturnedBy,
  resolveCalls,
} from "./facts/resolve.js";
// The names a file writes more than once, for a check that runs programs
// and compares what each read got.
export {
  emitValueFacts,
  nameKeyIn,
  nodeId,
  readKey,
  rewrittenNamesOf,
} from "./facts/values.js";
export { PythonWhySession } from "./facts/why.js";
export { emitModuleImportFacts } from "./facts.js";
export {
  resolveAbsoluteModule,
  resolveModule,
  resolveRelativeModule,
} from "./moduleResolver.js";
export {
  parsePython,
  parsePythonSync,
  preloadPythonGrammar,
} from "./parser.js";
export {
  extractPythonProject,
  factsForFile,
  findPythonFiles,
  keptPythonParses,
  parsePythonAhead,
} from "./project.js";
export { bindModule, resolveName } from "./scope.js";
export { pythonSourceRoots, readTomlFile, tableAt } from "./sourceRoots.js";
// The environment chain this adapter runs on every body, and the reads
// it reports, for a test that runs each language's own chain.
export { stdlibReads } from "./stdlib/dispatch.js";
export { ENVIRONMENT } from "./stdlib/environment.js";
export { pythonImportEvidence } from "./stubEvidence.js";
export { ADAPTER_VERSION } from "./version.js";

export type { AnnotationContext } from "./annotations.js";
export type { BoundPythonFile } from "./boundFiles.js";
export type { DecoratorArg, DecoratorClassification } from "./decorators.js";
export type { DiscoveryOptions } from "./discovery.js";
export type {
  PythonValueHandle,
  PythonWhySessionOptions,
} from "./facts/why.js";
export type {
  ModuleResolution,
  ModuleResolverOptions,
  RelativeModuleSpec,
} from "./moduleResolver.js";
export type {
  DeclaredRoutes,
  DecoratedClassRoute,
  DecoratedFunctionRoute,
  ParameterSource,
  PyBuiltInPath,
  PyCallArgument,
  PyCheckingDecorator,
  PyDecoratedWrapperForm,
  PyDefaultTaskName,
  PyDependencyForm,
  PyEnqueueMethod,
  PyErrorHandlerCall,
  PyHandledByLibrary,
  PyJobQueue,
  PyKnownMiddleware,
  PyLibraryException,
  PyMiddlewareCall,
  PyMountCall,
  PyNotFound,
  PyRegisteringCall,
  PyRouteCall,
  PySendByName,
  PyServedBeside,
  PyServer,
  PyServingCall,
  PyStaticFolder,
  PyStatusCall,
  PyStatusHandlers,
  PyStatusOrder,
  PyTaskArguments,
  PyTestCases,
  PythonDiscoveryPattern,
  PythonPack,
  PyWrapperForm,
  PyWrapperRegistrar,
  RequestChecks,
  RequestObject,
  RootUnreadWords,
  RouteConventions,
  RouterUnreadWords,
} from "./pack.js";
export type { PyNode, PyTree } from "./parser.js";
export type {
  ExtractPythonOptions,
  ExtractPythonResult,
  FileFactsOptions,
  KeptPythonParses,
} from "./project.js";
export type { Binding, ModuleBinding, Scope, ScopeKind } from "./scope.js";
export type {
  PythonSourceRoots,
  TomlFileRead,
  TomlTable,
  UnreadManifest,
} from "./sourceRoots.js";
export type {
  PythonImportEvidence,
  PythonImportEvidenceOptions,
  PythonImportSite,
} from "./stubEvidence.js";
