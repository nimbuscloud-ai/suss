/**
 * The part of a handler that serves the method one client sends.
 *
 * A handler for every method at its path tests the method itself, so its
 * summary has a response for each of them. Comparing a GET client with
 * the body a POST gets back would report fields the client never sees.
 */

import {
  readHttpMetadata,
  servingMethods,
  summaryIdentifier,
} from "@suss/behavioral-ir";
import { routeOf } from "@suss/ir-core";

import { asExtracted } from "./spelledOut.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";
import type { SummaryPair } from "./pairing/pairing.js";
import type { UncheckedRoute } from "./unknown-route/unknownRoute.js";

/**
 * The handler's paths for the method another side gives at its boundary,
 * or all of them when neither side has one method. The other side is the
 * binding of a client, or of a document that says what the route does.
 */
export function servedTo(
  provider: BehavioralSummary,
  other: BoundaryBinding | null,
): BehavioralSummary {
  return servingMethods(
    provider,
    methodsSent(provider, other),
    asExtracted(provider),
  );
}

/**
 * Whether the handler sends responses, and every one suss read is for a
 * method this client doesn't send. Nothing is then left to compare the
 * client with.
 */
export function sendsOnlyToOthers(
  provider: BehavioralSummary,
  served: BehavioralSummary,
): boolean {
  return sendsAResponse(provider) && !sendsAResponse(served);
}

/** The pairs `sendsOnlyToOthers` leaves with nothing to compare, each with the reason. */
export function otherMethodsOnly(
  pairs: readonly SummaryPair[],
): UncheckedRoute[] {
  return pairs.flatMap(({ provider, consumer, key }) => {
    const served = servedTo(provider, consumer.identity.boundaryBinding);
    if (!sendsOnlyToOthers(provider, served)) {
      return [];
    }
    return [
      {
        consumer: summaryIdentifier(consumer),
        name: consumer.identity.name,
        call: key,
        reason: onlyToOthersReason(provider),
      },
    ];
  });
}

/** Why a side `sendsOnlyToOthers` is true of wasn't compared with the handler. */
export function onlyToOthersReason(provider: BehavioralSummary): string {
  const { file, range } = provider.location;
  return `the handler tests the request's method, and suss didn't read a response to this one (${file}:${range.start})`;
}

/**
 * The methods the handler may read off the request. A route for one
 * method settles it, unless the client sends another one the route says
 * it also serves. Both are kept then, since suss doesn't know which of
 * the two the framework leaves on the request.
 */
function methodsSent(
  provider: BehavioralSummary,
  other: BoundaryBinding | null,
): string[] {
  const served = oneMethodOf(provider.identity.boundaryBinding);
  const sent = oneMethodOf(other);
  if (served === null) {
    return sent === null ? [] : [sent];
  }
  const { alsoServes = [] } = readHttpMetadata(provider) ?? {};
  return sent !== null && alsoServes.includes(sent) ? [sent, served] : [served];
}

function oneMethodOf(binding: BoundaryBinding | null): string | null {
  return routeOf(binding?.semantics)?.method ?? null;
}

function sendsAResponse(summary: BehavioralSummary): boolean {
  return summary.transitions.some((t) => t.output.type === "response");
}
