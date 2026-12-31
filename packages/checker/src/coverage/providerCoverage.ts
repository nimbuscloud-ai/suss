import { readHttpMetadata } from "@suss/behavioral-ir";

import {
  failureDeliveryFor,
  redirectDeliveryFor,
  statusAccessorsFor,
  successAccessorsFor,
} from "../contract/declaredContract.js";
import {
  allMarkedLow,
  consumerReadInPart,
  lowWhereNeverReceived,
  reachedThroughUnreadCondition,
} from "../contract/partlyRead.js";
import { predicatesMatch } from "../match.js";
import { bodiesTellApart } from "./bodyDifferences.js";
import { consumerDiscriminatesByContent } from "./contentDiscrimination.js";
import { branchesToRead } from "./rejoinedPaths.js";
import {
  responseReadOf,
  responseRootsOf,
  unsureOf,
} from "./responseConditions.js";
import {
  type DeclaredStatusRange,
  extractResponseStatus,
  extractResponseStatusRange,
  hasOpaqueStatus,
  isSuccessStatus,
  makeBoundary,
  makeSide,
  refLooksLikeStatus,
  type StatusAccessors,
  statusesNamedIn,
} from "./responseMatch.js";
import {
  branchHandlesStatus,
  branchStatusRanges,
  fallthroughGuards,
  guardsForBranch,
  type StatusReading,
  statusReadingOf,
} from "./statusRanges.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

/**
 * The redirects a client that follows redirects never hands back. A 300
 * or a 304 still reaches the caller, because there is no single place to
 * go next.
 */
const FOLLOWED_REDIRECTS: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/** Whether any of the consumer's branches handles `status`. */
function consumerHandlesStatus(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): (status: number) => boolean {
  const reading = statusReadingOf(provider, consumer);
  const branches = branchesForStatus(consumer, reading);
  return (status) =>
    branches.some((ct) =>
      branchHandlesStatus(
        ct.conditions,
        { ...guardsForBranch(ct, reading), countsPartOfOr: true },
        status,
      ),
    );
}

/**
 * The consumer's branches, with the arms of a closing `if` such as
 * `if (verbose) { log(); }` marked as part of the fall-through. Without
 * that, such an arm looks written for every status an earlier test left
 * over. An arm whose test may read the response stays as it is, since
 * `if (isFailure(res))` may well be where a failure is handled.
 */
function branchesForStatus(
  consumer: BehavioralSummary,
  { statusAccessors, successAccessors }: StatusReading,
): Transition[] {
  const roots = responseRootsOf(consumer, statusAccessors, successAccessors);
  const inFallThrough = new Set(
    branchesToRead(consumer)
      .filter(
        (arm) =>
          arm.isDefault &&
          getNonStatusConditions(arm, statusAccessors, successAccessors).every(
            (test) => responseReadOf(test, roots) === "cannotRead",
          ),
      )
      .map(({ id }) => id),
  );
  return consumer.transitions.map((ct) =>
    inFallThrough.has(ct.id) ? { ...ct, isDefault: true } : ct,
  );
}

/**
 * Whether the consumer has anything at all for a status the provider
 * can send: a branch that admits the status, a fall-through over the
 * 2xx class, a test of the body, or a client that throws. The README
 * beside this file lists the five rules and says why each one counts.
 */
export function coverageOf(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): (status: number) => boolean {
  const handles = consumerHandlesStatus(provider, consumer);
  const accessors = statusAccessorsFor(consumer);
  const successAccessors = successAccessorsFor(consumer);
  // A branch whose guards never mention the status runs on a success
  // whatever else it tests, the same as a fall-through does.
  const runsOnSuccess = consumer.transitions.some(
    (ct) =>
      ct.isDefault ||
      ct.conditions.every(
        (p) => !mentionsStatus(p, accessors, successAccessors),
      ),
  );
  const discriminatesByContent = consumerDiscriminatesByContent(
    provider,
    consumer,
  );
  // A client that throws on failure (or may either throw or return it,
  // as with an unreadable axios `validateStatus`) can send the failure
  // to this consumer's catch or out to its caller, so leaving it out of
  // a status guard is not known to be unhandled.
  const throwsFailuresElsewhere = failureDeliveryFor(consumer) !== "response";
  // A client that returns the response hands every status to its caller,
  // which this pair does not include.
  const returned = returnsItsResponse(consumer);

  return (status) => {
    if (returned) {
      return true;
    }
    if (isSuccessStatus(status)) {
      return handles(status) || runsOnSuccess;
    }
    return (
      handles(status) ||
      discriminatesByContent(status) ||
      throwsFailuresElsewhere
    );
  };
}

export function checkProviderCoverage(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  // The caller handles the status of a response it is handed, and this
  // pair does not include that caller.
  if (handsResponseToCaller(consumer)) {
    return [];
  }

  return allMarkedLow(
    lowWhereNeverReceived(coverageFindings(provider, consumer), provider),
    consumerReadInPart(consumer),
  );
}

function coverageFindings(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);
  const reading = statusReadingOf(provider, consumer);
  const { statusAccessors, successAccessors } = reading;

  const covers = coverageOf(provider, consumer);
  const followsRedirects = redirectDeliveryFor(consumer) === "followed";

  const providerByStatus = new Map<number, Transition[]>();

  for (const pt of provider.transitions) {
    if (hasOpaqueStatus(pt)) {
      findings.push({
        kind: "lowConfidence",
        boundary,
        provider: makeSide(provider, pt.id),
        consumer: makeSide(consumer),
        description: `One of the provider's statuses could not be read, so coverage cannot be confirmed`,
        severity: "info",
      });
      continue;
    }

    const status = extractResponseStatus(pt);
    if (status == null) {
      const range = extractResponseStatusRange(pt);
      // A range is one response that may arrive with any status in it,
      // so covering any member covers the range, and an uncovered range
      // gets one finding.
      if (range !== null && !rangeIsCovered(range, covers)) {
        findings.push({
          kind: "unhandledProviderCase",
          boundary,
          provider: makeSide(provider, pt.id),
          consumer: makeSide(consumer),
          description: `Provider produces statuses in the ${range.spec} range but no consumer branch handles any of them`,
          severity: "warning",
        });
      }
      continue;
    }

    // The client goes on to the next URL, so the caller never sees this one.
    if (followsRedirects && FOLLOWED_REDIRECTS.has(status)) {
      continue;
    }

    if (!covers(status)) {
      findings.push({
        kind: "unhandledProviderCase",
        boundary,
        provider: makeSide(provider, pt.id),
        consumer: makeSide(consumer),
        description: `Provider produces status ${status} but no consumer branch handles it`,
        // Whether the missing branch is a defect depends on intent the
        // repository does not state, so a person judges it (#471).
        severity: "warning",
      });
      continue;
    }

    // A path gated on state other code set, such as a field a middleware
    // put on the request, may never run on this route, so it does not
    // count as one of the situations a consumer should tell apart.
    if (reachedThroughUnreadCondition(provider, pt)) {
      continue;
    }

    if (!providerByStatus.has(status)) {
      providerByStatus.set(status, []);
    }
    providerByStatus.get(status)?.push(pt);
  }

  // When the provider returns one status under several conditions, such
  // as two 200s, check whether the consumer tells them apart. One that
  // never looks at the response has no way to and no reason to.
  const looksAtResponse = consumer.transitions.some(
    (ct) =>
      ct.expectedInput != null ||
      ct.conditions.some((p) =>
        mentionsStatus(p, statusAccessors, successAccessors),
      ),
  );
  const roots = responseRootsOf(consumer, statusAccessors, successAccessors);
  for (const [status, providerTransitions] of looksAtResponse
    ? providerByStatus
    : []) {
    if (providerTransitions.length <= 1) {
      continue;
    }

    const consumerForStatus = consumer.transitions.filter(
      (ct) =>
        (ct.isDefault && isSuccessStatus(status)) ||
        branchHandlesStatus(
          ct.conditions,
          guardsForBranch(ct, reading),
          status,
        ),
    );

    // Only a condition that may read the response can tell the sub-cases apart.
    const consumerNonStatusPredicates = consumerForStatus
      .flatMap((ct) =>
        getNonStatusConditions(ct, statusAccessors, successAccessors),
      )
      .filter((p) => responseReadOf(p, roots) !== "cannotRead");

    const hasResponseValueTest =
      (readHttpMetadata(consumer)?.valueTests?.length ?? 0) > 0;
    if (
      !hasResponseValueTest &&
      consumerNonStatusPredicates.every(
        (p) => responseReadOf(p, roots) === "unsure",
      )
    ) {
      const [first, ...rest] = consumerNonStatusPredicates;
      findings.push(
        ...allMarkedLow(
          treatedTheSame(boundary, provider, consumer, status, providerTransitions),
          first === undefined
            ? null
            : `The consumer's branches for status ${status} also test ${unsureOf([first, ...rest], roots)}, and suss couldn't tell whether that comes from the response`,
        ),
      );
      continue;
    }

    for (const pt of providerTransitions) {
      if (pt.isDefault || pt.conditions.length === 0) {
        continue;
      }

      const ptNonStatus = getNonStatusConditions(
        pt,
        statusAccessors,
        successAccessors,
      );
      if (ptNonStatus.length === 0) {
        continue;
      }

      const matched = ptNonStatus.some((provPred) =>
        consumerNonStatusPredicates.some(
          (consPred) => predicatesMatch(provPred, consPred) === "match",
        ),
      );

      if (!matched) {
        // An opaque or unresolved predicate on either side cannot be compared.
        const hasOpaque = ptNonStatus.some((provPred) =>
          consumerNonStatusPredicates.some(
            (consPred) => predicatesMatch(provPred, consPred) === "unknown",
          ),
        );

        if (hasOpaque) {
          findings.push({
            kind: "lowConfidence",
            boundary,
            provider: makeSide(provider, pt.id),
            consumer: makeSide(consumer),
            description: `Provider returns status ${status} under a condition that could not be compared with the consumer's branches`,
            severity: "info",
          });
        }
        // Structured predicates that do not match are expected. Provider
        // conditions test server state and consumer conditions test response
        // fields, and checkBodyCompatibility compares the fields.
      }
    }
  }

  return findings;
}

/**
 * A finding for each situation past the default, for a consumer with
 * nothing to tell them apart by. It matters only when the bodies give it
 * something to tell them apart by, and suss read all of them.
 */
function treatedTheSame(
  boundary: Finding["boundary"],
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  status: number,
  providerTransitions: readonly Transition[],
): Finding[] {
  if (!bodiesTellApart(providerTransitions)) {
    return [];
  }
  return providerTransitions
    .filter((pt) => !pt.isDefault && pt.conditions.length > 0)
    .map((pt) => ({
      kind: "unhandledProviderCase",
      boundary,
      provider: makeSide(provider, pt.id),
      consumer: makeSide(consumer),
      description: `Provider returns status ${status} in ${providerTransitions.length} different situations, and the consumer treats them all the same`,
      severity: "info",
    }));
}

/**
 * Whether the consumer returns the response object itself, as a thin
 * wrapper such as `setup() { return fetch(url) }` does. Client libraries
 * call that object `Response`, or a generic such as `AxiosResponse<T>`,
 * and a body type such as `UserResponse` is left out.
 */
export function handsResponseToCaller(consumer: BehavioralSummary): boolean {
  return (
    returnsItsResponse(consumer) ||
    consumer.transitions.some(
      (ct) =>
        ct.output.type === "return" &&
        ct.output.value !== null &&
        shapeHasResponse(ct.output.value),
    )
  );
}

/** The adapter read the return, whatever the response's type is called, and with no library types to read. */
function returnsItsResponse(consumer: BehavioralSummary): boolean {
  return readHttpMetadata(consumer)?.handsResponseToCaller === true;
}

const RESPONSE_OBJECT = /^(\w+\.)*Response$|^\w*Response<.+>$/;

function shapeHasResponse(shape: TypeShape): boolean {
  if (shape.type === "ref") {
    return RESPONSE_OBJECT.test(withoutPromise(shape.name));
  }

  if (shape.type === "record") {
    return Object.values(shape.properties).some(shapeHasResponse);
  }

  if (shape.type === "union") {
    return shape.variants.some(shapeHasResponse);
  }
  return false;
}

function withoutPromise(name: string): string {
  const inner = /^Promise<(.+)>$/.exec(name.trim());
  return inner === null ? name.trim() : withoutPromise(inner[1] ?? "");
}

/** Whether the consumer covers at least one status a declared range admits. */
function rangeIsCovered(
  range: DeclaredStatusRange,
  covers: (status: number) => boolean,
): boolean {
  for (let status = range.min; status <= range.max; status++) {
    if (covers(status)) {
      return true;
    }
  }
  return false;
}

/**
 * The conditions on a transition that test something other than the
 * status. These are what tell the sub-cases of one status apart.
 */
function getNonStatusConditions(
  t: Transition,
  accessors: StatusAccessors,
  successAccessors: StatusAccessors,
): Predicate[] {
  return t.conditions.filter(
    (p) => !isStatusPredicate(p, accessors, successAccessors),
  );
}

/** Whether `p` says anything about the status, by range or by one number. */
function mentionsStatus(
  p: Predicate,
  accessors: StatusAccessors,
  successAccessors: StatusAccessors,
): boolean {
  return (
    isStatusPredicate(p, accessors, successAccessors) ||
    statusesNamedIn([p], accessors).length > 0
  );
}

/**
 * Whether `p` tests the response status, as opposed to what came back
 * in the body. A `!res.ok` guard arrives as a compound of two
 * comparisons, so the range reader is asked as well as the two direct
 * cases below.
 */
function isStatusPredicate(
  p: Predicate,
  accessors: StatusAccessors,
  successAccessors: StatusAccessors,
): boolean {
  if (p.type === "comparison") {
    return (
      refLooksLikeStatus(p.left, accessors) ||
      refLooksLikeStatus(p.right, accessors)
    );
  }
  if (p.type === "negation") {
    return isStatusPredicate(p.operand, accessors, successAccessors);
  }
  return (
    branchStatusRanges([p], fallthroughGuards(accessors, successAccessors)) !==
    null
  );
}
