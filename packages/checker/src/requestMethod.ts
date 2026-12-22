/**
 * The part of a handler that serves the method one client sends.
 *
 * A handler for every method at its path tests the method itself, so its
 * summary has a response for each of them. Comparing a GET client with
 * the body a POST gets back would report fields the client never sees.
 */

import { servingMethods, summaryIdentifier } from "@suss/behavioral-ir";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { SummaryPair } from "./pairing/pairing.js";
import type { UncheckedRoute } from "./unknown-route/unknownRoute.js";

/** The handler's paths for the method of this pair, or all of them when neither side has one method. */
export function servedTo(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): BehavioralSummary {
  return servingMethods(provider, methodsSent(provider, consumer));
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
    if (!sendsOnlyToOthers(provider, servedTo(provider, consumer))) {
      return [];
    }
    const { file, range } = provider.location;
    return [
      {
        consumer: summaryIdentifier(consumer),
        name: consumer.identity.name,
        call: key,
        reason: `the handler tests the request's method, and suss didn't read a response to this one (${file}:${range.start})`,
      },
    ];
  });
}

/**
 * The methods the handler may be running for. A route for one method
 * settles it. A HEAD client counts as a GET client too, because
 * frameworks send HEAD to the code written for GET.
 */
function methodsSent(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): string[] {
  const served = oneMethodOf(provider);
  if (served !== null) {
    return [served];
  }
  const sent = oneMethodOf(consumer);
  if (sent === null) {
    return [];
  }
  return sent === "HEAD" ? ["HEAD", "GET"] : [sent];
}

/** The one method of a REST boundary, or null for every method and for one suss couldn't read. */
function oneMethodOf(summary: BehavioralSummary): string | null {
  const semantics = summary.identity.boundaryBinding?.semantics;
  if (
    semantics?.name !== "rest" ||
    semantics.method === null ||
    semantics.method === "*"
  ) {
    return null;
  }
  return semantics.method.toUpperCase();
}

function sendsAResponse(summary: BehavioralSummary): boolean {
  return summary.transitions.some((t) => t.output.type === "response");
}
