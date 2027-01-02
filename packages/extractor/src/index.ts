/**
 * The assembly engine. A language adapter hands over a `RawCodeStructure`,
 * and `assembleSummary` turns it into a `BehavioralSummary`. The package
 * README explains where that step fits in the pipeline.
 *
 * `RawCodeStructure` and the raw types around it are the contract every
 * adapter and pack implements, so adding a field here changes that
 * contract. This is also the only module that turns a `Reading` into a
 * claim on a summary. Adapters pass readings over uncollapsed, and the rule
 * for collapsing them is below.
 */

import { createHash } from "node:crypto";

import {
  displayLabel,
  effectKey,
  exchangesHttpResponses,
  foldRepeatedEffects,
  isUnsettledJob,
  normalizeCalleeText,
  refusedFor,
  stableJson,
  unfollowedCallGap,
  withGraphqlMetadata,
  withHttpMetadata,
  withMountMetadata,
  withRequestSpellingMetadata,
  withSourceDocumentMetadata,
  withTestMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { raiseLeaves, whyRaiseMayLeave } from "./caughtOnTheWay.js";
import { coveringWrappers, lowConfidence } from "./composeWrappers.js";
import { contractStatusGaps } from "./contractStatusGaps.js";
import {
  type UncertainPath,
  type UnreadPath,
  unreadPathOf,
  withoutPathOfParameters,
} from "./doubtedPath.js";
import { type InputRead, inputReadsOf, mergeInputReads } from "./inputReads.js";
import { returnedBy } from "./returnedSecret.js";
import { unreachableOf } from "./settledConditions.js";

export type { UncertainPath, UnreadPath } from "./doubtedPath.js";
export type { InputRead } from "./inputReads.js";

import type {
  BehavioralSummary,
  BindingFrom,
  BoundaryBinding,
  CaughtBy,
  ClassLibraries,
  CodeUnitKind,
  ConfidenceInfo,
  DeployableUnit,
  Effect,
  Gap,
  GraphqlDeclaredContract,
  GraphqlMetadata,
  HandedError,
  HelperTests,
  HttpMetadata,
  Input,
  Output,
  Predicate,
  ProvenanceEntry,
  ProvenanceSlot,
  RaisedClass,
  RejectionReach,
  RenderNode,
  RequestRouteReads,
  RequestSpellingMetadata,
  TestMetadata,
  Transition,
  TypeShape,
  Unreachable,
  ValueRef,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { FailureDelivery, RedirectDelivery } from "./framework.js";
import type {
  ConditionSource,
  LineRange,
} from "./paths/structuredStatement.js";
import type { DefaultedReading, Reading } from "./reading.js";

export { requestBindingFrom, type SourcesOfValues } from "./bindingFrom.js";
export {
  callSiteKey,
  locatedBeforeGroupId,
  numberRepeatedCallSites,
} from "./callSiteGroup.js";
export {
  catchMatch,
  classLibrariesOf,
  type ExceptionRead,
  handlersCatching,
  raiseLeaves,
  throwHandedOn,
} from "./caughtOnTheWay.js";
export { claimBinding } from "./claimBinding.js";
export { clientResponseOf } from "./clientResponse.js";
export {
  type ComparisonReading,
  comparedWhenMissing,
  eitherWayRound,
  type FixedComparison,
  type FixedValue,
  isShownByFixed,
} from "./comparedWhenMissing.js";
export { composeCalleeThrows } from "./composeCalleeThrows.js";
export { composeUnits } from "./composeUnits.js";
export { composeWrappers, sendsResponses } from "./composeWrappers.js";
export {
  conditionsPassed,
  environmentEntry,
  variablesWithin,
  withPreconditions,
} from "./conditionsAtRead.js";
export { readFromConstant } from "./constantArgument.js";
export {
  type AskedAt,
  askedAround,
  isPresentAt,
  isSafeUse,
  type KeptOutcome,
  type TestStep,
  type UseReading,
} from "./copesWithMissing.js";
export {
  type DeclaredModule,
  MODULE_SURFACE_RECOGNITION,
  moduleOfFile,
  type SettledModule,
  settleModules,
  stampModules,
} from "./declaredModules.js";
export {
  failureDeliveryWhenSet,
  redirectDeliveryWhenSet,
} from "./deliveryOptions.js";
export {
  type BranchEnding,
  type EffectSite,
  effectsFiringOn,
  firesOn,
  guardsHoldOn,
  inLoopAround,
  type PlacedEffect,
  readsOn,
  runsBefore,
  unstatedGuards,
} from "./effectGuards.js";
export { markReturnsAsExitCode } from "./exitCode.js";
export {
  comesBack,
  type HandedHelper,
  type HandedHelperReading,
  handsBackTo,
  pathsOfHelper,
} from "./handedHelpers.js";
export {
  type HandlerSyntax,
  type HandlersAround,
  handlersAround,
} from "./handlersAround.js";
export {
  type HandOffCall,
  type HandOffSite,
  handOffAt,
  handOffEnding,
  helperPathsOnVariables,
  onHelperNamesAsText,
  reachingEnd,
  readsAnyOf,
  splitAtHandOffs,
} from "./helperHandOff.js";
export { MAX_HELPER_PATHS, pathsForCaller } from "./helperPaths.js";
export {
  type LibraryEnvVars,
  libraryEnvReadMarkers,
} from "./libraryEnvReads.js";
export {
  doubtedOutcomes,
  type LibraryMaySend,
  type LibraryRefusal,
  type LibraryRefusals,
  type LibraryWrapper,
  type LibraryWrapperReading,
  libraryOutcomes,
  type PassedArgument,
  type PassedValue,
  referenceWithoutFunction,
  refusalRaised,
  type WrapperFound,
} from "./libraryWrappers.js";
export { mergeReadShapes } from "./mergedReads.js";
export { stampModuleImports } from "./moduleImports.js";
export { type ModuleInitOptions, moduleInitStructure } from "./moduleInit.js";
export {
  httpRouteDiscovery,
  type RegistrationHelper,
  registrationHelperDiscovery,
  routeHelperIndex,
  wrapperDiscovery,
} from "./packHelpers.js";
export {
  type ConfiguredCallSpec,
  configuredCallOption,
  scopeOption,
  storageSystemOption,
} from "./packOptions.js";
export {
  AlwaysThrows,
  type MayThrow,
  namesThatMayThrow,
} from "./paths/alwaysThrows.js";
export {
  type CalledFunction,
  type CallsOfLanguage,
  CallsThatThrow,
} from "./paths/callsThatThrow.js";
export {
  enumerateOrDegrade,
  enumerateStructuredPaths,
  leavesOnEveryPath,
  MAX_PATHS,
  PathBudgetExceeded,
  pathsThatRespond,
  placeTerminals,
  UnmodeledFlow,
  unmodeledFlowCondition,
} from "./paths/enumeratePaths.js";
export { sharedGatingConditions } from "./paths/gatingConditions.js";
export {
  type Grammar,
  type GrammarFile,
  initTreeSitter,
  treeSitterGrammar,
} from "./paths/grammar.js";
export {
  copyAndFree,
  MirroredNode,
  MirroredTree,
  type Point,
  type TreeSitterTree,
} from "./paths/mirroredTree.js";
export { IdMap, IdSet } from "./paths/nodeIdentity.js";
export { EnclosingNodes } from "./paths/nodeReads.js";
export {
  type DecidedBy,
  type Decides,
  handleOf,
  isWithin,
  NO_TEXT,
  NodesByPlace,
  placeKey,
} from "./paths/nodesByPlace.js";
export {
  type BodyWithNodes,
  type NodesInBody,
  type PathsToNodes,
  type PathTarget,
  pathsToNodes,
  type StatementsWithEnds,
  sitesOfNodes,
  statementsWithEnds,
} from "./paths/nodesInBody.js";
export { SKIP_CHILDREN, walkDescendants } from "./paths/nodeWalk.js";
export {
  type JumpSyntax,
  linesJumpedOver,
  skippedBy,
} from "./paths/skippedLines.js";
export {
  type CallsInBody,
  enumerateWithCalls,
  type StatementReading,
  type StatementSites,
  statementSites,
} from "./paths/statementSites.js";
export {
  type PathStatements,
  type PlacedTerminals,
  statementsOfPaths,
  statementsOfSteps,
  terminalsByStatement,
} from "./paths/statementsOfPaths.js";
export { commonDirectoryOf, runRootOf } from "./projectRoot.js";
export {
  type CaughtTest,
  caughtByAnyOf,
  classTestsOn,
  type HandlerBody,
  type RaiseAfter,
  raisesAgainOf,
  raisesOnceKept,
} from "./raisesAgain.js";
export { type ReachedUnit, reachedUnits } from "./reach/reachedUnits.js";
export {
  absentReading,
  ambiguousReading,
  andThenReading,
  firstWrittenReading,
  mapReading,
  unreadableReading,
  valueToReadFurtherFrom,
  writtenReading,
} from "./reading.js";
export { areInBody, readsAtPlaces } from "./readsAtPlaces.js";
export { type RequestFields, requestFieldsOf } from "./requestFields.js";
export { requestKey } from "./requestKey.js";
export {
  decidesResponse,
  everyPlaceInResponse,
  type PlaceInResponse,
  placesInResponse,
  type ReadHop,
  type ReadStop,
  type ResponseRead,
  type ResponseReading,
  readShapeOf,
  type WhenMissing,
} from "./responseReads.js";
export { type BranchOnPath, carryRethrows } from "./rethrowsCarried.js";
export { type FolderEntry, RunReads } from "./runReads.js";
export { stampServedBeside, staticDirectoryEntries } from "./servedBeside.js";
export {
  type ServesInFront,
  servesInFront,
  servesItself,
} from "./servesInFront.js";
export {
  type PassedTest,
  type PresenceReading,
  type RuledOut,
  readsAfterTests,
  type TestedPlaces,
  type TestedValue,
  type WrittenRead,
  type WrittenReads,
} from "./testedReads.js";
export { isListedTestFile, matchesTestFileName } from "./testFiles.js";
export { behindTestsInExpression } from "./testsInExpression.js";
export { statusFromThrownFields } from "./thrownStatus.js";
export {
  comesFromInput,
  type SourceSpelling,
  sourceRefsOf,
  type WalkEnd,
  writtenValueRef,
} from "./valueSources.js";
export {
  type ValuesOfName,
  valuesInTrees,
  writtenValues,
} from "./valuesInTrees.js";
export {
  type DefaultNamesReading,
  type Fallback,
  type FallbackReading,
  namesInDefaults,
  whenMissingAt,
} from "./whenMissing.js";

export type {
  AccessRecognizer,
  ApplicationMiddlewareForm,
  ArgumentParser,
  ArgumentPlace,
  AssociationMeaning,
  AsyncRejections,
  BeforeCase,
  BindingExtraction,
  CallbackArgumentMatch,
  CallbackMeaning,
  CallCases,
  CallLeavingArgumentsAlone,
  CallNames,
  ChannelSource,
  ClassBodyArgument,
  ClassBodyArguments,
  ClassBodyDeclaration,
  ClassBodyFields,
  ClassBodyMeaning,
  ClassCases,
  ClassCheck,
  ClassNaming,
  ClientResponse,
  ConfigWrapper,
  ConfigWrapperOption,
  ConfigWrapperPath,
  ContentTypeWritePattern,
  ContractPattern,
  DeclaredBinding,
  DeclaredDiscoveryMatch,
  DeclaredDiscoveryPattern,
  DeclaredMatch,
  DeclaredStatusDecorators,
  DecoratedMatch,
  DecoratedUnitSpec,
  DefinesMethodMeaning,
  DiscoveredCustomUnit,
  DiscoveredSubUnit,
  DiscoveredSubUnitParent,
  DiscoveryMatch,
  DiscoveryPattern,
  EarlierStatusWrite,
  EntryMember,
  EntryObject,
  EntryObjectMatch,
  FailureDelivery,
  FailureOption,
  FieldMeaning,
  FileMiddleware,
  FileSelection,
  ForkArm,
  GeneratedFileSpec,
  GeneratedModuleSpec,
  GlobalPrefixCall,
  HandedInParameter,
  HookEvents,
  HookValue,
  InputMappingPattern,
  InvocationRecognizer,
  LibraryStatusConstants,
  LibraryVersions,
  ManifestEntry,
  ManifestFunction,
  ManifestMatch,
  MarkedMatch,
  MemberPick,
  MockRule,
  NamedExportMatch,
  NamingCall,
  OtherMethods,
  PackageAdds,
  PackagePath,
  PackDeclarations,
  PackWords,
  ParameterAddress,
  ParameterSupplier,
  Patchers,
  PatternPack,
  PlatformPatterns,
  PluginRegistration,
  RaisesOnFailure,
  RedirectDelivery,
  RedirectOption,
  RegisteredFunctionMatch,
  RequestClaim,
  RequestPartRead,
  RequestRead,
  RequestRecognizer,
  ResponseDelivery,
  ResponsePropertyMapping,
  ResponsePropertyMeaning,
  RouteHook,
  RouteMiddlewareForm,
  RouteOptions,
  RouteRedirect,
  RouteTableMatch,
  RouteVersioning,
  RouteWrapperForm,
  RouteWrapperForms,
  RpcClaim,
  RpcRecognizer,
  RunnerCalls,
  RunsPick,
  ServedBesideDeclaration,
  ServedConfig,
  ServedMiddleware,
  ServedModules,
  ServedPages,
  ServingCall,
  SharedInclude,
  SkipRules,
  StatedRequest,
  StatusFrom,
  StatusWritePattern,
  SubclassOfMatch,
  TerminalExtraction,
  TerminalMatch,
  TerminalPattern,
  TestCasesMatch,
  TransparentWrapper,
  UnitSpec,
  UnreadSendMatch,
  UnreadSendPattern,
  VersionPlacement,
  WrapperFunctionShape,
  WrapperMethodRegistration,
  WrapperMethodShape,
  WrapperOptionRegistration,
  WrapperRefusal,
  WrapperRegistration,
} from "./framework.js";
export type { LanguageAdapter } from "./languageAdapter.js";
export type {
  CaughtThrow,
  KeepsArms,
  PathEnd,
  StructuredPathConditionsInput,
  StructuredPathConditionsResult,
  TerminalPlacement,
} from "./paths/enumeratePaths.js";
export type { Identified } from "./paths/nodeIdentity.js";
export type { ParsedNode } from "./paths/nodeReads.js";
export type { ChildrenOf, NodeVisitor } from "./paths/nodeWalk.js";
export type {
  CallEnding,
  Catches,
  EntersOn,
  ErrorInstead,
  FunctionArm,
  FunctionRuns,
  PathQuestions,
  StopsErrors,
  TakenErrors,
  Thrown,
  WrittenTest,
} from "./paths/pathQuestions.js";
export type { Home, Span } from "./paths/statementPlaces.js";
export type {
  CaseGroup,
  CaughtIn,
  ConditionHandle,
  ConditionInfo,
  ConditionSource,
  ExitKind,
  LineRange,
  LoweredStatementParts,
  StatementBlock,
  StructuredStatement,
} from "./paths/structuredStatement.js";
export type {
  HelperDeclarations,
  HelperSearch,
  HelperSink,
  HelperValue,
  ProjectHelper,
  ProjectHelpers,
} from "./projectHelpers.js";
export type {
  BodyPlaces,
  ReachedCode,
  ReachRoot,
  RecognizedEffect,
  WrittenCall,
} from "./reach/reachedCode.js";
export type {
  ChosenReading,
  DefaultedReading,
  Reading,
  SourceRange,
} from "./reading.js";
export type { FrameworkCatches } from "./routeErrorHandlers.js";
export type {
  BaseRole,
  BuildsLink,
  BuildsRole,
  CarrierRule,
  ChildrenIn,
  Coverage,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
  HandlersRole,
  IncludeRole,
  MountHop,
  MountRole,
  NameInPath,
  NoValue,
  OutsideCode,
  PathAt,
  PathDoubt,
  ProgramStarts,
  ReceiverUnread,
  ReplayRole,
  RootPath,
  RootRule,
  RouteAround,
  RouteGap,
  RouteOutcome,
  RouteRole,
  RouterFlow,
  RouterWritten,
  RouteSet,
  RouteSources,
  RouteTableDeclaration,
  RouteUnread,
  ScopesRole,
  ServesRole,
  TableOwner,
  TableRoute,
  UnreadMount,
  WrapperUnread,
  WrapsRole,
} from "./routeTable.js";

// =============================================================================
// RawCodeStructure: what a language adapter hands the engine
// =============================================================================

export interface RawParameter {
  name: string;
  position: number;
  /**
   * What the parameter is for, in the library's own vocabulary. Null when
   * the adapter could not tell, with the reason in `readings`.
   */
  role: string | null;
  /** Which field of the role's value the parameter is, when the library hands over one field. */
  field?: string;
  typeText: string | null;
  /** What the parameter takes when a caller passes nothing for it. */
  default?: ValueRef;
}

/** A summary's `bindingFrom`, with its conditions as the adapter read them. */
export interface RawBindingFrom {
  method?: ValueRef[];
  host?: ValueRef[];
  when?: RawCondition[];
}

export interface RawCondition {
  sourceText: string;
  structured: Predicate | null;
  polarity: "positive" | "negative";
  source: ConditionSource;
  /** Set when the condition can never be true on this branch; `withSettledTruth` sets it. */
  neverHolds?: Omit<Unreachable, "condition">;
  /**
   * Set when a pack wrote the condition for a test the framework makes
   * before the unit runs, such as request validation. suss knows what it
   * is, so it does not count as code suss could not read.
   */
  testedByFramework?: true;
  /** Set when suss read the test and has no predicate for it, or left it out for a shorter one, so it doesn't count as code suss could not read either. */
  readAndLeftOut?: true;
  /**
   * For a `catch`, the file and lines of the try whose handler the path
   * entered. Every catch prints as `catch`, and the split compares two by
   * this. It never reaches the summary.
   */
  handlerOf?: LineRange & { file: string };
  /** The project function that makes this test, when the unit passed it the response. */
  from?: { file: string; name: string };
}

export interface RawTerminal {
  kind:
    | "response"
    | "throw"
    | "return"
    | "render"
    | "delegate"
    | "emit"
    | "void"
    | "exit";
  statusCode:
    | { type: "literal"; value: number }
    | {
        type: "dynamic";
        sourceText: string;
        /** Set in an error handler when the status is a field of the error it was handed. */
        fromError?: Pick<HandedError, "statusFrom" | "fallbackStatus">;
      }
    | null;
  body: { typeText: string | null; shape: TypeShape | null } | null;
  exceptionType: string | null;
  /** On a throw, what the exception inherits from, where the adapter read it. */
  exceptionAncestry?: { ancestors: string[]; incomplete: boolean };
  /** On a throw of what a handler caught, which classes under `exceptionType` its class may be. */
  mayBeSubclass?: RaisedClass["mayBeSubclass"];
  /** On a throw, the libraries the unread subclasses and parents of its class come from. */
  libraries?: ClassLibraries;
  /** On a throw, the status the framework sends when no handler catches it. */
  statusWhenUncaught?: number;
  /** On a throw, the statuses the thrown value sets, by field, as far as the adapter read them. */
  statusFields?: Record<string, number>;
  /** On a throw, the fields the thrown value may set to a value the adapter didn't read, with "*" for any field. */
  statusUnread?: string[];
  message: string | null;
  /** Set on a throw whose pack declared the thrown status is the wire response. */
  producesResponse?: boolean;
  /** Set on a response that code suss didn't read sends, from the pattern's `unreadSend`. */
  unreadSend?: true;
  /**
   * On a response, or a throw that becomes one, why its status may be
   * another one. Code suss didn't read was handed the response first and
   * may set it, or the framework's config decides it. On a return, why
   * its value wasn't read. The transition comes out at low confidence
   * with this reason.
   */
  statusDoubt?: string;
  component: string | null;
  /** Null when the pack read only the root element name, not the tree under it. */
  renderTree: RenderNode | null;
  delegateTarget: string | null;
  emitEvent: string | null;
  location: { start: number; end: number };
}

/**
 * An invocation argument as the adapter read it. An argument that fits none of
 * these variants, arithmetic for instance, comes through as null instead of
 * being dropped, so a reader still knows how many arguments the call had.
 * JSON null therefore means the adapter could not read the argument, and a
 * caller that wrote `null` gets `{ kind: "null" }` instead.
 */
export type EffectArg =
  /** `secrets` has the parts of the text that suss read under the name of a secret, until they're hidden. */
  | { kind: "string"; value: string; secrets?: readonly string[] }
  | { kind: "number"; value: number }
  | { kind: "boolean"; value: boolean }
  /** A literal `null`, Python's `None` or Ruby's `nil`, which a caller passed on purpose. */
  | { kind: "null" }
  /** JavaScript's `undefined`, kept apart from `null` because a parameter default replaces only this one. */
  | { kind: "undefined" }
  | { kind: "object"; fields: Record<string, EffectArg> }
  /**
   * A Python or Ruby call's keyword arguments, by the name each is
   * written with. It comes after the positional arguments, since a
   * keyword fills the parameter of its name wherever the call writes it.
   */
  | { kind: "keywords"; fields: Record<string, EffectArg> }
  /**
   * The element shapes the adapter could read, which is not always one
   * per runtime element. An array a callback builds,
   * `tags.map((tag) => ({ name: tag }))`, arrives with a single item,
   * because every element it produces has that one shape.
   */
  | { kind: "array"; items: EffectArg[] }
  | { kind: "template"; sourceText: string }
  /**
   * A bare variable or a whole access chain, written out as it appears. An
   * identifier bound to a module-level const with a simple initializer is
   * replaced by that initializer, so a constant does not hide the value.
   */
  | { kind: "identifier"; name: string }
  | { kind: "call"; callee: string; args: EffectArg[] }
  | null;

/** What a call's effect says about the functions behind it, for an adapter that knows when it builds the effect. */
export type CallLinks = Pick<
  Extract<Effect, { type: "invocation" }>,
  | "declaredAt"
  | "possibleDeclaredAt"
  | "receiverTypes"
  | "argsDeclaredAt"
  | "calleeParameter"
  | "startsTask"
>;

export type RawEffect = { location?: { start: number; end: number } } & (
  | {
      type: "mutation";
      target: string;
      operation: "create" | "update" | "delete";
    }
  | {
      type: "invocation";
      callee: string;
      args: EffectArg[];
      async: boolean;
      /** An empty list means the call is not under any guard, so it always fires. */
      preconditions?: RawCondition[];
      /** The handlers the call is written under, innermost first. */
      caughtBy?: CaughtBy[];
      links?: CallLinks;
    }
  | { type: "emission"; event: string }
  | { type: "stateChange"; variable: string }
);

export interface RawBranch {
  conditions: RawCondition[];
  terminal: RawTerminal;
  effects: RawEffect[];
  /**
   * Effects a recognizer built itself, already in IR form, so these skip the
   * `RawEffect` conversion that `effects` goes through.
   */
  extraEffects?: Effect[];
  /** Where the values in the slots of `extraEffects` came from. */
  provenance?: RawProvenance[];
  location: { start: number; end: number };
  /**
   * The lines of the outermost loop the terminal is written in, when it
   * is in one. A call anywhere in those lines may have run on an earlier
   * pass before this path reached the terminal.
   */
  loopAround?: { start: number; end: number };
  /**
   * The lines a throw jumped over on this path, from the throw to the end
   * of the try body whose handler it went to. Nothing written there ran.
   */
  skipped?: readonly LineRange[];
  /** The class of what the branch raises: the response that raising it sends, or a throw. */
  raised?: RaisedClass;
  /**
   * The handlers around each place the branch raises. A branch they surely
   * catch is dropped, and the paths into the handler carry its conditions.
   */
  caughtBy?: CaughtBy[][];
  /** On a path through an error handler, what it asks of the error it was handed. */
  handedError?: HandedError;
  /** On a throw of what a catch caught, set when every call in the `try` leads to code the run reads. Also set beside `endedBy`. */
  raisedAtCalls?: true;
  /** The call that ends this path because the function it runs always throws. The same object is in the `effects` of every branch the call is written on, and assembly takes it out of the ones that would have to go on past it. */
  endedBy?: RawEffect;
  /** On a throw, set when the `catch` that catches it passes it to a function the caller passed in, `next(err)`, and throws nothing. */
  handedOn?: true;
  /** On a return, set when it tells the caller that the call failed, or may do so, as returning an error that isn't written as `nil` does in Go. */
  mayReturnFailure?: true;
  /** In a function that runs in front of many routes, the test of the request's path this branch depends on, as written. */
  testsRequestPath?: string;
  /**
   * On a branch where the framework refuses the request, the parts of it
   * that can cause that, by the role an input has, with `unread` for
   * anything suss couldn't read that may cause it too.
   */
  refusedInputs?: readonly string[];
  isDefault: boolean;
  /** The fields a consumer reads off a response inside this branch. */
  expectedInput?: TypeShape | null;
  /**
   * An adapter that passes its reading along uncollapsed sets this instead of
   * `terminal.statusCode`. A status nobody wrote then becomes a claim only
   * where a pack declared the default.
   */
  statusCodeReading?: DefaultedReading<number>;
  /**
   * Set instead of `terminal.body.shape`, on the same terms.
   * `terminal.body.typeText` is left alone, so a pack that gives the type as
   * text and also reads its structure can do both.
   */
  bodyShapeReading?: DefaultedReading<TypeShape>;
}

/**
 * Where the value in one slot came from, keyed by the effect object an
 * adapter put in `extraEffects`. Assembly folds repeated effects, so it
 * works out each effect's position only once the list is final.
 */
export interface RawProvenance {
  effect: Effect;
  slot: ProvenanceSlot["slot"];
  name: string;
  from: ValueRef[];
}

function valuesOfOutput(output: Transition["output"]): ValueRef[] {
  if (output.type === "response" && output.statusCode !== null) {
    return [output.statusCode];
  }
  return [];
}

export interface RawDependencyCall {
  name: string;
  assignedTo: string | null;
  async: boolean;
  returnType: string | null;
  location: { start: number; end: number };
}

export interface RawDeclaredContract {
  framework: string;
  responses: Array<{
    statusCode: number;
    /** Null means either the contract declared no body or suss could not read
     * the schema form, and nothing here tells the two apart. */
    body?: TypeShape | null;
  }>;
  params?: Record<string, { type: string; required: boolean }>;
  /**
   * "derived" means the contract and the transitions both come from the same
   * source, so comparing them proves nothing and the checker skips it. A pack
   * that says nothing gets "independent", which risks a spurious finding
   * rather than dropping a valid one.
   */
  provenance?: "derived" | "independent";
}

/**
 * What the adapter found where a unit's body should be. Downstream this is the
 * difference between a summary that says nothing because there was nothing to
 * say and one that says nothing because nobody could read the body.
 *
 * "absent" is a declaration with no body at all, such as an overload
 * signature. "empty" is a body with nothing in it, which an empty summary
 * describes completely. "statements" is a body with work in it, which an empty
 * summary describes none of. "elsewhere" is a body this run did not read: a
 * route registered with a handler the caller supplies points at no function to
 * go look in.
 */
export type BodyContent = "absent" | "empty" | "statements" | "elsewhere";

export interface RawCodeStructure {
  /** Types the unit's shapes refer to by name instead of spelling out, so a
   * reader who follows one of those names has somewhere to look. */
  definitions?: Record<string, TypeShape> | null;
  identity: {
    name: string;
    nameKind?: "binding" | "label";
    kind: CodeUnitKind;
    file: string;
    range: { start: number; end: number };
    /** Character offsets of the unit, when a source position backs it. */
    span?: { start: number; end: number };
    /** See `location.ordinal` on a summary. */
    ordinal?: number;
    exportName: string | null;
    exportPath: string[] | null;
  };
  /** Null when the unit is not on any cross-unit boundary, which is the
   * ordinary case for helpers and pure utilities. */
  boundaryBinding: BoundaryBinding | null;
  /** Where the binding's values came from, when the unit takes one from its parameters. */
  bindingFrom?: RawBindingFrom;
  deployableUnit?: DeployableUnit;
  parameters: RawParameter[];
  branches: RawBranch[];
  /** True for a unit that returns a promise, or a coroutine, that rejects with what its body raises. */
  rejects?: boolean;
  /** Return statements no terminal in the pack matched. Leave this at zero and
   * a handler the pack cannot describe looks like one that returns nothing. */
  unmatchedReturns?: number;
  /**
   * Only the adapter can tell a body nobody could read from a body with
   * nothing in it, and an empty summary looks the same either way.
   */
  bodyContent?: BodyContent;
  dependencyCalls: RawDependencyCall[];
  /**
   * Reads the adapter saw in the body that never flow into a condition or
   * an output value, such as a render tree's `props.title`. They are merged
   * into `inputReads` with the ones derived from conditions and outputs.
   */
  extraInputReads?: InputRead[];
  declaredContract: RawDeclaredContract | null;
  /** The property a consumer reads the body through, such as `data` for
   * axios, so the checker can unwrap it without a rule per pack. */
  bodyAccessors?: string[];
  /** The same, for the status: `status` for fetch and for axios. */
  statusAccessors?: string[];
  /** The same, for the success flag: `ok` for fetch, nothing for axios. */
  successAccessors?: string[];
  /** Whether this client's non-2xx arrives as a response or a rejection. */
  failureDelivery?: FailureDelivery;
  /** Whether this client follows a redirect or hands the 3xx back. */
  redirectDelivery?: RedirectDelivery;
  /** True when part of the client's URL comes from a value that did not read and the path does not show it. */
  urlPartUnread?: boolean;
  /** True when something written after the client's method that suss couldn't read may replace it. */
  methodMayBeReplaced?: boolean;
  /** Why suss read the response object as one platform's without knowing the project runs on it. */
  platformUnsettled?: string;
  /** True when the client returns the response its request produced, so its caller handles the status. */
  handsResponseToCaller?: boolean;
  /** Statuses the handler's own code lists as possible responses, such as FastAPI's `responses=`. */
  declaredStatuses?: number[];
  /** Left exactly as written, because the extractor does not depend on
   * graphql-js. The parsing happens at check time. */
  graphqlDocument?: string;
  graphqlSchemaSdl?: string;
  /** The document this unit was read out of, when something else read out of
   * the same document states what this one relies on. */
  sourceDocumentLabel?: string;
  /** Set when several mounts serve the declaration and this unit is one of them. */
  mount?: { siblings: number; prefix: string };
  /** Where this route sits in its router's registration order, for frameworks that match routes in registration order. */
  routeOrder?: { router: string; at: number };
  /** The wrappers registered around this unit: middleware, error handlers. */
  wrappers?: WrapperReference[];
  /** Whether the framework hands this unit's rejections to the error handlers, set where it may not. */
  rejections?: RejectionReach;
  /** Where a REST pack's handlers read each part of the request, from the pack. */
  requestSpelling?: RequestSpellingMetadata;
  /** Where a REST pack's handlers read which method the request used, from the pack. */
  requestMethod?: string[][];
  /** What a REST pack's handlers read to ask whether the request used one method, from the pack. */
  requestMethodTests?: { path: string[]; method: string }[];
  /** Every comparison of a response body field with a fixed value, in a branch condition or outside one. */
  valueTests?: NonNullable<HttpMetadata["valueTests"]>;
  /** Where a REST pack's handlers read which route the request matched, from the pack. */
  requestRoute?: RequestRouteReads;
  /** What a test pack found about a `test` unit: whether it is skipped, and what it replaces with a mock. */
  test?: TestMetadata;
  /** A pack's own metadata namespaces, merged onto the summary's `metadata` as given. */
  packMetadata?: Record<string, unknown>;
  /** The extractor cannot derive this. An adapter that has the SDL and knows
   * which field the resolver serves fills it in. */
  graphqlDeclaredContract?: GraphqlDeclaredContract;
  /** Fragment spreads in `graphqlDocument` with no definition in it, so a
   * partially read document is marked rather than passed off as whole. */
  graphqlUnresolvedFragments?: string[];
  /** Spreads in `graphqlDocument` the project defines more than once, with
   * different bodies, so no definition of them could be used. */
  graphqlAmbiguousFragments?: string[];
  /** Set when a document reference was recognized but its body could not be
   * read, so an unreadable document is accounted for instead of dropped. */
  graphqlUnresolvedDocument?: { reference: string; reason: string };
  /** The client the operation's own call passes, when one settled. */
  graphqlClient?: GraphqlMetadata["client"];
  /** Why the client the operation's call passes could not be settled. */
  graphqlUnresolvedClient?: { reference: string; reason: string };
  /**
   * Which part of the boundary the source does not state, and why. The binding
   * still goes out with that part empty, so the unit pairs with nothing rather
   * than with whatever a guess would have supplied. It comes out as an
   * `unreadOutcome` gap, so no checker counts it against the unit.
   */
  unreadBinding?: string;
  /** Set when the path the binding states may be wrong, which lowers the summary's confidence. */
  uncertainPath?: UncertainPath;
  /** What is known of the path when the binding has none because suss couldn't read it. */
  unreadPath?: UnreadPath;
  /** The holes in the binding's path that are values suss couldn't read, by what is between their braces. The rest are path parameters. */
  unreadPathParts?: readonly string[];
  /**
   * Why the adapter could not read this unit's body, when reading it threw.
   * The summary keeps the unit's identity and binding, and the reason comes
   * out as an `unreadOutcome` gap, so an empty body is not taken for one
   * that does nothing.
   */
  readFailure?: string;
  /**
   * Readings the adapter passed along without collapsing. This module writes
   * the reason for any that came back unreadable or ambiguous. Written and
   * absent readings contribute nothing here, since what they found is already
   * on the summary.
   */
  readings?: readonly Reading<unknown>[];
}

// =============================================================================
// Extractor options
// =============================================================================

export interface ExtractorOptions {
  gapHandling: "strict" | "permissive" | "silent";
}

const DEFAULT_OPTIONS: ExtractorOptions = { gapHandling: "permissive" };

/**
 * The id for one branch's transition, built so that editing a handler does not
 * churn it. Reordering branches, or adding an unrelated one, must leave the
 * existing ids alone, otherwise `diffSummaries` reports "everything changed"
 * every time somebody shuffles a handler around.
 *
 * The id combines the enclosing function name, the terminal kind, the status
 * code (a literal value, the source text of a dynamic one, or "none"), and a
 * short hash of the condition chain's source texts. Editing a branch's body
 * without touching its guards or its status leaves the id alone, so a diff
 * reports one changed transition instead of an add plus a remove. Change any
 * of those signals and you get a new id.
 */
export function makeTransitionId(
  functionName: string,
  branch: RawBranch,
): string {
  const { terminal } = branch;

  const statusKey =
    terminal.statusCode === null
      ? "none"
      : terminal.statusCode.type === "literal"
        ? String(terminal.statusCode.value)
        : `dyn:${terminal.statusCode.sourceText}`;

  // Short-circuiting makes condition order part of a branch's identity.
  const conditionSig = branch.conditions
    .map((c) => `${c.polarity}:${c.sourceText}`)
    .join(";");

  const conditionHash = createHash("sha1")
    .update(conditionSig)
    .digest("hex")
    .slice(0, 7);

  return `${functionName}:${terminal.kind}:${statusKey}:${conditionHash}`;
}

/**
 * The one place a `Reading` becomes a field on a summary. A written reading
 * becomes a claim. An absent one takes a default only where the pack
 * declared that default as data, so the value comes from the library and a
 * reviewer can see it. Unreadable and ambiguous readings claim nothing and
 * report their reason as a gap.
 *
 * None of this is exported. Callers combine readings with the reading
 * combinators, and hand the result to this module to get a claim.
 */
type ReadingCollapse<T, R> = {
  [K in Reading<T>["kind"]]: (reading: Extract<Reading<T>, { kind: K }>) => R;
};

function collapseReading<T, R>(
  table: ReadingCollapse<T, R>,
  reading: Reading<T>,
): R {
  return (table[reading.kind] as (r: Reading<T>) => R)(reading);
}

/**
 * What the source wrote, or the pack's declared default when it wrote
 * nothing. A reading nobody could resolve claims nothing.
 */
function claimedValue<T>(defaulted: DefaultedReading<T>): T | null {
  const table: ReadingCollapse<T, T | null> = {
    written: (r) => r.value,
    absent: () => defaulted.libraryDefault ?? null,
    unreadable: () => null,
    ambiguous: () => null,
  };
  return collapseReading(table, defaulted.reading);
}

/** Why a reading did not become a claim, in the sentence the gap will use.
 * Null when it did become one. */
function unreadReasonOf(reading: Reading<unknown>): string | null {
  const table: ReadingCollapse<unknown, string | null> = {
    written: () => null,
    absent: () => null,
    unreadable: (r) => r.reason,
    ambiguous: (r) => r.reason,
  };
  return collapseReading(table, reading);
}

function bodyWithClaimedShape(
  terminal: RawTerminal,
  reading: DefaultedReading<TypeShape>,
): RawTerminal["body"] {
  return {
    typeText: terminal.body?.typeText ?? null,
    shape: claimedValue(reading),
  };
}

/**
 * Collapse the readings before anything else looks at the branch, so the
 * transition's id and its output agree about what the branch returns.
 */
function branchWithCollapsedReadings(branch: RawBranch): RawBranch {
  const { statusCodeReading, bodyShapeReading } = branch;
  if (statusCodeReading === undefined && bodyShapeReading === undefined) {
    return branch;
  }

  const status =
    statusCodeReading !== undefined ? claimedValue(statusCodeReading) : null;
  return {
    ...branch,
    terminal: {
      ...branch.terminal,
      ...(statusCodeReading !== undefined
        ? {
            statusCode:
              status !== null ? { type: "literal", value: status } : null,
          }
        : {}),
      ...(bodyShapeReading !== undefined
        ? { body: bodyWithClaimedShape(branch.terminal, bodyShapeReading) }
        : {}),
    },
  };
}

/** Body before status, which is the order their gap sentences appear in. */
function readingsOfBranch(branch: RawBranch): Reading<unknown>[] {
  return [
    ...(branch.bodyShapeReading !== undefined
      ? [branch.bodyShapeReading.reading]
      : []),
    ...(branch.statusCodeReading !== undefined
      ? [branch.statusCodeReading.reading]
      : []),
  ];
}

function unreadSentences(raw: RawCodeStructure): string[] {
  const handedOver: Reading<unknown>[] = [
    ...(raw.readings ?? []),
    ...raw.branches.flatMap(readingsOfBranch),
  ];

  return [
    ...(raw.readFailure !== undefined ? [raw.readFailure] : []),
    ...(raw.unreadBinding !== undefined ? [raw.unreadBinding] : []),
    ...handedOver
      .map(unreadReasonOf)
      .filter((reason): reason is string => reason !== null),
  ];
}

/**
 * Branches before a return list the same effect objects again, so one
 * summary keys each of them once, by the object it was converted from. The
 * call a branch ends at is its own effect there. A recognizer builds its
 * own effects in IR form, so only the raw ones convert.
 */
function effectsOfBranch(
  branch: RawBranch,
  keysBySource: Map<object, string>,
  neverPassed: ReadonlySet<RawEffect>,
): Effect[] {
  const { endedBy } = branch;
  const calls = branch.effects.filter(
    (raw) => raw === endedBy || !neverPassed.has(raw),
  );
  if (endedBy !== undefined && !calls.includes(endedBy)) {
    calls.push(endedBy);
  }
  const sources: object[] = [...calls, ...(branch.extraEffects ?? [])];
  const effects = [
    ...calls.map((raw) =>
      raw === branch.endedBy ? neverReturning(raw) : effectToIR(raw),
    ),
    ...(branch.extraEffects ?? []),
  ].map(withNormalizedCallee);
  return foldRepeatedEffects(effects, (effect, at) => {
    const source = sources[at] as object;
    if (source === branch.endedBy) {
      return effectKey(effect);
    }

    const known = keysBySource.get(source);
    if (known !== undefined) {
      return known;
    }
    const key = effectKey(effect);
    keysBySource.set(source, key);
    return key;
  });
}

/** The calls that some path ends at and no path goes on past. One under a handler may be passed, by way of the handler. */
function callsNeverPassed(raw: RawCodeStructure): ReadonlySet<RawEffect> {
  return new Set(
    raw.branches
      .flatMap(({ endedBy }) => endedBy ?? [])
      .filter((one) => one.type !== "invocation" || !one.caughtBy?.length),
  );
}

function neverReturning(raw: RawEffect): Effect {
  const effect = effectToIR(raw);
  return effect.type === "invocation"
    ? { ...effect, neverReturns: true }
    : effect;
}

/**
 * One entry per slot of the folded effects. Two call sites folded into
 * one effect state their sources side by side, since the transition
 * lists the effect once for both.
 */
function provenanceOf(
  raw: readonly RawProvenance[],
  effects: readonly Effect[],
): ProvenanceEntry[] {
  if (raw.length === 0) {
    return [];
  }
  const positionOf = new Map(effects.map((one, at) => [effectKey(one), at]));
  const bySlot = new Map<string, ProvenanceEntry>();
  const said = new Map<string, Set<string>>();
  for (const one of raw) {
    const effect = positionOf.get(effectKey(withNormalizedCallee(one.effect)));
    if (effect === undefined) {
      continue;
    }
    const slotKey = `${effect}\u0000${one.slot}\u0000${one.name}`;
    let entry = bySlot.get(slotKey);
    let seen = said.get(slotKey);
    if (entry === undefined || seen === undefined) {
      entry = { at: { slot: one.slot, effect, name: one.name }, from: [] };
      seen = new Set();
      bySlot.set(slotKey, entry);
      said.set(slotKey, seen);
    }
    for (const source of one.from) {
      const spelled = JSON.stringify(source);
      if (!seen.has(spelled)) {
        seen.add(spelled);
        entry.from.push(source);
      }
    }
  }
  return [...bySlot.values()].sort(
    (a, b) =>
      a.at.effect - b.at.effect ||
      a.at.slot.localeCompare(b.at.slot) ||
      a.at.name.localeCompare(b.at.name),
  );
}

/**
 * Two spellings of one call are one effect, so the callee is normalized
 * before the fold rather than after it.
 */
function withNormalizedCallee(effect: Effect): Effect {
  if (effect.type !== "invocation" && effect.type !== "interaction") {
    return effect;
  }

  if (effect.callee === undefined) {
    return effect;
  }

  return { ...effect, callee: normalizeCalleeText(effect.callee) };
}

/** The conditions that helpers test, by helper, without any that the unit tests as well. */
function testedByHelpers(
  raw: readonly RawCondition[],
  conditions: readonly Predicate[],
): HelperTests[] {
  if (raw.every(({ from }) => from === undefined)) {
    return [];
  }
  const own = new Set(
    conditions.filter((_, at) => raw[at]?.from === undefined).map(stableJson),
  );
  // Most clients that hand their response over make no test of their own.
  const isOwn = (condition: Predicate) =>
    own.size > 0 && own.has(stableJson(condition));
  const byHelper = new Map<string, HelperTests>();
  conditions.forEach((condition, at) => {
    const from = raw[at]?.from;
    if (from === undefined || isOwn(condition)) {
      return;
    }
    const key = `${from.file}\0${from.name}`;
    const known = byHelper.get(key)?.conditions ?? [];
    byHelper.set(key, { from, conditions: [...known, condition] });
  });
  return [...byHelper.values()];
}

export function assembleSummary(
  unit: RawCodeStructure,
  options: ExtractorOptions = DEFAULT_OPTIONS,
): BehavioralSummary {
  const raw = withoutPathOfParameters(unit);
  const keysBySource = new Map<object, string>();
  const neverPassed = callsNeverPassed(raw);
  const transitions: Transition[] = raw.branches.flatMap((rawBranch) => {
    const leaves = raiseLeaves(rawBranch);
    if (leaves === "no") {
      return [];
    }
    const branch = branchWithCollapsedReadings(rawBranch);
    const conditions: Predicate[] = branch.conditions.map(
      rawConditionToPredicate,
    );

    const effects = effectsOfBranch(branch, keysBySource, neverPassed);
    const transition: Transition = {
      id: makeTransitionId(raw.identity.name, branch),
      conditions,
      output: returnedBy(raw.identity.name, terminalToOutput(branch.terminal)),
      effects,
      location: branch.location,
      isDefault: branch.isDefault,
    };
    if (branch.expectedInput != null) {
      transition.expectedInput = branch.expectedInput;
    }
    const provenance = provenanceOf(branch.provenance ?? [], effects);
    if (provenance.length > 0) {
      transition.provenance = provenance;
    }
    const unreachable = unreachableOf(branch.conditions);
    if (unreachable !== null) {
      transition.unreachable = unreachable;
    }

    if (branch.raised !== undefined) {
      transition.raised = branch.raised;
    }

    if (branch.handedError !== undefined) {
      transition.handedError = branch.handedError;
    }

    if (branch.raisedAtCalls === true) {
      transition.raisedAtCalls = true;
    }

    const handedOn = raw.rejections !== undefined && branch.handedOn === true;
    const { testsRequestPath } = branch;
    const tested = testedByHelpers(branch.conditions, conditions);
    if (
      leaves === "maybe" ||
      handedOn ||
      testsRequestPath !== undefined ||
      tested.length > 0
    ) {
      transition.metadata = withWrapperMetadata(undefined, {
        ...(leaves === "maybe" ? { catchUncertain: true } : {}),
        ...(handedOn ? { handedOn: true } : {}),
        ...(testsRequestPath === undefined ? {} : { testsRequestPath }),
        ...(tested.length === 0 ? {} : { tested }),
      });
    }
    const why =
      leaves === "maybe"
        ? whyRaiseMayLeave(rawBranch)
        : branch.terminal.statusDoubt;
    if (why !== undefined) {
      transition.confidence = lowConfidence(why);
    }
    return [refusedFor(transition, branch.refusedInputs)];
  });

  const gaps = detectGaps(raw, transitions, options);
  const confidence = assessConfidence(raw);
  const inputs: Input[] = raw.parameters.map(paramToInput);

  const metadata = buildMetadata(raw);
  const reads = mergeInputReads(
    inputReadsOf({
      conditions: transitions.map((t) => t.conditions),
      values: transitions.flatMap((t) => valuesOfOutput(t.output)),
    }),
    raw.extraInputReads ?? [],
  );

  return {
    kind: raw.identity.kind,
    location: {
      file: raw.identity.file,
      range: raw.identity.range,
      ...(raw.identity.span !== undefined ? { span: raw.identity.span } : {}),
      ...(raw.identity.ordinal !== undefined
        ? { ordinal: raw.identity.ordinal }
        : {}),
      exportName: raw.identity.exportName,
    },
    identity: {
      name: raw.identity.name,
      ...(raw.identity.nameKind !== undefined
        ? { nameKind: raw.identity.nameKind }
        : {}),
      exportPath: raw.identity.exportPath,
      boundaryBinding: raw.boundaryBinding ?? null,
      ...(raw.deployableUnit !== undefined
        ? { deployableUnit: raw.deployableUnit }
        : {}),
    },
    ...(raw.bindingFrom === undefined
      ? {}
      : { bindingFrom: bindingFromOf(raw.bindingFrom) }),
    inputs,
    transitions,
    gaps,
    confidence,
    ...(reads.length > 0 ? { inputReads: reads } : {}),
    ...(raw.definitions !== undefined && raw.definitions !== null
      ? { definitions: raw.definitions }
      : {}),
    ...(raw.rejects === true ? { rejects: true as const } : {}),
    ...(metadata !== null ? { metadata } : {}),
  };
}

/** Each semantics family gets its own key space under `metadata`, so HTTP and
 * GraphQL can grow their metadata independently of each other. */
function buildMetadata(raw: RawCodeStructure): Record<string, unknown> | null {
  let metadata: Record<string, unknown> = {};
  const http = buildHttpMetadataValue(raw);
  if (http !== null) {
    metadata = withHttpMetadata(metadata, http);
  }
  const graphql = buildGraphqlMetadataValue(raw);
  if (graphql !== null) {
    metadata = withGraphqlMetadata(metadata, graphql);
  }
  if (raw.sourceDocumentLabel !== undefined) {
    metadata = withSourceDocumentMetadata(metadata, {
      label: raw.sourceDocumentLabel,
    });
  }

  if (raw.mount !== undefined) {
    metadata = withMountMetadata(metadata, raw.mount);
  }
  const applied =
    raw.wrappers !== undefined && raw.wrappers.length > 0
      ? {
          applied: coveringWrappers(raw.wrappers, raw.boundaryBinding ?? null),
        }
      : {};
  if (raw.wrappers?.length || raw.rejections !== undefined) {
    metadata = withWrapperMetadata(metadata, {
      ...applied,
      ...(raw.rejections === undefined ? {} : { rejections: raw.rejections }),
    });
  }
  if (raw.requestSpelling !== undefined) {
    metadata = withRequestSpellingMetadata(metadata, raw.requestSpelling);
  }
  if (raw.test !== undefined) {
    metadata = withTestMetadata(metadata, raw.test);
  }
  if (raw.packMetadata !== undefined) {
    metadata = { ...metadata, ...raw.packMetadata };
  }
  return Object.keys(metadata).length > 0 ? metadata : null;
}

function buildHttpMetadataValue(raw: RawCodeStructure): HttpMetadata | null {
  const http: HttpMetadata = {};
  if (raw.declaredContract !== null) {
    // The schema's default only kicks in inside `withHttpMetadata`'s parse, so
    // spelling it out here keeps this object's static type matching what the
    // parse will produce.
    http.declaredContract = {
      framework: raw.declaredContract.framework,
      responses: raw.declaredContract.responses,
      provenance: raw.declaredContract.provenance ?? "independent",
    };
  }
  // Spelled out one field at a time, rather than looped over a list of
  // names, because `check:metadata-wiring` finds a writer by reading
  // these assignments and a computed key hides all three from it.
  if (raw.bodyAccessors !== undefined && raw.bodyAccessors.length > 0) {
    http.bodyAccessors = raw.bodyAccessors;
  }
  if (raw.statusAccessors !== undefined && raw.statusAccessors.length > 0) {
    http.statusAccessors = raw.statusAccessors;
  }
  if (raw.successAccessors !== undefined && raw.successAccessors.length > 0) {
    http.successAccessors = raw.successAccessors;
  }
  if (raw.failureDelivery === "either") {
    http.failureDelivery = "exception";
    http.failureDeliveryUncertain = true;
  } else if (raw.failureDelivery !== undefined) {
    http.failureDelivery = raw.failureDelivery;
  }
  if (raw.redirectDelivery !== undefined) {
    http.redirectDelivery = raw.redirectDelivery;
  }
  if (raw.urlPartUnread === true) {
    http.urlPartUnread = true;
  }
  if (raw.uncertainPath !== undefined) {
    http.pathUncertain = true;
  }
  const unreadPath = unreadPathOf(raw);
  if (unreadPath !== undefined) {
    http.unreadPath = unreadPath;
  }
  if (raw.handsResponseToCaller === true) {
    http.handsResponseToCaller = true;
  }
  if (raw.declaredStatuses !== undefined && raw.declaredStatuses.length > 0) {
    http.declaredStatuses = raw.declaredStatuses;
  }
  if (raw.requestMethod !== undefined) {
    http.requestMethod = raw.requestMethod;
  }
  if (raw.requestMethodTests !== undefined) {
    http.requestMethodTests = raw.requestMethodTests;
  }
  if (raw.valueTests !== undefined && raw.valueTests.length > 0) {
    http.valueTests = raw.valueTests;
  }
  if (raw.requestRoute !== undefined) {
    http.requestRoute = raw.requestRoute;
  }
  if (raw.routeOrder !== undefined) {
    http.routeOrder = raw.routeOrder;
  }
  return Object.keys(http).length > 0 ? http : null;
}

function buildGraphqlMetadataValue(
  raw: RawCodeStructure,
): GraphqlMetadata | null {
  const graphql: GraphqlMetadata = {};
  if (raw.graphqlDocument !== undefined) {
    graphql.document = raw.graphqlDocument;
  }
  if (raw.graphqlSchemaSdl !== undefined) {
    graphql.schemaSdl = raw.graphqlSchemaSdl;
  }
  if (raw.graphqlDeclaredContract !== undefined) {
    graphql.declaredContract = raw.graphqlDeclaredContract;
  }
  if (raw.graphqlUnresolvedFragments !== undefined) {
    graphql.unresolvedFragments = raw.graphqlUnresolvedFragments;
  }
  if (raw.graphqlAmbiguousFragments !== undefined) {
    graphql.ambiguousFragments = raw.graphqlAmbiguousFragments;
  }
  if (raw.graphqlUnresolvedDocument !== undefined) {
    graphql.unresolvedDocument = raw.graphqlUnresolvedDocument;
  }
  if (raw.graphqlClient !== undefined) {
    graphql.client = raw.graphqlClient;
  }
  if (raw.graphqlUnresolvedClient !== undefined) {
    graphql.unresolvedClient = raw.graphqlUnresolvedClient;
  }
  return Object.keys(graphql).length > 0 ? graphql : null;
}

// =============================================================================
// Gap detection
// =============================================================================

/**
 * A declared contract lists HTTP statuses, so comparing it against what a unit
 * produces only means something on an HTTP boundary. Without this, a
 * subscriber that declares a message structure gets told which of its statuses
 * the handler never produced. A unit with no binding keeps the comparison.
 */
function answersWithHttpResponses(raw: RawCodeStructure): boolean {
  if (raw.boundaryBinding === null || raw.boundaryBinding === undefined) {
    return true;
  }
  return exchangesHttpResponses(raw.boundaryBinding);
}

export function detectGaps(
  raw: RawCodeStructure,
  transitions: Transition[],
  options: ExtractorOptions,
): Gap[] {
  if (options.gapHandling === "silent") {
    return [];
  }

  const gaps: Gap[] = [];

  // Without this the summary comes out with no transition and no gap, which
  // looks like a function that does nothing rather than one nobody read.
  if (raw.unmatchedReturns !== undefined && raw.unmatchedReturns > 0) {
    const count = raw.unmatchedReturns;
    gaps.push({
      type: "unreadOutcome",
      conditions: [],
      consequence: "unknown",
      description:
        count === 1
          ? "One return in this function doesn't match any of the terminal shapes this pack looks for, so what it produces is not described here"
          : `${count} returns in this function don't match any of the terminal shapes this pack looks for, so what they produce is not described here`,
    });
  }

  for (const sentence of unreadSentences(raw)) {
    gaps.push({
      type: "unreadOutcome",
      conditions: [],
      consequence: "unknown",
      description: sentence,
    });
  }

  const unreadBody = describeUnreadBody(raw);
  if (unreadBody !== null) {
    gaps.push({
      type: "unreadOutcome",
      conditions: [],
      consequence: "unknown",
      description: unreadBody,
    });
  }

  const alsoUnsure = doubtBehindThePath(raw);
  if (alsoUnsure !== null) {
    gaps.push({
      type: "unreadOutcome",
      conditions: [],
      consequence: "unknown",
      description: `This unit wasn't read in full: ${alsoUnsure}`,
    });
  }

  if (raw.declaredContract && answersWithHttpResponses(raw)) {
    gaps.push(...contractStatusGaps(raw.declaredContract, transitions));
  }

  gaps.push(...unsettledJobGaps(transitions));

  return gaps;
}

/**
 * One gap per call that enqueues a job its pack could not settle. The
 * pack records the send with no channel, in whichever language, and the
 * gap is written here so every language says it the same way.
 */
function unsettledJobGaps(transitions: readonly Transition[]): Gap[] {
  const callees = new Set<string>();
  for (const transition of transitions) {
    for (const effect of transition.effects) {
      if (
        effect.type !== "interaction" ||
        effect.interaction.class !== "message-send" ||
        !isUnsettledJob(effect.binding)
      ) {
        continue;
      }
      callees.add(effect.callee ?? displayLabel(effect.binding));
    }
  }
  return [...callees].map((callee) =>
    unfollowedCallGap({ callee, reason: "unsettledJob" }),
  );
}

// =============================================================================
// Confidence
// =============================================================================

/** True when a summary is empty because the pack could not read the body.
 * A unit whose body does nothing gives false. */
function bodyWentUnread(raw: RawCodeStructure): boolean {
  if (raw.readFailure !== undefined) {
    return true;
  }
  if (raw.bodyContent === "absent" || raw.bodyContent === "elsewhere") {
    return true;
  }
  return raw.bodyContent === "statements" && raw.branches.length === 0;
}

/** Why an empty summary is empty, as a gap sentence, or null when it is not
 * empty. A reader cannot tell this from the transitions alone. */
function describeUnreadBody(raw: RawCodeStructure): string | null {
  // The read failure already went out as a gap, with the error in it.
  if (!bodyWentUnread(raw) || raw.readFailure !== undefined) {
    return null;
  }
  if (raw.bodyContent === "absent") {
    return "This unit is a declaration without a body behind it, so what it does wasn't read here";
  }
  if (raw.bodyContent === "elsewhere") {
    return "The handler on this boundary comes from outside the code that registers it, so what it does wasn't read here";
  }
  // Unmatched returns already say this, in more detail.
  if ((raw.unmatchedReturns ?? 0) > 0) {
    return null;
  }
  return "What this unit's body does doesn't match any shape this pack looks for, so what it does is not described here";
}

/**
 * The reason a unit would have low confidence for if its path were not
 * in doubt too, when no other gap records it. A summary has room for one
 * reason, and the one about the path wins.
 */
function doubtBehindThePath(raw: RawCodeStructure): string | null {
  const recorded = (raw.unmatchedReturns ?? 0) > 0 || bodyWentUnread(raw);
  if (raw.uncertainPath === undefined || recorded) {
    return null;
  }
  return bodyConfidence(raw).reason ?? null;
}

/**
 * How much of the unit suss read, and when that is less than all of it,
 * why. A finding about the unit repeats the reason, so it is written
 * for a reader checking the code.
 */
export function assessConfidence(raw: RawCodeStructure): ConfidenceInfo {
  // A wrong path pairs the unit with calls it never gets, which is worse
  // than anything its body leaves out.
  return raw.uncertainPath === undefined
    ? bodyConfidence(raw)
    : lowConfidence(raw.uncertainPath.why);
}

function bodyConfidence(raw: RawCodeStructure): ConfidenceInfo {
  // The condition ratio further down cannot catch either of these cases. A
  // function whose returns all went unread has no conditions either, and zero
  // opaque out of zero would come out as high confidence.
  const unmatched = raw.unmatchedReturns ?? 0;
  if (unmatched > 0) {
    return {
      source: "inferred_static",
      level: "low",
      reason:
        unmatched === 1
          ? "one of its returns doesn't match anything its pack reads"
          : `${unmatched} of its returns don't match anything its pack reads`,
    };
  }

  if (bodyWentUnread(raw)) {
    return {
      source: "inferred_static",
      level: "low",
      reason: unreadBodyReason(raw),
    };
  }

  if (raw.methodMayBeReplaced === true) {
    return {
      source: "inferred_static",
      level: "low",
      reason:
        "something suss couldn't read is written after the method this call sends and may replace it",
    };
  }

  if (raw.platformUnsettled !== undefined) {
    return {
      source: "inferred_static",
      level: "low",
      reason: raw.platformUnsettled,
    };
  }

  if (raw.branches.some((branch) => branch.terminal.unreadSend === true)) {
    return {
      source: "inferred_static",
      level: "low",
      reason: "it sends its response through code suss didn't read",
    };
  }

  const written = raw.branches.flatMap((branch) =>
    branch.conditions.filter(
      (c) => c.testedByFramework !== true && c.readAndLeftOut !== true,
    ),
  );
  const opaque = written.filter(
    (c) => !c.structured || c.structured.type === "opaque",
  );
  const ratio = written.length === 0 ? 0 : opaque.length / written.length;
  if (ratio === 0) {
    return { source: "inferred_static", level: "high" };
  }
  return {
    source: "inferred_static",
    level: ratio < 0.5 ? "medium" : "low",
    reason: `suss could not read ${opaque.length} of the ${written.length} conditions it tests, such as \`${firstLine((opaque[0] as RawCondition).sourceText)}\``,
  };
}

function unreadBodyReason(raw: RawCodeStructure): string {
  if (raw.readFailure !== undefined) {
    return `reading its body failed with "${firstLine(raw.readFailure)}"`;
  }
  if (raw.bodyContent === "absent") {
    return "it is a declaration without a body to read";
  }
  if (raw.bodyContent === "elsewhere") {
    return "its body is outside the code that was read";
  }
  return "what its body does doesn't match anything its pack reads";
}

function firstLine(text: string): string {
  const line = text.replace(/\n[\s\S]*/, "").trim();
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

// =============================================================================
// Mapping helpers
// =============================================================================

function bodyToShape(
  body: RawTerminal["body"] | null | undefined,
): TypeShape | null {
  if (!body) {
    return null;
  }
  if (body.shape !== null) {
    return body.shape;
  }
  if (body.typeText) {
    return { type: "ref", name: body.typeText };
  }
  return null;
}

/** A status or exit code as the IR writes it: a number, or the source text a reader could not settle. */
function statusValueRef(code: RawTerminal["statusCode"]): ValueRef | null {
  if (code === null) {
    return null;
  }
  return code.type === "literal"
    ? { type: "literal", value: code.value }
    : { type: "unresolved", sourceText: code.sourceText };
}

const terminalConverters: Record<
  RawTerminal["kind"],
  (t: RawTerminal) => Output
> = {
  response: (t) => {
    const body: TypeShape | null = bodyToShape(t.body);
    return {
      type: "response",
      statusCode: statusValueRef(t.statusCode),
      body,
      headers: {},
    };
  },
  throw: (t) => {
    // A response only when the pack declared that the framework turns
    // the thrown status into the wire response, never from the status
    // being present alone (#149).
    if (t.statusCode && t.producesResponse === true) {
      return {
        type: "response",
        statusCode: statusValueRef(t.statusCode),
        body: bodyToShape(t.body),
        headers: {},
      };
    }
    const ancestry = t.exceptionAncestry;
    const status = statusValueRef(t.statusCode);
    return {
      type: "throw",
      exceptionType: t.exceptionType,
      message: t.message,
      ...(ancestry === undefined
        ? {}
        : {
            exceptionAncestors: ancestry.ancestors,
            ...(ancestry.incomplete ? { ancestryIncomplete: true } : {}),
          }),
      ...(t.mayBeSubclass === undefined
        ? {}
        : { mayBeSubclass: t.mayBeSubclass }),
      ...t.libraries,
      ...(t.statusWhenUncaught === undefined
        ? {}
        : { statusWhenUncaught: t.statusWhenUncaught }),
      ...(status === null || status.type === "literal"
        ? {}
        : { unreadStatus: status }),
    };
  },
  render: (t) => ({
    type: "render",
    component: t.component ?? "unknown",
    ...(t.renderTree !== null ? { root: t.renderTree } : {}),
  }),
  delegate: (t) => ({
    type: "delegate",
    to: t.delegateTarget ?? "unknown",
  }),
  emit: (t) => ({
    type: "emit",
    event: t.emitEvent ?? "unknown",
  }),
  return: (t) => ({
    type: "return",
    value: bodyToShape(t.body),
  }),
  void: (_t) => ({ type: "void" }),
  exit: (t) => ({ type: "exit", code: statusValueRef(t.statusCode) }),
};

export function terminalToOutput(terminal: RawTerminal): Output {
  return terminalConverters[terminal.kind](terminal);
}

/** A condition the adapter left unstructured becomes an opaque predicate
 * rather than being dropped, so the branch keeps its guard. */
export function rawConditionToPredicate(c: RawCondition): Predicate {
  const pred: Predicate =
    c.structured !== null
      ? c.structured
      : {
          type: "opaque",
          sourceText: c.sourceText,
          reason: "complexExpression",
        };
  return c.polarity === "negative" ? { type: "negation", operand: pred } : pred;
}

type EffectConverters = {
  [K in RawEffect["type"]]: (e: Extract<RawEffect, { type: K }>) => Effect;
};

const effectConverters: EffectConverters = {
  mutation: (e) => ({
    type: "mutation",
    target: e.target,
    operation: e.operation,
  }),
  invocation: (e) => {
    const invocation: Extract<Effect, { type: "invocation" }> = {
      type: "invocation",
      callee: e.callee,
      ...e.links,
      args: e.args,
      async: e.async,
    };
    if (e.preconditions !== undefined && e.preconditions.length > 0) {
      invocation.preconditions = e.preconditions.map(rawConditionToPredicate);
    }
    if (e.caughtBy !== undefined && e.caughtBy.length > 0) {
      invocation.caughtBy = [e.caughtBy];
    }
    return invocation;
  },
  emission: (e) => ({ type: "emission", event: e.event }),
  stateChange: (e) => ({ type: "stateChange", variable: e.variable }),
};

export function effectToIR(effect: RawEffect): Effect {
  const converted = (effectConverters[effect.type] as (e: RawEffect) => Effect)(
    effect,
  );
  return effect.location === undefined
    ? converted
    : { ...converted, location: effect.location };
}

export function paramToInput(param: RawParameter): Input {
  return {
    type: "parameter",
    name: param.name,
    position: param.position,
    role: param.role,
    ...(param.field === undefined ? {} : { field: param.field }),
    shape: param.typeText ? { type: "ref", name: param.typeText } : null,
    ...(param.default === undefined ? {} : { default: param.default }),
  };
}

function bindingFromOf(raw: RawBindingFrom): BindingFrom {
  return {
    ...(raw.method === undefined ? {} : { method: raw.method }),
    ...(raw.host === undefined ? {} : { host: raw.host }),
    ...(raw.when === undefined
      ? {}
      : { when: raw.when.map(rawConditionToPredicate) }),
  };
}

export {
  computeContentHash,
  computeDistHashFrom,
  createAdapterStamp,
  extractionConfigStamp,
  projectFileStamp,
  runDigest,
} from "./adapterStamp.js";
export { isBuiltFile } from "./builtJavaScript.js";
export { createCacheLayer, ownersWhereWritten } from "./cache.js";
export { CACHE_BUDGET_ENV, DEFAULT_CACHE_BUDGET } from "./cacheEviction.js";
export {
  CACHE_DIR_ENV,
  type CachePlace,
  cachePlaceFor,
  chosenCacheRoot,
  extractionCacheDirFor,
  liveRecordFor,
  type MapFolder,
  mapFolderFor,
  repeatCacheIsOff,
} from "./cacheLocation.js";
export { storedPathsOfFolder, storedPathsOfRun } from "./cachePaths.js";
export { earliestFileTime, stampMayMissAWrite } from "./cacheStamps.js";
export { createCodeHasher, processCodeHasher } from "./codeHash.js";
export {
  type BindingPack,
  bindingOfDiscoveredUnit,
  functionCallBindingOfDiscoveredUnit,
  type StatedBoundary,
} from "./discoveredUnitBinding.js";
export { existingAmong } from "./existingAmong.js";
export {
  buildUngatedExtractionReport,
  createPackTallies,
  emptyTally,
  packRecognizers,
  recordPackFailure,
  runPackHook,
  runPackRecognizer,
  summaryCountsByPack,
  tallyUnit,
} from "./extractionReport.js";
export {
  argumentsLeftAloneBy,
  declaredMatchOf,
  generatedFileLibrary,
  nameForClass,
  pooledWords,
  stampClaimMetadata,
} from "./framework.js";
export { type HandlerNotFound, handlersNotFound } from "./handlersNotFound.js";
export { makeIgnoredDirectory } from "./ignoredDirectory.js";
export {
  type PackageLookups,
  type PackagesFound,
  packageNameIn,
  packagesFound,
} from "./installedPackages.js";
export { KeptParses } from "./keptParses.js";
export {
  type KeyedRead,
  type KeyedReading,
  keyedReads,
  type PlacedField,
  type PlacedFields,
} from "./keyedReads.js";
export {
  linkOutOnTheWayTo,
  obstacleOnTheWay,
  wouldBeInRepositoryOf,
} from "./linkedFolders.js";
export { byOrigin, lastValueWins } from "./ops.js";
export { type PackageEntry, packageEntriesOf } from "./packageEntries.js";
export {
  describeMissingPath,
  describeTsconfigProblem,
  distinctTsconfigProblems,
  evaluatePackHealth,
  formatPackHealth,
  leftOutCheck,
  packConfigCheck,
  packGradients,
  packPathCheck,
  tsconfigCheck,
} from "./packHealth.js";
export {
  filesOfOneProject,
  isProjectSourcePath,
  isTestPath,
  PROJECT_WALK_DEPTH,
  sourceOfBundle,
  TEST_DIRECTORIES,
} from "./projectSourcePaths.js";
export {
  type ManifestUnread,
  NOTHING_UNREAD,
  type RegistrationUnread,
  type RunUnread,
  runUnreadOf,
  type SkippedFile,
  skippedFile,
  type UnreadFunction,
  unreadFunction,
  withFoldersSkipped,
} from "./runUnread.js";
export {
  placesInTrees,
  type ReadsPlace,
  rawConditionOf,
  type TestedAt,
  testedAt,
  withPlaceOf,
} from "./sameTest.js";
export {
  type SettledCondition,
  withSettledCondition,
} from "./settledConditions.js";
export {
  askedAhead,
  FileNotOpened,
  SkippedFiles,
  withoutFailedFiles,
} from "./skippedFiles.js";
export { isSkippedDirectory, SKIP_DIRECTORIES } from "./skippedFolders.js";
export { sourceExcerpt } from "./sourceExcerpt.js";
export { copyOfSummary } from "./summaryCopy.js";
export { isGone, isRefusal, machineRanOut } from "./systemErrors.js";
export { createTimer, noopTimer } from "./timing.js";
export { wholeRun } from "./wholeRun.js";
export {
  canRunBefore,
  resolvedFieldWrites,
  withoutFieldsSetBefore,
} from "./writtenFields.js";

export type {
  AdapterCodeStamp,
  AdapterStamp,
  ExtractionConfig,
} from "./adapterStamp.js";
export type {
  CacheAttribution,
  CacheDiagnostic,
  CacheInput,
  CacheLayer,
  CacheListeners,
  CacheLookup,
  OnFilesRead,
  OnStoredRun,
  PartialPlan,
  RootRecord,
  StoredRun,
  UnitRecord,
  UnwalkedFileRecord,
} from "./cache.js";
export type { CodeHasher } from "./codeHash.js";
export type {
  EmptyStage,
  ExtractionReport,
  PackFailure,
  PackFunnel,
  PackHookSite,
  PackRecognizer,
  PackTally,
} from "./extractionReport.js";
export type {
  AllOf,
  AnyOf,
  ArgumentRead,
  AsCallFollowing,
  AstCapableOps,
  AstCapableValueOps,
  ByOrigin,
  CallbackParameter,
  CallFork,
  CallForks,
  CallOps,
  CallScope,
  CallsAndOptions,
  ClassOps,
  ClassValueOps,
  Comparison,
  ConstructedFrom,
  Declaration,
  DeclaredBy,
  Decoded,
  DecoratedDefinition,
  Decorator,
  ElementAttribute,
  ElementOps,
  Encoded,
  FactRows,
  FactSource,
  FieldCall,
  FieldReading,
  FilesRun,
  FilledRead,
  Global,
  HandedBy,
  HandedIn,
  Imported,
  Inheriting,
  Inherits,
  ListedEntry,
  ListedValues,
  Loop,
  MarkedFunction,
  ModuleMember,
  ModuleMemberName,
  ModuleOps,
  OpsCarrier,
  PairArg,
  PassedTo,
  ReadFilledIn,
  ReadOff,
  ReadOps,
  ReadOpsCarrier,
  ReceiverOrigin,
  ReturnedBy,
  RuntimeObject,
  Spelled,
  Splats,
  StatedSlot,
  SubUnitOpsCarrier,
  Typed,
  UnsettledName,
  UrlTarget,
  ValueAt,
  ValueEntry,
  ValueForm,
  ValueOps,
  ValueRead,
} from "./ops.js";
export type {
  HealthCheck,
  HealthViolation,
  PackConfigNeed,
  PackGradient,
  PackPathMissing,
  TsconfigProblem,
} from "./packHealth.js";
export type { Timer, TimingReport } from "./timing.js";
export type {
  WholeRun,
  WholeRunCacheOptions,
  WholeRunInput,
} from "./wholeRun.js";
export type {
  FieldWrite,
  RawFieldWrite,
  UnitSyntax,
} from "./writtenFields.js";
