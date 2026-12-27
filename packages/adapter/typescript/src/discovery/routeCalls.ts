/**
 * What route discovery read of each call that registers routes.
 *
 * Discovery starts from a file and leaves out a call when it can't tell
 * what the receiver, the method or the handler is. The rules that follow
 * an app start from the app and list every call on it. Comparing the two
 * gives the calls that suss saw and read no route from, so discovery
 * keeps the ones it did read here. A cached file keeps its own, since a
 * later run compares them again without walking the file.
 */

import { recordRouteCall } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";

import type { Node } from "ts-morph";
import type { DiscoveredUnit } from "./shared.js";

/** A route that suss knows a call registers and couldn't list, such as one whose handler it couldn't follow. */
export interface LeftOutRoute {
  /** Null when suss couldn't read it, and `*` for a route that takes every method. */
  method: string | null;
  /** As the code writes it, without the prefix of the router it's on. Null when suss couldn't read it. */
  path: string | null;
}

export interface RouteCall {
  /** The call by node id: one on the app, or one of a project helper whose routes are listed where it's called. */
  call: string;
  leftOut: readonly LeftOutRoute[];
}

/** By call, the routes left out of it. A call that isn't in here gave no route at all. */
export type RouteCallsRead = ReadonlyMap<string, readonly LeftOutRoute[]>;

/** Notes that discovery read the call, and which of its routes it left out. */
export function noteRouteCall(
  call: Node,
  leftOut: readonly LeftOutRoute[] = [],
): void {
  recordRouteCall({ call: nodeId(call), leftOut });
}

/** Notes the call behind each unit that has a route. */
export function noteCallsBehind(units: readonly DiscoveredUnit[]): void {
  for (const { routeInfo, registeredBy, announcedAt } of units) {
    const call = registeredBy?.call ?? announcedAt;
    if (routeInfo !== undefined && call !== undefined) {
      noteRouteCall(call);
    }
  }
}

/** Two patterns can read one call, and what either left out counts. */
export function routeCallsByCall(calls: Iterable<RouteCall>): RouteCallsRead {
  const byCall = new Map<string, readonly LeftOutRoute[]>();
  for (const { call, leftOut } of calls) {
    byCall.set(call, [...(byCall.get(call) ?? []), ...leftOut]);
  }
  return byCall;
}
