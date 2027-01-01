/**
 * What a boundary is called once the deployment has filled in its part
 * of the name.
 *
 * An app that forwards to another service writes the call as
 * `fetch(`${process.env.API_BASE}/orders`)`. The path suss records is
 * `{API_BASE}/orders`, and the service that serves it says `/orders`.
 * Both sides are in the run, they describe one boundary, and nothing
 * pairs them.
 *
 * Nothing here changes what the summary records. The code still says
 * `{API_BASE}/orders`, and a report still shows that. What changes is
 * which bucket the boundary pairs in.
 */

import {
  BOUNDARY_ROLE,
  deploymentOf,
  withoutOwnHost,
} from "@suss/behavioral-ir";
import {
  groundBinding,
  hostAllowsLiteralToMeetParameter,
  isLoopbackHost,
  pairingKey,
  spansBuckets,
} from "@suss/ir-core";

import {
  hasDeclaredHost,
  statedHost,
  unsettledHostReason,
} from "../unsettledHost.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";

const EMPTY_HOSTS: ReadonlySet<string> = new Set();

/** A boundary without a declared document host, for pairing with providers that serve that host. */
export interface DeclaredHostView {
  readonly key: string;
  readonly binding: BoundaryBinding;
  readonly spans: boolean;
}

/** A boundary as the deployment fills it in, and the bucket it pairs in. */
export interface GroundedBucket {
  readonly key: string;
  readonly binding: BoundaryBinding;
  /** Why the call's host leaves which service it reaches unsettled, when it does. */
  readonly unsettledHost?: string;
  /** Whether a literal segment in this consumer's path may meet a parameter in a route. */
  readonly literalMeetsParameter: boolean;
  /** The concrete non-loopback host the consumer states or deploys to, when it does. */
  readonly calledHost?: string;
  /** The grounded view with `calledHost` stripped, when at least one document in the run declares `calledHost`. */
  readonly forDeclaredHost?: DeclaredHostView;
}

/**
 * Key every boundary, with deploy-time names filled in. Which protocol
 * has such a name, and what to put in, is the protocol's own business.
 * The grounded binding comes back with the key, since a bucket that
 * spans other buckets is compared against them by its binding.
 */
export function groundedKeys(
  summaries: BehavioralSummary[],
  declaredHosts: ReadonlySet<string> = EMPTY_HOSTS,
): (
  summary: BehavioralSummary,
  binding: BoundaryBinding,
) => GroundedBucket | null {
  const deployment = deploymentOf(summaries);

  return (summary, binding) => {
    const deployed = deployment(summary);
    const grounded = groundBinding(binding, deployed);
    const key = pairingKey(grounded);
    if (key === null) {
      return null;
    }
    const unsettled = unsettledHostReason(binding, grounded, deployed, {
      allowLocal: true,
    });
    const literalMeetsParameter = hostAllowsLiteralToMeetParameter(
      binding,
      grounded,
      deployed,
    );
    const host =
      BOUNDARY_ROLE[summary.kind] === "consumer"
        ? statedHost(binding, deployed)
        : null;
    const calledHost =
      host !== null && !isLoopbackHost(host) ? host : undefined;
    let forDeclaredHost: DeclaredHostView | undefined;
    if (
      calledHost !== undefined &&
      hasDeclaredHost(declaredHosts, calledHost)
    ) {
      const own = new Set([calledHost, calledHost.replace(/:\d+$/, "")]);
      const stripped = groundBinding(withoutOwnHost(binding, own), deployed);
      const strippedKey = pairingKey(stripped);
      if (strippedKey !== null) {
        forDeclaredHost = {
          key: strippedKey,
          binding: stripped,
          spans: spansBuckets(stripped),
        };
      }
    }
    return {
      key,
      binding: grounded,
      literalMeetsParameter,
      ...(unsettled === null ? {} : { unsettledHost: unsettled }),
      ...(calledHost === undefined ? {} : { calledHost }),
      ...(forDeclaredHost === undefined ? {} : { forDeclaredHost }),
    };
  };
}
