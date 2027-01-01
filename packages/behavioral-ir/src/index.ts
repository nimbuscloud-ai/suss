/**
 * @suss/behavioral-ir: the types, schemas, and helpers for the
 * behavioral summary format.
 *
 * The zod schemas are the source of truth, and the types here are
 * derived from them with `z.infer`, so nothing is kept in sync by hand.
 * The schemas are not public API. A consumer gets the types, plus
 * `parseSummary` and `parseSummaries` for validation at run time. Code
 * that needs to compose at the zod level can import the schema module
 * by its internal path, with no promise that the path stays stable.
 */

import { withoutHelperTests } from "./helperTests.js";
import { normalizeLegacyArray, normalizeLegacySummary } from "./legacy.js";
import {
  BehavioralSummaryArraySchema,
  BehavioralSummarySchema,
  type BindingFromSchema,
  type BoundaryAspectSchema,
  type CodeUnitIdentitySchema,
  type CodeUnitKindSchema,
  type ComparisonOpSchema,
  type DerivationSchema,
  type EffectSchema,
  type FindingCauseKindSchema,
  type FindingCauseSchema,
  type FindingConfidenceSchema,
  FindingKindSchema,
  type FindingMissingSchema,
  type FindingSchema,
  type FindingSeveritySchema,
  type FindingSideSchema,
  type GapSchema,
  type InputSchema,
  type LiteralSchema,
  type OpaqueReasonSchema,
  type OutputSchema,
  type PredicateSchema,
  type ProvenanceEntrySchema,
  type ProvenanceSlotSchema,
  type RenderNodeSchema,
  RunFindingKindSchema,
  type RunFindingSchema,
  type SummaryDiffSchema,
  type TransitionSchema,
  type UnreachableSchema,
  type UnreadReasonSchema,
  type ValueRefSchema,
} from "./schemas.js";
import { disambiguateSummaryIds } from "./summaryId.js";

import type { z } from "zod";

// Shared IR primitives are defined in @suss/ir-core and re-exported here,
// so consumers can keep importing them from @suss/behavioral-ir.
export {
  type BoundaryName,
  bindingIs,
  boundaryKey,
  boundaryLabel,
  boundaryNameString,
  type Deployment,
  type DispatchTable,
  dispatchByType,
  displayLabel,
  ecsContainerInstanceName,
  exchangesHttpResponses,
  fixedTextLength,
  formatChannel,
  functionCallBinding,
  graphqlOperationBinding,
  graphqlResolverBinding,
  groundBinding,
  hasNameHole,
  ioBinding,
  isGraphqlOperationBinding,
  isModuleName,
  isUnsettledJob,
  leavesTheProcess,
  MAX_SHAPE_DEPTH,
  MESSAGE_BUS_TRAITS,
  messageBusBinding,
  metricBinding,
  moduleExportBinding,
  type NamePart,
  NOTHING_DEPLOYED,
  namedBinding,
  namePatternFromSub,
  namePatternKey,
  nameReference,
  namesAgree,
  namesNothing,
  PLATFORM_INJECTED_ENV_VARS,
  PLATFORM_READ_ENV_VARS,
  packageExportBinding,
  parseBoundaryName,
  parseHandler,
  pathsEndingIn,
  pathsForAnyValueOf,
  pathsUnder,
  patternFilledIn,
  patternHole,
  type Reference,
  type Relation,
  RelationSchema,
  RPC_TRANSPORTS,
  rangedHole,
  referenceFromName,
  referenceName,
  referenceOf,
  referencesInPattern,
  resourceNameIn,
  restBinding,
  routePathAdmits,
  routePathsMeet,
  rpcBinding,
  rpcIdentityKey,
  rpcNamesMeet,
  runtimeConfigBinding,
  semconvAttributes,
  setPiece,
  storageBinding,
  TEST_TITLE_SEPARATOR,
  testUnitName,
  unitIdentityKey,
  unitInvocationBinding,
  withChildShapes,
  withDefinitionsInlined,
  withinScope,
  withoutOwnHost,
  withRewrittenPaths,
} from "@suss/ir-core";

export {
  type BodyPlacements,
  CallTargets,
  type DeclaredAt,
  declarationKey,
  linkCallsToSummaries,
  type ParameterCall,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  placeReceiverClasses,
  placeReceivers,
  type ReceiverClass,
  ReceiverClasses,
  type ReceiverOf,
  recordParameterGaps,
  sameDeclarations,
  TargetPlacements,
} from "./callLinks.js";
export { excludeEachOther, leftToTest } from "./conditionLogic.js";
export {
  type BoundaryCall,
  type BoundaryGuard,
  boundaryCalls,
  boundaryGuardsOf,
  type EmptyValue,
  emptyValuesMatched,
  type GuardSubject,
  guardSubject,
  type Polarity,
  polarityOf,
  truthTestSubject,
} from "./conditions.js";
export {
  formatCondition,
  formatConditions,
  formatRef,
  onOneLine,
} from "./conditionText.js";
export { dropIdleReceivers, withConstructions } from "./constructions.js";
export { sameUnit, withDeclaredDelivery } from "./declaredDelivery.js";
export {
  deploymentOf,
  parameterNamed,
  type SummaryDeployment,
  variableAsked,
} from "./deployment/deployedNames.js";
export {
  type DeployedRef,
  deployedRefs,
} from "./deployment/deployedRefs.js";
export {
  type DeployedValue,
  deployedValues,
} from "./deployment/deployedValues.js";
export {
  type DeploymentScope,
  deploymentScope,
  type RuntimeScope,
} from "./deployment/deploymentScope.js";
export {
  buildModuleGraph,
  entryClosure,
  entryFileAmong,
  type ModuleGraph,
} from "./deployment/entryClosure.js";
export {
  isRuntimeConfigProvider,
  type PlacedRuntime,
  type Placement,
  placeDeclared,
  placeRuntimes,
} from "./deployment/placement.js";
export {
  contestedFiles,
  inScopeDirectory,
  readCodeScope,
  runsIn,
  type UnitScope,
  type UnitsByFile,
  unitsByFile,
} from "./deployment/unitScope.js";
export {
  effectKey,
  foldRepeatedEffects,
  normalizeCalleeText,
  stableJson,
} from "./effectIdentity.js";
export { helperTesting, ownConditions } from "./helperTests.js";
export {
  alreadyHidden,
  beforeHiding,
  hideSecrets,
  hideSecretsInRecord,
  markCopy,
  recordFromCache,
} from "./hiddenSummaries.js";
export { hideSecretsInText } from "./hiddenText.js";
export {
  HIDDEN_VALUE,
  hideConnectionSecrets,
  hideUrlSecrets,
  isSecretName,
  looksLikeSecret,
} from "./hiddenValues.js";
export { normalizeLegacySummary, SUMMARY_SCHEMA_VERSION } from "./legacy.js";
export {
  type CodeScopeMetadata,
  declaredEnvVars,
  type EnvVarSource,
  type GraphqlContractProvenance,
  type GraphqlDeclaredContract,
  type GraphqlMetadata,
  GraphqlMetadataSchema,
  type HelperTests,
  type HttpContractProvenance,
  type HttpDeclaredContract,
  type HttpMetadata,
  HttpMetadataSchema,
  type LibraryEnvReads,
  type MessageBusMetadata,
  MessageBusMetadataSchema,
  type MetricAccumulation,
  MetricAccumulationSchema,
  type MetricContractMetadata,
  type MetricReadingMetadata,
  type MetricValueShape,
  MetricValueShapeSchema,
  type MountMetadata,
  type ProcessMetadata,
  type ReactMetadata,
  type RejectionReach,
  type RequestRouteReads,
  type RequestSectionSpelling,
  type RequestSpellingMetadata,
  RequestSpellingMetadataSchema,
  type RoutingMetadata,
  RoutingMetadataSchema,
  type RpcFieldSpelling,
  RpcFieldSpellingSchema,
  type RpcMetadata,
  RpcMetadataSchema,
  type RpcStreaming,
  RpcStreamingSchema,
  type RuntimeContractMetadata,
  RuntimeContractMetadataSchema,
  readCodeScopeMetadata,
  readGraphqlMetadata,
  readHttpMetadata,
  readLibraryEnvReads,
  readMessageBusMetadata,
  readMetricContractMetadata,
  readMetricReadingMetadata,
  readModuleImports,
  readMountMetadata,
  readProcessMetadata,
  readReactMetadata,
  readRequestSpellingMetadata,
  readRoutingMetadata,
  readRuntimeContractMetadata,
  readServedBesideMetadata,
  readSourceDocumentMetadata,
  readStorageContractMetadata,
  readStorybookMetadata,
  readTestMetadata,
  readUnsettledKeys,
  readWrapperMetadata,
  type ServedBesideEntry,
  type ServedBesideMetadata,
  ServedBesideMetadataSchema,
  type SourceDocumentMetadata,
  SourceDocumentMetadataSchema,
  type StorageContractMetadata,
  type StorybookMetadata,
  type TestMetadata,
  TestMetadataSchema,
  type TestMock,
  type UnreadWrapper,
  type UnsettledKey,
  type UnsettledKeys,
  type WrapperMetadata,
  type WrapperReference,
  withAppliedWrappers,
  withCodeScopeWorkspace,
  withGraphqlMetadata,
  withHttpMetadata,
  withMessageBusMetadata,
  withMountMetadata,
  withRequestSpellingMetadata,
  withRoutingMetadata,
  withRpcMetadata,
  withRuntimeContractMetadata,
  withServedBesideMetadata,
  withSourceDocumentMetadata,
  withTestMetadata,
  withWrapperMetadata,
} from "./metadata.js";
export {
  copesWithout,
  fieldsWithDefault,
  isOptionalShape,
  neededKeys,
  needsNothingOf,
  optionalShape,
  shapeWhereSent,
} from "./neededReads.js";
export {
  eitherInputs,
  readRefusedInputs,
  refusedFor,
  UNREAD_INPUT,
} from "./refusedInputs.js";
export {
  goesThroughRelation,
  type Interaction,
  interactionDetail,
  OWN_BINDING,
  relationsOf,
} from "./relations.js";
export {
  type DocumentLabelParts,
  type FlowRequest,
  namesDocumentByFileName,
  nestedDocumentLabel,
  parseDocumentLabel,
  type RouterMatchSelector,
  type RouterSelection,
  type RoutingMatchCondition,
  type RoutingMatchRecord,
  rootDocumentLabel,
} from "./routing.js";
export { nameAtEndOf } from "./secretCalls.js";
export {
  namesSecret,
  returnsSecret,
  secretsUnder,
  withSecrets,
} from "./secretsRead.js";
export {
  DEFAULT_BODY_ACCESSORS,
  DEFAULT_STATUS_ACCESSORS,
  DEFAULT_SUCCESS_ACCESSORS,
  predicateRefs,
  readsThroughBody,
  refEndsInMember,
  replacePredicateRefs,
  type StatusBounds,
  type StatusMembers,
  statusMembersOf,
  statusRangesTested,
  statusWithin,
  testsStatus,
} from "./statusTests.js";
export {
  disambiguateSummaryIds,
  fileReference,
  originalIdOf,
  referencedFile,
  referencedFileKey,
  renderTargetKey,
  type SummaryIdParts,
  sameProject,
  settlingSuffix,
  summaryFileKey,
  summaryIdentifier,
  summaryIdFromParts,
  unsettledSummaryId,
  type WrittenFunction,
  writeOrdinals,
} from "./summaryId.js";
export { isTestFile } from "./testFiles.js";
export {
  StopList,
  type UnfollowedCall,
  type UnfollowedReason,
  unfollowedCallGap,
  worthRecording,
} from "./unfollowedCall.js";
export {
  distinctUnreadParts,
  distinctUnreadSides,
  type JavaScriptLeftOut,
  type JavaScriptRead,
  type LoadedFilesLeftOut,
  type PackConfigNeed,
  type PackPathMissing,
  type ServingFile,
  type SourceOutsideProjects,
  type TsconfigProblem,
  type UnreadKind,
  type UnreadNote,
  UnreadNoteSchema,
  type UnreadPart,
  type UnreadPartOf,
  UnreadPartSchema,
  type UnreadRecord,
  type UnreadSide,
  UnreadSideSchema,
  unreadPartsOfNote,
} from "./unread/unreadRecord.js";
export {
  describeJavaScriptLeftOut,
  describeJavaScriptRead,
  describeLoadedFilesLeftOut,
  describeMissingPath,
  describeSourceOutside,
  describeTsconfigProblem,
  isJavaScriptReadLine,
  isLeftOutWorthSaying,
  isOutsideWorthSaying,
  isPartOfTheApp,
  isUnreadShown,
  UNREAD_FINDING_WORDS,
  UNREAD_FORMATS,
  UNREAD_WORDS,
  type UnreadFindingWords,
  type UnreadWords,
  unreadClause,
  unreadLine,
  unreadWords,
} from "./unread/unreadWords.js";
export {
  registrationConditions,
  type WrapperIndex,
  wrapperChain,
  wrapperFor,
  wrapperIndex,
  wrapperOutcomesFor,
  wrappersAround,
} from "./wrapperChain.js";

export type {
  BoundaryBinding,
  ConfidenceInfo,
  ConfidenceLevel,
  ConfidenceSource,
  Corroboration,
  DeployableUnit,
  FunctionCallSemantics,
  GraphqlOperationSemantics,
  GraphqlResolverSemantics,
  MessageBusSemantics,
  MessageBusTechnology,
  MetricSemantics,
  RestSemantics,
  RpcSemantics,
  RpcTransport,
  RuntimeConfigSemantics,
  Semantics,
  SourceLocation,
  StorageSemantics,
  TypeShape,
  UnitInvocationSemantics,
} from "@suss/ir-core";
export type {
  CatchClause,
  CaughtBy,
  CaughtClasses,
  ClassLibraries,
  ClassTest,
  ExceptionClass,
  HandedError,
  RaisedAgain,
  RaisedClass,
  UnreadSubclasses,
} from "./caughtBy.js";
export type {
  LibraryMayAlso,
  LibraryOutcomes,
  LibraryRefusalRead,
} from "./libraryWrapper.js";

// ---------------------------------------------------------------------------
// Derived types
// ---------------------------------------------------------------------------

export type CodeUnitKind = z.infer<typeof CodeUnitKindSchema>;
export type ComparisonOp = z.infer<typeof ComparisonOpSchema>;
export type OpaqueReason = z.infer<typeof OpaqueReasonSchema>;
export type UnreadReason = z.infer<typeof UnreadReasonSchema>;
export type FindingKind = z.infer<typeof FindingKindSchema>;

/**
 * Every behavioral finding kind as a runtime value, for code that
 * checks kind names a user wrote, such as `.sussignore` rules, without
 * importing the schema module.
 */
export const FINDING_KINDS: readonly FindingKind[] = FindingKindSchema.options;
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;
export type RunFindingKind = z.infer<typeof RunFindingKindSchema>;
export type RunFinding = z.infer<typeof RunFindingSchema>;

/** Every run-level finding kind, as runtime values. See FINDING_KINDS. */
export const RUN_FINDING_KINDS: readonly RunFindingKind[] =
  RunFindingKindSchema.options;
export type BoundaryAspect = z.infer<typeof BoundaryAspectSchema>;

export type CodeUnitIdentity = z.infer<typeof CodeUnitIdentitySchema>;

export type Literal = z.infer<typeof LiteralSchema>;
export type Derivation = z.infer<typeof DerivationSchema>;
export type ValueRef = z.infer<typeof ValueRefSchema>;
export type Predicate = z.infer<typeof PredicateSchema>;

export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
export type Effect = z.infer<typeof EffectSchema>;
export type RenderNode = z.infer<typeof RenderNodeSchema>;

export type Transition = z.infer<typeof TransitionSchema>;
export type Unreachable = z.infer<typeof UnreachableSchema>;
export type ProvenanceSlot = z.infer<typeof ProvenanceSlotSchema>;
export type ProvenanceEntry = z.infer<typeof ProvenanceEntrySchema>;
export type Gap = z.infer<typeof GapSchema>;
export type BindingFrom = z.infer<typeof BindingFromSchema>;
export type BehavioralSummary = z.infer<typeof BehavioralSummarySchema>;
export type SummaryDiff = z.infer<typeof SummaryDiffSchema>;

export type FindingSide = z.infer<typeof FindingSideSchema>;
export type FindingMissing = z.infer<typeof FindingMissingSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type FindingConfidence = z.infer<typeof FindingConfidenceSchema>;
export type FindingCause = z.infer<typeof FindingCauseSchema>;
export type FindingCauseKind = z.infer<typeof FindingCauseKindSchema>;

// ---------------------------------------------------------------------------
// Naming a summary
// ---------------------------------------------------------------------------

declare const SummaryRefBrand: unique symbol;

/** The `file::name` reference, with `summaryRef` its only constructor. */
export type SummaryRef = string & { readonly [SummaryRefBrand]: "summaryRef" };

/**
 * Refer to a summary the way a finding does.
 *
 * The string is read as well as printed: the checker deduplicates
 * findings by it, and a `.sussignore` rule matches against it. Both
 * have to agree on the separator and the two fields, so this function
 * builds the string and no caller writes the template literal.
 *
 * It uses file and name, and not `identity.id`, on purpose. A rule
 * someone already wrote has to keep matching, and an id includes the
 * workspace, which changes the string for most projects. Code that
 * follows a link uses `identity.id` and `effect.summary` instead.
 */
export function summaryRef(summary: BehavioralSummary): SummaryRef {
  return `${summary.location.file}::${summary.identity.name}` as SummaryRef;
}

// ---------------------------------------------------------------------------
// Catch entry
// ---------------------------------------------------------------------------

/**
 * The source text a path engine writes on the condition that marks a
 * branch reached by an exception. It is the same in every language so
 * transition ids stay stable, and checks call `isCatchEntry` so the
 * string is written once.
 */
export const CATCH_ENTRY_TEXT = "catch";

/** Whether this condition says the branch was reached by an exception. */
export function isCatchEntry(predicate: Predicate): boolean {
  return (
    predicate.type === "opaque" && predicate.sourceText === CATCH_ENTRY_TEXT
  );
}

// ---------------------------------------------------------------------------
// Boundary role (provider vs consumer)
// ---------------------------------------------------------------------------

/**
 * The role a code unit plays at a boundary. `BOUNDARY_ROLE` is a Record
 * over every kind, so adding a kind without a role fails to compile.
 */
export type BoundaryRole = "provider" | "consumer";

export const BOUNDARY_ROLE: Record<CodeUnitKind, BoundaryRole> = {
  handler: "provider",
  loader: "provider",
  action: "provider",
  middleware: "provider",
  resolver: "provider",
  worker: "provider",
  component: "provider",
  hook: "provider",
  library: "provider",
  client: "consumer",
  consumer: "consumer",
  caller: "consumer",
  "module-init": "consumer",
  "scheduled-callback": "consumer",
  test: "consumer",
};

// ---------------------------------------------------------------------------
// Parsing entry points
// ---------------------------------------------------------------------------

/**
 * Validate and return a single summary, throwing on failure. Use this at
 * boundaries where invalid data should halt processing (CLI loading from
 * disk). Version-1 artifacts are normalized first, so summaries written
 * by 0.3.x keep parsing.
 */
export function parseSummary(input: unknown): BehavioralSummary {
  return BehavioralSummarySchema.parse(normalizeLegacySummary(input));
}

export function safeParseSummary(
  input: unknown,
): z.ZodSafeParseResult<BehavioralSummary> {
  return BehavioralSummarySchema.safeParse(normalizeLegacySummary(input));
}

/**
 * Validate and return an array of summaries. Throws if the input is not
 * an array, or any element fails validation. Use `safeParseSummaries`
 * for non-throwing behavior.
 */
export function parseSummaries(input: unknown): BehavioralSummary[] {
  const { value, anyIdBackfilled } = normalizeLegacyArray(input);
  const parsed = BehavioralSummaryArraySchema.parse(value);
  if (anyIdBackfilled) {
    disambiguateSummaryIds(parsed);
  }
  return parsed;
}

export function safeParseSummaries(
  input: unknown,
): z.ZodSafeParseResult<BehavioralSummary[]> {
  const { value, anyIdBackfilled } = normalizeLegacyArray(input);
  const result = BehavioralSummaryArraySchema.safeParse(value);
  if (result.success && anyIdBackfilled) {
    disambiguateSummaryIds(result.data);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

/**
 * A transition as what it does. Where it is in the file is left out.
 *
 * Adding a comment above a handler moves every offset in it and does
 * not change how it behaves. A diff that reports that move says a route
 * changed when it did not, and anybody gating a review on the diff
 * learns to ignore it.
 */
function behaviourOf(t: Transition): string {
  const { location: _location, ...behaviour } = withoutHelperTests(t);
  return JSON.stringify({ ...behaviour, effects: unplaced(t.effects) });
}

/**
 * The effects as what they do. The lines each was written on are left out.
 * So is how many types a value may be, which can move while the call still
 * runs one of the same functions.
 */
function unplaced(effects: readonly Effect[]): Effect[] {
  return effects.map((effect) => {
    const {
      location: _location,
      receiverTypes: _receiverTypes,
      ...rest
    } = effect as Effect & { receiverTypes?: number };
    return rest as Effect;
  });
}

/**
 * What a transition produces, with the guard that reaches it left out.
 *
 * A transition's id includes a hash of its conditions, so adding a guard
 * in front of a branch gives that branch a new id. Matched by id alone,
 * the diff would then say the branch was removed and an identical one
 * added, which looks like a no-op. Pairing a removed and an added
 * transition that produce the same thing reports the guard change as a
 * single change.
 */
function outcomeOf(t: Transition): string {
  const {
    id: _id,
    location: _location,
    conditions: _conditions,
    isDefault: _isDefault,
    ...outcome
  } = withoutHelperTests(t);
  return JSON.stringify({ ...outcome, effects: unplaced(t.effects) });
}

function pairGuardChanges(
  removed: Transition[],
  added: Transition[],
): {
  removed: Transition[];
  added: Transition[];
  changed: Array<{ before: Transition; after: Transition }>;
} {
  const unmatchedAdded = [...added];
  const stillRemoved: Transition[] = [];
  const changed: Array<{ before: Transition; after: Transition }> = [];

  for (const beforeT of removed) {
    const outcome = outcomeOf(beforeT);
    const index = unmatchedAdded.findIndex((t) => outcomeOf(t) === outcome);
    if (index === -1) {
      stillRemoved.push(beforeT);
      continue;
    }

    const [afterT] = unmatchedAdded.splice(index, 1);
    changed.push({ before: beforeT, after: afterT });
  }

  return { removed: stillRemoved, added: unmatchedAdded, changed };
}

export function diffSummaries(
  before: BehavioralSummary,
  after: BehavioralSummary,
): SummaryDiff {
  const beforeById = new Map(before.transitions.map((t) => [t.id, t]));
  const afterById = new Map(after.transitions.map((t) => [t.id, t]));

  const addedById: Transition[] = [];
  const removedById: Transition[] = [];
  const changedTransitions: Array<{ before: Transition; after: Transition }> =
    [];

  for (const [id, afterT] of afterById) {
    if (!beforeById.has(id)) {
      addedById.push(afterT);
    }
  }

  for (const [id, beforeT] of beforeById) {
    const afterT = afterById.get(id);
    if (!afterT) {
      removedById.push(beforeT);
    } else if (behaviourOf(beforeT) !== behaviourOf(afterT)) {
      changedTransitions.push({ before: beforeT, after: afterT });
    }
  }

  const paired = pairGuardChanges(removedById, addedById);

  return {
    addedTransitions: paired.added,
    removedTransitions: paired.removed,
    changedTransitions: [...changedTransitions, ...paired.changed],
  };
}

// ---------------------------------------------------------------------------
// Predicate interpretation
// ---------------------------------------------------------------------------

export {
  type EvalValue,
  evalConditions,
  evalPredicate,
  evalValueRef,
  type InterpretEnv,
  type Tri,
  triAnd,
  triOr,
} from "./interpret.js";

// ---------------------------------------------------------------------------
// What a unit reads off the value it was handed
// ---------------------------------------------------------------------------

export {
  boundaryInputPathOf,
  boundaryInputReads,
  boundarySourcePathOf,
  type CarriesPayload,
  type ComparisonResult,
  carriesPayloadFor,
  checkReceivedInput,
  compareSupplied,
  formatPath,
  isTheMessageParameter,
  messageBodyReadSet,
  type ReadSet,
  type ReadSetResult,
  readPathOf,
  readSetOf,
  readsBesideTheRequest,
  type StandDown,
} from "./receive/inputContract.js";
export { servingMethods } from "./receive/requestMethod.js";
