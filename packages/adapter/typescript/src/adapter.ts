/**
 * The whole extraction, from a tsconfig to a set of behavioral
 * summaries. `createTypeScriptAdapter` is what a caller uses;
 * everything else here is a stage of the run it drives.
 *
 * A run loads the project, asks each pack which files it cares about,
 * discovers units in those files, walks each unit's body for terminals
 * and effects, works out the boundary the unit is on, and assembles a
 * summary. Several passes then run over the finished set: mount
 * prefixes, module-load behavior, the reachable closure, rethrow
 * sources, wrapper expansion, sub-units, and naming. The adapter owns
 * what TypeScript and ECMAScript define; what a call means to a
 * framework or a runtime belongs to a pack.
 */

import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  type BindingElement,
  type CallExpression,
  Node,
  type ParameterDeclaration,
  type Project,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

import {
  graphqlOperationBinding,
  packageExportBinding,
  readGraphqlMetadata,
  readSourceDocumentMetadata,
  restBinding,
  withGraphqlMetadata,
  withSourceDocumentMetadata,
} from "@suss/behavioral-ir";
import { isSameOrUnder } from "@suss/behavioral-ir/files";
import { Database } from "@suss/datalog";
import {
  type AccessRecognizer,
  assembleSummary,
  type BindingExtraction,
  bindingOfDiscoveredUnit,
  type CacheAttribution,
  type CacheDiagnostic,
  type CacheInput,
  type CacheLayer,
  type CacheListeners,
  type ContentTypeWritePattern,
  claimBinding,
  commonDirectoryOf,
  composeUnits,
  createCacheLayer,
  type DeclaredModule,
  type DiscoveredSubUnit,
  type DiscoveredSubUnitParent,
  type DiscoveryPattern,
  type ExtractorOptions,
  extractionCacheDirFor,
  extractionConfigStamp,
  type ForkArm,
  functionCallBindingOfDiscoveredUnit,
  handlersNotFound,
  type InputMappingPattern,
  type InvocationRecognizer,
  type LanguageAdapter,
  libraryEnvReadMarkers,
  type ManifestUnread,
  mergeReadShapes,
  type PackRecognizer,
  type ParameterAddress,
  type PartialPlan,
  type PatternPack,
  packRecognizers,
  type RawBranch,
  type RawCodeStructure,
  type RawCondition,
  type RawDependencyCall,
  type RawParameter,
  type RequestClaim,
  type RequestRead,
  type ResponsePropertyMapping,
  type ResponsePropertyMeaning,
  type RootRecord,
  type RunUnread,
  requestBindingFrom,
  requestFieldsOf,
  runDigest,
  runPackHook,
  runRootOf,
  runtimeEnvReadMarkers,
  runUnreadOf,
  type SettledModule,
  type SkippedFile,
  SkippedFiles,
  type StatusWritePattern,
  type SubUnitOpsCarrier,
  sendsResponses,
  stampClaimMetadata,
  stampModuleImports,
  stampModules,
  storedPathsOfFolder,
  storedPathsOfRun,
  type TerminalPattern,
  type UnreadSendPattern,
  type UnwalkedFileRecord,
  type WrapperFunctionShape,
  withFoldersSkipped,
} from "@suss/extractor";
import { environmentPartsUnder, joinedPath } from "@suss/recognize";
import {
  ABSENT_FIELD,
  type FieldReading,
  force,
  hostOf,
  pathIsOnlyHoles,
  readField,
  requestUrlOf,
  statedRequestPath,
  textsWithFallback,
  type Value,
} from "@suss/values";

import { bodyContentOf, extractRawBranches } from "./assembly.js";
import { noteRecognizerPack } from "./bodyWalks.js";
import { pinAutomaticTypes } from "./bootstrap/automaticTypes.js";
import {
  admitListedFiles,
  createLazyProject,
  type DeepImportGraphs,
  filesUnder,
  loadImportGraphsDepthFirst,
  loadImportGraphsDepthFirstFromPaths,
  rememberResolvedImports,
} from "./bootstrap/lazyProjectInit.js";
import { shareLibraryFiles } from "./bootstrap/libraryFiles.js";
import { scopeFilesAsModules } from "./bootstrap/moduleScope.js";
import { packageLookupsIn } from "./bootstrap/packageLookups.js";
import {
  filesImportingThrough,
  importsPassedOn,
} from "./bootstrap/passedOn.js";
import { computePackApplicability } from "./bootstrap/preFilter.js";
import {
  importLookupsIn,
  programImportsOf,
  rememberProgramImports,
} from "./bootstrap/programImports.js";
import {
  folderSource,
  type ProjectSource,
  tsconfigSource,
} from "./bootstrap/projectSource.js";
import {
  emptyLoadedState,
  forgetEarlierRuns,
  noteRunRead,
  refreshLoadedProject,
} from "./bootstrap/refresh.js";
import {
  anyOpensNow,
  openProject,
  refusedFilesIn,
} from "./bootstrap/refusedFiles.js";
import {
  createSourceFileLookup,
  type SourceFileLookup,
} from "./bootstrap/sourceFileLookup.js";
import { SOURCE_SUFFIXES } from "./bootstrap/sourceFolders.js";
import { compilerSettingsText } from "./bootstrap/tsconfigFile.js";
import {
  clientResponseFieldsOfPack,
  clientResponseFieldsThroughWrapper,
  helperResultOf,
  keepsStatusArms,
  responseMembersOf,
  wrapperStatusPaths,
} from "./clientResponseFields.js";
import { readContract, readContractForClientCall } from "./contract.js";
import {
  createDependencySink,
  type DependencySink,
  fileWithCallers,
  type HandedInTo,
  listingOf,
  moduleSearchedFor,
  recordFileDependency,
  recordHandedIn,
  recordHelperMatch,
  recordHookThrow,
  recordUnitClaim,
  recordWrapperAnswer,
  reliesOnNothingHandedIn,
  withDependencySink,
} from "./depTracking.js";
import {
  buildExtractionReport,
  createPackTallies,
  type ExtractionReport,
  helpersUnmatchedIn,
  type PackTally,
} from "./diagnostics.js";
import { takesFile } from "./discovery/fileConvention.js";
import {
  routePathFromFile,
  routingDirectoryOf,
} from "./discovery/filenameRoute.js";
import { addFilesGivenRoutables } from "./discovery/filesGivenRoutables.js";
import { clientChosenAt } from "./discovery/graphqlCallClient.js";
import { stampGraphqlClientRefs } from "./discovery/graphqlClientConstruction.js";
import {
  buildProjectHelperIndex,
  DECLARE_HOOK,
  type ProjectHelperIndex,
} from "./discovery/helperIndex.js";
import {
  type ClientCallSite,
  type DiscoveredUnit,
  discoverUnits,
  unitDedupKey,
} from "./discovery/index.js";
import {
  buildMountPrefixIndex,
  type MountPrefixIndex,
} from "./discovery/mountPrefix.js";
import { findPluginApps, recordPluginApps } from "./discovery/pluginApps.js";
import { readRegisteringFiles } from "./discovery/registrationCall.js";
import { clientUnitName } from "./discovery/requestCalls.js";
import {
  expandRestWrapperCallers,
  parametersAsHoles,
  type ReadSink,
  type SinkReading,
  type WrapperCaller,
} from "./discovery/restWrapper.js";
import { type RouteCall, routeCallsByCall } from "./discovery/routeCalls.js";
import {
  type WrapperAnswer,
  wrapperAnswerFor,
  wrapperAnswersAgree,
} from "./discovery/wrapperAnswers.js";
import {
  buildWrapperIndex,
  type WrapperIndex,
} from "./discovery/wrapperIndex.js";
import {
  type EveryUnitDeclarations,
  everyUnitDeclarationsOf,
  NOTHING_IN_EVERY_UNIT,
} from "./everyUnit.js";
import { stampExitCodeFrom } from "./exitCode.js";
import {
  forgetReassignedNamesUnstated,
  nodeId,
  reassignedNamesUnstated,
} from "./facts/extract.js";
import { filesLoadedInLoops } from "./facts/folderLoads.js";
import { DIRS_HOOK } from "./facts/generatedModules.js";
import { loadedFilesLeftOutOf } from "./facts/loadedFilesLeftOut.js";
import { loadedFileOf, moduleLoadsOf } from "./facts/moduleLoads.js";
import { ResolutionStore } from "./facts/store.js";
import {
  createFileMiddlewareReader,
  type FileMiddlewareReader,
  type InFrontOfRoute,
} from "./fileMiddleware.js";
import { flagReads } from "./flagReads.js";
import { deriveGraphqlContract } from "./graphqlContract.js";
import { installedLibraryManifests } from "./installedLibraries.js";
import { endLineOf, lineRangeOf, startLineOf } from "./lines.js";
import { loadedSourceOf } from "./listedFiles.js";
import {
  forgetUnreadableExportFiles,
  noteUnreadableExports,
  unreadableExportFiles,
  warmExportChains,
} from "./moduleExports.js";
import { moduleInitSummary, unreadModuleInitSummary } from "./moduleInit.js";
import { moduleSurfacePack, settleTypeScriptModules } from "./moduleSurface.js";
import { resolvePackageExportsForProject } from "./packageExports.js";
import { enclosingParameterReads, parameterReads } from "./parameterReads.js";
import {
  addressAtRoles,
  contentTypeWritesAtRoles,
  earlierWritesAtRoles,
  responseTakenBy,
  rolePositionsOf,
  statusWritesAtRoles,
  terminalsAtRoles,
  terminalsWithResponseTaken,
} from "./parameterRoles.js";
import { platformRead, settlePlatforms } from "./platforms.js";
import { sourcesOfValues } from "./provenance.js";
import {
  forgetFunctionsUnread,
  functionsUnread,
  reportReadFailure,
} from "./readFailure.js";
import { createReferenceIndex } from "./referencedFiles.js";
import {
  createRejectionReader,
  filesImportingAny,
  type RejectionReader,
} from "./rejectionReach.js";
import { withRequestPathTests } from "./requestPathTests.js";
import {
  closureUnitRecords,
  type RecordedScan,
  type ScanRecord,
} from "./resolve/closureRecords.js";
import { runAccessRecognizersAtModuleScope } from "./resolve/invocationEffects.js";
import {
  type ClosureFacts,
  expandReachableClosure,
  functionAtKey,
  recognizerOnlyRoots,
  thrownStatusesOf,
} from "./resolve/reachableClosure.js";
import { enrichRethrows } from "./resolve/rethrowEnrichment.js";
import { sourceDeclarationsBehind } from "./resolve/sourceDeclaration.js";
import { typeOf } from "./resolve/typeOrigins.js";
import { unfollowedCallGap } from "./resolve/unfollowedCall.js";
import { withUnitCalls } from "./resolve/unitCalls.js";
import {
  bodyCalleesOf,
  type ResponseHandOffOptions,
} from "./responseHandOff.js";
import { runReadsOf, startRunAt } from "./runReads.js";
import {
  registrationsUnreadIn,
  type ServedBesideRun,
  stampServedBesideOn,
} from "./servedBeside.js";
import { addedDeclarationsIn, EVERY_FILE } from "./shapes/addedDeclarations.js";
import { withDefinitions } from "./shapes/definitions.js";
import {
  type ClientValueTests,
  collectClientResponseReads,
  placeOfHelperCall,
} from "./shapes/fieldAccesses.js";
import { stableTypeText } from "./shapes/typeText.js";
import { createTsSubUnitContext } from "./subUnitContext.js";
import {
  nameSummaries,
  workspaceNameFor,
  workspaceRootFor,
} from "./summaryIdentity.js";
import {
  setsJsonContentTypeInBody,
  withoutJsonTextBodies,
} from "./terminals/jsonContentType.js";
import { isOnParameter } from "./terminals/shared.js";
import {
  createTimer,
  noopTimer,
  type Timer,
  type TimingReport,
} from "./timing.js";
import { evaluatedValueUnder, parameterDefaults } from "./values/evaluator.js";
import { forkArmCondition } from "./values/forks.js";
import {
  computeAdapterPacksDigest,
  declineWhenRunFromSource,
  projectFileStamp,
} from "./version.js";
import { propertyTakenBy } from "./walk/bindingPattern.js";
import {
  type DescentBarriers,
  isDescentStop,
  NO_BARRIERS,
  withDescentStops,
} from "./walk/descent.js";
import { moduleFileOf } from "./walk/moduleSpecifier.js";
import { fileOfOffsetKey, offsetKeyOf } from "./walk/nodeKeys.js";
import {
  forEachDescendantOfKinds,
  statementsOfKind,
} from "./walk/rawDescent.js";
import { ordinalOf } from "./walk/writtenName.js";
import {
  expandWorkspacePatterns,
  workspaceExpansionStamp,
} from "./workspacePatterns.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  CodeUnitKind,
  Effect,
  Predicate,
  UnfollowedCall,
  ValueRef,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ProjectRead, TsconfigRead } from "./bootstrap/tsconfigRead.js";
import type { FunctionRoot } from "./conditions.js";
import type { RolePositions } from "./parameterRoles.js";
import type { ReachableCandidate } from "./resolve/functionBehind.js";
import type {
  AnchorCallsOf,
  OriginatesFrom,
} from "./resolve/invocationEffects.js";
import type { ResolveCallee } from "./terminals/helperResolution.js";

/** A name a destructured parameter binds, and the property of the argument it comes out of. */
interface BoundName {
  binding: BindingElement;
  role: string;
  /** Which field of that property it is, when the property is taken apart too. */
  field: string | undefined;
}

/**
 * The names a parameter's pattern binds, or null for a parameter that is
 * not destructured. A list has no properties, so a name one binds has
 * itself as its role.
 */
function namesBoundBy(nameNode: Node): BoundName[] | null {
  if (Node.isObjectBindingPattern(nameNode)) {
    return nameNode.getElements().flatMap((element) => {
      const role = bindingRole(element);
      return namesBoundUnder(element).map((name) => ({ ...name, role }));
    });
  }

  if (Node.isArrayBindingPattern(nameNode)) {
    return nameNode
      .getElements()
      .flatMap((element) =>
        Node.isBindingElement(element) ? namesBoundUnder(element) : [],
      )
      .map(({ binding }) => ({
        binding,
        role: binding.getName(),
        field: undefined,
      }));
  }

  return null;
}

/**
 * One input per property the handler binds, or one for the parameter
 * itself when it takes the object whole. A handler that writes
 * `{ params }` says it reads the path parameters; one that writes `args`
 * says nothing about which properties it reads, so the whole object is
 * the input.
 */
function objectParamInputs(
  param: ParameterDeclaration,
  position: number,
  mapping: Extract<InputMappingPattern, { type: "objectParam" }>,
): RawParameter[] {
  const boundNames = namesBoundBy(param.getNameNode());
  if (boundNames === null) {
    return [
      {
        name: param.getName(),
        position,
        role: mapping.wholeParamRole ?? "request",
        typeText: null,
      },
    ];
  }
  return boundNames.map(({ binding, role, field }) => {
    const name = binding.getName();
    // An element of a list is no property of the request, so a read of
    // it must not come out as a read of the list's own fields.
    return Node.isArrayBindingPattern(binding.getParent())
      ? { name, position, role: name, typeText: null }
      : {
          name,
          position,
          role: mapping.knownProperties[role] ?? role,
          ...(field === undefined ? {} : { field }),
          typeText: null,
        };
  });
}

function componentPropsParameters(
  param: ParameterDeclaration,
  mapping: Extract<InputMappingPattern, { type: "componentProps" }>,
): RawParameter[] {
  const nameNode = param.getNameNode();
  if (!Node.isObjectBindingPattern(nameNode)) {
    const type = typeOf(param, "printed");
    return [
      {
        name: param.getName(),
        position: mapping.paramPosition,
        role: mapping.wholeParamRole ?? "props",
        typeText: stableTypeText(type, param) || null,
      },
    ];
  }
  return (namesBoundBy(nameNode) ?? []).map(({ binding, role, field }) => {
    const typeText = stableTypeText(typeOf(binding, "printed"), binding);
    return {
      name: binding.getName(),
      position: mapping.paramPosition,
      role,
      ...(field === undefined ? {} : { field }),
      typeText: typeText.length > 0 ? typeText : null,
    };
  });
}

/**
 * The names a destructured prop binds. A prop destructured again,
 * `data: { menu, brand }`, binds `menu` and `brand`, each a field of the
 * `data` prop, and its reads come back under those names.
 */
function namesBoundUnder(
  element: BindingElement,
  field?: string,
): Array<{ binding: BindingElement; field: string | undefined }> {
  const inner = element.getNameNode();
  if (Node.isObjectBindingPattern(inner)) {
    return inner.getElements().flatMap((nested) => {
      const property =
        nested.getDotDotDotToken() === undefined
          ? bindingRole(nested)
          : undefined;
      return namesBoundUnder(nested, field ?? property);
    });
  }

  if (Node.isArrayBindingPattern(inner)) {
    return inner
      .getElements()
      .flatMap((nested) =>
        Node.isBindingElement(nested) ? namesBoundUnder(nested, field) : [],
      );
  }
  return [{ binding: element, field }];
}

/**
 * The name the caller passes, for a destructured binding's role. A
 * rename (`totalCount: _totalCount`) reads under the binding's name
 * while the boundary's word is the property's, and a rest binding
 * collects whatever was passed, so its role says so.
 */
function bindingRole(element: BindingElement): string {
  if (element.getDotDotDotToken() !== undefined) {
    return "rest";
  }
  return (
    propertyTakenBy(element) ??
    (element.getPropertyNameNode() ?? element.getNameNode()).getText()
  );
}

/** The parameters, each with the default the function writes for the name it binds. */
function withDefaults(
  parameters: RawParameter[],
  func: FunctionRoot,
  resolution: ResolutionStore | undefined,
): RawParameter[] {
  const defaults = parameterDefaults(func, resolution);
  if (defaults.size === 0) {
    return parameters;
  }
  return parameters.map((parameter) => {
    const fallback = defaults.get(parameter.name);
    return fallback === undefined
      ? parameter
      : { ...parameter, default: fallback };
  });
}

function extractParameters(
  func: FunctionRoot,
  inputMapping: InputMappingPattern,
): RawParameter[] {
  const params = func.getParameters();
  const result: RawParameter[] = [];

  if (inputMapping.type === "positionalParams") {
    for (const mapping of inputMapping.params) {
      const param = params[mapping.position];
      if (param === undefined) {
        continue;
      }
      result.push({
        name: param.getName(),
        position: mapping.position,
        role: mapping.role,
        typeText: null,
      });
    }
  } else if (inputMapping.type === "objectParam") {
    const position = inputMapping.paramPosition ?? 0;
    const param = params[position];
    if (param !== undefined) {
      result.push(...objectParamInputs(param, position, inputMapping));
    }
  } else if (inputMapping.type === "allPositional") {
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      const boundNames = namesBoundBy(param.getNameNode());
      if (boundNames !== null) {
        for (const { binding, role, field } of boundNames) {
          const ofField =
            field === undefined || inputMapping.defaultRole !== undefined
              ? {}
              : { field };
          result.push({
            name: binding.getName(),
            position: i,
            role: inputMapping.defaultRole ?? role,
            ...ofField,
            typeText: null,
          });
        }
      } else {
        const name = param.getName();
        result.push({
          name,
          position: i,
          role: inputMapping.defaultRole ?? name,
          typeText: null,
        });
      }
    }
  } else if (inputMapping.type === "decoratedParams") {
    // Skipping an undecorated parameter keeps an injected service from
    // surfacing as an input.
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      const decorators = param.getDecorators();
      let matchedRole: string | null = null;
      for (const decorator of decorators) {
        const decoratorName = decorator.getName();
        const role = inputMapping.decoratorRoleMap[decoratorName];
        if (role !== undefined) {
          matchedRole = role;
          break;
        }
      }
      const role = matchedRole ?? inputMapping.defaultRole;
      if (role === undefined) {
        continue;
      }
      result.push({
        name: param.getName(),
        position: i,
        role,
        typeText: null,
      });
    }
  } else if (inputMapping.type === "componentProps") {
    const param = params[inputMapping.paramPosition];
    if (param !== undefined) {
      result.push(...componentPropsParameters(param, inputMapping));
    }
  }

  return result;
}

function extractDependencyCalls(
  func: FunctionRoot,
  barriers: DescentBarriers = NO_BARRIERS,
): RawDependencyCall[] {
  const results: RawDependencyCall[] = [];

  forEachDescendantOfKinds(func, DECLARATIONS_AND_STOPS, (node) => {
    if (isDescentStop(node, func, barriers)) {
      return true;
    }

    if (!Node.isVariableDeclaration(node)) {
      return false;
    }

    const init = node.getInitializer();
    if (init === undefined) {
      return false;
    }

    let isAsync = false;
    let callExpr = init;
    if (Node.isAwaitExpression(init)) {
      isAsync = true;
      callExpr = init.getExpression();
    }

    if (!Node.isCallExpression(callExpr)) {
      return false;
    }

    const calleeName = callExpr.getExpression().getText();

    const nameNode = node.getNameNode();
    const assignedTo = Node.isIdentifier(nameNode) ? nameNode.getText() : null;

    const declList = node.getParent();
    const varStmt = declList?.getParent();
    const locationNode =
      varStmt !== undefined && Node.isVariableStatement(varStmt)
        ? varStmt
        : node;

    results.push({
      name: calleeName,
      assignedTo,
      async: isAsync,
      returnType: null,
      location: {
        start: startLineOf(locationNode),
        end: endLineOf(locationNode),
      },
    });
    return false;
  });

  return results;
}

const DECLARATIONS_AND_STOPS = withDescentStops(SyntaxKind.VariableDeclaration);

/**
 * A test of a member that tells a status range, fetch's `.ok` or
 * openapi-fetch's `error`, becomes a comparison of the status.
 */
function resolveResponseProperties(
  branches: RawBranch[],
  calleeText: string,
  semantics: ResponsePropertyMapping[],
): RawBranch[] {
  return branches.map((branch) => ({
    ...branch,
    conditions: branch.conditions.map((cond) => ({
      ...cond,
      structured: cond.structured
        ? resolveResponsePredicate(cond.structured, calleeText, semantics)
        : null,
    })),
  }));
}

function resolveResponsePredicate(
  pred: Predicate,
  calleeText: string,
  semantics: ResponsePropertyMapping[],
): Predicate {
  if (pred.type === "truthinessCheck") {
    const member = statusRangeMemberOf(pred.subject, calleeText, semantics);
    if (member !== null) {
      const resolved = statusRangePredicate(member);
      return pred.negated ? { type: "negation", operand: resolved } : resolved;
    }
  }

  // `error !== undefined` asks what `if (error)` does of a member that is
  // there only outside the range. fetch's `ok` is there on every
  // response, so a null check on it says nothing about the status.
  if (pred.type === "nullCheck") {
    const member = statusRangeMemberOf(pred.subject, calleeText, semantics);
    if (member !== null && member.range.outside === true) {
      const present = statusRangePredicate(member);
      return pred.negated ? present : { type: "negation", operand: present };
    }
  }

  if (pred.type === "compound") {
    return {
      ...pred,
      operands: pred.operands.map((op) =>
        resolveResponsePredicate(op, calleeText, semantics),
      ),
    };
  }

  if (pred.type === "negation") {
    return {
      ...pred,
      operand: resolveResponsePredicate(pred.operand, calleeText, semantics),
    };
  }

  return pred;
}

/** A read of a response member the pack says tells a status range, and the response it was read off. */
interface StatusRangeMember {
  response: ValueRef;
  range: Extract<ResponsePropertyMeaning, { type: "statusRange" }>;
}

function statusRangeMemberOf(
  ref: ValueRef,
  calleeText: string,
  semantics: ResponsePropertyMapping[],
): StatusRangeMember | null {
  const propName = memberReadOff(ref);
  if (propName === null || ref.type !== "derived") {
    return null;
  }

  const baseRef = ref.from;
  if (
    baseRef.type !== "dependency" ||
    baseRef.name !== calleeText ||
    baseRef.accessChain.length !== 0
  ) {
    return null;
  }

  const mapping = semantics.find(
    (s) =>
      s.name === propName &&
      s.access === "property" &&
      s.semantics.type === "statusRange",
  );
  if (mapping === undefined || mapping.semantics.type !== "statusRange") {
    return null;
  }
  return { response: baseRef, range: mapping.semantics };
}

/** The status test a member is true under: in the range, or outside it. */
function statusRangePredicate({
  response,
  range,
}: StatusRangeMember): Predicate {
  const statusRef: ValueRef = {
    type: "derived",
    from: response,
    derivation: { type: "propertyAccess", property: "status" },
  };

  const inRange: Predicate = {
    type: "compound",
    op: "and",
    operands: [
      {
        type: "comparison",
        left: statusRef,
        op: "gte",
        right: { type: "literal", value: range.min },
      },
      {
        type: "comparison",
        left: statusRef,
        op: "lte",
        right: { type: "literal", value: range.max },
      },
    ],
  };
  return range.outside === true
    ? { type: "negation", operand: inRange }
    : inRange;
}

/**
 * The member a read takes off the response: `res.ok`, or `ok` after
 * `const { ok } = res`, which reads the same member.
 */
function memberReadOff(ref: ValueRef): string | null {
  if (ref.type !== "derived") {
    return null;
  }
  const { derivation } = ref;
  if (derivation.type === "propertyAccess") {
    return derivation.property;
  }
  return derivation.type === "destructured" ? derivation.field : null;
}

// There is no body to read, so record that on `bodyContent`. Otherwise
// the summary looks like a handler that does nothing.
function announcedBoundaryStructure(unit: DiscoveredUnit): RawCodeStructure {
  const at = unit.announcedAt;
  if (at === undefined) {
    throw new Error(
      `discovery produced the unit "${unit.name}" with neither a function nor the registration that announced it`,
    );
  }
  return {
    identity: {
      name: unit.name,
      ...(unit.nameKind !== undefined ? { nameKind: unit.nameKind } : {}),
      kind: unit.kind as CodeUnitKind,
      file: at.getSourceFile().getFilePath(),
      range: { start: at.getStartLineNumber(), end: at.getEndLineNumber() },
      span: { start: at.getStart(), end: at.getEnd() },
      exportName: unit.name,
      exportPath: [unit.name],
    },
    boundaryBinding: null,
    parameters: [],
    branches: [],
    bodyContent: "elsewhere",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/**
 * What a body read asks the run's store besides the store itself:
 * whether a value came from a module, which calls stand behind a value,
 * and which function a call runs. Without them a recognizer's origin
 * check falls back to what the checker sees at the call.
 */
interface StoreLookups {
  originatesFrom?: OriginatesFrom;
  anchorCallsOf?: AnchorCallsOf;
  resolveCallee?: ResolveCallee;
}

export function storeLookupsOf(
  resolution: ResolutionStore | undefined,
): StoreLookups {
  if (resolution === undefined) {
    return {};
  }
  return {
    originatesFrom: (value, module) => resolution.originatesFrom(value, module),
    anchorCallsOf: (value, matches) => resolution.anchorCallsOf(value, matches),
    resolveCallee: (value) => resolution.resolveCallable(value),
  };
}

export function extractCodeStructure(
  unit: DiscoveredUnit,
  pack: PatternPack,
  invocationRecognizers: InvocationRecognizer[] = [],
  accessRecognizers: AccessRecognizer[] = [],
  barriers: DescentBarriers = NO_BARRIERS,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
  resolveCallee?: ResolveCallee,
  everyUnit: EveryUnitDeclarations = NOTHING_IN_EVERY_UNIT,
): RawCodeStructure {
  try {
    // One table per unit: every shape read during this call goes into it.
    const read = withDefinitions(() =>
      withUnitCalls(resolution, () =>
        readCodeStructure(
          unit,
          pack,
          invocationRecognizers,
          accessRecognizers,
          barriers,
          resolution,
          originatesFrom,
          anchorCallsOf,
          resolveCallee,
          everyUnit,
        ),
      ),
    );
    return read.definitions === null
      ? read.value
      : { ...read.value, definitions: read.definitions };
  } catch (error) {
    return unreadUnitStructure(unit, error);
  }
}

/**
 * The structure of a unit whose body threw while it was read. The unit
 * keeps its name, place and binding, so it still pairs, and the error
 * goes on it as a gap instead of ending the run.
 */
function unreadUnitStructure(
  unit: DiscoveredUnit,
  error: unknown,
): RawCodeStructure {
  const at = unit.func ?? unit.announcedAt;
  const file = at?.getSourceFile().getFilePath() ?? "an unknown file";
  const range =
    at === undefined
      ? { start: 0, end: 0 }
      : { start: startLineOf(at), end: endLineOf(at) };
  return {
    identity: {
      name: unit.name,
      ...(unit.nameKind !== undefined ? { nameKind: unit.nameKind } : {}),
      kind: unit.kind as CodeUnitKind,
      file,
      range,
      ...(at === undefined
        ? {}
        : { span: { start: at.getStart(), end: at.getEnd() } }),
      exportName: unit.name,
      exportPath: [unit.name],
    },
    boundaryBinding: null,
    parameters: [],
    branches: [],
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
    readFailure: reportReadFailure(
      { file, line: range.start, name: unit.name },
      error,
    ),
  };
}

/**
 * A function that ends without returning still ends. Whether that
 * counts as a terminal is the pack's call, and an HTTP handler says no,
 * because a handler that sends no response should come out with none.
 */
const FUNCTION_FALLTHROUGH_TERMINAL: TerminalPattern = {
  kind: "return",
  match: { type: "functionFallthrough" },
  extraction: {},
};

/** How the framework runs this unit around a route, or undefined when it isn't a wrapper. */
function wrapsOf(unit: DiscoveredUnit): WrapperFunctionShape | undefined {
  return unit.wraps ?? unit.pattern?.wraps;
}

/**
 * Where the framework puts a value of its own in this unit's
 * parameters: the thrown value for an error handler, the validation
 * outcome for a hook. Undefined for every other unit.
 */
function frameworkValueAt(unit: DiscoveredUnit): number | undefined {
  const wraps = wrapsOf(unit);
  return wraps?.throwParam ?? wraps?.resultParam;
}

/**
 * The terminals of a wrapper whose returned value lets the request go on
 * or turns it away. What the pack says a handler's return sends is about
 * another value.
 */
function decidingByReturn(
  terminals: TerminalPattern[],
  unit: DiscoveredUnit,
): TerminalPattern[] {
  const decides = wrapsOf(unit)?.returnDecides;
  if (decides === undefined) {
    return terminals;
  }
  const { refusalDoubt: doubt } = unit;
  return [
    {
      kind: "response",
      match: {
        type: "returnedDecision",
        ...decides,
        ...(doubt === undefined ? {} : { doubt }),
      },
      extraction: {},
    },
    ...terminals.filter(({ kind }) => kind === "throw"),
  ];
}

/**
 * A pack's terminals as they read inside such a wrapper. Express calls
 * an error handler with `(err, req, res, next)` and a handler with
 * `(req, res, next)`, so the response object is one parameter further
 * along than the pack says.
 */
function pastFrameworkValue(
  terminals: TerminalPattern[],
  at: number | undefined,
): TerminalPattern[] {
  if (at === undefined) {
    return terminals;
  }
  return terminals.map((pattern) => {
    const { match } = pattern;
    return isOnParameter(match)
      ? { ...pattern, match: addressPastFrameworkValue(match, at) }
      : pattern;
  });
}

/** One address, one parameter further along when it is at or past the framework's value. */
function addressPastFrameworkValue<A extends ParameterAddress>(
  address: A,
  at: number | undefined,
): A {
  return at !== undefined &&
    address.parameterPosition !== undefined &&
    address.parameterPosition >= at
    ? { ...address, parameterPosition: address.parameterPosition + 1 }
    : address;
}

/**
 * A pack's response terminals as they read inside an error handler: a
 * status read off the error it was handed is that error's own, which
 * composition fills in for each throw that reaches the handler.
 */
function readingHandedError(
  terminals: TerminalPattern[],
  wraps: WrapperFunctionShape | undefined,
): TerminalPattern[] {
  if (wraps?.throwParam === undefined) {
    return terminals;
  }
  const error = {
    errorParameterPosition: wraps.throwParam,
    ...(wraps.ownResponseMethod === undefined
      ? {}
      : { errorResponseMethod: wraps.ownResponseMethod }),
  };
  return terminals.map((pattern) =>
    pattern.match.type === "parameterMethodCall"
      ? { ...pattern, match: { ...pattern.match, ...error } }
      : pattern,
  );
}

/**
 * The pack's status writes as they read in this unit, shifted past a
 * value the framework puts first, as its terminals are. A unit read
 * with terminals of its own follows another convention, so it gets none,
 * unless it's a hook around a route, which is passed the same response.
 */
function statusWritesFor(
  unit: DiscoveredUnit,
  pack: PatternPack,
  roles: RolePositions,
): StatusWritePattern[] {
  const at = frameworkValueAt(unit);
  if (followsAnotherConvention(unit)) {
    return [];
  }
  const declared = [
    ...(pack.statusWrites ?? []),
    ...(platformRead(pack)?.statusWrites ?? []),
  ];
  return statusWritesAtRoles(
    declared.map((write) => addressPastFrameworkValue(write, at)),
    roles,
  );
}

/** The pack's content-type writes as they read in this unit, shifted and placed as its status writes are. */
function contentTypeWritesFor(
  unit: DiscoveredUnit,
  pack: PatternPack,
  roles: RolePositions,
): ContentTypeWritePattern[] {
  const at = frameworkValueAt(unit);
  if (followsAnotherConvention(unit)) {
    return [];
  }
  const declared = [
    ...(pack.contentTypeWrites ?? []),
    ...(platformRead(pack)?.contentTypeWrites ?? []),
  ];
  return contentTypeWritesAtRoles(
    declared.map((write) => addressPastFrameworkValue(write, at)),
    roles,
  );
}

function followsAnotherConvention(unit: DiscoveredUnit): boolean {
  return unit.terminals !== undefined && wrapsOf(unit) === undefined;
}

/** The pack's unread sends as they read in this unit, shifted and placed as its status writes are. */
function unreadSendsFor(
  unit: DiscoveredUnit,
  pack: PatternPack,
  roles: RolePositions,
): UnreadSendPattern[] {
  if (followsAnotherConvention(unit)) {
    return [];
  }
  const at = frameworkValueAt(unit);
  return (pack.unreadSends ?? []).flatMap(({ match }) => {
    const moved = addressAtRoles(addressPastFrameworkValue(match, at), roles);
    return moved === null ? [] : [{ match: moved }];
  });
}

/** The same shift, for the role the pack gives each parameter. */
function rolesPastFrameworkValue(
  mapping: InputMappingPattern,
  at: number | undefined,
): InputMappingPattern {
  if (at === undefined || mapping.type !== "positionalParams") {
    return mapping;
  }
  return {
    type: "positionalParams",
    params: mapping.params.map((param) =>
      param.position >= at ? { ...param, position: param.position + 1 } : param,
    ),
  };
}

/**
 * The terminal for a wrapper's call to its continuation, when the
 * pattern that found it says where the continuation is. A path that
 * reaches it hands control to the wrapped unit, so composition splices
 * that unit in there; a path that never reaches it ends on its own.
 */
function continuationTerminal(unit: DiscoveredUnit): TerminalPattern[] {
  if (unit.factoryContinuation !== undefined) {
    return [
      {
        kind: "delegate",
        match: {
          type: "parameterCall",
          parameterPosition: unit.factoryContinuation,
          ofEnclosingFunction: true,
        },
        extraction: {},
      },
    ];
  }
  const at = wrapsOf(unit)?.continuationParam;
  if (at === undefined) {
    return [];
  }
  return [
    {
      kind: "delegate",
      match: { type: "parameterCall", parameterPosition: at },
      extraction: {},
    },
  ];
}

/**
 * Where the unit takes the continuation it hands control on through: the
 * wrapper pattern says for middleware, and the pack's rejection rule says
 * for a handler.
 */
function continuationsOf(unit: DiscoveredUnit, pack: PatternPack): number[] {
  const at = (wrapsOf(unit) ?? pack.asyncRejections)?.continuationParam;
  return at === undefined ? [] : [at];
}

/** What the unit's parameters decide about the patterns it is read with. */
interface UnitParameters {
  roles: RolePositions;
  /** The parameter the handler sends its own response through, when the framework sends none for it. */
  responseTakenBy: string | null;
}

/**
 * The terminals to read this unit's body with. A consumer gets the
 * fall-through terminal whether or not its pack asked for one, because
 * the code around a client call runs off the end of its function all
 * the time, and without a branch for that the success half of
 * `if (!res.ok) { toast.error(...); return }` is missing.
 */
function terminalsFor(
  unit: DiscoveredUnit,
  pack: PatternPack,
  everyUnitTerminals: readonly TerminalPattern[],
  parameters: UnitParameters,
): TerminalPattern[] {
  // A pack whose units follow more than one convention overrides the
  // pack-level terminals per unit. The ones every unit is read with go
  // first, so the call they match is theirs.
  const own = decidingByReturn(
    withRouteDefaultStatus(
      terminalsWithResponseTaken(
        readingHandedError(
          terminalsAtRoles(
            unit.terminals ??
              pastFrameworkValue(
                [...pack.terminals, ...(platformRead(pack)?.terminals ?? [])],
                frameworkValueAt(unit),
              ),
            parameters.roles,
          ),
          wrapsOf(unit),
        ).filter((pattern) => pattern.inEveryUnit !== true),
        parameters.responseTakenBy,
      ),
      unit,
    ),
    unit,
  );
  const declared = [
    ...withoutCallsReadBy(own, everyUnitTerminals),
    ...own,
    ...continuationTerminal(unit),
  ];
  if (unit.callSite === undefined) {
    return declared;
  }
  if (declared.some((p) => p.match.type === "functionFallthrough")) {
    return declared;
  }
  return [...declared, FUNCTION_FALLTHROUGH_TERMINAL];
}

/**
 * The terminals every unit is read with, without a throwing call the
 * unit's own terminals list. Next.js sends another status for a
 * `redirect()` in a server action than in a route handler.
 */
function withoutCallsReadBy(
  own: readonly TerminalPattern[],
  everyUnitTerminals: readonly TerminalPattern[],
): TerminalPattern[] {
  const listed = new Set(own.map(throwingCallListed));
  return everyUnitTerminals.filter((pattern) => {
    const call = throwingCallListed(pattern);
    return call === null || !listed.has(call);
  });
}

function throwingCallListed({ match }: TerminalPattern): string | null {
  return match.type === "throwingCall" ? match.functionName : null;
}

/**
 * The response terminals with the route's own default status in place
 * of the pack's. The framework sets that status before the handler runs,
 * so it replaces only the default of a terminal that sends the status
 * already written. `res.redirect(url)` writes 302 over it.
 */
function withRouteDefaultStatus(
  patterns: TerminalPattern[],
  route: DiscoveredUnit,
): TerminalPattern[] {
  if (
    route.defaultStatusCode === undefined &&
    route.unreadStatus === undefined
  ) {
    return patterns;
  }
  return patterns.map((pattern) =>
    pattern.kind === "response" &&
    pattern.extraction.defaultStatusCode !== undefined &&
    pattern.extraction.sendsWrittenStatus === true
      ? { ...pattern, extraction: declaredByRoute(pattern.extraction, route) }
      : pattern,
  );
}

function declaredByRoute(
  extraction: TerminalPattern["extraction"],
  { defaultStatusCode, unreadStatus, redirectStatusKey }: DiscoveredUnit,
): TerminalPattern["extraction"] {
  const declared = {
    ...extraction,
    ...(defaultStatusCode === undefined ? {} : { defaultStatusCode }),
    ...(unreadStatus === undefined ? {} : { unreadStatus }),
  };
  if (redirectStatusKey === undefined) {
    return declared;
  }
  // A redirect writes its own status over one the handler set.
  const { sendsWrittenStatus: _, ...redirect } = declared;
  return { ...redirect, statusInReturned: redirectStatusKey };
}

function readCodeStructure(
  unit: DiscoveredUnit,
  pack: PatternPack,
  invocationRecognizers: InvocationRecognizer[],
  accessRecognizers: AccessRecognizer[],
  barriers: DescentBarriers,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
  resolveCallee?: ResolveCallee,
  everyUnit: EveryUnitDeclarations = NOTHING_IN_EVERY_UNIT,
): RawCodeStructure {
  const { func, kind, name } = unit;
  if (func === null) {
    return announcedBoundaryStructure(unit);
  }
  // A pack whose units follow more than one convention overrides the
  // pack-level input mapping per unit.
  const mapping =
    unit.inputMapping ??
    rolesPastFrameworkValue(pack.inputMapping, frameworkValueAt(unit));
  const params = withDefaults(
    extractParameters(func, mapping),
    func,
    resolution,
  );
  const parameters: UnitParameters = {
    roles: rolePositionsOf(params),
    responseTakenBy: responseTakenBy(func, mapping, params, resolution),
  };
  const terminals = terminalsFor(unit, pack, everyUnit.terminals, parameters);
  const keepsArmsIn =
    unit.callSite === undefined
      ? undefined
      : keepsStatusArms(clientResponseFieldsOfPack(pack));
  const handOff: ResponseHandOffOptions | undefined =
    unit.callSite === undefined || resolution === undefined
      ? undefined
      : {
          caller: func,
          responseCall: unit.callSite.callExpression,
          responseCallee: unit.callSite.callExpression
            .getExpression()
            .getText(),
          bodyCallees: bodyCalleesOf(
            unit.callSite.callExpression,
            pack.responseSemantics,
          ),
          members: responseMembersOf(pack, unit.callSite),
          resolution,
          ...(unit.callSite.wrapperPaths === undefined
            ? {}
            : { responseCallPaths: unit.callSite.wrapperPaths }),
        };
  const extracted = extractRawBranches(
    func,
    terminals,
    invocationRecognizers,
    accessRecognizers,
    barriers,
    resolution,
    originatesFrom,
    anchorCallsOf,
    resolveCallee,
    false,
    keepsArmsIn,
    handOff,
    [
      ...statusWritesFor(unit, pack, parameters.roles),
      ...earlierWritesAtRoles(terminals, parameters.roles),
    ],
    undefined,
    continuationsOf(unit, pack),
    unreadSendsFor(unit, pack, parameters.roles),
  );
  let branches = withoutJsonTextBodies(
    unit.requestPath === undefined || resolution === undefined
      ? extracted.branches
      : withRequestPathTests(extracted.branches, {
          func,
          terminals: extracted.terminals,
          requestPath: unit.requestPath,
          resolution,
          resolveCallee,
        }),
    unit.sendsJsonContentType === true ||
      setsJsonContentTypeInBody(
        func,
        contentTypeWritesFor(unit, pack, parameters.roles),
        { barriers, resolution },
      ),
  );
  const unmatchedReturns = extracted.unreadReturns;
  const depCalls = extractDependencyCalls(func, barriers);
  const parameterNames = params.map((one) => one.name);
  const paramReads = [
    ...parameterReads(func, parameterNames, barriers),
    ...flagReads(
      func,
      parameterNames,
      everyUnit.argumentParsers,
      resolution,
      barriers,
    ),
  ];

  let valueTests: ClientValueTests = [];
  if (unit.callSite !== undefined) {
    const calleeText = unit.callSite.callExpression.getExpression().getText();
    // Read first, while a branch and the guards on a read state one test
    // in the same words.
    const responseReads = collectClientResponseReads({
      callExpr: unit.callSite.callExpression,
      func,
      branches,
      members: responseMembersOf(pack, unit.callSite),
      resolution,
    });
    const { fieldAccesses } = responseReads;
    valueTests = responseReads.valueTests;
    if (pack.responseSemantics !== undefined) {
      branches = resolveResponseProperties(
        branches,
        calleeText,
        pack.responseSemantics,
      );
    }

    for (let i = 0; i < branches.length; i++) {
      const branch = branches[i] as RawBranch;
      const expectedInput = mergeReadShapes(
        branch.expectedInput ?? null,
        fieldAccesses[i] ?? null,
      );
      if (expectedInput !== null) {
        branches[i] = { ...branch, expectedInput };
      }
    }
  }

  const responseFields =
    unit.callSite !== undefined ? clientResponseFieldsOfPack(pack) : {};

  return {
    identity: {
      name,
      ...(unit.nameKind !== undefined ? { nameKind: unit.nameKind } : {}),
      kind: kind as CodeUnitKind,
      // The range below comes from the function itself, so the path has
      // to as well. Discovery can walk a barrel and end up on a
      // declaration re-exported from another module.
      file: func.getSourceFile().getFilePath(),
      range: {
        start: startLineOf(func),
        end: endLineOf(func),
      },
      span: { start: func.getStart(), end: func.getEnd() },
      ...(unit.nameKind === "label" ? {} : ordinalOf(func, name)),
      exportName: name,
      exportPath: [name],
    },
    boundaryBinding: null,
    parameters: params,
    branches,
    ...(unmatchedReturns > 0 ? { unmatchedReturns } : {}),
    ...(Node.isAsyncable(func) && func.isAsync() ? { rejects: true } : {}),
    bodyContent: bodyContentOf(func),
    dependencyCalls: depCalls,
    declaredContract: null,
    ...(paramReads.length > 0 ? { extraInputReads: paramReads } : {}),
    ...(valueTests.length > 0 ? { valueTests } : {}),
    ...responseFields,
    ...platformUnsettledFor(unit, pack, parameters.roles),
  };
}

/**
 * Why a unit that takes the platform's response object is read at low
 * confidence, when the adapter couldn't tell which platform the project
 * runs on. A unit that never takes that object reads the same on each.
 */
function platformUnsettledFor(
  unit: DiscoveredUnit,
  pack: PatternPack,
  roles: RolePositions,
): Pick<RawCodeStructure, "platformUnsettled"> {
  const platform = platformRead(pack);
  if (platform?.unsettled === undefined || unit.terminals !== undefined) {
    return {};
  }
  const reached =
    terminalsAtRoles(platform.terminals, roles).length > 0 ||
    statusWritesAtRoles(platform.statusWrites ?? [], roles).length > 0;
  return reached ? { platformUnsettled: platform.unsettled } : {};
}

/**
 * A client unit's binding, and the call that crosses it on the path that
 * runs off the end. The summary already records the crossing, so a call
 * whose method nobody declared gets no effect at all.
 */
function stampClientBinding(
  raw: RawCodeStructure,
  callSite: ClientCallSite,
  binding: BoundaryBinding,
): void {
  raw.boundaryBinding = binding;
  if (binding.semantics.name !== "rest") {
    return;
  }
  const defaultBranch = raw.branches.find((b) => b.isDefault);
  if (defaultBranch === undefined) {
    return;
  }
  const call = callSite.callExpression;
  const { method } = binding.semantics;
  defaultBranch.extraEffects = [
    ...(defaultBranch.extraEffects ?? []),
    {
      type: "interaction",
      binding,
      callee: call.getExpression().getText(),
      interaction: {
        class: "service-call",
        ...(method === null ? {} : { method }),
      },
      location: lineRangeOf(call),
    },
  ];
}

/**
 * Whether the function returns what its request produced, so its caller
 * and not the function reads the status. Returning the call counts. So
 * does returning a copy of a plain object result that writes over the
 * body alone, `{ ...result, data }`, which keeps every member the status
 * is read from.
 */
function handsResponseBack(
  func: FunctionRoot,
  callSite: ClientCallSite,
  resolution: ResolutionStore,
): boolean {
  const call = callSite.callExpression;
  if (resolution.returnsCall(func, call)) {
    return true;
  }
  const response = callSite.response;
  if (response?.plainObject !== true) {
    return false;
  }
  const body = new Set(response.body ?? []);
  return resolution
    .copiesReturned(func, call)
    .some((written) =>
      written.every((name) => name !== null && body.has(name)),
    );
}

/**
 * Where the client's method and host came from, when the function takes
 * one from its own parameters. `bindingFrom` points at parameters by
 * name, so the unit then lists every parameter.
 */
function stampBindingFrom(
  raw: RawCodeStructure,
  func: FunctionRoot | null,
  request: RequestClaim,
  resolution: ResolutionStore | undefined,
): void {
  if (func === null || resolution === undefined) {
    return;
  }
  const bindingFrom = requestBindingFrom(
    request.read.stated,
    armConditions(func, request.arms ?? []),
    sourcesOfValues(func, resolution),
  );
  if (bindingFrom === undefined) {
    return;
  }
  raw.bindingFrom = bindingFrom;
  raw.parameters = withDefaults(
    extractParameters(func, { type: "allPositional" }),
    func,
    resolution,
  );
}

/** The condition each arm a request was read under runs under, found by its fork's key in the function. */
function armConditions(
  func: FunctionRoot,
  arms: readonly ForkArm[],
): RawCondition[] {
  if (arms.length === 0) {
    return [];
  }
  // A `?:` the engine met inside parentheses is keyed by the parentheses.
  const wanted = new Set(arms.map((one) => one.at));
  const forks = new Map(
    func
      .getDescendants()
      .filter((node) => wanted.has(nodeId(node)))
      .map((node) => [nodeId(node), node]),
  );
  return arms.flatMap((one) => {
    const fork = forks.get(one.at);
    const condition =
      fork === undefined ? null : forkArmCondition(fork, one.arm, func);
    return condition === null ? [] : [condition];
  });
}

/**
 * The binding of a client unit whose request a pack's request hook read.
 * Wrapper expansion looks for a null `path` to spot a forwarding
 * wrapper, so a request whose URL says nothing keeps its unit.
 */
function requestBinding(
  request: RequestClaim,
  pack: PatternPack,
): BoundaryBinding {
  return restBinding({
    transport: pack.protocol,
    method: request.method,
    path: request.path,
    host: request.host,
    recognition: pack.name,
  });
}

/**
 * The binding of a client unit a `clientCall` pattern found, as
 * ts-rest's: the method and path that the client's contract lists for
 * the method being called, where the pattern's binding says
 * `fromClientMethod`.
 */
function contractClientBinding(
  unit: DiscoveredUnit,
  pattern: DiscoveryPattern,
  pack: PatternPack,
  resolution?: ResolutionStore,
): BoundaryBinding | null {
  const callSite = unit.callSite;
  const binding = pattern.bindingExtraction;
  if (callSite === undefined || binding === undefined) {
    return null;
  }
  const fromContract = (field: "method" | "path"): string | undefined =>
    binding[field].type === "fromClientMethod"
      ? resolveContractField(callSite, pack, field, resolution)
      : undefined;
  return restBinding({
    transport: pack.protocol,
    method: fromContract("method") ?? null,
    path: statedRequestPath(fromContract("path"), undefined) ?? null,
    recognition: pack.name,
  });
}

function fileRouteBinding(
  filePath: string,
  unit: DiscoveredUnit,
  binding: BindingExtraction,
  pack: PatternPack,
  runRoot: string | undefined,
): BoundaryBinding | null {
  if (binding.path.type !== "fromFilename") {
    return null;
  }
  const routePath = routePathFromFile(filePath, binding.path, runRoot);
  if (routePath === null) {
    return null;
  }
  const method = fileRouteMethod(binding, unit);
  if (method === undefined) {
    return null;
  }
  return restBinding({
    transport: pack.protocol,
    recognition: pack.name,
    method,
    path: routePath,
  });
}

function fileRouteMethod(
  binding: BindingExtraction,
  unit: DiscoveredUnit,
): string | undefined {
  if (binding.method.type === "literal") {
    return binding.method.value;
  }
  if (binding.method.type === "fromExportName") {
    return unit.name.toUpperCase();
  }
  return undefined;
}

function resolveContractField(
  callSite: NonNullable<DiscoveredUnit["callSite"]>,
  pack: PatternPack,
  field: "method" | "path",
  resolution?: ResolutionStore,
): string | undefined {
  if (pack.contractReading === undefined || callSite.methodName === null) {
    return undefined;
  }
  const result = readContractForClientCall(
    callSite.callExpression,
    callSite.methodName,
    pack.contractReading,
    pack.name,
    resolution,
  );
  if (result === null || result.boundaryBinding === null) {
    return undefined;
  }
  const semantics = result.boundaryBinding.semantics;
  if (semantics.name !== "rest") {
    return undefined;
  }
  const value = field === "method" ? semantics.method : semantics.path;
  return value ?? undefined;
}

// Aggregation flattens every pack's recognizers into one list, so this
// is the last point at which a recognizer's owning pack is known.
function reportingTo(owner: PackRecognizer): InvocationRecognizer {
  const { recognize, tally } = owner;
  const reporting = (node: unknown, ctx: unknown): Effect[] | null => {
    const effects = recognize(node, ctx);
    if (effects !== null && tally !== undefined) {
      tally.effectsRecognized += effects.length;
    }
    return effects;
  };
  noteRecognizerPack(reporting, owner);
  return reporting;
}

function recognizersFrom(
  frameworks: PatternPack[],
  tallies: Map<string, PackTally> | undefined,
  hook: PackRecognizer["hook"],
): InvocationRecognizer[] {
  return packRecognizers(frameworks, tallies)
    .filter((owner) => owner.hook === hook)
    .map(reportingTo);
}

function collectInvocationRecognizers(
  frameworks: PatternPack[],
  tallies?: Map<string, PackTally>,
  projectHelpers?: ProjectHelperIndex,
): InvocationRecognizer[] {
  return [
    ...recognizersFrom(frameworks, tallies, "invocationRecognizers"),
    ...(projectHelpers?.contributedRecognizers() ?? []).map(reportingTo),
  ];
}

function collectAccessRecognizers(
  frameworks: PatternPack[],
  tallies?: Map<string, PackTally>,
): AccessRecognizer[] {
  return recognizersFrom(frameworks, tallies, "accessRecognizers");
}

/**
 * What a body is read with, whichever walk reads it. Recognizers come
 * from every pack given, not the discovering one: a Prisma call inside
 * an Express handler is still a Prisma call. A contributed one matches a
 * call to a function this project itself declares.
 */
interface BodyRecognizers {
  invocation: InvocationRecognizer[];
  access: AccessRecognizer[];
  everyUnit: EveryUnitDeclarations;
}

function bodyRecognizersOf(
  frameworks: PatternPack[],
  tallies: Map<string, PackTally> | undefined,
  projectHelpers: ProjectHelperIndex | undefined,
): BodyRecognizers {
  return {
    invocation: collectInvocationRecognizers(
      frameworks,
      tallies,
      projectHelpers,
    ),
    access: collectAccessRecognizers(frameworks, tallies),
    everyUnit: everyUnitDeclarationsOf(frameworks),
  };
}

const DISCOVERY_HOOK = "discovery";
const SUB_UNITS_HOOK = "subUnits";

// Nested functions the body walkers stop at, so a sub-unit's behavior
// goes on its own summary and not the parent's as well. Every
// applicable pack's hook contributes, the way recognizers already come
// from every pack: a query callback inside a React component is still
// scheduled work. Has to stay in step with `synthesizeSubUnits`.
function computeSubUnitBarriers(
  unit: DiscoveredUnit,
  packs: ReadonlyArray<PatternPack>,
  ctx: SubUnitOpsCarrier,
  tallies: Map<string, PackTally> | undefined,
  file: string,
): DescentBarriers {
  if (unit.func === null) {
    return NO_BARRIERS;
  }
  const parentHandle: DiscoveredSubUnitParent = {
    func: unit.func,
    name: unit.name,
    kind: unit.kind,
  };
  const barriers = new Set<Node>();
  for (const pack of packs) {
    for (const su of subUnitsOrReport(pack, parentHandle, ctx, {
      tally: tallies?.get(pack.name),
      file,
    })) {
      barriers.add(su.func as Node);
    }
  }
  return barriers.size === 0 ? NO_BARRIERS : barriers;
}

/** What a pack's `subUnits` hook claims in one parent. A hook that throws claims nothing, and the failure goes on the pack's tally. */
function subUnitsOrReport(
  pack: PatternPack,
  parent: DiscoveredSubUnitParent,
  ctx: SubUnitOpsCarrier,
  at: { tally: PackTally | undefined; file: string },
): DiscoveredSubUnit[] {
  return runPackHook(
    at.tally,
    { pack: pack.name, hook: SUB_UNITS_HOOK, file: at.file },
    () => pack.subUnits?.(parent, ctx) ?? [],
    [],
  );
}

interface ClaimedUnit {
  pack: string;
  file: string;
}

/** A pack's patterns, without the ones for files in another place of the project. */
function patternsForFile(
  pack: PatternPack,
  file: string,
  runRoot: string | undefined,
): PatternPack["discovery"] {
  return pack.discovery.filter(
    ({ match }) =>
      match.type !== "fileConvention" ||
      takesFile(match.filePattern, file, runRoot),
  );
}

/**
 * The units a pack's discovery patterns find in one file. When reading
 * the file throws, the file gives no units and the failure goes on the
 * pack's tally, so the rest of the run still extracts.
 */
function discoverUnitsOrReport(
  sourceFile: SourceFile,
  pack: PatternPack,
  patterns: PatternPack["discovery"],
  tally: PackTally | undefined,
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  projectHelpers?: ProjectHelperIndex,
): DiscoveredUnit[] {
  return runPackHook(
    tally,
    { pack: pack.name, hook: DISCOVERY_HOOK, file: sourceFile.getFilePath() },
    () =>
      discoverUnits(
        sourceFile,
        patterns,
        resolution,
        mountPrefixes,
        projectHelpers,
        pack,
      ),
    [],
  );
}

/**
 * The library calls each pack's own discovery found in a file, by pack
 * and file, for the pass over wrappers, which looks up the call a
 * wrapper makes.
 */
type CallsFound = Map<string, readonly DiscoveredUnit[]>;

function callsFoundKey(pack: PatternPack, file: SourceFile): string {
  return `${pack.name}:${file.getFilePath()}`;
}

/** The units found at a library call by the pack's own patterns and hooks, the ones a file is asked for again without the project's helpers. */
function ownCallsAmong(
  units: readonly DiscoveredUnit[],
  pack: PatternPack,
): DiscoveredUnit[] {
  return units.filter(
    ({ callSite, pattern }) =>
      callSite !== undefined &&
      (pattern === undefined || pack.discovery.includes(pattern)),
  );
}

function extractFromSourceFile(
  sourceFile: SourceFile,
  frameworks: PatternPack[],
  claimedUnits: Map<string, ClaimedUnit>,
  options?: ExtractorOptions,
  tallies?: Map<string, PackTally>,
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  wrappers?: WrapperIndex,
  projectHelpers?: ProjectHelperIndex,
  rejectionReader?: RejectionReader,
  callsFound?: CallsFound,
  fileMiddleware?: FileMiddlewareReader,
  runRoot?: string,
): BehavioralSummary[] {
  const summaries: BehavioralSummary[] = [];
  const recognizers = bodyRecognizersOf(frameworks, tallies, projectHelpers);
  const lookups = storeLookupsOf(resolution);
  const gatedIn: PackTally[] = [];
  let unitsWalkedHere = 0;
  const subUnitCtx = createTsSubUnitContext(resolution);

  // Pack order in `frameworks` is the user's precedence: the first pack
  // to claim a (function, kind) keeps it. The map is per run, because a
  // barrel reaches the same function its declaring file does.
  const claimed = claimedUnits;

  for (const pack of frameworks) {
    const tally = tallies?.get(pack.name);
    const summariesBefore = summaries.length;
    if (tally !== undefined) {
      tally.candidateFiles += 1;
      gatedIn.push(tally);
    }

    const units = discoverUnitsOrReport(
      sourceFile,
      pack,
      [
        ...patternsForFile(pack, sourceFile.getFilePath(), runRoot),
        ...(projectHelpers?.patternsFor(pack.name) ?? []),
      ],
      tally,
      resolution,
      mountPrefixes,
      projectHelpers,
    );
    callsFound?.set(
      callsFoundKey(pack, sourceFile),
      ownCallsAmong(units, pack),
    );

    // The wrapper index settles which registrations are error handlers
    // and which are middleware before any of them becomes a unit, which
    // one pattern at a time cannot do.
    units.push(
      ...(wrappers?.unitsIn(sourceFile.getFilePath(), pack.name) ?? []),
    );

    for (const unit of units) {
      const claimKey = unitDedupKey(unit);
      const claimant = claimed.get(claimKey);
      if (claimant !== undefined) {
        if (claimant.file !== sourceFile.getFilePath()) {
          // The other file's claim decided what this walk skipped, so a
          // change there has to re-extract this file.
          recordFileDependency(claimant.file);
        }
        continue;
      }
      claimed.set(claimKey, {
        pack: pack.name,
        file: sourceFile.getFilePath(),
      });
      recordUnitClaim(claimKey, pack.name);
      const declaringFile = unit.func?.getSourceFile().getFilePath();
      if (
        declaringFile !== undefined &&
        declaringFile !== sourceFile.getFilePath()
      ) {
        // Discovery walked this file and landed on a function written
        // in another one, whose body is what the summary reads.
        recordFileDependency(declaringFile);
      }
      unitsWalkedHere += 1;
      if (tally !== undefined) {
        tally.unitsClaimed += 1;
      }
      const barriers = computeSubUnitBarriers(
        unit,
        frameworks,
        subUnitCtx,
        tallies,
        sourceFile.getFilePath(),
      );
      if (unit.handedIn !== undefined && unit.func !== null) {
        resolution?.stateHandedIn(unit.func, unit.handedIn);
        recordHandedIn({
          key: offsetKeyOf(unit.func),
          parameters: unit.handedIn,
        });
      }
      const raw = extractCodeStructure(
        unit,
        pack,
        recognizers.invocation,
        recognizers.access,
        barriers,
        resolution,
        lookups.originatesFrom,
        lookups.anchorCallsOf,
        lookups.resolveCallee,
        recognizers.everyUnit,
      );

      // Set before the branches below, since both of them overwrite it
      // with whatever binding the unit ends up with.
      if (unit.deployableUnit !== undefined) {
        raw.deployableUnit = unit.deployableUnit;
      }
      if (unit.unreadBinding !== undefined) {
        raw.unreadBinding = unit.unreadBinding;
      }
      if (unit.uncertainPath !== undefined) {
        raw.uncertainPath = unit.uncertainPath;
      }
      if (unit.unreadPath !== undefined) {
        raw.unreadPath = unit.unreadPath;
      }
      if (unit.routeInfo?.unreadParts !== undefined) {
        raw.unreadPathParts = unit.routeInfo.unreadParts;
      }
      if (unit.mount !== undefined) {
        raw.mount = unit.mount;
      }
      if (unit.declaredStatuses !== undefined) {
        raw.declaredStatuses = unit.declaredStatuses;
      }
      const matchedPattern =
        unit.pattern ?? pack.discovery.find((d) => d.kind === unit.kind);
      const inFront = fileMiddlewareOn(
        unit,
        matchedPattern?.bindingExtraction,
        pack,
        fileMiddleware,
        runRoot,
      );
      stampWrappers(raw, unit, wrappers, inFront?.references);
      const rejections = rejectionReader?.reachOf(unit, pack);
      if (rejections !== undefined) {
        raw.rejections = rejections;
      }

      if (unit.resolverInfo !== undefined) {
        raw.boundaryBinding = bindingOfDiscoveredUnit(unit, pack);
        // Never guess a type for a resolver that declares none: the
        // guess would be a root field no schema has.
        if (
          unit.resolverInfo.typeName === null &&
          unit.unreadBinding === undefined
        ) {
          raw.unreadBinding = `The type whose field ${unit.resolverInfo.fieldName} belongs to is not stated where this resolver is written, so the binding has no type and doesn't pair with anything`;
        }
        if (unit.resolverInfo.schemaSdl !== undefined) {
          raw.graphqlSchemaSdl = unit.resolverInfo.schemaSdl;
          if (unit.resolverInfo.schemaDocument !== undefined) {
            raw.sourceDocumentLabel = unit.resolverInfo.schemaDocument;
          }
          // With no declared type there is no schema entry to compare
          // against.
          if (unit.resolverInfo.typeName !== null) {
            const contract = deriveGraphqlContract(
              unit.resolverInfo.schemaSdl,
              unit.resolverInfo.typeName,
              unit.resolverInfo.fieldName,
              pack.name,
            );
            if (contract !== null) {
              raw.graphqlDeclaredContract = contract;
            }
          }
        }
      } else if (unit.routeInfo !== undefined) {
        raw.boundaryBinding = bindingOfDiscoveredUnit(unit, pack);
        stampRequestSpelling(raw, pack);
        stampRequestReads(raw, pack);
      } else if (
        unit.channelInfo !== undefined ||
        unit.invocationInfo !== undefined
      ) {
        raw.boundaryBinding = bindingOfDiscoveredUnit(unit, pack);
      } else if (unit.operationInfo !== undefined) {
        raw.boundaryBinding = graphqlOperationBinding({
          transport: pack.protocol,
          recognition: pack.name,
          operationType: unit.operationInfo.operationType,
          ...(unit.operationInfo.operationName !== undefined
            ? { operationName: unit.operationInfo.operationName }
            : {}),
        });
        // Kept raw so the checker can re-parse it for shapes this does
        // not pull out.
        if (unit.operationInfo.document !== undefined) {
          raw.graphqlDocument = unit.operationInfo.document;
        }
        if (unit.operationInfo.unresolvedFragments !== undefined) {
          raw.graphqlUnresolvedFragments =
            unit.operationInfo.unresolvedFragments;
        }
        if (unit.operationInfo.ambiguousFragments !== undefined) {
          raw.graphqlAmbiguousFragments = unit.operationInfo.ambiguousFragments;
        }
        if (unit.operationInfo.unresolved !== undefined) {
          raw.graphqlUnresolvedDocument = unit.operationInfo.unresolved;
        }
        stampClientChosenAtCall(raw, unit, pack, resolution);
        // Role "variable" keeps these apart from positional params.
        for (const v of unit.operationInfo.variables) {
          raw.parameters.push({
            name: v.name,
            position: raw.parameters.length,
            role: "variable",
            // Already prints the `!` suffix for a non-null type.
            typeText: v.type,
          });
        }
      } else if (
        matchedPattern?.bindingExtraction?.path.type === "fromFilename"
      ) {
        const binding = fileRouteBinding(
          unit.routeFile?.getFilePath() ?? raw.identity.file,
          unit,
          matchedPattern.bindingExtraction,
          pack,
          runRoot,
        );
        if (binding !== null) {
          raw.boundaryBinding = binding;
          stampRequestReads(raw, pack);
        }
      } else if (unit.callSite?.request !== undefined) {
        const { request } = unit.callSite;
        Object.assign(raw, requestFieldsOf(request));
        if (
          unit.func !== null &&
          resolution !== undefined &&
          handsResponseBack(unit.func, unit.callSite, resolution)
        ) {
          raw.handsResponseToCaller = true;
        }
        stampClientBinding(raw, unit.callSite, requestBinding(request, pack));
        stampBindingFrom(raw, unit.func, request, resolution);
      } else if (unit.callSite !== undefined && matchedPattern !== undefined) {
        const binding = contractClientBinding(
          unit,
          matchedPattern,
          pack,
          resolution,
        );
        if (binding !== null) {
          stampClientBinding(raw, unit.callSite, binding);
        }
      } else if (pack.contractReading !== undefined) {
        const contract = readContract(
          unit,
          pack.contractReading,
          pack.name,
          resolution,
        );
        if (contract !== null) {
          raw.declaredContract = contract.declaredContract;
          if (contract.boundaryBinding !== null) {
            raw.boundaryBinding = contract.boundaryBinding;
          }
        }
      }

      // A route bound through routeInfo above can still declare its
      // responses on the registration call (zod-openapi's createRoute),
      // so only the declaration is read here; the binding stays.
      if (
        raw.declaredContract === null &&
        pack.contractReading?.endpoint?.from === "registrationArgument"
      ) {
        const contract = readContract(
          unit,
          pack.contractReading,
          pack.name,
          resolution,
        );
        if (contract !== null) {
          raw.declaredContract = contract.declaredContract;
        }
      }

      // Every unit ends up with a binding. A unit nothing else placed is
      // a TypeScript function with no transport of its own. A test case
      // is no boundary at all, so it keeps none.
      if (
        raw.boundaryBinding === null &&
        matchedPattern?.match.type !== "testCases"
      ) {
        if (unit.packageExportInfo !== undefined) {
          raw.boundaryBinding = packageExportBinding({
            transport: pack.protocol,
            recognition: pack.name,
            packageName: unit.packageExportInfo.packageName,
            exportPath: unit.packageExportInfo.exportPath,
          });
        } else {
          raw.boundaryBinding = functionCallBindingOfDiscoveredUnit(unit, pack);
        }
      }

      settleUncaughtThrows(raw);
      const summary = assembleSummary(raw, options);
      if (options?.gapHandling !== "silent") {
        const stops = [
          ...(inFront?.unfollowed === undefined ? [] : [inFront.unfollowed]),
          ...unfollowedStopsOf(unit, wrappers),
        ];
        summary.gaps.push(...stops.map(unfollowedCallGap));
      }
      if (
        unit.metadata !== undefined &&
        Object.keys(unit.metadata).length > 0
      ) {
        summary.metadata = {
          ...(summary.metadata ?? {}),
          ...unit.metadata,
        };
      }
      summaries.push(summary);
    }

    if (tally !== undefined) {
      tally.unitsDiscovered += units.length;
      tally.summariesProduced += summaries.length - summariesBefore;
      for (const unit of units) {
        const matched = unit.pattern?.match;
        if (matched?.type === "registrationTemplate") {
          tally.helpersMatched.add(matched.helperName);
          recordHelperMatch(pack.name, matched.helperName);
        }
      }
    }
  }

  for (const tally of gatedIn) {
    tally.unitsInGatedFiles += unitsWalkedHere;
  }

  // What the module does when it loads, which is in no unit's body. Once
  // per file, because module scope belongs to the module and not to
  // whichever pack got there first.
  const moduleScope = moduleScopeSummary(
    sourceFile,
    recognizers.access,
    resolution,
    options,
  );
  if (moduleScope !== null) {
    summaries.push(moduleScope);
  }

  return summaries;
}

/**
 * What the module does when it loads. A top level that throws while it
 * is read still gets a summary, with the error as a gap on it.
 */
function moduleScopeSummary(
  sourceFile: SourceFile,
  accessRecognizers: AccessRecognizer[],
  resolution: ResolutionStore | undefined,
  options: ExtractorOptions | undefined,
): BehavioralSummary | null {
  try {
    const lookups = storeLookupsOf(resolution);
    const effects = runAccessRecognizersAtModuleScope(
      sourceFile,
      accessRecognizers,
      resolution,
      lookups.originatesFrom,
      lookups.anchorCallsOf,
    ).map((recognized) => recognized.effect);
    return moduleInitSummary(sourceFile, effects, options);
  } catch (error) {
    return unreadModuleInitSummary(sourceFile, error, options);
  }
}

/**
 * Point this unit at the middleware and error handlers that run around
 * it, each of which has a summary of its own saying what it does.
 *
 * The wrapper's file is recorded as a dependency because the reference
 * says what the wrapper is called there, and a rename changes this
 * summary without touching the file this walk is reading.
 */
function stampWrappers(
  raw: RawCodeStructure,
  unit: DiscoveredUnit,
  wrappers: WrapperIndex | undefined,
  inFront: readonly WrapperReference[] = [],
): void {
  const answer =
    wrappers === undefined ? null : wrapperAnswerFor(unit, wrappers);
  if (answer !== null) {
    recordWrapperAnswer(answer);
  }

  // What the framework runs before it reaches the app comes first.
  const applied = [
    ...inFront,
    ...(wrappers?.wrappersFor(unit) ?? unit.routeWrappers ?? []),
  ];
  if (applied.length === 0) {
    return;
  }
  raw.wrappers = applied;
  for (const wrapper of applied) {
    // A wrapper from a package the run has no source for is recorded
    // under its module, which is not a file that can change.
    if (path.isAbsolute(wrapper.file)) {
      recordFileDependency(wrapper.file);
    }
  }
}

/** What a file of its own puts in front of a route found by where its file is. */
function fileMiddlewareOn(
  unit: DiscoveredUnit,
  binding: BindingExtraction | undefined,
  pack: PatternPack,
  reader: FileMiddlewareReader | undefined,
  runRoot: string | undefined,
): InFrontOfRoute | null {
  if (binding?.path.type !== "fromFilename" || unit.routeFile === undefined) {
    return null;
  }
  const { root } = binding.path;
  const file = unit.routeFile.getFilePath();
  const directory = routingDirectoryOf(file, root, runRoot);
  const served = routePathFromFile(file, binding.path, runRoot);
  return directory === null || served === null
    ? null
    : (reader?.inFrontOf({ directory, root, path: served }, pack) ?? null);
}

/** For each framework that sends a status off a thrown value's fields, those fields, by the pack's name. */
function thrownStatusFieldsByPack(
  frameworks: readonly PatternPack[],
): Record<string, string[]> {
  return Object.fromEntries(
    frameworks.flatMap((pack) => {
      const fields = pack.terminals.flatMap((terminal) =>
        terminal.kind === "throw" ? (terminal.thrownStatusFields ?? []) : [],
      );
      return fields.length === 0 ? [] : [[pack.name, [...new Set(fields)]]];
    }),
  );
}

/** For each framework that sends a status for any throw its fields give none for, that status, by the pack's name. */
function thrownStatusFallbackByPack(
  frameworks: readonly PatternPack[],
): Record<string, number> {
  return Object.fromEntries(
    frameworks.flatMap((pack) => {
      const fallback = pack.terminals.find(
        (terminal) =>
          terminal.kind === "throw" &&
          terminal.thrownStatusFallback !== undefined,
      )?.thrownStatusFallback;
      return fallback === undefined ? [] : [[pack.name, fallback]];
    }),
  );
}

/**
 * Turns each throw the framework sends a status for into that response,
 * on a route with no error handler registered. Where one is, the throw
 * stays for composition to put through it, and a middleware's throws
 * stay for the routes it runs in front of. Code that serves no route
 * keeps its throws too, a page that calls `redirect()` or a client.
 */
function settleUncaughtThrows(raw: RawCodeStructure): void {
  if (
    !sendsResponses(raw.identity.kind, raw.boundaryBinding) ||
    raw.rejections !== undefined ||
    (raw.wrappers ?? []).some((wrapper) => wrapper.onThrow === true)
  ) {
    return;
  }
  raw.branches = raw.branches.map((branch) => {
    const { terminal } = branch;
    if (
      terminal.kind !== "throw" ||
      terminal.statusWhenUncaught === undefined
    ) {
      return branch;
    }
    return {
      ...branch,
      terminal: {
        ...terminal,
        kind: "response",
        statusCode: { type: "literal", value: terminal.statusWhenUncaught },
        body: null,
        exceptionType: null,
      },
    };
  });
}

/**
 * Say how this route's framework spells the parts of a request, so a
 * checker comparing the route's reads against a declared `receives`
 * block knows which read is a header and which is a query parameter.
 *
 * Only a route needs it. The middleware around one takes the same
 * parameters, and the checker applies the route's spelling to it.
 */
function stampRequestSpelling(raw: RawCodeStructure, pack: PatternPack): void {
  if (pack.requestSpelling === undefined) {
    return;
  }
  raw.requestSpelling = pack.requestSpelling;
}

/** Say where this route's handler reads the method and the route, so a checker can tell which of its paths one client reaches. */
function stampRequestReads(raw: RawCodeStructure, pack: PatternPack): void {
  if (pack.requestMethod !== undefined) {
    raw.requestMethod = pack.requestMethod;
  }

  if (pack.requestRoute !== undefined) {
    raw.requestRoute = pack.requestRoute;
  }
}

/**
 * Record the client a GraphQL operation's own call passes. Which
 * service that client talks to is settled later, across the whole run,
 * once every client construction and the pack's bindings are known.
 */
function stampClientChosenAtCall(
  raw: RawCodeStructure,
  unit: DiscoveredUnit,
  pack: PatternPack,
  resolution: ResolutionStore | undefined,
): void {
  const specs = pack.graphqlClients ?? [];
  if (unit.graphqlCall === undefined || specs.length === 0) {
    return;
  }
  const chosen = clientChosenAt(unit.graphqlCall, specs, resolution);
  if (chosen?.kind === "settled") {
    raw.graphqlClient = { ...chosen.client, chosenAtCall: true };
    return;
  }

  if (chosen?.kind === "unresolved") {
    raw.graphqlUnresolvedClient = {
      reference: chosen.reference,
      reason: chosen.reason,
    };
  }
}

/**
 * The calls this unit is read without: its own registration when the
 * receiver would not settle, and any wrapper registered on its app
 * through a factory the store could not follow.
 */
function unfollowedStopsOf(
  unit: DiscoveredUnit,
  wrappers: WrapperIndex | undefined,
): UnfollowedCall[] {
  const stops = [
    ...(unit.unfollowed === undefined ? [] : [unit.unfollowed]),
    ...(unit.routeUnfollowed ?? []),
  ];
  if (wrappers === undefined || unit.registrationSubjectId === undefined) {
    return stops;
  }
  return [...stops, ...wrappers.unfollowedFor(unit.registrationSubjectId)];
}

/**
 * The first project file that loads a module starting with the prefix. One
 * the run was asked to read comes before one of a sibling package.
 */
function fileImporting(
  project: Project,
  modulePrefix: string,
): string | undefined {
  const { listed, others } = loadedSourceOf(project);
  return [...listed, ...others]
    .find(
      (sourceFile) =>
        !sourceFile.isInNodeModules() &&
        moduleLoadsOf(sourceFile).some((load) =>
          load.specifier.startsWith(modulePrefix),
        ),
    )
    ?.getFilePath();
}

/**
 * Move each schema onto one summary standing for the document that
 * declares it, and leave every resolver pointing at that document.
 *
 * A server's `typeDefs` is one schema however many resolvers it
 * declares, and repeating it on each of them makes the artifact grow
 * with the schema times the field count. The checker reads it back
 * through the same label.
 */
function liftSchemasOntoDocuments(summaries: BehavioralSummary[]): void {
  const sdlByDocument = new Map<string, string>();
  for (const summary of summaries) {
    const label = readSourceDocumentMetadata(summary)?.label;
    const graphql = readGraphqlMetadata(summary);
    if (label === undefined || graphql?.schemaSdl === undefined) {
      continue;
    }
    sdlByDocument.set(label, graphql.schemaSdl);
    const { schemaSdl: _movedToTheDocument, ...rest } = graphql;
    summary.metadata = withGraphqlMetadata(summary.metadata, rest);
  }
  for (const [label, schemaSdl] of sdlByDocument) {
    summaries.push(schemaDocumentSummary(label, schemaSdl));
  }
}

/** Binds to no boundary: a client crosses `Query.users`, not a schema. */
function schemaDocumentSummary(
  label: string,
  schemaSdl: string,
): BehavioralSummary {
  return {
    kind: "library",
    location: { file: label, range: { start: 0, end: 0 }, exportName: null },
    identity: { name: label, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: withGraphqlMetadata(
      withSourceDocumentMetadata(undefined, { label }),
      { schemaSdl },
    ),
  };
}

function internalImportsOf(project: Project, file: string): string[] {
  const sourceFile = project.getSourceFile(file);
  if (sourceFile === undefined) {
    return [];
  }
  const targets = new Set<string>();
  const record = (target: SourceFile | undefined): void => {
    if (
      target !== undefined &&
      !target.isInNodeModules() &&
      !target.isDeclarationFile()
    ) {
      targets.add(target.getFilePath());
    }
  };
  for (const load of moduleLoadsOf(sourceFile)) {
    record(loadedFileOf(load));
  }

  for (const target of filesLoadedInLoops(sourceFile)) {
    record(target);
  }

  for (const exp of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportDeclaration,
  )) {
    record(moduleFileOf(exp));
  }
  return [...targets].sort();
}

// A wrapper is a client function whose path or method comes from one of
// its own parameters, so the callers that write a literal are what pin
// down a boundary.
interface WrapperInfo {
  summary: BehavioralSummary;
  func: FunctionRoot;
  sink: WrapperSink;
  /** The pack that read the wrapper as a client. */
  pack: PatternPack;
}

/** What the run reads a wrapper's callers with, the same as any unit's body. */
interface CallerReading {
  packsByFile: ReadonlyMap<SourceFile, PatternPack[]>;
  tallies: Map<string, PackTally>;
  projectHelpers: ProjectHelperIndex;
  resolution: ResolutionStore;
  callsFound: CallsFound;
}

/** The library call inside a wrapper, and how its pack reads a request off it. */
interface WrapperSink {
  call: CallExpression;
  callSite: ClientCallSite;
  /** Every library call in the wrapper, such as a second one that tries again. */
  requests: ReadonlySet<Node>;
  extraction: BindingExtraction;
  /** What the wrapper's own binding says, for a pack that reads a contract. */
  statedMethod: string | null;
  /**
   * The base the instance this call is made on sends under, and how the
   * library joins a path to it. Kept out of the sink reading, which is
   * what tells a wrapper apart from a caller that settles the path: a
   * base in front of a hole would settle every wrapper on the first round.
   */
  base: RequestRead["base"];
  baseUnread: boolean;
}

function expandWrapperCallers(
  summaries: BehavioralSummary[],
  project: Project,
  frameworks: PatternPack[],
  reading: CallerReading,
  options?: ExtractorOptions,
): BehavioralSummary[] {
  const { resolution } = reading;
  const wrappers: WrapperInfo[] = [];
  // Building the lookup walks the project's directory tree, so it waits
  // for the first summary that needs it.
  let lookup: SourceFileLookup | null = null;

  for (const s of summaries) {
    const pack = wrapperPackOf(s, frameworks);
    if (pack === null) {
      continue;
    }
    lookup ??= createSourceFileLookup(project);
    const func = lookup.functionAt(s.location);
    // A function that makes more than one request is one client per
    // request, and one wrapper, read from its first call.
    if (
      func === null ||
      func.getParameters().length === 0 ||
      wrappers.some((wrapper) => wrapper.func === func)
    ) {
      continue;
    }
    const sink = sinkIn(func, pack, s, reading);
    if (
      sink === null ||
      sinkReading(sink, parametersAsHoles(func), resolution) !== null
    ) {
      continue;
    }
    wrappers.push({ summary: s, func, sink, pack });
  }

  if (wrappers.length === 0) {
    return summaries;
  }

  const subUnitCtx = createTsSubUnitContext(resolution);
  const derived: BehavioralSummary[] = [];
  for (const wrapper of wrappers) {
    derived.push(
      ...synthesizeCallerSummaries(
        wrapper,
        resolution,
        (unit, pack) =>
          readCallerBody(unit, pack, wrapper.pack, reading, subUnitCtx),
        options,
      ),
    );
  }
  return [...summaries, ...derived];
}

/**
 * A caller's body, read the way the parent walk reads a unit in the
 * caller's file: with the recognizers of the packs that apply there,
 * stopping at the callbacks those packs claim, and asking the run's
 * store. A file no pack applies to keeps the pack that read the wrapper,
 * as the sub-unit pass does for the same caller.
 */
function readCallerBody(
  unit: DiscoveredUnit,
  pack: PatternPack,
  wrapperPack: PatternPack,
  reading: CallerReading,
  subUnitCtx: SubUnitOpsCarrier,
): RawCodeStructure {
  const file = unit.func?.getSourceFile();
  const packs = (file === undefined
    ? undefined
    : reading.packsByFile.get(file)) ?? [wrapperPack];
  const recognizers = bodyRecognizersOf(
    packs,
    reading.tallies,
    reading.projectHelpers,
  );
  const lookups = storeLookupsOf(reading.resolution);
  return extractCodeStructure(
    unit,
    pack,
    recognizers.invocation,
    recognizers.access,
    computeSubUnitBarriers(
      unit,
      packs,
      subUnitCtx,
      reading.tallies,
      file?.getFilePath() ?? "",
    ),
    reading.resolution,
    lookups.originatesFrom,
    lookups.anchorCallsOf,
    lookups.resolveCallee,
    recognizers.everyUnit,
  );
}

/** The pack a client summary was recognized by, or null when it is not one. */
function wrapperPackOf(
  summary: BehavioralSummary,
  frameworks: PatternPack[],
): PatternPack | null {
  const binding = summary.identity.boundaryBinding;
  if (
    summary.kind !== "client" ||
    binding === null ||
    binding.semantics.name !== "rest"
  ) {
    return null;
  }
  return frameworks.find((p) => p.name === binding.recognition) ?? null;
}

/**
 * The library calls the pack finds in a file: what the walk found, or
 * for a file the walk took from the cache, what discovery finds now. The
 * answer is kept, so a file with several client calls is read once.
 */
function libraryCallsIn(
  file: SourceFile,
  pack: PatternPack,
  { callsFound, resolution }: CallerReading,
): readonly DiscoveredUnit[] {
  const key = callsFoundKey(pack, file);
  const known = callsFound.get(key);
  if (known !== undefined) {
    return known;
  }
  const units = discoverUnits(
    file,
    pack.discovery,
    resolution,
    undefined,
    undefined,
    pack,
  );
  const found = ownCallsAmong(units, pack);
  callsFound.set(key, found);
  return found;
}

/**
 * The function's first library call, when this summary was built from
 * it. A function that makes more than one request has a summary for
 * each, and the order they come in differs between a cold run and one
 * that reuses the cache, so the call decides which summary the wrapper
 * is.
 */
function sinkIn(
  func: FunctionRoot,
  pack: PatternPack,
  summary: BehavioralSummary,
  reading: CallerReading,
): WrapperSink | null {
  const units = libraryCallsIn(func.getSourceFile(), pack, reading);
  for (const unit of units) {
    const pattern =
      unit.pattern ?? pack.discovery.find((d) => d.kind === unit.kind);
    const read = unit.callSite?.request?.read;
    const extraction =
      read === undefined
        ? pattern?.bindingExtraction
        : (extractionOfRead(read) ?? undefined);
    if (
      unit.func !== func ||
      unit.callSite === undefined ||
      extraction === undefined
    ) {
      continue;
    }
    if (!readFrom(summary, unit, pack)) {
      return null;
    }
    const semantics = summary.identity.boundaryBinding?.semantics;
    return {
      call: unit.callSite.callExpression,
      callSite: unit.callSite,
      requests: new Set(
        units.flatMap(({ func: from, callSite }) =>
          from === func && callSite !== undefined
            ? [callSite.callExpression, ...(callSite.sentAgain ?? [])]
            : [],
        ),
      ),
      extraction,
      statedMethod: semantics?.name === "rest" ? semantics.method : null,
      base: read?.base,
      baseUnread: read?.baseUnread === true,
    };
  }
  return null;
}

/** Whether a client summary's binding is the request this unit's call makes. */
function readFrom(
  summary: BehavioralSummary,
  unit: DiscoveredUnit,
  pack: PatternPack,
): boolean {
  const request = unit.callSite?.request;
  if (request === undefined) {
    return true;
  }
  return isDeepStrictEqual(
    summary.identity.boundaryBinding?.semantics,
    requestBinding(request, pack).semantics,
  );
}

/**
 * Where a request hook read the call's URL and method, as the binding
 * the sink reads the call again with under each caller's values. Null
 * for a method read off a whole argument, which no TypeScript client
 * states.
 */
function extractionOfRead(read: RequestRead): BindingExtraction | null {
  const [urlProperty] = read.url.property ?? [];
  const path: BindingExtraction["path"] =
    urlProperty === undefined
      ? { type: "fromArgument", position: read.url.at }
      : {
          type: "fromArgumentProperty",
          position: read.url.at,
          property: urlProperty,
        };
  if (typeof read.method === "string") {
    return { method: { type: "literal", value: read.method }, path };
  }
  const [methodProperty] = read.method.at.property ?? [];
  if (methodProperty === undefined) {
    return null;
  }
  return {
    method: {
      type: "fromArgumentProperty",
      position: read.method.at.at,
      property: methodProperty,
      ...(read.method.default === undefined
        ? {}
        : { default: read.method.default }),
    },
    path,
  };
}

/** The request the sink states under these bindings, or null when it states none. */
function sinkReading(
  sink: WrapperSink,
  bindings: ReadonlyMap<string, Value>,
  resolution: ResolutionStore,
): SinkReading | null {
  const value = sinkUrl(sink, bindings, resolution);
  if (value === undefined) {
    return null;
  }
  const { path, host, tookDefault, fromEnvironment } = requestUrlOf(value);
  // A path of holes still waits on a caller's literal, even at a host
  // suss read, so the expansion goes on outward.
  if (path === undefined || pathIsOnlyHoles(path)) {
    return null;
  }
  const method = sinkMethod(sink, bindings, resolution);
  return method === undefined
    ? null
    : {
        path,
        ...methodFields(method),
        ...(host === undefined ? {} : { host }),
        ...(tookDefault === true ? { tookDefault } : {}),
        ...(fromEnvironment === undefined ? {} : { fromEnvironment }),
      };
}

/** A method the sink sends, and whether something the caller writes after it may replace it. */
interface MethodRead {
  readonly method: string;
  readonly mayBeReplaced: boolean;
}

function methodFields({
  method,
  mayBeReplaced,
}: MethodRead): Pick<SinkReading, "method" | "methodMayBeReplaced"> {
  return { method, ...(mayBeReplaced ? { methodMayBeReplaced: true } : {}) };
}

function sinkArgumentValue(
  sink: WrapperSink,
  position: number,
  bindings: ReadonlyMap<string, Value>,
  resolution: ResolutionStore,
): Value | undefined {
  const argument = sink.call.getArguments()[position];
  return argument === undefined
    ? undefined
    : evaluatedValueUnder(argument, resolution, bindings);
}

function fieldValue(
  record: Value | undefined,
  name: string,
): Value | undefined {
  if (record?.kind !== "record") {
    return undefined;
  }
  const field = record.fields.get(name);
  return field === undefined ? undefined : force(field.value);
}

/** The one method a field comes to, with `fallback` for a field left out. */
function onlyMethod(
  reading: FieldReading,
  fallback: string | undefined,
): MethodRead | undefined {
  const [only, ...others] = new Set(textsWithFallback(reading, fallback));
  if (only === undefined || others.length > 0) {
    return undefined;
  }
  return {
    method: only,
    mayBeReplaced: reading.kind === "read" && reading.mayBeReplaced === true,
  };
}

function sinkUrl(
  sink: WrapperSink,
  bindings: ReadonlyMap<string, Value>,
  resolution: ResolutionStore,
): Value | undefined {
  const p = sink.extraction.path;
  if (p.type === "fromArgument") {
    return sinkArgumentValue(sink, p.position, bindings, resolution);
  }
  if (p.type === "fromArgumentProperty") {
    const record = sinkArgumentValue(sink, p.position, bindings, resolution);
    return fieldValue(record, p.property);
  }
  return undefined;
}

function sinkMethod(
  sink: WrapperSink,
  bindings: ReadonlyMap<string, Value>,
  resolution: ResolutionStore,
): MethodRead | undefined {
  const m = sink.extraction.method;
  if (m.type === "literal") {
    return { method: m.value, mayBeReplaced: false };
  }
  if (m.type === "fromClientMethod") {
    return sink.statedMethod === null
      ? undefined
      : { method: sink.statedMethod, mayBeReplaced: false };
  }
  if (m.type !== "fromArgumentProperty") {
    return undefined;
  }
  const record = sinkArgumentValue(sink, m.position, bindings, resolution);
  // `fetch(url)` with no options sends with the library's default.
  const reading =
    record === undefined ? ABSENT_FIELD : readField(record, m.property);
  return onlyMethod(reading, m.default);
}

/** The method the call's options object sets under these bindings. The library's default does not count. */
function passedMethod(
  sink: WrapperSink,
  bindings: ReadonlyMap<string, Value>,
  resolution: ResolutionStore,
): MethodRead | undefined {
  const m = sink.extraction.method;
  if (m.type !== "fromArgumentProperty") {
    return undefined;
  }
  const record = sinkArgumentValue(sink, m.position, bindings, resolution);
  return record === undefined
    ? undefined
    : onlyMethod(readField(record, m.property), undefined);
}

/**
 * How the expansion reads the sink under a caller's values. Where they
 * leave the path open, a caller that passes the method still sends with
 * it. A method the wrapper sets itself is in its own summary already.
 */
function callerReadingOf(
  wrapper: WrapperInfo,
  resolution: ResolutionStore,
): ReadSink {
  const { sink } = wrapper;
  const setByWrapper =
    passedMethod(sink, parametersAsHoles(wrapper.func), resolution) !==
    undefined;
  return (bindings) => {
    const reading = sinkReading(sink, bindings, resolution);
    if (reading !== null || setByWrapper) {
      return reading;
    }
    const method = passedMethod(sink, bindings, resolution);
    if (method === undefined) {
      return null;
    }
    const url = sinkUrl(sink, bindings, resolution);
    const host = url === undefined ? undefined : hostOf(url);
    return {
      path: null,
      ...methodFields(method),
      ...(host === undefined ? {} : { host }),
    };
  };
}

/** Reads a caller's body as a unit with the given terminals. */
type ReadBody = (unit: DiscoveredUnit, pack: PatternPack) => RawCodeStructure;

function synthesizeCallerSummaries(
  wrapper: WrapperInfo,
  resolution: ResolutionStore,
  readBody: ReadBody,
  options?: ExtractorOptions,
): BehavioralSummary[] {
  const seen = new Set<string>();
  const out: BehavioralSummary[] = [];
  const callers = expandRestWrapperCallers(
    wrapper.func,
    callerReadingOf(wrapper, resolution),
    resolution,
  );

  for (const caller of callers) {
    const key = nodeId(caller.call);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(
      buildCallerSummary(wrapper, caller, resolution, readBody, options),
    );
  }

  return out;
}

function buildCallerSummary(
  wrapper: WrapperInfo,
  { caller: callerFunc, call: callExpr, reading }: WrapperCaller,
  resolution: ResolutionStore,
  readBody: ReadBody,
  options?: ExtractorOptions,
): BehavioralSummary {
  const wrapperBinding = wrapper.summary.identity.boundaryBinding;
  const { callSite: request, requests } = wrapper.sink;
  const place = placeOfHelperCall(
    callExpr,
    requests,
    responseMembersOf(wrapper.pack, request),
    resolution,
  );
  const result = helperResultOf(place, wrapper.pack, request);

  const syntheticPack: PatternPack = {
    name: wrapperBinding?.recognition ?? "unknown",
    // A placeholder: the binding built below overwrites it.
    protocol: wrapperBinding?.transport ?? "http",
    languages: ["typescript"],
    discovery: [],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    ...result.semantics,
  };

  const wrapperPaths = wrapperStatusPaths(wrapper.summary);
  const unit: DiscoveredUnit = {
    func: callerFunc,
    kind: "client",
    name: clientUnitName(callerFunc),
    callSite: {
      callExpression: callExpr,
      methodName: wrapper.summary.identity.name,
      ...result.callSite,
      ...(wrapperPaths === null ? {} : { wrapperPaths }),
    },
  };

  const raw = readBody(unit, syntheticPack);
  const { base } = wrapper.sink;
  raw.boundaryBinding = restBinding({
    transport: wrapperBinding?.transport ?? "http",
    method: reading.method,
    path: pathUnderBase(reading, base),
    host: reading.host ?? base?.host,
    recognition: wrapperBinding?.recognition ?? "unknown",
  });
  if (
    reading.tookDefault === true ||
    (wrapper.sink.baseUnread && reading.host === undefined)
  ) {
    raw.urlPartUnread = true;
  }
  if (reading.methodMayBeReplaced === true) {
    raw.methodMayBeReplaced = true;
  }
  Object.assign(
    raw,
    environmentPartsUnder(base, reading),
    clientResponseFieldsThroughWrapper(wrapper.summary),
  );

  const summary = assembleSummary(raw, options);
  summary.metadata = {
    ...(summary.metadata ?? {}),
    derivedFromWrapper: {
      file: wrapper.summary.location.file,
      name: wrapper.summary.identity.name,
    },
  };
  summary.confidence = {
    source: "inferred_static",
    level: "low",
    reason: `suss read this call through the client helper ${wrapper.summary.identity.name}, so what it sends and handles is inferred from the helper's code`,
  };
  return summary;
}

/** The caller's path under the base its instance sends to, which an absolute URL replaces. */
function pathUnderBase(
  reading: SinkReading,
  base: WrapperSink["base"],
): string | null {
  if (
    reading.path === null ||
    reading.host !== undefined ||
    base?.path === undefined
  ) {
    return reading.path;
  }
  return joinedPath(base.joins, base.path, reading.path);
}

// A run without a settled root (a caller-supplied Project and no
// projectRoot) falls back to the summaries' common directory, which
// at least spells every id in the run from one place.
function named(
  summaries: BehavioralSummary[],
  workspace: string | undefined,
  runRoot: string | undefined,
  modules: readonly SettledModule[],
): BehavioralSummary[] {
  const projectRoot =
    runRoot ?? commonDirectoryOf(summaries.map((s) => s.location.file));
  nameSummaries(summaries, {
    workspace: workspace ?? workspaceNameFor(projectRoot),
    projectRoot,
  });
  stampModules(summaries, modules, projectRoot);
  return summaries;
}

export interface TypeScriptAdapterConfig extends CacheListeners {
  tsConfigFilePath?: string;
  /** Absolute. The folder to read when the project has no tsconfig. A run reads every source file in it. */
  directory?: string;
  /**
   * Absolute. Every id's file path is relative to this directory. When
   * absent, settled by workspaceRootFor from the tsconfig's directory, or
   * from `directory`.
   */
  projectRoot?: string;
  /** Separates two services in one repository whose file names match. */
  workspace?: string;
  project?: Project;
  frameworks: PatternPack[];
  extractorOptions?: ExtractorOptions;
  /** A `library` summary per function reachable by a static call edge. */
  includeReachable?: boolean;
  /**
   * Goes on without a file whose walk throws or that can't be opened, and
   * reports it in `RunUnread.filesSkipped`. Off by default, where the error
   * ends the run.
   */
  skipFailedFiles?: boolean;
  onTiming?: (report: TimingReport) => void;
  onCacheDiagnostic?: (diagnostic: CacheDiagnostic) => void;
  /** Called with the run's read of the tsconfig, on a run the cache serves too. `extractFromFiles` doesn't read it. */
  onTsconfigRead?: (read: TsconfigRead) => void;
  /** Not called on a cache hit, where no stage ran. */
  onExtractionReport?: (report: ExtractionReport) => void;
  /** Called with what the run could not read, on a run the cache serves too. */
  onRunUnread?: (unread: RunUnread) => void;
  /**
   * Absolute. `.suss/cache/` in `walkedDirectory` when set, otherwise
   * beside the tsconfig or in `directory`, or under `SUSS_CACHE_DIR` when
   * that is set; `null` turns it off.
   */
  cacheDir?: string | null;
  /** The modules the project lists in `suss.json`, with absolute paths. */
  modules?: readonly DeclaredModule[];
  /**
   * Absolute. Walks only the tsconfig's files under this directory, for a
   * tsconfig found above the directory a run was pointed at.
   */
  walkedDirectory?: string;
}

export interface TypeScriptAdapter extends LanguageAdapter {
  /** Kept off `LanguageAdapter`, so a caller needing ts-morph asks for it. */
  readonly tsProject: Project;
  extractFromFiles(filePaths: string[]): Promise<BehavioralSummary[]>;
  extractAll(): Promise<BehavioralSummary[]>;
  /**
   * Re-reads the files that changed on disk since the last `extractAll`,
   * so the next one describes the tree as it is now and keeps the parse
   * of every other file. A process that keeps the adapter between runs
   * calls this before each one. `changedPaths` are files the caller knows
   * were written; the rest are found by their stamps.
   */
  refresh(changedPaths?: readonly string[]): RefreshReport;
  /**
   * Loads the files a run walks and everything they import, and builds
   * the compiler's program, without extracting. A run served whole from
   * the cache loads nothing, so a process that keeps the adapter calls
   * this once while nobody is waiting, and the first edit after that
   * finds the program built.
   */
  loadProgram(): Promise<void>;
}

/**
 * The adapter a method was called on, so starting over can point its
 * `tsProject` at the new project. Undefined for a method called detached.
 */
type HoldsProject = { tsProject: Project } | undefined;

export interface RefreshReport {
  /** Files parsed again because their text changed. */
  changed: string[];
  /** Why the adapter started over with a new project, or null. */
  startedOver: string | null;
}

/**
 * Fix the walked-file list, then load the import graph under it. On a
 * gated run the candidates are not in the project yet, and the load
 * pass inserts each file after everything it imports with the
 * candidates last, so the compiler's program build never descends a
 * whole re-export chain from its top (#211). The walked list is the
 * candidates either way; the files loaded under them are reachable,
 * never walked for units.
 */
function loadRunFiles(
  project: Project,
  candidatePaths: string[] | null,
  timer: Timer,
): { sourceFiles: SourceFile[]; deep: DeepImportGraphs } {
  if (candidatePaths !== null) {
    const deep = timer.time("loadImportGraphs", () =>
      loadImportGraphsDepthFirstFromPaths(project, candidatePaths),
    );
    const sourceFiles = timer.time("project.getSourceFiles", () =>
      candidatePaths.flatMap((p) => {
        const sf = project.getSourceFile(p);
        return sf !== undefined && !sf.isDeclarationFile() ? [sf] : [];
      }),
    );
    return { sourceFiles, deep };
  }

  // One enumeration, reused by every phase, since per-phase calls
  // dominate on a large monorepo. The load pass runs after the list is
  // taken, so the run walks the same files it would have without it.
  const sourceFiles = timer.time("project.getSourceFiles", () =>
    project.getSourceFiles().filter((sf) => !sf.isDeclarationFile()),
  );
  const deep = timer.time("loadImportGraphs", () =>
    loadImportGraphsDepthFirst(sourceFiles),
  );
  return { sourceFiles, deep };
}

/** What this adapter stores in a cached file's opaque `meta` slot. */
interface TsCacheMeta {
  /** Mount prefixes the walk consumed, by mounted router node id. */
  mountPrefixes: Record<string, string>;
  /** Registration helpers the walk matched a call to. */
  helpers: { pack: string; helper: string }[];
  /** Functions the walk found the platform fills parameters of. */
  handedIn: HandedInTo[];
  /** What the walk was told about the middleware around each unit. */
  wrapperAnswers: WrapperAnswer[];
  /** The calls the walk read routes from. */
  routeCalls: RouteCall[];
  /** See `importsPassedOn`. */
  passedOn: string;
}

/**
 * `.suss/cache/` in the walked directory, or in the project's own when the
 * run walks all of it. A cache directory keeps only a couple of entries,
 * so packages read one at a time under one tsconfig each need their own.
 * A caller that supplies its own project passes a cache directory or runs
 * without one.
 */
function defaultCacheDir(
  { walkedDirectory }: TypeScriptAdapterConfig,
  source: ProjectSource | null,
): string | null {
  const directory = walkedDirectory ?? source?.directory;
  return directory === undefined ? null : extractionCacheDirFor(directory);
}

/** Null for a caller that gives no place to read from, only a project of its own or none. */
function sourceOf({
  tsConfigFilePath,
  walkedDirectory,
  directory,
  onTsconfigRead,
}: TypeScriptAdapterConfig): ProjectSource | null {
  if (tsConfigFilePath !== undefined) {
    return tsconfigSource(tsConfigFilePath, walkedDirectory, onTsconfigRead);
  }
  return directory === undefined ? null : folderSource(directory);
}

export function createTypeScriptAdapter(
  suppliedConfig: TypeScriptAdapterConfig,
): TypeScriptAdapter {
  // Workspace-marked patterns become concrete per-package ones, and the
  // module list becomes a pack, before anything else reads the pack list.
  const modules = settleTypeScriptModules(suppliedConfig.modules);
  const surfacePack = moduleSurfacePack(modules);
  const source = sourceOf(suppliedConfig);
  const anchor = suppliedConfig.projectRoot ?? source?.directory;
  const platforms = settlePlatforms(
    expandWorkspacePatterns(suppliedConfig.frameworks, anchor),
    anchor,
  );
  const config: TypeScriptAdapterConfig = {
    ...suppliedConfig,
    frameworks: [
      ...platforms.frameworks,
      ...(surfacePack === null ? [] : [surfacePack]),
    ],
  };

  // Settled once, before any file loads, so a cached run and a cold
  // run of the same command measure their ids from the same directory.
  const runRoot =
    config.projectRoot ??
    (source === null ? undefined : workspaceRootFor(source.directory));
  // Which files are test code is measured from the same directory, so a
  // unit the facts treat as a test's is one pairing leaves out too.
  const prepared = (made: Project): Project => {
    shareLibraryFiles(made);
    scopeFilesAsModules(made);
    if (runRoot !== undefined) {
      startRunAt(made, runRoot);
    }
    return made;
  };

  const newProject = (): Project => {
    if (source !== null) {
      return prepared(source.open());
    }
    const made = openProject({ skipAddingFilesFromTsConfig: true });
    pinAutomaticTypes(made);
    return prepared(made);
  };
  const suppliedProject = (supplied: Project): Project => {
    forgetEarlierRuns(supplied);
    return prepared(supplied);
  };
  let loaded = emptyLoadedState();
  let project =
    config.project === undefined
      ? newProject()
      : suppliedProject(config.project);
  // An adapter that made its project picks the files it walks on every
  // run, so a later run on a kept project walks the same files a fresh
  // process would.
  const ownSource = config.project === undefined ? source : null;

  // Every file the project lists, which bounds what closure expansion may
  // lazy-add, so a run never pulls in `node_modules`.
  let projectFileSet: ReadonlySet<string> | undefined;
  // False until a run or loadProgram has loaded the walked files.
  let programLoaded = false;
  const startOver = (holder: HoldsProject): void => {
    loaded = emptyLoadedState();
    project = newProject();
    if (holder !== undefined) {
      holder.tsProject = project;
    }
    projectFileSet = undefined;
    programLoaded = false;
  };

  const cacheDir = declineWhenRunFromSource(
    config.cacheDir === null
      ? null
      : (config.cacheDir ?? defaultCacheDir(config, source)),
  );
  const cache: CacheLayer<TsCacheMeta, ScanRecord> = createCacheLayer<
    TsCacheMeta,
    ScanRecord
  >(cacheDir, config);
  // The paths in the key as the cache writes them, which the stamps of
  // files a pack reads off disk have to match.
  const keyPaths =
    cacheDir === null
      ? undefined
      : (source === null
          ? storedPathsOfRun(config.walkedDirectory)
          : storedPathsOfFolder(source.directory)
        ).paths.keyText;
  const packsDigest = `${computeAdapterPacksDigest(
    config.frameworks.map((p) =>
      p.version !== undefined
        ? { name: p.name, version: p.version }
        : { name: p.name },
    ),
  )}|${extractionConfigStamp({
    gapHandling: config.extractorOptions?.gapHandling,
    includeReachable: config.includeReachable !== false,
    modules,
    walkedDirectory: config.walkedDirectory,
  })}|ws:${workspaceExpansionStamp(config.frameworks, keyPaths)}|pf:${projectFileStamp(platforms.manifests, keyPaths)}`;

  // The cache stores summaries before their wrappers are composed, so every
  // path composes on the way out, a cache hit included.
  const composeOptions = {
    ...config.extractorOptions,
    thrownStatusFields: thrownStatusFieldsByPack(config.frameworks),
    thrownStatusFallbacks: thrownStatusFallbackByPack(config.frameworks),
  };
  const withWrappersComposed = (
    summaries: readonly BehavioralSummary[],
  ): BehavioralSummary[] => composeUnits(summaries, composeOptions);

  const readingOf = (
    sourceFiles: SourceFile[],
    tallies: Map<string, PackTally>,
    timer: Timer,
    rest: Pick<FileReading, "caching" | "plan" | "mayWalk">,
  ): FileReading => ({
    project,
    frameworks: config.frameworks,
    options: config.extractorOptions,
    includeReachable: config.includeReachable !== false,
    skipFailedFiles: config.skipFailedFiles === true,
    sourceFiles,
    projectFileSet,
    sourceDir: source?.directory,
    tsconfig:
      config.tsConfigFilePath === undefined
        ? undefined
        : path.resolve(config.tsConfigFilePath),
    runRoot,
    tallies,
    timer,
    ...rest,
  });

  const inWalkedProject = (file: SourceFile): boolean => {
    const filePath = file.getFilePath();
    return (
      projectFileSet?.has(filePath) !== false &&
      (config.walkedDirectory === undefined ||
        filesUnder([filePath], config.walkedDirectory).length > 0)
    );
  };

  // Composed after the cache write, since a route's wrappers depend on the
  // whole run and a stored route stays reusable. Named last, so a call can
  // point at anything the run produced.
  const finishRun = (
    read: FilesRead,
    reading: FileReading,
    filesInProject: number | null,
  ): BehavioralSummary[] => {
    const { timer, sourceFiles } = reading;
    const composed = timer.time("composeWrappers", () =>
      withWrappersComposed(read.summaries),
    );

    if (config.onTiming !== undefined) {
      config.onTiming(timer.report());
    }

    config.onRunUnread?.(read.unread);
    const walkedRoot = walkedRootOf(sourceFiles);
    if (config.onExtractionReport !== undefined) {
      config.onExtractionReport(
        buildExtractionReport({
          packs: config.frameworks,
          tallies: reading.tallies,
          filesInProject,
          filesWalked: read.walkList.length,
          summaries: composed,
          tsConfigFilePath: config.tsConfigFilePath,
          projectRoot: walkedRoot,
          filesWithUnreadableExports: unreadableExportFiles(),
          reassignedNamesUnstated: reassignedNamesUnstated(),
          contributedPatterns: (packName) =>
            read.projectHelpers.patternsFor(packName),
        }),
      );
    }

    return named(composed, config.workspace, runRoot ?? walkedRoot, modules);
  };

  /** Notes what this run read, and starts over when a kept project can't go on with it. */
  const settleOn = (
    holder: HoldsProject,
    folder: string,
    listed: ProjectRead,
  ): void => {
    if (noteRunRead(loaded, config.tsConfigFilePath, listed) !== null) {
      startOver(holder);
      noteRunRead(loaded, config.tsConfigFilePath, listed);
    }
    admitListedFiles(project, folder, listed);
  };

  const loadWalkedFiles = async (
    holder: HoldsProject,
    from: ProjectSource,
  ): Promise<void> => {
    const listed = from.read();
    settleOn(holder, from.directory, listed);
    const lazy = await createLazyProject(
      listed,
      config.frameworks,
      config.walkedDirectory,
    );
    projectFileSet = lazy.projectFileSet;
    const { deep } = loadRunFiles(project, lazy.candidatePaths, noopTimer());
    warmExportChains(deep.deepRoots);
    project.getTypeChecker().compilerObject;
    programLoaded = true;
  };

  const refreshNow = (
    holder: HoldsProject,
    changedPaths: readonly string[],
  ): RefreshReport => {
    if (ownSource === null) {
      return { changed: [], startedOver: null };
    }
    const outcome = refreshLoadedProject(
      project,
      loaded,
      config.tsConfigFilePath,
      changedPaths,
    );
    if (outcome.startOver === null) {
      return { changed: outcome.changed, startedOver: null };
    }
    startOver(holder);
    return { changed: [], startedOver: outcome.startOver };
  };

  return {
    tsProject: project,

    refresh(changedPaths: readonly string[] = []): RefreshReport {
      return refreshNow(this, changedPaths);
    },

    async loadProgram(): Promise<void> {
      if (ownSource === null) {
        return;
      }
      if (!programLoaded) {
        await loadWalkedFiles(this, ownSource);
      }
      // The first refresh reads every loaded file to compare it with its
      // parse, which this keeps off the first edit.
      refreshNow(this, []);
    },

    async extractFromFiles(filePaths: string[]): Promise<BehavioralSummary[]> {
      const timer = createTimer();
      const tallies = startRun(config.frameworks);

      const sourceFiles: SourceFile[] = [];
      for (const fp of filePaths) {
        // The caller asked for this file by name, so load it whatever the
        // gate would have decided.
        let sourceFile = project.getSourceFile(fp);
        if (sourceFile === undefined) {
          try {
            sourceFile = project.addSourceFileAtPath(fp);
          } catch {
            continue;
          }
        }
        sourceFiles.push(sourceFile);
      }

      // Read the way a full run reads a file it cannot serve from the
      // cache, so a file gives the same summaries whichever run asked.
      const reading = readingOf(sourceFiles, tallies, timer, {
        caching: false,
        plan: null,
        mayWalk: () => false,
      });
      return finishRun(readWalkedFiles(reading), reading, null);
    },

    async extractAll(): Promise<BehavioralSummary[]> {
      const timer = createTimer();
      const tallies = startRun(config.frameworks);

      // Read before bootstrap so the cache check below can run against
      // it, and a hit costs no parsing.
      const listed =
        ownSource === null
          ? null
          : timer.time("readTsconfigFileList", () => ownSource.read());
      if (listed !== null && ownSource !== null) {
        settleOn(this, ownSource.directory, listed);
      }
      const foldersSkipped = skippedFoldersOf(listed, config);

      // Nothing reads the digest or the file list when the run is not
      // caching, and settling either walks the tree for every template
      // a pack reads.
      let cacheFiles: string[] | null = null;
      const adapterPacksDigest =
        cacheDir === null
          ? packsDigest
          : timer.time("cache.digest", () => {
              cacheFiles =
                listed?.fileNames ??
                project.getSourceFiles().map((sf) => sf.getFilePath());
              const settings = compilerSettingsText(
                listed?.options ?? project.getCompilerOptions(),
              );
              const kind = config.tsConfigFilePath === undefined ? "dir" : "ts";
              const base = `${packsDigest}|${kind}:${(keyPaths ?? String)(settings)}`;
              return runDigest(base, config.frameworks, cacheFiles, {
                asStored: keyPaths,
                tallies,
                root: runRootOf({ projectRoot: runRoot, files: cacheFiles }),
                adapterInputs: installedLibraryManifests(
                  config.frameworks,
                  source?.directory ?? runRoot,
                ),
              });
            });

      const cacheInput: CacheInput = {
        // Empty when cacheDir is null: a no-op cache layer never reads
        // the file list, so there is nothing worth resolving early.
        files: cacheFiles ?? [],
        adapterPacksDigest,
        ...(config.tsConfigFilePath !== undefined
          ? { configPath: config.tsConfigFilePath }
          : {}),
        ...(source !== null ? { directory: source.directory } : {}),
        finishedWith: JSON.stringify([
          config.workspace ?? workspaceNameFor(runRoot),
          runRoot,
        ]),
      };
      const lookup = await timer.timeAsync("cache.lookup", () =>
        cache.lookup(cacheInput),
      );
      if (config.onCacheDiagnostic !== undefined) {
        config.onCacheDiagnostic(lookup.diagnostic);
      }
      if (lookup.kind === "hit") {
        config.onRunUnread?.(withFoldersSkipped(lookup.unread, foldersSkipped));
        if (config.onTiming !== undefined) {
          config.onTiming(timer.report());
        }
        return named(
          withWrappersComposed(lookup.summaries),
          config.workspace,
          runRoot,
          modules,
        );
      }
      // The cache records the stamps its lookup took, so a kept project is
      // checked against the disk again after them, before anything is read.
      if (
        cacheDir !== null &&
        listed !== null &&
        ownSource !== null &&
        refreshNow(this, []).startedOver !== null
      ) {
        settleOn(this, ownSource.directory, listed);
      }

      // A files-changed miss can still reuse per file, when the entry
      // recorded which file each summary came from.
      const stored =
        lookup.diagnostic.missReason === "files-changed"
          ? await timer.timeAsync("cache.plan", () => cache.plan(cacheInput))
          : null;
      // The entry doesn't say which files import one that wasn't opened, so
      // once it can be, every file is read again.
      const plan =
        stored !== null && anyOpensNow(stored.unread.filesSkipped)
          ? null
          : stored;
      if (plan !== null && plan.changed.size === 0 && plan.removed.size === 0) {
        // Stamps moved but every content hash matched: a touch, not an
        // edit. Refresh the stamps so the next run hits on stats alone.
        try {
          await cache.write(
            cacheInput,
            plan.allSummaries(),
            plan.unread,
            plan.attribution(),
          );
        } catch {
          // A failed refresh costs the next run a rehash, nothing more.
        }
        config.onRunUnread?.(withFoldersSkipped(plan.unread, foldersSkipped));
        if (config.onCacheDiagnostic !== undefined) {
          config.onCacheDiagnostic({ kind: "hit" });
        }
        if (config.onTiming !== undefined) {
          config.onTiming(timer.report());
        }
        return named(
          withWrappersComposed(plan.allSummaries()),
          config.workspace,
          runRoot,
          modules,
        );
      }

      let candidatePaths: string[] | null = null;
      if (listed !== null) {
        const lazy = await timer.timeAsync("lazyProjectInit", () =>
          createLazyProject(listed, config.frameworks, config.walkedDirectory),
        );
        candidatePaths = lazy.candidatePaths;
        projectFileSet = lazy.projectFileSet;
      }

      // A file with the same text, in a project with the same files,
      // imports what it did last time, so the load walk skips resolving it.
      if (plan !== null) {
        rememberResolvedImports(project, plan.resolvedImports);
        rememberProgramImports(project, plan);
      }
      const { sourceFiles, deep } = loadRunFiles(
        project,
        candidatePaths,
        timer,
      );
      timer.time("warmExportChains", () => warmExportChains(deep.deepRoots));
      programLoaded = true;

      const { reading, read } = readFromPlan(
        readingOf(sourceFiles, tallies, timer, {
          caching: cacheDir !== null,
          plan,
          mayWalk: inWalkedProject,
        }),
      );

      if (config.onCacheDiagnostic !== undefined && reading.plan !== null) {
        config.onCacheDiagnostic({
          kind: "partial",
          partial: {
            filesChanged: reading.plan.changed.size,
            filesRemoved: reading.plan.removed.size,
            rootsReused: read.validRoots.size,
            rootsReextracted: read.walkList.length,
            rootsDeclined: reading.plan.rootsDeclined,
            summariesReused: read.reusedOwners.size,
          },
        });
      }

      await timer.timeAsync("cache.write", async () => {
        // An empty result is never cached. Serving one would skip the
        // stages that fill the funnel, so a misconfigured project would
        // get "0 summaries" with no explanation ever after.
        if (!reading.caching || read.summaries.length === 0) {
          return;
        }
        try {
          const attribution = buildCacheAttribution({
            project,
            plan: reading.plan,
            validRoots: read.validRoots,
            sinkByRoot: read.sinkByRoot,
            ownersBySummary: read.ownersBySummary,
            closureOwnership: read.closureOwnership,
            unitKeyBySummary: read.closureFacts.unitKeyBySummary,
            filesByKey: read.closureFacts.filesByKey,
            keysHooksThrewIn: read.closureFacts.keysHooksThrewIn ?? new Set(),
            nothingReusable: runWideHookThrew(reading.tallies),
            scans: read.closureFacts.scans ?? new Map(),
            packsByFile: read.packsByFile,
            reachedByFile: read.reachedByFile,
            // The passes' own additions (markers, schema documents) included.
            summaries: read.summaries,
            reusedOwners: read.reusedOwners,
          });
          await cache.write(
            cacheInput,
            read.summaries,
            read.unread,
            attribution,
          );
        } catch {
          // A failed cache write must not fail the extract.
        }
      });

      return finishRun(
        { ...read, unread: withFoldersSkipped(read.unread, foldersSkipped) },
        reading,
        // A folder's list isn't one anybody wrote, so the report leaves it out.
        listed === null || config.tsConfigFilePath === undefined
          ? null
          : listed.fileNames.length,
      );
    },
  };
}

/** The folders a run would have walked if the system had let suss list them. */
function skippedFoldersOf(
  listed: ProjectRead | null,
  { skipFailedFiles, walkedDirectory }: TypeScriptAdapterConfig,
): SkippedFile[] {
  const skipped = new SkippedFiles(skipFailedFiles === true);
  for (const [folder, error] of listed?.refusedFolders ?? []) {
    if (
      walkedDirectory === undefined ||
      isSameOrUnder(folder, walkedDirectory)
    ) {
      skipped.addFolder(folder, error);
    }
  }
  return skipped.list();
}

/**
 * Each pack's tally for a new run, with every record of what the last
 * run could not read cleared.
 */
function startRun(frameworks: PatternPack[]): Map<string, PackTally> {
  forgetFunctionsUnread();
  forgetUnreadableExportFiles();
  forgetReassignedNamesUnstated();
  return createPackTallies(frameworks, undefined, recordHookThrow);
}

/** Hooks asked for the whole run, whose answer any record can be made from. */
const RUN_WIDE_HOOKS: ReadonlySet<string> = new Set([DECLARE_HOOK, DIRS_HOOK]);

/**
 * Whether a run-wide hook threw. Its answer is kept and read in places
 * that do not say who asked, so the throw counts against every record.
 */
function runWideHookThrew(tallies: ReadonlyMap<string, PackTally>): boolean {
  return [...tallies.values()].some((tally) =>
    tally.failures.some((failure) => RUN_WIDE_HOOKS.has(failure.hook)),
  );
}

/** Hooks that say which functions are units. */
const CLAIMING_HOOKS: ReadonlySet<string> = new Set([
  DISCOVERY_HOOK,
  SUB_UNITS_HOOK,
]);

/**
 * Whether two runs could have claimed different functions because the
 * hooks that claim them threw differently. A throw hides claims on any
 * function, and whoever reaches one reads it differently once it is
 * claimed, so the second run cannot use a record of the first.
 */
function claimsCouldDiffer(before: RunUnread, now: RunUnread): boolean {
  const throwsOf = (unread: RunUnread): string =>
    JSON.stringify(
      unread.failures.filter((failure) => CLAIMING_HOOKS.has(failure.hook)),
    );
  return throwsOf(before) !== throwsOf(now);
}

/**
 * Reads the walked files with what the cache plan lets the run reuse, or
 * reads every one of them when the plan turns out to come from a run that
 * could have claimed different functions, or from before any unit had a
 * parameter that the platform fills.
 */
function readFromPlan(reading: FileReading): {
  reading: FileReading;
  read: FilesRead;
} {
  const { frameworks, plan } = reading;
  const beforeReading = createPackTallies(frameworks, reading.tallies);
  const read = readWalkedFiles(reading);
  if (
    plan === null ||
    !(read.outdatedByHandedIn || claimsCouldDiffer(plan.unread, read.unread))
  ) {
    return { reading, read };
  }
  const everyFile: FileReading = {
    ...reading,
    plan: null,
    tallies: createPackTallies(frameworks, beforeReading, recordHookThrow),
  };
  return { reading: everyFile, read: readWalkedFiles(everyFile) };
}

/** What a run reads its walked files with, once they are loaded. */
interface FileReading {
  project: Project;
  frameworks: PatternPack[];
  options: ExtractorOptions | undefined;
  includeReachable: boolean;
  skipFailedFiles: boolean;
  /** The files walked for units, which every index is built from. */
  sourceFiles: SourceFile[];
  /** Whether the walk may take in a file outside `sourceFiles` that an app is passed to. */
  mayWalk: (file: SourceFile) => boolean;
  /** What the closure walk may add to the project, which keeps `node_modules` out. */
  projectFileSet: ReadonlySet<string> | undefined;
  /** The folder the adapter was pointed at (tsconfig folder or directory). */
  sourceDir: string | undefined;
  /** Undefined for a folder read without one. */
  tsconfig: string | undefined;
  runRoot: string | undefined;
  tallies: Map<string, PackTally>;
  timer: Timer;
  /** Whether the run keeps what the cache write needs. */
  caching: boolean;
  /** What an earlier run left that this one can reuse, or null to walk every file. */
  plan: PartialPlan<TsCacheMeta, ScanRecord> | null;
}

/** The summaries a read produced, with what the cache write and the extraction report take from it. */
interface FilesRead {
  summaries: BehavioralSummary[];
  walkList: SourceFile[];
  packsByFile: Map<SourceFile, PatternPack[]>;
  /** See `ResolutionStore.reachedByFile`. Empty when the run keeps no cache. */
  reachedByFile: Map<string, string>;
  projectHelpers: ProjectHelperIndex;
  validRoots: Set<string>;
  /** Whether a reused result was read before any unit took something from the platform, and one now does. */
  outdatedByHandedIn: boolean;
  sinkByRoot: Map<string, DependencySink>;
  ownersBySummary: Map<BehavioralSummary, Set<string>>;
  closureOwnership: ClosureOwnership | null;
  closureFacts: ClosureFacts;
  reusedOwners: Map<BehavioralSummary, string[]>;
  /** What the run could not read, in the files it reused too. */
  unread: RunUnread;
}

/**
 * Reads the files a run walks into summaries: the indexes the walk looks
 * things up in, discovery with the project's own helpers, the callers of
 * request wrappers, the callbacks a pack claims, the functions the units
 * reach, and the passes over the whole set. A full run and a run over
 * named files both read through here, so a file gives the same summaries
 * whichever one asked. Only a full run brings a cache plan. Without one,
 * every file is walked and nothing is reused.
 */
function readWalkedFiles(reading: FileReading): FilesRead {
  const {
    project,
    frameworks,
    options,
    includeReachable,
    tallies,
    timer,
    caching,
    plan,
  } = reading;
  const resolution = ResolutionStore.forPacks(frameworks, tallies, caching);
  const packsByFile = timer.time("preFilter", () =>
    computePackApplicability(
      reading.sourceFiles,
      frameworks,
      resolution,
      tallies,
    ),
  );

  // An app built in one file and registered on in another is joined
  // by facts in the file that passed it, which no query reaches.
  timer.time("registeringFiles", () =>
    readRegisteringFiles(packsByFile, resolution),
  );
  timer.time("filesGivenRoutables", () =>
    addFilesGivenRoutables(packsByFile, resolution, reading.mayWalk),
  );
  const plugins = timer.time("pluginApps", () =>
    findPluginApps(packsByFile, resolution, reading.mayWalk),
  );
  const sourceFiles = [
    ...new Set([...reading.sourceFiles, ...packsByFile.keys()]),
  ];

  // Where a question about a parameter looks for the calls that
  // filled it.
  resolution.notePossibleCallers(packsByFile.keys());

  // A write to a library's default base changes calls in files that
  // never import the one making it.
  timer.time("watchedWrites", () => resolution.readWatchedWrites(sourceFiles));

  const root = runRootOf({
    projectRoot: reading.runRoot,
    files: sourceFiles.map((sf) => sf.getFilePath()),
  });

  // A route on a mounted router needs the mount's prefix folded into
  // its path before the walk below builds its binding.
  const mountPrefixes = timer.time("mountPrefix", () =>
    buildMountPrefixIndex(packsByFile, resolution, root, plugins),
  );

  // A route's own body is not all of its wire behaviour, so the
  // middleware and error handlers registered on the same app get
  // summarized too, and the route points at them.
  const wrappers = timer.time("wrapperIndex", () =>
    buildWrapperIndex(packsByFile, resolution, mountPrefixes, root),
  );
  const rejectionReader = createRejectionReader(
    project,
    sourceFiles,
    resolution,
  );
  const fileMiddleware = createFileMiddlewareReader(project, resolution);

  // A helper the project wrote in front of a library is read once
  // here, so the pack's own matchers run at the call site instead.
  const projectHelpers = timer.time("helperIndex", () =>
    buildProjectHelperIndex(sourceFiles, frameworks, packsByFile, resolution, {
      tallies,
      root,
    }),
  );

  // Which stored files survive: their own hash and recorded dependencies
  // unchanged, the same packs applying, and this run's indexes giving
  // every mount prefix and middleware list the walk was given.
  const reachedByFile = caching
    ? timer.time("reachedByFile", () =>
        joinedByFile(
          resolution.reachedByFile(project),
          addedDeclarationsIn(project),
        ),
      )
    : new Map<string, string>();
  if (plan !== null) {
    timer.time("newCallers", () =>
      dropWhatCallersChanged(plan, project, { resolution, reachedByFile }),
    );
  }
  const validRoots = new Set<string>();
  if (
    plan !== null &&
    !runWideHookThrew(tallies) &&
    !changesWatchedWrite(plan, resolution)
  ) {
    const packNamesByPath = new Map<string, string>();
    for (const [sf, packs] of packsByFile) {
      packNamesByPath.set(
        sf.getFilePath(),
        packs
          .map((p) => p.name)
          .sort()
          .join(","),
      );
    }
    for (const rootPath of plan.validRoots) {
      const record = plan.roots.get(rootPath);
      if (record === undefined) {
        continue;
      }
      if (
        !mountAssumptionsAgree(record, mountPrefixes) ||
        !wrapperAnswersAgree(record.meta.wrapperAnswers, wrappers, project)
      ) {
        continue;
      }
      const stored = [...record.packs].sort().join(",");
      if ((packNamesByPath.get(rootPath) ?? "") !== stored) {
        continue;
      }
      validRoots.add(rootPath);
    }
  }
  const reused =
    plan !== null && validRoots.size > 0 ? plan.reuse(validRoots) : null;

  const claimedUnits = new Map<string, ClaimedUnit>();
  if (reused !== null && plan !== null) {
    // Replay the claims the reused walks made, so a re-walked file skips
    // the units a reused file's walk already owns, and the helpers those
    // walks matched, since the files walked now might not call them.
    for (const rootPath of validRoots) {
      const record = plan.roots.get(rootPath);
      for (const claim of record?.claims ?? []) {
        claimedUnits.set(claim.key, { pack: claim.pack, file: rootPath });
      }
      for (const { pack, helper } of record?.meta.helpers ?? []) {
        tallies.get(pack)?.helpersMatched.add(helper);
      }
    }
  }

  const walkList =
    reused === null
      ? sourceFiles
      : sourceFiles.filter((sf) => !validRoots.has(sf.getFilePath()));

  let lookup: SourceFileLookup | undefined;
  const stateHandedInAgain = (handed: readonly HandedInTo[]): void => {
    for (const { key, parameters } of handed) {
      lookup ??= createSourceFileLookup(project);
      const func = functionAtKey(key, lookup);
      if (func !== undefined) {
        resolution.stateHandedIn(func, parameters);
      }
    }
  };

  const isOutdatedByHandedIn = (stored?: { deps: readonly string[] }) =>
    resolution.anythingHandedIn() &&
    reliesOnNothingHandedIn(stored?.deps ?? []);
  let outdatedByHandedIn = false;

  const summaries: BehavioralSummary[] = [];
  const sinkByRoot = new Map<string, DependencySink>();
  const ownersBySummary = new Map<BehavioralSummary, Set<string>>();
  const skipped = new SkippedFiles(reading.skipFailedFiles);
  const callsFound: CallsFound = new Map();
  const routeCalls: RouteCall[] = [];
  timer.time("extract per-file", () => {
    for (const sourceFile of sourceFiles) {
      const rootPath = sourceFile.getFilePath();
      if (reused !== null && validRoots.has(rootPath)) {
        // At the file's own turn, since a file walked earlier is read
        // without these facts in a run that walks every file.
        const record = plan?.roots.get(rootPath);
        outdatedByHandedIn ||= isOutdatedByHandedIn(record);
        stateHandedInAgain(record?.meta.handedIn ?? []);
        routeCalls.push(...(record?.meta.routeCalls ?? []));
        continue;
      }

      const sink = createDependencySink();
      if (caching) {
        // Recorded even for a gated-out file: an empty record still
        // says the walk read nothing beyond the file itself.
        sinkByRoot.set(rootPath, sink);
      }
      const applicablePacks = packsByFile.get(sourceFile);
      if (applicablePacks === undefined) {
        continue;
      }
      // A module graph too deep for the checker takes the stack down with
      // it, and any other error is a bug in suss. Either costs one file.
      try {
        const walked = withDependencySink(sink, () => {
          for (const helperFile of projectHelpers.helperFilesFor(sourceFile)) {
            recordFileDependency(helperFile);
          }

          if (applicablePacks.some((pack) => pack.plugins !== undefined)) {
            recordPluginApps(rootPath, resolution);
          }

          for (const manifest of mountPrefixes.manifestsReadFor?.(rootPath) ??
            []) {
            recordFileDependency(manifest);
          }
          return extractFromSourceFile(
            sourceFile,
            applicablePacks,
            claimedUnits,
            options,
            tallies,
            resolution,
            mountPrefixes,
            wrappers,
            projectHelpers,
            rejectionReader,
            callsFound,
            fileMiddleware,
            reading.runRoot,
          );
        });
        for (const summary of walked) {
          ownersBySummary.set(summary, new Set([rootPath]));
        }
        summaries.push(...walked);
        routeCalls.push(...sink.routeCalls);
      } catch (error) {
        if (error instanceof RangeError) {
          noteUnreadableExports(sourceFile);
          continue;
        }

        skipped.add(rootPath, error);
        for (const [key, claim] of claimedUnits) {
          if (claim.file === rootPath) {
            claimedUnits.delete(key);
          }
        }
      }
    }
  });

  // A body that a unit reaches is read after every unit is stated, so its
  // turn comes here.
  if (plan !== null && !anythingWasHandedIn(plan)) {
    const kept = [...validRoots].map((rootPath) => plan.roots.get(rootPath));
    outdatedByHandedIn ||= [...kept, ...plan.validUnits.values()].some(
      isOutdatedByHandedIn,
    );
  }

  // Reused wrapper summaries still seed caller expansion: derived
  // callers are recomputed every run rather than cached, so a new
  // caller in an edited file is found either way.
  const wrapperInput =
    reused === null ? summaries : [...summaries, ...reused.summaries];
  const withWrappers = timer.time("expandWrapperCallers", () =>
    expandWrapperCallers(
      wrapperInput,
      project,
      frameworks,
      { packsByFile, tallies, projectHelpers, resolution, callsFound },
      options,
    ),
  );
  const pipeline =
    reused === null
      ? withWrappers
      : [...summaries, ...withWrappers.slice(wrapperInput.length)];
  const withSubUnits = timer.time("synthesizeSubUnits", () =>
    synthesizeSubUnits(
      pipeline,
      project,
      frameworks,
      packsByFile,
      resolution,
      projectHelpers,
      options,
      tallies,
      {
        onCreated: (created, parent) => {
          const parentOwners = ownersBySummary.get(parent);
          if (parentOwners !== undefined) {
            ownersBySummary.set(created, new Set(parentOwners));
          }
        },
        onHookThrow: (parent) => {
          for (const root of ownersBySummary.get(parent) ?? []) {
            sinkByRoot.get(root)?.reads.hookThrow();
          }
        },
      },
    ),
  );
  // A recognizer-only pack's exports are roots owned by their file, the
  // way a seed is, so a partial run takes them only from re-walked files.
  const extraRoots = includeReachable
    ? recognizerOnlyRoots(
        reused === null ? packsByFile : packsOf(packsByFile, walkList),
        resolution,
      )
    : [];
  // Closure needs `projectFileSet` to lazy-add a callee's file as it
  // walks in: symbol resolution alone loads it into the program but
  // leaves it off `getSourceFiles`, which the rethrow lookup uses.
  const closureFacts: ClosureFacts = {
    db: new Database(),
    unitKeyBySummary: new Map(),
    ...(caching
      ? {
          filesByKey: new Map<string, Set<string>>(),
          keysHooksThrewIn: new Set<string>(),
          scans: new Map<string, RecordedScan>(),
        }
      : {}),
    ...(plan === null
      ? {}
      : {
          previousScans: plan.validUnits,
          servedStarts: new Map(
            [...validRoots].map((rootPath) => [
              rootPath,
              plan.roots.get(rootPath)?.starts ?? [],
            ]),
          ),
        }),
  };
  if (includeReachable) {
    resolution.closeGroup();
  }
  const withClosure = includeReachable
    ? timer.time("expandReachableClosure", () =>
        expandReachableClosure(
          withSubUnits,
          project,
          options,
          reading.projectFileSet,
          closureFacts,
          {
            ...bodyRecognizersOf(frameworks, tallies, projectHelpers),
            thrownStatuses: thrownStatusesOf(frameworks),
            resolution,
            resolveCallableSources: (value, alsoFrom) =>
              resolution.resolveCallableSources(value, alsoFrom),
            sourceDeclarationsBehind: (declaration) =>
              sourceDeclarationsBehind(declaration, resolution),
          },
          // Reached units the cache already serves emit nothing,
          // the way a cold run's seeds do not.
          reused?.summaries ?? [],
          extraRoots,
        ),
      )
    : withSubUnits;
  resolution.closeGroup();

  // Attribute each reached library summary to the walked files
  // whose seeds reach it, before merge decides what survives.
  const closureOwnership =
    caching && includeReachable
      ? timer.time("cache.attributeClosure", () =>
          attributeReachedSummaries(
            withSubUnits,
            withClosure.slice(withSubUnits.length),
            closureFacts,
            ownersBySummary,
            extraRoots,
          ),
        )
      : null;

  // The passes below read across the whole summary set, so reused
  // summaries join before them. What they recompute on a reused
  // summary is the same function of the same unchanged subtree.
  const merged = timer.time("cache.merge", () =>
    mergeWithReused(
      reused,
      withClosure,
      ownersBySummary,
      closureFacts.replaced,
    ),
  );

  // Runs after the closure, so that every callee's throw terminals
  // exist to read a rethrow's possible sources from.
  const enriched = timer.time("enrichRethrows", () =>
    enrichRethrows(merged.summaries, project, closureFacts),
  );

  // Absolute paths here; the CLI makes them relative beside `location.file`.
  // A leaf file stays unstamped, as it always has for TypeScript.
  timer.time("stampModuleImports", () =>
    stampModuleImports(enriched, (file) => {
      const imports = internalImportsOf(project, file);
      return imports.length === 0 ? undefined : imports;
    }),
  );
  timer.time("emitLibraryEnvReadMarkers", () =>
    enriched.push(
      ...libraryEnvReadMarkers(frameworks, (prefix) =>
        fileImporting(project, prefix),
      ),
      ...runtimeEnvReadMarkers(
        frameworks.flatMap((pack) =>
          pack.runtimeEnvVars === undefined
            ? []
            : [{ recognition: pack.name, names: pack.runtimeEnvVars }],
        ),
        SOURCE_SUFFIXES,
        enriched,
      ),
    ),
  );
  const beside: ServedBesideRun = {
    frameworks,
    project,
    store: resolution,
    root: reading.runRoot,
    sourceFiles,
    mountIndex: mountPrefixes,
    routeCalls: routeCallsByCall(routeCalls),
    helpers: projectHelpers,
    fileMiddleware,
  };
  timer.time("stampServedBeside", () => stampServedBesideOn(enriched, beside));
  timer.time("liftSchemasOntoDocuments", () =>
    liftSchemasOntoDocuments(enriched),
  );
  timer.time("stampGraphqlClientRefs", () =>
    stampGraphqlClientRefs(enriched, sourceFiles, frameworks, resolution),
  );
  // Before the cache write, over reused summaries too: a hit serves
  // what this run marks, and only a run with every file unchanged hits.
  timer.time("stampExitCodeFrom", () =>
    stampExitCodeFrom(enriched, project, resolution),
  );
  for (const [file, error] of refusedFilesIn(project)) {
    skipped.add(file, error);
  }

  return {
    summaries: enriched,
    walkList,
    packsByFile,
    reachedByFile,
    projectHelpers,
    validRoots,
    outdatedByHandedIn,
    sinkByRoot,
    ownersBySummary,
    closureOwnership,
    closureFacts,
    reusedOwners: merged.reusedOwners,
    unread: unreadOfWalk(reading, projectHelpers, skipped, beside, enriched),
  };
}

/** Whether any unit in the stored run had a parameter the platform fills. */
function anythingWasHandedIn(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
): boolean {
  return [...plan.roots.values()].some(
    (record) => record.meta.handedIn.length > 0,
  );
}

function unreadOfWalk(
  {
    project,
    frameworks,
    sourceFiles,
    projectFileSet,
    sourceDir,
    tsconfig,
    tallies,
    runRoot,
  }: FileReading,
  projectHelpers: ProjectHelperIndex,
  skipped: SkippedFiles,
  beside: ServedBesideRun,
  summaries: readonly BehavioralSummary[],
): RunUnread {
  const projectRoot = walkedRootOf(sourceFiles);
  const allFiles = [
    ...new Set([
      ...sourceFiles.map((file): string => file.getFilePath()),
      ...(projectFileSet ?? []),
    ]),
  ];
  return runUnreadOf({
    tallies,
    filesSkipped: skipped.list(),
    functionsUnread: functionsUnread(),
    filesWithUnreadableExports: unreadableExportFiles(),
    helpersUnmatched: frameworks.flatMap((pack) =>
      helpersUnmatchedIn(pack, tallies.get(pack.name), {
        projectRoot,
        contributed: projectHelpers.patternsFor(pack.name),
      }).map((helper) => ({ pack: pack.name, helper })),
    ),
    registrationsUnread: registrationsUnreadIn(beside),
    handlersNotFound: handlersNotFound(
      frameworks.map(({ name, discovery }) => ({ name, patterns: discovery })),
      summaries,
      {
        files: allFiles,
        skipped,
        extensions: SOURCE_SUFFIXES,
        root: runRoot,
      },
    ),
    manifestsUnread: packageExportsUnread(
      project,
      frameworks,
      allFiles,
      sourceDir,
    ),
    // A run given its files by name reads those alone, and nothing left the others out.
    loadedFilesLeftOut:
      tsconfig === undefined || projectFileSet === undefined
        ? []
        : loadedFilesLeftOutOf(sourceFiles, {
            read: new Set(allFiles),
            tsconfig,
          }),
  });
}

function packageExportsUnread(
  project: Project,
  frameworks: readonly PatternPack[],
  files: readonly string[],
  sourceDir: string | undefined,
): ManifestUnread[] {
  const results: ManifestUnread[] = [];
  for (const pack of frameworks) {
    for (const pattern of pack.discovery) {
      if (
        pattern.match.type !== "packageExports" ||
        pattern.match.packageJsonPath === undefined
      ) {
        continue;
      }
      const manifest = path.resolve(pattern.match.packageJsonPath);
      const pkgDir = path.dirname(manifest);
      const inRun =
        files.some((file) => isSameOrUnder(file, pkgDir)) ||
        (sourceDir !== undefined &&
          (isSameOrUnder(pkgDir, sourceDir) ||
            isSameOrUnder(sourceDir, pkgDir)));
      if (!inRun) {
        continue;
      }
      const { unresolved } = resolvePackageExportsForProject(project, manifest);
      for (const item of unresolved) {
        if (
          pattern.match.subPaths !== undefined &&
          !pattern.match.subPaths.includes(item.subPath)
        ) {
          continue;
        }
        results.push({
          manifest,
          reason: item.reason,
        });
      }
    }
  }
  return results;
}

function walkedRootOf(sourceFiles: readonly SourceFile[]): string | undefined {
  return commonDirectoryOf(sourceFiles.map((file) => file.getFilePath()));
}

/**
 * Whether a file that changed since the stored run now writes a
 * library's default base, such as `axios.defaults.baseURL`. Such a write
 * changes a call in a file that never imports the one making it, so no
 * stored walk can be kept. A write taken away is caught by the stored
 * walks' own dependencies on the file that made it.
 */
function changesWatchedWrite(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  resolution: ResolutionStore,
): boolean {
  const writing = resolution.filesWritingWatched();
  return [...plan.changed].some((file) => writing.has(file));
}

/** Two lists of what other files do to each file, as one. */
function joinedByFile(
  first: ReadonlyMap<string, string>,
  second: ReadonlyMap<string, string>,
): Map<string, string> {
  return new Map(
    [...new Set([...first.keys(), ...second.keys()])].map((filePath) => [
      filePath,
      `${first.get(filePath) ?? ""} ${second.get(filePath) ?? ""}`,
    ]),
  );
}

/**
 * Take out of the plan what a new caller, or one that went away, can have
 * changed. A stored result lists the files it was read from, and a file
 * that starts to call into one of them isn't among those. The result also
 * lists each file whose callers it looked for, so it goes when a changed
 * file imports that one, at any depth. It goes too when the environment
 * or a stream reaches a file it was read from somewhere it didn't before,
 * and when a changed file imports a module that no file imported when the
 * result looked for one.
 */
function dropWhatCallersChanged(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  project: Project,
  now: {
    resolution: ResolutionStore;
    reachedByFile: ReadonlyMap<string, string>;
  },
): void {
  const { reachedByFile } = now;
  const importedNow = importedByChangedFiles(plan, project, now.resolution);
  const stored = storedFilesOf(plan);
  const moved = filesWithMovedImports(plan, project, stored);
  const imported = filesImportedByChanges(plan, project, moved, stored);
  const changedIn = new Set([
    ...moved,
    ...filesBehindMovedBarrels(plan, project, moved, stored),
    ...[...plan.reachedByFile.keys(), ...reachedByFile.keys()].filter(
      (file) => plan.reachedByFile.get(file) !== reachedByFile.get(file),
    ),
  ]);
  const isChanged = (dependency: string): boolean =>
    changedIn.has(EVERY_FILE) ||
    changedIn.has(dependency) ||
    imported.has(fileWithCallers(dependency) ?? "") ||
    importedNow(moduleSearchedFor(dependency)) ||
    plan.changed.has(listingOf(dependency) ?? "");
  for (const rootPath of plan.validRoots) {
    const deps = plan.roots.get(rootPath)?.deps ?? [];
    if ([rootPath, ...deps].some(isChanged)) {
      plan.validRoots.delete(rootPath);
    }
  }
  for (const [key, unit] of plan.validUnits) {
    if ([unit.file, ...unit.deps].some(isChanged)) {
      plan.validUnits.delete(key);
    }
  }
}

type StoredFiles = ReadonlyMap<string, UnwalkedFileRecord>;

/** What each file imported and passed on in the stored run, walked or not. */
function storedFilesOf(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
): StoredFiles {
  return new Map([
    ...plan.unwalkedFiles,
    ...[...plan.roots].map(
      ([filePath, { imports = [], meta }]) =>
        [filePath, { imports, passedOn: meta.passedOn }] as const,
    ),
  ]);
}

/** Whether a file that changed since the stored run imports a module, asked once for each. */
function importedByChangedFiles(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  project: Project,
  resolution: ResolutionStore,
): (module: string | null) => boolean {
  const changed = [...plan.changed].flatMap(
    (filePath) => project.getSourceFile(filePath) ?? [],
  );
  const known = new Map<string, boolean>();
  return (module) => {
    if (module === null) {
      return false;
    }
    const found =
      known.get(module) ??
      filesImportingAny(changed, [module], resolution).length > 0;
    known.set(module, found);
    return found;
  };
}

/**
 * The files that have an import leading somewhere it didn't in the stored
 * run. One can move when a file joins or leaves the set, and when a
 * package.json it went through changes.
 */
function filesWithMovedImports(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  project: Project,
  stored: StoredFiles,
): string[] {
  const anyCanMove = plan.added.size > 0 || plan.removed.size > 0;
  return [...stored].flatMap(([filePath, { imports }]) => {
    const canMove =
      anyCanMove ||
      plan.importManifests.get(filePath)?.some((one) => plan.changed.has(one));
    if (canMove !== true) {
      return [];
    }
    const now = plan.removed.has(filePath)
      ? []
      : programImportsOf(project, filePath).files;
    return now.join("\n") === imports.join("\n") ? [] : [filePath];
  });
}

/**
 * Every file that imports something, now or in the stored run, through a
 * file that has changed what it passes on or where that comes from.
 */
function filesBehindMovedBarrels(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  project: Project,
  moved: readonly string[],
  stored: StoredFiles,
): Set<string> {
  const edited = new Set([...plan.changed, ...plan.removed]);
  const before = (filePath: string): string =>
    stored.get(filePath)?.passedOn ?? "";
  const barrels = [
    ...moved.filter((filePath) => before(filePath) !== ""),
    ...[...edited].filter(
      (filePath) => before(filePath) !== passedOnNow(project, filePath),
    ),
  ];
  return filesImportingThrough(barrels, {
    imports: [
      ...[...stored].map(
        ([filePath, { imports }]) => [filePath, imports] as const,
      ),
      ...[...plan.changed].map(
        (filePath) =>
          [filePath, programImportsOf(project, filePath).files] as const,
      ),
    ],
    passesOn: (filePath) =>
      before(filePath) !== "" ||
      (edited.has(filePath) && passedOnNow(project, filePath) !== ""),
  });
}

function passedOnNow(project: Project, filePath: string): string {
  const sourceFile = project.getSourceFile(filePath);
  return sourceFile === undefined ? "" : importsPassedOn(sourceFile);
}

/** Every project file the changed files import, at any depth, now or in the stored run. */
function filesImportedByChanges(
  plan: PartialPlan<TsCacheMeta, ScanRecord>,
  project: Project,
  moved: readonly string[],
  stored: StoredFiles,
): Set<string> {
  const edited = new Set([...plan.changed, ...plan.removed, ...moved]);
  const importsOf = (filePath: string): string[] => [
    ...(edited.has(filePath) ? (stored.get(filePath)?.imports ?? []) : []),
    ...(plan.removed.has(filePath)
      ? []
      : programImportsOf(project, filePath).files),
  ];
  const imported = new Set<string>();
  const pending = [...edited];
  while (pending.length > 0) {
    for (const target of importsOf(pending.pop() as string)) {
      if (!imported.has(target)) {
        imported.add(target);
        pending.push(target);
      }
    }
  }
  return imported;
}

/**
 * Whether every mount prefix a stored walk consumed still resolves to
 * the same value against this run's index. A mount added, removed or
 * changed lands here, because the consuming file's own content never
 * mentions it and no recorded dependency would catch it.
 */
function mountAssumptionsAgree(
  record: RootRecord<TsCacheMeta>,
  index: MountPrefixIndex,
): boolean {
  return Object.entries(record.meta.mountPrefixes).every(
    ([childId, prefix]) => (index.prefixForId?.(childId) ?? "") === prefix,
  );
}

/** The pack applicability map, cut down to these files. */
function packsOf(
  packsByFile: ReadonlyMap<SourceFile, PatternPack[]>,
  files: readonly SourceFile[],
): Map<SourceFile, PatternPack[]> {
  const wanted = new Set(files);
  return new Map([...packsByFile].filter(([file]) => wanted.has(file)));
}

/**
 * Give each closure-reached summary the owners of every walked file
 * whose seeds reach its function, and return the reachable key set per
 * walked file for dependency recording. A helper two files share ends
 * up owned by both, so either file's reuse keeps it alive.
 */
interface ClosureOwnership {
  /** The unit keys each walked file's own units start at. */
  startsByRoot: Map<string, string[]>;
  /** Reachable unit keys per walked file, for dependency recording. */
  reachableByRoot: Map<string, Set<string>>;
  /** Walked files reaching each unit key, for reused-owner updates. */
  rootsByKey: Map<string, Set<string>>;
}

function attributeReachedSummaries(
  seeds: BehavioralSummary[],
  reached: BehavioralSummary[],
  facts: ClosureFacts,
  owners: Map<BehavioralSummary, Set<string>>,
  extraRoots: ReadonlyArray<ReachableCandidate>,
): ClosureOwnership {
  const adjacency = new Map<string, string[]>();
  for (const [from, to] of facts.db.facts("calls")) {
    const key = String(from);
    const bucket = adjacency.get(key) ?? [];
    bucket.push(String(to));
    adjacency.set(key, bucket);
  }

  const seedKeysByRoot = new Map<string, string[]>();
  const addSeedKey = (root: string, key: string): void => {
    const bucket = seedKeysByRoot.get(root) ?? [];
    bucket.push(key);
    seedKeysByRoot.set(root, bucket);
  };
  for (const seed of seeds) {
    const key = facts.unitKeyBySummary.get(seed);
    if (key === undefined) {
      continue;
    }
    for (const root of owners.get(seed) ?? []) {
      addSeedKey(root, key);
    }
  }

  // Without an owner, what an extra root reaches would be rebuilt on
  // every partial run, however far away the edit was.
  for (const root of extraRoots) {
    addSeedKey(root.func.getSourceFile().getFilePath(), offsetKeyOf(root.func));
  }
  for (const [root, keys] of facts.walkedAgain ?? []) {
    for (const key of keys) {
      addSeedKey(root, key);
    }
  }

  const reachableByRoot = new Map<string, Set<string>>();
  const rootsByKey = new Map<string, Set<string>>();
  for (const [root, seedKeys] of seedKeysByRoot) {
    const seen = new Set<string>(seedKeys);
    const queue = [...seedKeys];
    while (queue.length > 0) {
      const key = queue.pop();
      if (key === undefined) {
        continue;
      }
      for (const next of adjacency.get(key) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
      const keyRoots = rootsByKey.get(key) ?? new Set<string>();
      keyRoots.add(root);
      rootsByKey.set(key, keyRoots);
    }
    reachableByRoot.set(root, seen);
  }

  for (const summary of reached) {
    const key = facts.unitKeyBySummary.get(summary);
    if (key === undefined) {
      continue;
    }
    const keyRoots = rootsByKey.get(key);
    if (keyRoots !== undefined && keyRoots.size > 0) {
      owners.set(summary, new Set(keyRoots));
    }
  }
  return { startsByRoot: seedKeysByRoot, reachableByRoot, rootsByKey };
}

/**
 * The unit a summary describes, spelled from fields that survive the
 * round trip through the manifest. Two runs over an unchanged file
 * spell the same unit the same way, which is what merge dedup needs.
 */
function summaryMergeKey(summary: BehavioralSummary): string {
  return JSON.stringify([
    summary.location.file,
    summary.location.range.start,
    summary.location.range.end,
    summary.kind,
    summary.identity.name,
    summary.identity.exportPath,
    summary.identity.boundaryBinding,
  ]);
}

/**
 * Combine reused summaries with this run's, in writing order. A fresh copy
 * supersedes a reused one for the same unit (a shared helper reached from
 * both a reused and a re-walked file), and the reused copy's owners fold
 * into the fresh one so the other file's later edits keep it alive.
 */
function mergeWithReused(
  reused: { summaries: BehavioralSummary[]; owners: string[][] } | null,
  fresh: BehavioralSummary[],
  ownersBySummary: Map<BehavioralSummary, Set<string>>,
  replaced: ReadonlySet<BehavioralSummary> = new Set(),
): {
  summaries: BehavioralSummary[];
  /** Each reused summary kept, with the files that own it. */
  reusedOwners: Map<BehavioralSummary, string[]>;
} {
  const reusedOwners = new Map<BehavioralSummary, string[]>();
  if (reused === null) {
    return { summaries: inWritingOrder(fresh), reusedOwners };
  }
  const freshByKey = new Map<string, BehavioralSummary>();
  for (const summary of fresh) {
    freshByKey.set(summaryMergeKey(summary), summary);
  }
  reused.summaries.forEach((summary, i) => {
    if (replaced.has(summary)) {
      return;
    }

    const owners = reused.owners[i] ?? [];
    const supersededBy = freshByKey.get(summaryMergeKey(summary));
    if (supersededBy !== undefined) {
      const freshOwners =
        ownersBySummary.get(supersededBy) ?? new Set<string>();
      for (const owner of owners) {
        freshOwners.add(owner);
      }
      ownersBySummary.set(supersededBy, freshOwners);
      return;
    }
    reusedOwners.set(summary, owners);
  });
  return {
    summaries: inWritingOrder([...reusedOwners.keys(), ...fresh]),
    reusedOwners,
  };
}

/**
 * The order a run writes the summaries it built: by file, then by where
 * in the file each one starts, then by the unit's spelling. A partial run
 * builds its list from reused summaries and rebuilt ones, so an order
 * that followed how the list was built would differ from a cold run's.
 * The passes after the merge read the list in this order too.
 */
function inWritingOrder(summaries: BehavioralSummary[]): BehavioralSummary[] {
  const keyed = summaries.map(writingOrderKey);
  keyed.sort(compareWritingOrder);
  return keyed.map((one) => one.summary);
}

interface WritingOrderKey {
  summary: BehavioralSummary;
  file: string;
  start: number;
  end: number;
  unit: string;
}

function writingOrderKey(summary: BehavioralSummary): WritingOrderKey {
  const { location } = summary;
  return {
    summary,
    file: location.file,
    start: location.span?.start ?? -1,
    end: location.span?.end ?? -1,
    unit: summaryMergeKey(summary),
  };
}

/** Two summaries of one unit, rare as that is, fall back to their whole text. */
function compareWritingOrder(a: WritingOrderKey, b: WritingOrderKey): number {
  if (a.file !== b.file) {
    return a.file < b.file ? -1 : 1;
  }
  if (a.start !== b.start) {
    return a.start - b.start;
  }
  if (a.end !== b.end) {
    return a.end - b.end;
  }
  if (a.unit !== b.unit) {
    return a.unit < b.unit ? -1 : 1;
  }
  const aText = JSON.stringify(a.summary);
  const bText = JSON.stringify(b.summary);
  return aText < bText ? -1 : aText > bText ? 1 : 0;
}

/**
 * Whether a summary's content comes partly from run-level joins the
 * cache does not model per file. Two joins exist: schema lifting moves
 * SDL between summaries sharing a document label, and client stamping
 * writes the project-wide sole client onto every operation. A file
 * that produced a joined summary is re-extracted on every partial run
 * rather than served stale. A code-first resolver joins with nothing,
 * so it stays cacheable.
 */
function readsRunLevelJoins(summary: BehavioralSummary): boolean {
  if (readSourceDocumentMetadata(summary) !== undefined) {
    return true;
  }
  if (readGraphqlMetadata(summary)?.client !== undefined) {
    return true;
  }
  const semantics = summary.identity.boundaryBinding?.semantics;
  return semantics !== undefined && "operationType" in semantics;
}

/**
 * The per-file record a write stores: which files were walked, what
 * each walk read, which summaries each file owns. Reused files keep
 * their stored records verbatim; re-walked files get fresh ones from
 * their sinks, the reference closure and the reachable set.
 */
function buildCacheAttribution(args: {
  project: Project;
  plan: PartialPlan<TsCacheMeta, ScanRecord> | null;
  validRoots: Set<string>;
  sinkByRoot: Map<string, DependencySink>;
  ownersBySummary: Map<BehavioralSummary, Set<string>>;
  closureOwnership: ClosureOwnership | null;
  unitKeyBySummary: Map<BehavioralSummary, string>;
  filesByKey: Map<string, Set<string>> | undefined;
  keysHooksThrewIn: ReadonlySet<string>;
  /** Whether a later run has to make every record again. */
  nothingReusable: boolean;
  scans: ReadonlyMap<string, RecordedScan>;
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>;
  reachedByFile: ReadonlyMap<string, string>;
  /** Every summary the write stores, in the order it stores them. */
  summaries: BehavioralSummary[];
  reusedOwners: ReadonlyMap<BehavioralSummary, string[]>;
}): CacheAttribution<TsCacheMeta, ScanRecord> {
  const fresh = args.summaries.filter(
    (summary) => !args.reusedOwners.has(summary),
  );
  const references = createReferenceIndex(
    args.project.getSourceFiles().filter((sf) => !sf.isDeclarationFile()),
  );
  const units = args.nothingReusable
    ? []
    : closureUnitRecords(
        args.scans,
        args.plan?.validUnits ?? new Map(),
        references,
      );
  const unitDeps = new Map(units.map((unit) => [unit.key, unit.deps]));
  const packNamesByPath = new Map<string, string[]>();
  for (const [sf, packs] of args.packsByFile) {
    packNamesByPath.set(
      sf.getFilePath(),
      packs.map((p) => p.name),
    );
  }

  const summariesByRoot = new Map<string, BehavioralSummary[]>();
  for (const summary of fresh) {
    for (const root of args.ownersBySummary.get(summary) ?? []) {
      const bucket = summariesByRoot.get(root) ?? [];
      bucket.push(summary);
      summariesByRoot.set(root, bucket);
    }
  }

  /** The files behind every body this run walked to from a file's units. */
  const reachedFrom = (rootPath: string) => {
    const files = new Set<string>();
    let hookThrew = false;
    for (const key of args.closureOwnership?.reachableByRoot.get(rootPath) ??
      []) {
      hookThrew = hookThrew || args.keysHooksThrewIn.has(key);
      const keyFile = fileOfOffsetKey(key);
      if (keyFile !== null) {
        files.add(keyFile);
        // One hop past a reached file covers the types and helpers its
        // body reads without pulling in its whole import closure.
        for (const hop of references.directOf(keyFile)) {
          files.add(hop);
        }
      }
      for (const filePath of args.filesByKey?.get(key) ?? []) {
        files.add(filePath);
      }
      // So a file served next time has every record it reaches still valid.
      for (const filePath of unitDeps.get(key) ?? []) {
        files.add(filePath);
      }
    }
    return { files, hookThrew };
  };

  const roots: RootRecord<TsCacheMeta>[] = [];
  for (const [rootPath, sink] of args.sinkByRoot) {
    // Direct references only: deeper reads arrive through the sink,
    // the claims and the reachable set, and `filesBehindMovedBarrels`
    // follows an edited barrel to everyone who imports through it.
    const deps = new Set<string>(sink.files);
    for (const dep of references.directOf(rootPath)) {
      deps.add(dep);
    }
    let cacheable = !args.nothingReusable && !sink.hookThrew;
    for (const summary of summariesByRoot.get(rootPath) ?? []) {
      deps.add(summary.location.file);
      if (readsRunLevelJoins(summary)) {
        cacheable = false;
      }
    }
    const reached = reachedFrom(rootPath);
    for (const filePath of reached.files) {
      deps.add(filePath);
    }
    cacheable = cacheable && !reached.hookThrew;
    deps.delete(rootPath);
    roots.push({
      path: rootPath,
      cacheable,
      deps: [...deps].sort(),
      claims: sink.claims,
      starts: [
        ...new Set(args.closureOwnership?.startsByRoot.get(rootPath) ?? []),
      ],
      meta: {
        mountPrefixes: Object.fromEntries(sink.mountPrefixes),
        helpers: sink.helpers,
        handedIn: sink.handedIn,
        wrapperAnswers: sink.wrapperAnswers,
        routeCalls: sink.routeCalls,
        passedOn: passedOnNow(args.project, rootPath),
      },
      packs: packNamesByPath.get(rootPath) ?? [],
      imports: [...programImportsOf(args.project, rootPath).files],
    });
  }

  // A reused file's imports are taken from this run, since a file added
  // or removed elsewhere can change where they resolve.
  if (args.plan !== null) {
    const reads = runReadsOf(args.project);
    const listedBefore = args.plan.attribution().readByRun?.listings;
    for (const rootPath of args.validRoots) {
      const record = args.plan.roots.get(rootPath);
      if (record !== undefined) {
        for (const dep of record.deps) {
          const glob = listingOf(dep) ?? "";
          const hash = listedBefore?.get(glob);
          if (hash !== undefined && !reads.listings.has(glob)) {
            reads.noteListing(glob, hash);
          }
        }
        // Empty unless this run walked the file's bodies again.
        const reached = reachedFrom(rootPath);
        roots.push({
          ...record,
          cacheable: record.cacheable && !reached.hookThrew,
          deps: [...new Set([...record.deps, ...reached.files])]
            .filter((filePath) => filePath !== rootPath)
            .sort(),
          imports: [...programImportsOf(args.project, rootPath).files],
        });
      }
    }
  }

  const owners = args.summaries.map((summary) => ownersOf(summary, args));
  const walked = new Set(roots.map((root) => root.path));
  const { imports, ...lookups } = importLookupsIn(args.project);
  return {
    roots,
    owners,
    units,
    ...lookups,
    unwalkedFiles: new Map(
      [...imports]
        .filter(([filePath]) => !walked.has(filePath))
        .map(([filePath, files]) => [
          filePath,
          { imports: files, passedOn: passedOnNow(args.project, filePath) },
        ]),
    ),
    reachedByFile: args.reachedByFile,
    readByRun: runReadsOf(args.project),
    packages: packageLookupsIn(args.project),
  };
}

/**
 * The files a stored summary belongs to. A reused summary a fresh walk
 * also reaches gains the fresh owners, so a later edit to either side
 * still re-extracts or serves it.
 */
function ownersOf(
  summary: BehavioralSummary,
  args: {
    reusedOwners: ReadonlyMap<BehavioralSummary, string[]>;
    ownersBySummary: Map<BehavioralSummary, Set<string>>;
    unitKeyBySummary: Map<BehavioralSummary, string>;
    closureOwnership: ClosureOwnership | null;
  },
): string[] {
  const reused = args.reusedOwners.get(summary);
  if (reused === undefined) {
    return [...(args.ownersBySummary.get(summary) ?? [])];
  }
  const combined = new Set(reused);
  const key = args.unitKeyBySummary.get(summary);
  for (const root of key === undefined
    ? []
    : (args.closureOwnership?.rootsByKey.get(key) ?? [])) {
    combined.add(root);
  }
  return [...combined];
}

/** Who the sub-units' summaries, and the throws met while reading them, belong to. */
interface SubUnitOwners {
  onCreated(created: BehavioralSummary, parent: BehavioralSummary): void;
  onHookThrow(parent: BehavioralSummary): void;
}

// One summary per callback a framework's runtime schedules out of a
// single source construct, such as a React component's event handlers.
// A pack picks them out through its `subUnits` hook.
function synthesizeSubUnits(
  summaries: BehavioralSummary[],
  project: Project,
  frameworks: PatternPack[],
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore | undefined,
  projectHelpers: ProjectHelperIndex,
  options: ExtractorOptions | undefined,
  tallies: Map<string, PackTally>,
  owners: SubUnitOwners,
): BehavioralSummary[] {
  const packByRecognition = new Map<string, PatternPack>();
  for (const pack of frameworks) {
    packByRecognition.set(pack.name, pack);
  }
  // `summary.location.file` is absolute until the CLI relativizes it
  // after extractAll, so the applicability map keys line up.
  const packsByPath = new Map<string, readonly PatternPack[]>();
  for (const [sf, packs] of packsByFile) {
    packsByPath.set(sf.getFilePath(), packs);
  }
  // A claimed callback is read with what its parent is read with, since
  // the parent's walk stops at the callback and nothing else reads it.
  const recognizers = bodyRecognizersOf(frameworks, tallies, projectHelpers);

  const synthesized: BehavioralSummary[] = [];
  const subUnitCtx = createTsSubUnitContext(resolution);
  let lookup: SourceFileLookup | null = null;

  for (const parent of summaries) {
    const binding = parent.identity.boundaryBinding;
    if (binding === null) {
      continue;
    }
    // Every applicable pack contributes, the discovering pack first so
    // a name collision keeps the claimant's sub-unit, the same
    // precedence unit claims follow. A parent in a file the map does
    // not know (a wrapper-synthesized one) keeps the discovering pack.
    const discovering = packByRecognition.get(binding.recognition);
    const applicable =
      packsByPath.get(parent.location.file) ??
      (discovering !== undefined ? [discovering] : []);
    const hooked = [
      ...(discovering?.subUnits !== undefined ? [discovering] : []),
      ...applicable.filter(
        (one) => one.subUnits !== undefined && one !== discovering,
      ),
    ];
    if (hooked.length === 0) {
      continue;
    }

    lookup ??= createSourceFileLookup(project);
    const parentFunc = lookup.functionAt(parent.location);
    if (parentFunc === null) {
      continue;
    }

    const parentHandle: DiscoveredSubUnitParent = {
      func: parentFunc,
      name: parent.identity.name,
      kind: parent.kind,
    };

    const readSubUnits = (): BehavioralSummary[] => {
      const { funcs, subUnits } = claimedSubUnits(
        hooked,
        parentHandle,
        subUnitCtx,
        { tallies, file: parent.location.file },
      );
      return subUnits.flatMap(
        (subUnit) =>
          buildSubUnitSummary(
            subUnit,
            parent,
            parentFunc,
            recognizers,
            funcs,
            resolution,
            options,
          ) ?? [],
      );
    };
    const sink = createDependencySink();
    for (const summary of withDependencySink(sink, readSubUnits)) {
      synthesized.push(summary);
      owners.onCreated(summary, parent);
    }
    if (sink.hookThrew) {
      owners.onHookThrow(parent);
    }
  }

  return [...summaries, ...synthesized];
}

/** The sub-units the packs claim in one parent. The first pack to claim a callback keeps it. */
function claimedSubUnits(
  packs: readonly PatternPack[],
  parent: DiscoveredSubUnitParent,
  ctx: SubUnitOpsCarrier,
  at: { tallies: ReadonlyMap<string, PackTally>; file: string },
): { funcs: Set<Node>; subUnits: DiscoveredSubUnit[] } {
  const funcs = new Set<Node>();
  const subUnits: DiscoveredSubUnit[] = [];
  for (const pack of packs) {
    for (const subUnit of subUnitsOrReport(pack, parent, ctx, {
      tally: at.tallies.get(pack.name),
      file: at.file,
    })) {
      const func = subUnit.func as Node;
      if (funcs.has(func)) {
        continue;
      }
      funcs.add(func);
      subUnits.push(subUnit);
    }
  }
  return { funcs, subUnits };
}

const DEFAULT_SUB_UNIT_TERMINALS: TerminalPattern[] = [
  { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  FUNCTION_FALLTHROUGH_TERMINAL,
];

const DEFAULT_SUB_UNIT_INPUT_MAPPING: InputMappingPattern = {
  type: "positionalParams",
  params: [],
};

function buildSubUnitSummary(
  subUnit: DiscoveredSubUnit,
  parent: BehavioralSummary,
  parentFunc: FunctionRoot,
  recognizers: BodyRecognizers,
  claimed: DescentBarriers,
  resolution: ResolutionStore | undefined,
  options?: ExtractorOptions,
): BehavioralSummary | null {
  const func = subUnit.func as FunctionRoot;

  // Never ships in a framework list; it parameterises this one body.
  const scaffoldPack: PatternPack = {
    name: "sub-unit",
    // A placeholder the parent's binding below overwrites. The name is
    // chosen not to collide with any shipped pack.
    protocol: "sub-unit-scaffold",
    languages: ["typescript", "javascript"],
    discovery: [],
    terminals: subUnit.terminals ?? DEFAULT_SUB_UNIT_TERMINALS,
    inputMapping: subUnit.inputMapping ?? DEFAULT_SUB_UNIT_INPUT_MAPPING,
  };

  // A name built on a label, such as `get.setTimeout#0`, is one too.
  const unit: DiscoveredUnit = {
    func,
    kind: subUnit.kind,
    name: subUnit.name,
    ...(parent.identity.nameKind === "label"
      ? { nameKind: "label" as const }
      : {}),
  };

  // A sub-unit of the same parent written inside this one, such as a
  // timer set in a click handler, is read on its own summary.
  const lookups = storeLookupsOf(resolution);
  const raw = extractCodeStructure(
    unit,
    scaffoldPack,
    recognizers.invocation,
    recognizers.access,
    claimed,
    resolution,
    lookups.originatesFrom,
    lookups.anchorCallsOf,
    lookups.resolveCallee,
    recognizers.everyUnit,
  );

  raw.boundaryBinding = claimBinding(parent, subUnit.kind);
  const parentReads = enclosingParameterReads(
    func,
    parentFunc,
    parent.inputs.flatMap((input) =>
      input.type === "parameter" ? [input.name] : [],
    ),
    claimed,
  );
  if (parentReads.length > 0) {
    raw.extraInputReads = [...(raw.extraInputReads ?? []), ...parentReads];
  }

  const summary = assembleSummary(raw, options);
  stampClaimMetadata(summary, subUnit);
  summary.confidence = { source: "inferred_static", level: "medium" };
  return summary;
}
