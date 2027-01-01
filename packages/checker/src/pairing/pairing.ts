import { BOUNDARY_ROLE, readHttpMetadata } from "@suss/behavioral-ir";
import {
  agreementLabel,
  bindingIs,
  boundaryKey,
  bucketsMeet,
  compareRanks,
  exchangesHttpResponses,
  isCatchAllBinding,
  pairRank,
  semanticsAgree,
  spansBuckets,
  unreadAgreementBinding,
} from "@suss/ir-core";

import { providerServedHosts } from "../contract/contractCompleteness.js";
import { isContractDocument } from "../contract/declaredContract.js";
import { allDeclaredHosts, hasDeclaredHost } from "../unsettledHost.js";
import { DocumentServices } from "./documentServices.js";
import { type GroundedBucket, groundedKeys } from "./groundedPath.js";
import { codeServing, isRoute } from "./servingCode.js";
import { isTestCode } from "./testCode.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";

// The intent checker keys boundaries the same way, so these live in
// @suss/ir-core.
export { boundaryKey, normalizePath } from "@suss/ir-core";

export interface SummaryPair {
  provider: BehavioralSummary;
  consumer: BehavioralSummary;
  key: string;
  /**
   * Set when suss couldn't read the method the consumer sends, and every
   * route at its path serves one method, so the pair rests on that guess.
   */
  methodUnread?: true;
  /**
   * Set when the call names or deploys to a host that nothing in the run
   * ties to one of the run's services, so the pair rests on that host
   * reaching this provider.
   */
  unsettledHost?: string;
}

/** A call whose method suss couldn't read, and the methods the routes at its path serve. */
export interface SeveralMethods {
  consumer: BehavioralSummary;
  methods: string[];
}

/** Why a summary took no part in pairing. */
export type UnpairableReason =
  | "noBoundary"
  | "unnamedBoundary"
  | "unknownKind"
  | "testCode"
  | "unknownService"
  | "unknownMethods";

export interface UnpairableSummary {
  summary: BehavioralSummary;
  reason: UnpairableReason;
  /** What stopped this one summary pairing, when the reason alone does not say. */
  detail?: string;
}

/** One consumer, and the services that all serve what it calls. */
export interface AmbiguousPairing {
  consumer: BehavioralSummary;
  providers: BehavioralSummary[];
  services: string[];
  unsettledHost?: string;
}

export interface PairingResult {
  pairs: SummaryPair[];
  unmatched: {
    providers: BehavioralSummary[];
    consumers: BehavioralSummary[];
    /**
     * Summaries that took no part in pairing, each with the reason.
     * `noBoundary` is internal code with nothing to pair on,
     * `unnamedBoundary` is a boundary the source never gave a name to,
     * and `unknownKind` is a summary read from disk with a kind this
     * build does not know, and `testCode` is a test or code in a test
     * file. `unknownMethods` is a call on a package's export, or on what
     * it returns, when suss doesn't know the methods of that value. The
     * GraphQL pass adds `unknownService`, an operation whose client suss
     * could not tie to a service. A reader groups them by reason.
     */
    unpairable: UnpairableSummary[];
  };
  /**
   * Consumers whose path more than one service serves, with nothing to
   * show which one they call. Pairing with any of them could compare a
   * caller against another service's handler, so the run reports the
   * ambiguity instead.
   */
  ambiguous: AmbiguousPairing[];
  /**
   * Calls whose method suss couldn't read, at a path whose routes serve
   * more than one method. Any one of them may be the route the call
   * reaches, so none is paired.
   */
  severalMethods: SeveralMethods[];
}

/**
 * Whether two summaries in one bucket describe the same boundary.
 *
 * A bucket key contains only what both sides always record. Anything
 * one side records more precisely goes through the semantics variant's
 * own agreement rule: buses have to agree on a message-bus bucket, and
 * methods on a REST bucket. The method rule lets a `"*"` route meet
 * consumers that each use one method. Both bindings are the ones the
 * deployment grounded, so a host it treats as the app's own is gone.
 */
function bindingsPair(
  provider: BoundaryBinding,
  consumer: BoundaryBinding,
): boolean {
  return semanticsAgree(provider.semantics, consumer.semantics);
}

/**
 * The key a pair reports. The bucket key leaves out what the two sides
 * compare inside the bucket, so the pair uses the consumer's own key,
 * then the provider's, then the bucket's. A consumer of a `"*"` route
 * then shows the method it calls.
 */
function pairKeyFor(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  bucketKey: string,
): string {
  const consumerBinding = consumer.identity.boundaryBinding;
  const providerBinding = provider.identity.boundaryBinding;
  const consumerKey =
    consumerBinding === null ? null : boundaryKey(consumerBinding);
  if (consumerKey !== null) {
    return consumerKey;
  }

  const providerKey =
    providerBinding === null ? null : boundaryKey(providerBinding);
  return providerKey ?? bucketKey;
}

/**
 * The providers a consumer's calls reach, out of the ones that agree
 * with it. Null when the run cannot tell.
 *
 * A client in one service calling another service's API is what this
 * check is for, so a provider elsewhere is a fine answer. The risk is
 * two services serving one path: pairing with both compares a client
 * against a handler it never calls, and reports a status nobody
 * returns and a field nobody sends. So a provider in the consumer's own
 * service wins, since a caller reaches its own service's route first.
 * With none there, one service serving the path is the answer, and
 * more than one is ambiguous.
 */
function servedBy(
  consumer: BehavioralSummary,
  agreeing: BehavioralSummary[],
): BehavioralSummary[] | null {
  if (agreeing.length === 0) {
    return [];
  }
  const home = consumer.location.workspace;
  if (
    home !== undefined &&
    agreeing.some((provider) => serviceOf(provider, agreeing) === home)
  ) {
    // A client-side route stays beside the caller's own route.
    return agreeing.filter((provider) => {
      const service = serviceOf(provider, agreeing);
      return service === home || service === null;
    });
  }
  return servicesOf(agreeing).length > 1 ? null : agreeing;
}

/** The service whose code serves a provider's route, or null when no call reaches it, as for a spec or a client-side route. */
function serviceOf(
  summary: BehavioralSummary,
  beside: readonly BehavioralSummary[],
): string | null {
  if (isClientSideRoute(summary)) {
    return null;
  }
  const workspace = codeServing(summary, beside).location.workspace;
  if (workspace !== undefined) {
    return workspace;
  }
  // Python and Ruby give no route a workspace, so a route with none
  // competes as the unnamed service. Only REST tells a spec from code.
  return isRoute(summary) ? "" : null;
}

/** A component route is a page a client-side router renders, and a call's request never reaches it. */
function isClientSideRoute(provider: BehavioralSummary): boolean {
  return provider.kind === "component";
}

/**
 * The services a set of summaries came from, as `serviceOf` counts them.
 * The unnamed service is listed only beside a workspace, since a run
 * where no summary has a workspace has nothing to tell apart.
 */
export function servicesOf(summaries: readonly BehavioralSummary[]): string[] {
  const services = new Set(
    summaries
      .map((summary) => serviceOf(summary, summaries))
      .filter((service): service is string => service !== null),
  );
  if (services.size === 1 && services.has("")) {
    return [];
  }
  return [...services].sort();
}

/**
 * Whether the providers a consumer reaches are routes in more than one
 * function, all equally specific, that one request could reach. One
 * request reaches one handler, so when `/:username/:view` and
 * `/:feed_type/:timeframe` both match `/admin/stats`, the framework picks
 * by the order it was given, which the run cannot see. A call that picks
 * its URL, `isInvite ? "/invites" : "/users"`, reaches each route on its
 * own requests, so those two do not tie.
 */
function routesTie(providers: readonly BehavioralSummary[]): boolean {
  const serving = providers.filter(
    (provider) =>
      servesOneRequestAlone(provider) &&
      provider.identity.boundaryBinding !== null &&
      exchangesHttpResponses(provider.identity.boundaryBinding),
  );
  // A template's route and the handler it points at are one function.
  const functionOf = new Map(
    serving.map((provider) => [
      provider,
      servingFunction(codeServing(provider, providers)),
    ]),
  );
  return serving.some((one, at) =>
    serving
      .slice(at + 1)
      .some(
        (other) =>
          functionOf.get(one) !== functionOf.get(other) &&
          oneRequestReachesBoth(one, other),
      ),
  );
}

function oneRequestReachesBoth(
  one: BehavioralSummary,
  other: BehavioralSummary,
): boolean {
  const a = one.identity.boundaryBinding;
  const b = other.identity.boundaryBinding;
  return a !== null && b !== null && bucketsMeet(a, b);
}

/**
 * Whether a server picks this unit alone for a request. A client-side
 * router renders a layout and its index route together at one URL, and
 * runs every matching loader, so components and loaders never tie.
 */
function servesOneRequestAlone(provider: BehavioralSummary): boolean {
  return provider.kind === "handler";
}

/**
 * The function a summary describes. Two summaries of one function, one
 * per route it is registered under, give the same answer.
 */
export function servingFunction({ location }: BehavioralSummary): string {
  return `${location.workspace ?? ""}|${location.file}:${location.range.start}`;
}

/** One side's summaries under one pairing key. */
interface Bucket {
  key: string;
  binding: BoundaryBinding;
  /** Whether this bucket meets buckets with other keys too. */
  spans: boolean;
  summaries: BehavioralSummary[];
}

/** A provider bucket, ranked by how well it fits one consumer's call. */
interface RankedBucket extends Bucket {
  rank: readonly number[];
}

type RankedSummaries = Pick<RankedBucket, "summaries" | "rank">;

/** The buckets that no other bucket in the list outranks. */
function highestRanked<Ranked extends RankedSummaries>(
  buckets: Ranked[],
): Ranked[] {
  let winners: Ranked[] = [];
  for (const bucket of buckets) {
    const first = winners[0];
    const order =
      first === undefined ? 1 : compareRanks(bucket.rank, first.rank);
    if (order > 0) {
      winners = [bucket];
    } else if (order === 0) {
      winners.push(bucket);
    }
  }
  return winners;
}

/**
 * The buckets that win for one consumer call. On a router whose framework
 * matches routes in registration order, an earlier agreeing route in
 * another bucket shadows a later one on the same router; specificity
 * settles the rest.
 */
function winningBuckets(
  agreeing: RankedBucket[],
  groundedBinding: ReadonlyMap<BehavioralSummary, BoundaryBinding>,
): RankedBucket[] {
  const unshadowed = agreeing.flatMap((bucket) => {
    const summaries = bucket.summaries.filter((summary) => {
      const order = readHttpMetadata(summary)?.routeOrder;
      if (order === undefined) {
        return true;
      }
      const ownBinding = groundedBinding.get(summary) ?? bucket.binding;
      return !agreeing.some(
        (other) =>
          other.key !== bucket.key &&
          other.summaries.some((rival) => {
            const rivalOrder = readHttpMetadata(rival)?.routeOrder;
            const rivalBinding = groundedBinding.get(rival) ?? other.binding;
            return (
              rivalOrder?.router === order.router &&
              rivalOrder.at < order.at &&
              pairRank(rivalBinding, ownBinding) !== null
            );
          }),
      );
    });
    return summaries.length === 0 ? [] : [{ ...bucket, summaries }];
  });
  return highestRanked(unshadowed);
}

function addToBuckets(
  buckets: Map<string, Bucket>,
  key: string,
  binding: BoundaryBinding,
  summary: BehavioralSummary,
): void {
  const bucket = buckets.get(key);
  if (bucket !== undefined) {
    bucket.summaries.push(summary);
  } else {
    buckets.set(key, {
      key,
      binding,
      spans: spansBuckets(binding),
      summaries: [summary],
    });
  }
}

interface ConsumerView {
  readonly key: string;
  readonly binding: BoundaryBinding;
  readonly spans: boolean;
}

function agreeingBuckets(
  called: BoundaryBinding,
  consumers: ConsumerView,
  byKey: ReadonlyMap<string, Bucket>,
  spanning: readonly Bucket[],
  groundedBinding: ReadonlyMap<BehavioralSummary, BoundaryBinding>,
  literalMeetsParameter: boolean,
  acceptProvider?: (provider: BehavioralSummary) => boolean,
): RankedBucket[] {
  const exact = byKey.get(consumers.key);
  const meeting = (consumers.spans ? [...byKey.values()] : spanning).filter(
    (providers) =>
      providers.key !== consumers.key &&
      bucketsMeet(providers.binding, called, { literalMeetsParameter }),
  );
  const candidates = [...(exact === undefined ? [] : [exact]), ...meeting];
  const agreeing: RankedBucket[] = [];
  for (const providers of candidates) {
    const rank = pairRank(providers.binding, called);
    // Summaries share a bucket by path shape alone, so one in a bucket
    // that meets the call can still serve none of it, as a spec for
    // `/search` does not serve the `/search.json` a route also takes.
    const summaries = providers.summaries.filter((provider) => {
      if (acceptProvider !== undefined && !acceptProvider(provider)) {
        return false;
      }
      const binding = groundedBinding.get(provider) ?? providers.binding;
      return (
        bindingsPair(binding, called) &&
        (providers === exact ||
          (readHttpMetadata(provider)?.unreadPath === undefined &&
            bucketsMeet(binding, called, { literalMeetsParameter })))
      );
    });
    if (rank !== null && summaries.length > 0) {
      agreeing.push({ ...providers, rank, summaries });
    }
  }
  return agreeing;
}

interface DocumentsReached {
  /** The documents to compare the call with. */
  documents: BehavioralSummary[];
  /** Documents of other services that say they serve the call too, when nothing shows which service it reaches. */
  rivals: BehavioralSummary[];
}

/**
 * The documents that describe what a call reaches, out of the ones that
 * agree with it. `chosen` is what `servedBy` gave for the call's routes.
 *
 * A document in the caller's own service always counts, because it is
 * that service's own or a copy of the API it calls. Beside a route, the
 * others are the ones that may describe the code serving it. Without
 * either, one service with a document for the path is the answer, and
 * more than one is ambiguous, as it is for routes.
 */
function documentsReached(
  consumer: BehavioralSummary,
  chosen: readonly BehavioralSummary[] | null,
  agreeing: readonly RankedSummaries[],
  services: DocumentServices,
): DocumentsReached {
  const all = agreeing.flatMap((bucket) => bucket.summaries);
  const home = all.filter((document) => services.isIn(consumer, document));
  const serving = (chosen ?? [])
    .filter((provider) => serviceOf(provider, chosen ?? []) !== null)
    .map((provider) => codeServing(provider, chosen ?? []));
  const mostSpecific = mostSpecificOf(agreeing, () => true);
  const described = mostSpecific.filter((document) =>
    services.describesItsService(document),
  );

  if (serving.length > 0) {
    // Two Python services are one unnamed service to `servedBy`, and the
    // caller's own document says which of the two it is in.
    const beside = serving.filter((code) =>
      home.some((document) => services.isIn(code, document)),
    );
    const reached = new Set([
      ...home,
      ...(beside.length > 0 ? beside : serving).flatMap((code) =>
        services.describing(code, all),
      ),
    ]);
    const settled =
      home.length > 0 ||
      !isPlaced(consumer) ||
      serving.some((code) => inOneService(consumer, code));
    return {
      documents: mostSpecificOf(agreeing, (document) => reached.has(document)),
      rivals: settled
        ? []
        : described.filter((document) => !reached.has(document)),
    };
  }

  if (home.length > 0) {
    return {
      documents: mostSpecificOf(
        agreeing,
        (document) =>
          services.nameOf(document) === null || home.includes(document),
      ),
      rivals: [],
    };
  }

  // Routes of several services already make the call ambiguous.
  if (chosen === null) {
    return { documents: [], rivals: [] };
  }

  const names = new Set(described.map((document) => services.nameOf(document)));
  if (names.size > 1 && isPlaced(consumer)) {
    return { documents: [], rivals: described };
  }
  return {
    documents:
      names.size === 1
        ? mostSpecific.filter(
            (document) =>
              services.nameOf(document) === null ||
              described.includes(document),
          )
        : mostSpecific,
    rivals: [],
  };
}

/** What a call reaches. `services` is empty when that is settled, and has every candidate when it isn't. */
export interface Reached {
  providers: BehavioralSummary[];
  services: string[];
}

/**
 * What a call reaches out of providers that all fit it equally well, as
 * the providers of a GraphQL root field do. `documents` are the ones a
 * package contains.
 */
export function equallyGoodReached(
  consumer: BehavioralSummary,
  serving: BehavioralSummary[],
  documents: BehavioralSummary[],
  services: DocumentServices,
): Reached {
  const chosen = servedBy(consumer, serving);
  const described = documentsReached(
    consumer,
    chosen,
    [{ summaries: documents, rank: [] }],
    services,
  );
  const unsettled =
    described.rivals.length > 0 ||
    (chosen === null && described.documents.length === 0);
  return unsettled
    ? {
        providers: [...serving, ...documents],
        services: servicesWithDocuments(serving, described.rivals, services),
      }
    : {
        providers: [...(chosen ?? []), ...described.documents],
        services: [],
      };
}

/** The documents in the highest ranked buckets, counting only the ones to keep. */
function mostSpecificOf(
  buckets: readonly RankedSummaries[],
  keep: (document: BehavioralSummary) => boolean,
): BehavioralSummary[] {
  const kept = buckets
    .map((bucket) => ({ ...bucket, summaries: bucket.summaries.filter(keep) }))
    .filter((bucket) => bucket.summaries.length > 0);
  return highestRanked(kept).flatMap((bucket) => bucket.summaries);
}

/** Whether the run says where the code is, so that it can be told apart from another service's. */
function isPlaced({ location }: BehavioralSummary): boolean {
  return location.workspace !== undefined || location.repository !== undefined;
}

/** Whether two summaries are of one service: one workspace, or one folder read on its own for a language without workspaces. */
function inOneService(
  { location: one }: BehavioralSummary,
  { location: other }: BehavioralSummary,
): boolean {
  return one.workspace === undefined && other.workspace === undefined
    ? one.repository?.name === other.repository?.name &&
        one.repository?.path === other.repository?.path
    : one.workspace === other.workspace;
}

/** The services that serve a call by route, and the ones that do by document alone. */
function servicesWithDocuments(
  serving: readonly BehavioralSummary[],
  documents: readonly BehavioralSummary[],
  services: DocumentServices,
): string[] {
  const routes = serving.flatMap(
    (provider) => serviceOf(provider, serving) ?? [],
  );
  const described = documents.flatMap(
    (document) => services.nameOf(document) ?? [],
  );
  return [...new Set([...routes, ...described])].sort();
}

/**
 * Match providers to consumers across a flat list of summaries.
 *
 * Summaries are bucketed by `pairingKey`, and `bindingsPair` settles
 * the rest, so each provider pairs with every agreeing consumer in its
 * bucket. A bucket whose key spans other keys, such as a route with a
 * hole that takes some number of segments, is compared with every
 * bucket on the other side through `bucketsMeet`, and the most specific
 * agreeing provider key wins. Contract documents are kept apart from
 * serving providers so they neither outrank a route nor count as rivals
 * when routes or services tie. A summary that cannot take part goes in
 * `unmatched.unpairable` with the reason, and one with a key but no
 * agreeing counterpart goes in the matching `unmatched` list.
 */
export function pairSummaries(summaries: BehavioralSummary[]): PairingResult {
  const providersByKey = new Map<string, Bucket>();
  const documentsByKey = new Map<string, Bucket>();
  const consumersByKey = new Map<string, Bucket>();
  const unpairable: UnpairableSummary[] = [];
  // A consumer whose base URL the deployment fills in buckets on the
  // path it reaches, so it meets the provider that serves it. What the
  // summary records is untouched.
  const documentServices = new DocumentServices(summaries);
  const servedHosts = providerServedHosts(summaries, documentServices);
  const keyOf = groundedKeys(summaries, allDeclaredHosts(servedHosts));
  const groundedBinding = new Map<BehavioralSummary, BoundaryBinding>();
  const consumerInfo = new Map<BehavioralSummary, GroundedBucket>();
  const methodUnread = new Set<BehavioralSummary>();

  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (binding === null) {
      unpairable.push({ summary, reason: "noBoundary" });
      continue;
    }

    if (isTestCode(summary)) {
      unpairable.push({ summary, reason: "testCode" });
      continue;
    }

    const anyMethod = callWithAnyMethod(summary, binding);
    const grounded = keyOf(summary, anyMethod ?? binding);
    if (grounded === null) {
      unpairable.push({ summary, reason: "unnamedBoundary" });
      continue;
    }
    if (anyMethod !== null) {
      methodUnread.add(summary);
    }

    // A summary read from disk can have a kind this build does not know,
    // and the types cannot rule that out. It belongs on neither side
    // (#79).
    const role = BOUNDARY_ROLE[summary.kind];
    if (role === undefined) {
      unpairable.push({ summary, reason: "unknownKind" });
      continue;
    }
    groundedBinding.set(summary, grounded.binding);
    if (role === "consumer") {
      consumerInfo.set(summary, grounded);
    }
    const buckets =
      role === "consumer"
        ? consumersByKey
        : isContractDocument(summary)
          ? documentsByKey
          : providersByKey;
    addToBuckets(buckets, grounded.key, grounded.binding, summary);
  }
  const spanningProviders = [...providersByKey.values()].filter(
    (bucket) => bucket.spans,
  );
  const spanningDocuments = [...documentsByKey.values()].filter(
    (bucket) => bucket.spans,
  );

  const pairs: SummaryPair[] = [];
  /**
   * Tracked per summary rather than per key, because a key bucket can
   * contain a summary that pairs with nothing in it: two message-bus
   * sides share a subject but use different buses, or two REST sides
   * share a path but use different methods.
   */
  const matchedProviders = new Set<BehavioralSummary>();
  const matchedConsumers = new Set<BehavioralSummary>();

  const ambiguous: AmbiguousPairing[] = [];
  const severalMethods: SeveralMethods[] = [];

  const matchView = (
    view: ConsumerView,
    literalMeetsParameter: boolean,
    acceptProvider?: (provider: BehavioralSummary) => boolean,
  ): {
    readonly agreeingRoutes: RankedBucket[];
    readonly agreeingDocuments: RankedBucket[];
  } => {
    const agreeing = agreeingBuckets(
      view.binding,
      view,
      providersByKey,
      spanningProviders,
      groundedBinding,
      literalMeetsParameter,
      acceptProvider,
    );
    const agreeingDocuments = agreeingBuckets(
      view.binding,
      view,
      documentsByKey,
      spanningDocuments,
      groundedBinding,
      literalMeetsParameter,
      acceptProvider,
    );
    const hasExactDocument = agreeingDocuments.some(
      (doc) => doc.key === view.key && !isCatchAllBinding(doc.binding),
    );
    const agreeingRoutes = hasExactDocument
      ? agreeing.filter((bucket) => !isCatchAllBinding(bucket.binding))
      : agreeing;
    return { agreeingRoutes, agreeingDocuments };
  };

  for (const consumers of consumersByKey.values()) {
    for (const consumer of consumers.summaries) {
      const called = groundedBinding.get(consumer) ?? consumers.binding;
      const info = consumerInfo.get(consumer);
      const calledHost = info?.calledHost;
      let bucketKey = consumers.key;
      let hostReason = info?.unsettledHost;
      let matched =
        calledHost !== undefined && info?.forDeclaredHost !== undefined
          ? matchView(info.forDeclaredHost, true, (provider) =>
              hasDeclaredHost(servedHosts.get(provider), calledHost),
            )
          : null;
      if (
        matched !== null &&
        (matched.agreeingRoutes.length > 0 ||
          matched.agreeingDocuments.length > 0)
      ) {
        bucketKey = info?.forDeclaredHost?.key ?? consumers.key;
        hostReason = undefined;
      } else {
        matched = matchView(
          { key: consumers.key, binding: called, spans: consumers.spans },
          info?.literalMeetsParameter ?? true,
          calledHost === undefined
            ? undefined
            : (provider) => {
                if (!isContractDocument(provider)) {
                  return true;
                }
                const declared = servedHosts.get(provider);
                return (
                  declared === undefined ||
                  declared.size === 0 ||
                  hasDeclaredHost(declared, calledHost)
                );
              },
        );
      }
      const { agreeingRoutes, agreeingDocuments } = matched;
      if (agreeingRoutes.length === 0 && agreeingDocuments.length === 0) {
        continue;
      }
      const unread = methodUnread.has(consumer);
      const methods = unread
        ? methodsServed(
            agreeingRoutes.length > 0 ? agreeingRoutes : agreeingDocuments,
          )
        : [];
      if (methods.length > 1) {
        severalMethods.push({ consumer, methods });
        matchedConsumers.add(consumer);
        continue;
      }
      const winners = winningBuckets(agreeingRoutes, groundedBinding);
      const serving = winners.flatMap((bucket) => bucket.summaries);
      const chosen = servedBy(consumer, serving);
      if (chosen !== null && routesTie(chosen)) {
        ambiguous.push({
          consumer,
          providers: serving,
          services: servicesOf(serving),
          ...(hostReason === undefined ? {} : { unsettledHost: hostReason }),
        });
        continue;
      }

      const { documents, rivals } = documentsReached(
        consumer,
        chosen,
        agreeingDocuments,
        documentServices,
      );
      if (rivals.length > 0 || (chosen === null && documents.length === 0)) {
        ambiguous.push({
          consumer,
          providers: [...serving, ...rivals],
          services: servicesWithDocuments(serving, rivals, documentServices),
          ...(hostReason === undefined ? {} : { unsettledHost: hostReason }),
        });
        continue;
      }

      for (const provider of [...(chosen ?? []), ...documents]) {
        pairs.push({
          provider,
          consumer,
          key: pairKeyFor(provider, consumer, bucketKey),
          ...(unread ? { methodUnread: true as const } : {}),
          ...(hostReason === undefined ? {} : { unsettledHost: hostReason }),
        });
        matchedProviders.add(provider);
        matchedConsumers.add(consumer);
      }
    }
  }

  const unmatchedProviders: BehavioralSummary[] = [];
  for (const providers of [
    ...providersByKey.values(),
    ...documentsByKey.values(),
  ]) {
    for (const provider of providers.summaries) {
      if (!matchedProviders.has(provider)) {
        unmatchedProviders.push(provider);
      }
    }
  }

  const unmatchedConsumers: BehavioralSummary[] = [];
  const withMembers = new Set(
    [...providersByKey.values()].flatMap(({ binding }) =>
      ownersOf(binding).map((owner) => owner.key),
    ),
  );
  for (const consumers of consumersByKey.values()) {
    const unmatched = consumers.summaries.filter(
      (consumer) => !matchedConsumers.has(consumer),
    );
    const owner = ownerWithoutMembers(consumers, providersByKey, withMembers);
    if (owner === null) {
      unmatchedConsumers.push(...unmatched);
      continue;
    }

    // `openGroup.walk()` and `openGroup().walk()` have the same path.
    const detail = `it calls ${owner.member} on ${owner.name} or on what ${owner.name} returns, and suss doesn't know that value's methods`;
    unpairable.push(
      ...unmatched.map((summary) => ({
        summary,
        reason: "unknownMethods" as const,
        detail,
      })),
    );
  }

  return {
    pairs,
    unmatched: {
      providers: unmatchedProviders,
      consumers: unmatchedConsumers,
      unpairable,
    },
    ambiguous,
    severalMethods,
  };
}

/** An export that a longer path such as `openGroup.kept.walk` goes through, and the rest of that path. */
interface Owner {
  key: string;
  name: string;
  member: string;
}

/** The exports a call's path goes through, the longest first. Empty for a call to an export itself. */
function ownersOf(binding: BoundaryBinding): Owner[] {
  if (!bindingIs(binding, "function-call")) {
    return [];
  }

  const { exportPath = [] } = binding.semantics;
  return exportPath
    .slice(1)
    .map((_, dropped) => exportPath.length - 1 - dropped)
    .flatMap((length) => {
      const name = exportPath.slice(0, length);
      const key = boundaryKey({
        ...binding,
        semantics: { ...binding.semantics, exportPath: name },
      });
      return key === null
        ? []
        : [
            {
              key,
              name: name.join("."),
              member: exportPath.slice(length).join("."),
            },
          ];
    });
}

/**
 * The export in the run that a call's path goes through, when suss
 * doesn't know any method of it or of what it returns. When it does know
 * some, a call to another one asks for a method the package doesn't have.
 */
function ownerWithoutMembers(
  consumer: Bucket,
  providers: ReadonlyMap<string, Bucket>,
  withMembers: ReadonlySet<string>,
): Owner | null {
  const owner = ownersOf(consumer.binding).find(({ key }) =>
    providers.has(key),
  );
  return owner === undefined || withMembers.has(owner.key) ? null : owner;
}

/**
 * A consumer whose method suss couldn't read, as one that agrees with
 * every provider in its bucket, so the methods the providers serve
 * decide whether it pairs. Null for any other summary.
 */
function callWithAnyMethod(
  summary: BehavioralSummary,
  binding: BoundaryBinding,
): BoundaryBinding | null {
  return BOUNDARY_ROLE[summary.kind] === "consumer"
    ? unreadAgreementBinding(binding)
    : null;
}

/** Every method the providers in these buckets serve, `*` included as one of its own. */
function methodsServed(buckets: readonly Bucket[]): string[] {
  const methods = buckets.flatMap((bucket) =>
    bucket.summaries.flatMap((provider) => {
      const binding = provider.identity.boundaryBinding;
      const label = binding === null ? null : agreementLabel(binding);
      return label === null ? [] : [label];
    }),
  );
  return [...new Set(methods)].sort();
}
