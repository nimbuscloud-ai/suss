/**
 * What tells apart the clients one function is. A function that posts an
 * order and then posts a notice about it is a client of both routes, and
 * a call that makes a different request under each arm of a branch
 * before it is a client of each. Two calls that make the same request
 * are one client, so a retry does not count twice.
 */

import type { RequestClaim } from "./framework.js";

/** The request a claim states, with the construction of its class it was read under. */
export function requestKey(request: RequestClaim): string {
  return [
    request.method ?? "",
    request.host ?? "",
    request.path ?? "",
    request.site ?? "",
  ].join(" ");
}
