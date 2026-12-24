/** A REST route and a REST call as this pass reads them: a method and a path, each null when suss couldn't read it. */

import { readHttpMetadata } from "@suss/behavioral-ir";
import { methodsAgree, UNREAD_METHOD_LABEL } from "@suss/ir-core";

import type { BehavioralSummary } from "@suss/behavioral-ir";

export interface RestCall {
  /** Null when suss couldn't read the method, which pairing only leaves unpaired when no route meets the path. */
  method: string | null;
  path: string;
  host?: string;
}

/** The call as `GET /orders/{id}`, or `(method unread) /orders/{id}` when suss couldn't read the method. */
export function callLabel(call: RestCall): string {
  return `${call.method ?? UNREAD_METHOD_LABEL} ${call.path}`;
}

export function routePath(route: BehavioralSummary): string | null {
  const semantics = route.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? semantics.path : null;
}

export function routeMethod(route: BehavioralSummary): string | null {
  const semantics = route.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? semantics.method : null;
}

/**
 * Whether a request with this method to the route's path gets a response,
 * from the route or from its framework. A HEAD does where the route
 * serves GET, in most frameworks.
 */
export function respondsTo(route: BehavioralSummary, method: string): boolean {
  const { alsoServes = [], answeredFor = [] } = readHttpMetadata(route) ?? {};
  return (
    methodsAgree(routeMethod(route), method) ||
    [...alsoServes, ...answeredFor].includes(method.toUpperCase())
  );
}
