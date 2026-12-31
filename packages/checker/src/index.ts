import {
  summaryIdentifier,
  summaryRef,
  wrapperIndex,
} from "@suss/behavioral-ir";
import {
  displayLabel,
  exchangesHttpResponses,
  reportsUnpairedItself,
} from "@suss/ir-core";

import { checkBodyCompatibility } from "./body/bodyCompatibility.js";
import { withRunCauses } from "./causes.js";
import {
  markedLow,
  markedLowForEach,
  withSideConfidence,
} from "./confidence.js";
import { checkConsumerContract } from "./consumer/consumerContract.js";
import { checkConsumerSatisfaction } from "./consumer/consumerSatisfaction.js";
import { checkContractAgreement } from "./contract/contractAgreement.js";
import {
  checkContractCompleteness,
  type UncheckedContract,
} from "./contract/contractCompleteness.js";
import { checkContractConsistency } from "./contract/contractConsistency.js";
import { checkContractImplementation } from "./contract/contractImplementation.js";
import { isContractDocument } from "./contract/declaredContract.js";
import { checkGraphqlContractAgreement } from "./contract/graphqlContractAgreement.js";
import { checkNullableReads } from "./coverage/nullableReads.js";
import { checkProviderCoverage } from "./coverage/providerCoverage.js";
import { checkResponseMisread } from "./coverage/responseMisread.js";
import { dedupeFindings, findingPerConsumerPath } from "./dedupe.js";
import { buildInteractionIndex } from "./interactions/dispatcher.js";
import { checkMessageBus } from "./message-bus/messageBusPairing.js";
import { methodUnreadAt } from "./methodUnread.js";
import { checkMetric } from "./metric/metricPairing.js";
import { withOnlyWhen } from "./onlyWhen.js";
import { pairBoundaries } from "./pairing/boundaryPairs.js";
import { servingFunction } from "./pairing/pairing.js";
import { checkSemanticBridging } from "./pairing/semanticBridging.js";
import { isStory, productionCode } from "./pairing/testCode.js";
import { checkRenderProps } from "./render/renderProps.js";
import {
  otherMethodsOnly,
  sendsOnlyToOthers,
  servedTo,
} from "./requestMethod.js";
import {
  checkRuntimeConfig,
  type UncheckedRead,
} from "./runtime-config/runtimeConfigPairing.js";
import { checkSchemaAgreement } from "./storage/schemaAgreement.js";
import { checkStorage } from "./storage/storagePairing.js";
import { checkComponentStoryAgreement } from "./story/componentStoryAgreement.js";
import { checkUnitInvocation } from "./unit-invocation/unitInvocationPairing.js";
import {
  checkUnknownRoutes,
  severalMethodsUnchecked,
  type UncheckedRoute,
} from "./unknown-route/unknownRoute.js";
import { lowForUnreadCode } from "./unread/unreadCode.js";
import { responsesWithoutUnstatedNull } from "./unstatedNull.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Finding,
  UnreadRecord,
  WrapperIndex,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "./pairing/comparedPair.js";
import type { UncheckedField } from "./pairing/graphqlPairing.js";
import type {
  AmbiguousPairing,
  SummaryPair,
  UnpairableReason,
} from "./pairing/pairing.js";
import type { UncheckedStore } from "./storage/unreadStores.js";
import type { UnreadRouteGroup } from "./unknown-route/unreadRoutes.js";

function describeBinding(binding: BoundaryBinding): string {
  return displayLabel(binding);
}

/** Every check behind `checkPair` reads an HTTP status or response shape. */
function pairIsCheckable(pair: SummaryPair): boolean {
  const binding = pair.provider.identity.boundaryBinding;
  if (binding === null || binding === undefined) {
    return true;
  }
  return exchangesHttpResponses(binding);
}

function reportedByItsOwnPass(summary: BehavioralSummary): boolean {
  const binding = summary.identity.boundaryBinding;
  if (binding === null || binding === undefined) {
    return false;
  }
  return reportsUnpairedItself(binding);
}

export { checkBodyCompatibility } from "./body/bodyCompatibility.js";
export { bodyShapesMatch, compareBodyShapes } from "./body/bodyMatch.js";
export { describeShape } from "./body/shapeDifferences.js";
export {
  compareChains,
  functionsFrom,
  possibleCallsOn,
} from "./calls/callChains.js";
export { calledMethod, methodName } from "./calls/calledName.js";
export {
  type CallEdge,
  type CallFacts,
  type CallHop,
  type CallPath,
  type CallRecord,
  callSpellings,
  type DirectCall,
  type FunctionKey,
  functionOf,
  type Reached,
  type ReachOptions,
  type ReachTarget,
  readCallFacts,
  writtenFunctionOf,
} from "./calls/callFacts.js";
export {
  type CauseGroup,
  groupBySharedCause,
  withRunCauses,
} from "./causes.js";
export {
  type ConfidenceLevel,
  confidenceOf,
  HIGH_CONFIDENCE,
  markedLow,
  withSideConfidence,
} from "./confidence.js";
export {
  type ConstructSubject,
  type ConstructUsage,
  classNameOf,
  constructUsage,
  type EffectClass,
  type UsageCall,
  type UsageCaller,
  type UsageEntryPoint,
  type UsageGap,
  type UsageGroup,
  type UsageMember,
  type UsageOutcome,
  type UsageRequest,
  type UsageValue,
} from "./constructs/constructUsage.js";
export { checkConsumerContract } from "./consumer/consumerContract.js";
export { checkConsumerSatisfaction } from "./consumer/consumerSatisfaction.js";
export { checkContractAgreement } from "./contract/contractAgreement.js";
export { checkContractConsistency } from "./contract/contractConsistency.js";
export { checkContractImplementation } from "./contract/contractImplementation.js";
export {
  contractDeclaresStatus,
  type DeclaredContract,
  readDeclaredContract,
} from "./contract/declaredContract.js";
export {
  type GraphqlContractProvenance,
  type GraphqlDeclaredContract,
  readGraphqlDeclaredContract,
} from "./contract/graphqlContract.js";
export { checkGraphqlContractAgreement } from "./contract/graphqlContractAgreement.js";
export { checkNullableReads } from "./coverage/nullableReads.js";
export { checkProviderCoverage } from "./coverage/providerCoverage.js";
export { checkResponseMisread } from "./coverage/responseMisread.js";
export { dedupeFindings, mergedSideOf } from "./dedupe.js";
export {
  buildFlowChains,
  type FlowCertainty,
  type FlowChain,
  type FlowChainContext,
  type FlowChains,
  type FlowChainsOmitted,
  type FlowEdgeKind,
  type FlowEnd,
  type FlowHop,
  type FlowHopMatch,
  type FlowServingClaim,
} from "./flow/flowChains.js";
export {
  analyzeFlow,
  FLOW_RULES,
  type FlowAnalysis,
  type FlowEndpointSets,
  type FlowEntry,
  type FlowView,
} from "./flow/reachability.js";
export {
  type AnsweredMatch,
  collectFlowInputs,
  type FlowInputs,
  type RouterMatches,
  type RoutingEdgeFacts,
  type ScopedAnswer,
  type ScopedUnit,
  type ServingClaimSite,
  type UnfollowedEdge,
} from "./flow/routingFacts.js";
export { type MatchResult, predicatesMatch, subjectsMatch } from "./match.js";
export { checkMessageBus } from "./message-bus/messageBusPairing.js";
export { METHOD_UNREAD, methodUnreadAt } from "./methodUnread.js";
export { checkMetric } from "./metric/metricPairing.js";
export {
  type BoundaryCollision,
  boundaryCollisions,
  type SummaryClaim,
} from "./pairing/boundaryCollisions.js";
export {
  type BoundaryPairs,
  pairBoundaries,
  pairsWithProviders,
} from "./pairing/boundaryPairs.js";
export {
  type GraphqlPairingResult,
  pairGraphqlOperations,
  type UncheckedField,
} from "./pairing/graphqlPairing.js";
export {
  boundaryKey,
  normalizePath,
  type PairingResult,
  pairSummaries,
  type SummaryPair,
  type UnpairableReason,
  type UnpairableSummary,
} from "./pairing/pairing.js";
export { checkSemanticBridging } from "./pairing/semanticBridging.js";
export { productionCode } from "./pairing/testCode.js";
export { accessDetail } from "./reach/accessDetail.js";
export {
  type Access,
  bindingTokens,
  boundariesTouchedBy,
  boundarySpelling,
  effectLine,
  interactionDetail,
  NO_ACCESS,
  namesBoundary,
  namesBoundaryExactly,
  type Relation,
  relationsOf,
  spelledInFull,
  spellingTokens,
  type TouchedBoundary,
  touchLabel,
} from "./reach/boundaryReach.js";
export { ownBoundariesOf } from "./reach/ownBoundaries.js";
export {
  reachTargetOfTouches,
  reachTargetOfUnits,
  representativeUnit,
} from "./reach/reachTarget.js";
export {
  providesKeyOf,
  type TargetTouch,
  touchesOf,
  touchesOfUnits,
  unitsServing,
} from "./reach/touches.js";
export {
  hopSpelling,
  type ReachedTouch,
  reachedFunctions,
  servesItself,
  surestFirst,
  touchesReached,
} from "./reach/unitReach.js";
export { checkRenderProps } from "./render/renderProps.js";
export {
  onlyToOthersReason,
  sendsOnlyToOthers,
  servedTo,
} from "./requestMethod.js";
export {
  checkRuntimeConfig,
  type EnvVarRead,
  type RuntimeReads,
  runtimeReads,
  type UncheckedRead,
} from "./runtime-config/runtimeConfigPairing.js";
export {
  type ChangeScope,
  type ChangesWithin,
  type ChangeTouch,
  changeScope,
  changesWithin,
  touchedByChange,
} from "./since/changeScope.js";
export {
  type ChangedBoundary,
  type ChangesSince,
  type CheckedRun,
  changedBoundaries,
  changesSince,
  type FindingsSince,
  findingsSince,
  unitsThatMoved,
} from "./since/changesSince.js";
export {
  boundaryKeyOf,
  findingIdentity,
  normalizedDescription,
} from "./since/findingIdentity.js";
export {
  type ComparedCounts,
  type CountedFinding,
  countCompared,
  countFindings,
  type FindingCounts,
  SEVERITIES,
  type SeverityCount,
} from "./tally.js";

export type { UncheckedContract } from "./contract/contractCompleteness.js";
export type { ComparedPair } from "./pairing/comparedPair.js";

import {
  keepingExtracted,
  summaryWithDefinitionsInlined,
} from "./spelledOut.js";

export { summaryWithDefinitionsInlined } from "./spelledOut.js";
export {
  checkSchemaAgreement,
  type SchemaAgreement,
  type UncheckedColumn,
} from "./storage/schemaAgreement.js";
export {
  checkStorage,
  type GroundedBy,
  type GroundedStorage,
  type GroundedStorageAccess,
  type GroundedStorageProvider,
  groundStorageAccesses,
  storageBoundaryKey,
  type UnreadStorageAccess,
} from "./storage/storagePairing.js";
export { checkComponentStoryAgreement } from "./story/componentStoryAgreement.js";
export {
  applySuppressions,
  countsForThreshold,
  deploymentName,
  findingDeployments,
  findingRuleBoundaryKey,
  readSiteField,
  ruleBoundaryKey,
  type SuppressionFile,
  SuppressionFileSchema,
  type SuppressionRule,
  SuppressionRuleSchema,
  validateRule,
} from "./suppressions.js";
export {
  checkUnitInvocation,
  type InvokesInRun,
  invokersOfUnits,
} from "./unit-invocation/unitInvocationPairing.js";
export {
  checkUnknownRoutes,
  type UncheckedRoute,
} from "./unknown-route/unknownRoute.js";

export type {
  GroundedName,
  GroundedResource,
  Grounding,
} from "./storage/grounding.js";
export type { UncheckedStore } from "./storage/unreadStores.js";
export type {
  UnreadRoute,
  UnreadRouteCall,
  UnreadRouteGroup,
} from "./unknown-route/unreadRoutes.js";

/**
 * Compare one provider with one consumer. Named types are put back into
 * the shapes first, because comparing two refs only compares their names.
 * The provider's responses lose the nulls a document leaves unstated,
 * which ask nothing of the consumer that reads them.
 * `wrappers` is the run's summaries by file and name, which says whether
 * each wrapper around the provider was read. Without it, none counts as
 * read.
 */
export function checkPair(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  wrappers?: WrapperIndex,
): Finding[] {
  const spelledOut = keepingExtracted(
    responsesWithoutUnstatedNull(summaryWithDefinitionsInlined(provider)),
    provider,
  );
  const consuming = summaryWithDefinitionsInlined(consumer);
  return checkSpelledOutPair(spelledOut, consuming, wrappers);
}

function checkSpelledOutPair(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  wrappers: WrapperIndex | undefined,
): Finding[] {
  const document = isContractDocument(provider);
  // A declared contract covers every method, and a status the handler
  // sends for another method is still one it produces. A contract
  // document declares statuses without producing responses, so the
  // checks about what a handler's code sends stay off it.
  const forEveryMethod = [
    ...(document
      ? []
      : checkConsumerSatisfaction(provider, consumer, wrappers)),
    ...checkContractConsistency(provider, consumer),
    ...checkConsumerContract(provider, consumer),
  ];
  const served = keepingExtracted(
    servedTo(provider, consumer.identity.boundaryBinding),
    provider,
  );
  if (sendsOnlyToOthers(provider, served)) {
    return findingPerConsumerPath(forEveryMethod);
  }

  return findingPerConsumerPath([
    ...(document ? [] : checkProviderCoverage(served, consumer)),
    ...checkResponseMisread(served, consumer, wrappers),
    ...checkNullableReads(served, consumer),
    ...forEveryMethod,
    ...checkBodyCompatibility(served, consumer),
    ...(document ? [] : checkSemanticBridging(served, consumer)),
  ]);
}

export interface CheckAllResult {
  findings: Finding[];
  pairs: ComparedPair[];
  unmatched: {
    providers: Array<{ id: string; name: string; key: string | null }>;
    consumers: Array<{ id: string; name: string; key: string | null }>;
    /** Summaries that took no part in pairing, each saying why. */
    unpairable: Array<{
      id: string;
      name: string;
      key: string | null;
      reason: UnpairableReason;
      detail?: string;
    }>;
  };
  /**
   * What a pass could have reported and did not judge. An environment
   * read in a file a runtime loads that no call from its handler reaches
   * is one: it may run there or not, so it is neither a finding nor clear.
   * A contract document that nothing serves or calls is another, and so
   * is a REST call suss read in full whose service it could not settle.
   * So is a call to a handler with no response read for its method, a
   * call that a route suss couldn't read may take, and a GraphQL field
   * whose resolver suss may not have read.
   */
  unchecked: {
    runtimeConfig: UncheckedRead[];
    contracts: UncheckedContract[];
    routes: UncheckedRoute[];
    /** Each route suss couldn't read in full, with the calls it may take. */
    unreadRoutes: UnreadRouteGroup[];
    graphqlFields: UncheckedField[];
    /** Each read or write of a table or other store whose name suss couldn't read. */
    stores: UncheckedStore[];
  };
}

/**
 * A consumer whose path several services serve. Pairing it with any one
 * of them compares a caller against a handler it may never reach, so
 * the run says who serves the path and leaves the choice to a reader.
 */
function twoServicesServeIt(ambiguous: AmbiguousPairing): Finding {
  const { consumer, providers, services, unsettledHost } = ambiguous;
  const first = providers[0] as BehavioralSummary;
  const binding = consumer.identity.boundaryBinding as BoundaryBinding;
  const finding: Finding = {
    kind: "ambiguousProvider",
    boundary: binding,
    provider: { summary: summaryRef(first), location: first.location },
    consumer: { summary: summaryRef(consumer), location: consumer.location },
    description:
      services.length > 1
        ? servicesTieDescription(consumer, binding, services)
        : routesTieDescription(consumer, binding, providers),
    severity: "warning",
  };
  return unsettledHost === undefined
    ? finding
    : markedLow(finding, unsettledHost);
}

function servicesTieDescription(
  consumer: BehavioralSummary,
  binding: BoundaryBinding,
  services: readonly string[],
): string {
  const named = services.map((service) =>
    service === "" ? "(unnamed)" : service,
  );
  return `${summaryIdentifier(consumer)} calls ${describeBinding(binding)}, and ${services.length} services serve it (${named.join(", ")}). There is nothing here that says which one it reaches. suss didn't check any pair. Give the client the base URL it calls, or check one service at a time.`;
}

/** Two routes in one service match the call, such as two catch-alls, and neither is more specific. */
function routesTieDescription(
  consumer: BehavioralSummary,
  binding: BoundaryBinding,
  providers: readonly BehavioralSummary[],
): string {
  const handlers = new Set(providers.map(servingFunction)).size;
  const routes = [
    ...new Set(
      providers.map((provider) =>
        describeBinding(provider.identity.boundaryBinding as BoundaryBinding),
      ),
    ),
  ];
  return `${summaryIdentifier(consumer)} calls ${describeBinding(binding)}, and ${handlers} handlers serve it at routes that match it equally well (${routes.join(", ")}). The framework picks one by the order the routes are declared, which suss doesn't read. suss didn't check any pair.`;
}

function settleWithMissing(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): Finding[] {
  const settled = withSideConfidence(findings, summaries);
  return withRunCauses(withOnlyWhen(settled, summaries), summaries);
}

function withoutMissing(findings: readonly Finding[]): Finding[] {
  return findings.map(({ missing: _, ...finding }) => finding);
}

/**
 * The findings of a run as every surface reads them: each with its
 * confidence, including the low confidence of either side it cites, with
 * the condition on the outcome it cites, and with the causes only the
 * whole run can tell. `checkAll` returns its findings this way. A caller
 * that runs `checkPair` itself passes them through here with the
 * summaries it compared.
 */
export function settleFindings(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): Finding[] {
  return withoutMissing(settleWithMissing(findings, summaries));
}

/**
 * Pairs every provider with every consumer and checks each pair. Two
 * providers describing one boundary produce one finding between them,
 * with `sources` set; `checkPair` on its own does no such collapsing.
 */
export function checkAll(
  summaries: BehavioralSummary[],
  /** What the reads behind the summaries left out. A file they skipped, or a function they threw on, lowers what the run says is missing. */
  { unread = [] }: { unread?: UnreadRecord } = {},
): CheckAllResult {
  const {
    rest: {
      pairs: restPairs,
      unmatched: restUnmatched,
      ambiguous: restAmbiguous,
      severalMethods: restSeveralMethods,
    },
    graphql,
  } = pairBoundaries(summaries);
  const production = productionCode(summaries);

  const findings: Finding[] = [
    ...graphql.findings,
    ...restAmbiguous.map(twoServicesServeIt),
  ];
  const pairInfo: CheckAllResult["pairs"] = [];
  const wrappers = wrapperIndex(summaries);

  // A pair that no check here compares is still listed, so a reader can
  // see it. The pass for its protocol reports the findings.
  for (const pair of restPairs) {
    if (pairIsCheckable(pair)) {
      const found = checkPair(pair.provider, pair.consumer, wrappers);
      const reasons = [
        ...(pair.methodUnread === true ? [methodUnreadAt(pair.consumer)] : []),
        ...(pair.unsettledHost === undefined ? [] : [pair.unsettledHost]),
      ];
      findings.push(
        ...(reasons.length > 0
          ? found.map((f) => markedLowForEach(f, reasons))
          : found),
      );
    }
    pairInfo.push({
      key: pair.key,
      provider: summaryIdentifier(pair.provider),
      consumer: summaryIdentifier(pair.consumer),
    });
  }
  const graphqlMatched = new Set<BehavioralSummary>();
  for (const { provider, consumer, key } of graphql.pairs) {
    graphqlMatched.add(provider);
    graphqlMatched.add(consumer);
    pairInfo.push({
      key,
      provider: summaryIdentifier(provider),
      consumer: summaryIdentifier(consumer),
    });
  }
  const graphqlUnchecked = new Set(graphql.unchecked.map((u) => u.summary));
  const stillUnmatched = (s: BehavioralSummary): boolean =>
    !graphqlMatched.has(s) &&
    !graphqlUnchecked.has(s) &&
    !reportedByItsOwnPass(s);
  const unmatched = {
    providers: restUnmatched.providers.filter(stillUnmatched),
    consumers: restUnmatched.consumers.filter(stillUnmatched),
    unpairable: [
      ...restUnmatched.unpairable.filter(
        (u) =>
          !graphqlMatched.has(u.summary) && !graphqlUnchecked.has(u.summary),
      ),
      ...graphql.unchecked.map((u) => ({
        summary: u.summary,
        reason: "unknownService" as const,
        detail: u.reason,
      })),
    ],
  };

  // These compare each boundary's declared contracts against each other
  // and never look at consumers, so they run outside pairing.
  findings.push(...checkContractAgreement(production));
  const uncheckedContracts: UncheckedContract[] = [];
  findings.push(
    ...checkContractCompleteness(
      production,
      pairInfo,
      uncheckedContracts,
      unread,
    ),
  );
  findings.push(...checkContractImplementation(production, pairInfo));
  findings.push(...checkGraphqlContractAgreement(production));
  // Stories are left out of pairing, and comparing them with the
  // components they render is this pass's whole job.
  findings.push(
    ...checkComponentStoryAgreement([
      ...production,
      ...summaries.filter(isStory),
    ]),
  );
  findings.push(...checkRenderProps(production));

  // Indexed once and shared: each pass would otherwise walk every
  // transition's effects itself, and the walks add up per pass.
  const interactionIndex = buildInteractionIndex(production);

  const uncheckedReads: UncheckedRead[] = [];
  findings.push(
    ...checkRuntimeConfig(
      production,
      interactionIndex,
      pairInfo,
      uncheckedReads,
    ),
  );
  const uncheckedStores: UncheckedStore[] = [];
  findings.push(
    ...checkStorage(production, interactionIndex, pairInfo, uncheckedStores),
  );
  findings.push(
    ...checkSchemaAgreement(production, interactionIndex, pairInfo).findings,
  );
  findings.push(...checkMessageBus(production, interactionIndex, pairInfo));
  findings.push(...checkUnitInvocation(production, interactionIndex, pairInfo));
  findings.push(...checkMetric(production, interactionIndex));
  const uncheckedRoutes: UncheckedRoute[] = [
    ...severalMethodsUnchecked(production, restSeveralMethods),
    ...otherMethodsOnly(restPairs.filter(pairIsCheckable)),
  ];
  const unknownRoutes = checkUnknownRoutes(
    production,
    unmatched.consumers,
    uncheckedRoutes,
    unread,
  );
  findings.push(...unknownRoutes.findings);

  // Pairing matches on method and path, so it lists a store or a queue as
  // unpaired even after the pass for that protocol compared it.
  const compared = new Set(pairInfo.flatMap((p) => [p.provider, p.consumer]));
  const wentUncompared = (s: BehavioralSummary): boolean =>
    !compared.has(summaryIdentifier(s));
  // A handler that paired only at the table it writes still has no client.
  const comparedAtKey = new Set(
    pairInfo.flatMap((p) => [
      comparedAt(p.key, p.provider),
      comparedAt(p.key, p.consumer),
    ]),
  );
  const wentUncomparedAtItsBoundary = (s: BehavioralSummary): boolean => {
    const { key } = describeUnmatched(s);
    if (key === null) {
      return wentUncompared(s);
    }

    return !comparedAtKey.has(comparedAt(key, summaryIdentifier(s)));
  };

  const settled = settleWithMissing(
    dedupeFindings(
      findings,
      new Set(production.filter(isContractDocument).map(summaryRef)),
    ),
    summaries,
  );
  return {
    findings: withoutMissing(lowForUnreadCode(settled, unread)),
    pairs: pairInfo,
    unmatched: {
      providers: unmatched.providers
        .filter(wentUncomparedAtItsBoundary)
        .map(describeUnmatched),
      consumers: unmatched.consumers
        .filter(wentUncomparedAtItsBoundary)
        .map(describeUnmatched),
      unpairable: unmatched.unpairable
        .filter((u) => wentUncompared(u.summary))
        .map((u) => ({
          ...describeUnmatched(u.summary),
          reason: u.reason,
          ...(u.detail === undefined ? {} : { detail: u.detail }),
        })),
    },
    unchecked: {
      runtimeConfig: uncheckedReads,
      contracts: uncheckedContracts,
      routes: uncheckedRoutes,
      unreadRoutes: unknownRoutes.unreadRoutes,
      graphqlFields: graphql.uncheckedFields,
      stores: uncheckedStores,
    },
  };
}

function comparedAt(key: string, summary: string): string {
  return `${key}\0${summary}`;
}

function describeUnmatched(summary: BehavioralSummary): {
  id: string;
  name: string;
  key: string | null;
} {
  const binding = summary.identity.boundaryBinding;
  return {
    id: summaryIdentifier(summary),
    name: summary.identity.name,
    key: binding !== null ? describeBinding(binding) : null,
  };
}
