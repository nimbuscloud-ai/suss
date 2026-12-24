/**
 * The calls that a route suss couldn't read in full may take. suss
 * can't say that such a call has no route, so the run lists it under
 * the route instead of reporting it.
 *
 * Whatever suss did read still counts. A route on a router mounted at
 * `/admin` never takes a call to `/orders`, and a GET route never takes
 * a POST.
 */

import { readHttpMetadata, summaryIdentifier } from "@suss/behavioral-ir";
import {
  normalizePath,
  routePathsMeet,
  UNREAD_METHOD_LABEL,
} from "@suss/ir-core";

import { respondsTo, routeMethod, routePath } from "./restRoute.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { RestCall } from "./restRoute.js";

/** A route, or something beside the routes, that suss couldn't read in full. */
export interface UnreadRoute {
  /** The requests it may take, as `GET /admin/{path*}`, or `GET ?` when suss read nothing of its path. */
  serves: string;
  /** The route's summary, absent for something beside the routes. */
  provider?: string;
  /** The route's handler, or what the source registers when it isn't a route, such as a `rewrite`. */
  name?: string;
  file: string;
  line: number;
  reason: string;
}

/** A call suss read in full that one of these routes may take. */
export interface UnreadRouteCall {
  consumer: string;
  name: string;
  /** The call as `GET /orders/{id}`, with any base URL the deployment sets filled in. */
  call: string;
}

/** The routes that may take the same calls, with those calls. A route is in one group. */
export interface UnreadRouteGroup {
  routes: UnreadRoute[];
  calls: UnreadRouteCall[];
}

/** What suss knows of the route, when it couldn't read it in full and it may take this call. Null otherwise. */
export function unreadRouteTaking(
  route: BehavioralSummary,
  call: RestCall,
): UnreadRoute | null {
  const method = routeMethod(route);
  const path = routePath(route);
  const { unreadPath } = readHttpMetadata(route) ?? {};
  if (method !== null && path !== null && unreadPath === undefined) {
    return null;
  }

  if (
    method !== null &&
    call.method !== null &&
    !respondsTo(route, call.method)
  ) {
    return null;
  }

  const fits = unreadPath?.fits ?? (path === null ? undefined : [path]);
  if (
    fits !== undefined &&
    !fits.some((known) => routePathsMeet(known, call.path))
  ) {
    return null;
  }

  return {
    serves: requestsLabel(method === null ? null : [method], fits),
    provider: summaryIdentifier(route),
    name: route.identity.name,
    file: route.location.file,
    line: route.location.range.start,
    reason: unreadPath?.why ?? unreadPart(method, path),
  };
}

function unreadPart(method: string | null, path: string | null): string {
  if (path !== null) {
    return "suss couldn't read its method";
  }
  return method === null
    ? "suss couldn't read its method or its path"
    : "suss couldn't read its path";
}

/** The requests something takes, as one label. Null methods weren't read, and paths left out may be any. */
export function requestsLabel(
  methods: readonly string[] | null,
  paths: readonly string[] | undefined,
): string {
  const any = methods?.includes("*") === true;
  const method = any ? "ANY" : methods?.join(" or ").toUpperCase();
  return `${method ?? UNREAD_METHOD_LABEL} ${paths?.map((path) => normalizePath(path)).join(" or ") ?? "?"}`;
}

/** One call with the unread routes that may take it. */
export interface TakenCall {
  call: UnreadRouteCall;
  routes: readonly UnreadRoute[];
}

/** The calls listed under each route once, with the routes that may take the same calls together. */
export function groupedByRoute(
  taken: readonly TakenCall[],
): UnreadRouteGroup[] {
  const callsOf = new Map<string, UnreadRouteGroup>();
  for (const { call, routes } of taken) {
    for (const route of routes) {
      const key = JSON.stringify(route);
      const own = callsOf.get(key) ?? { routes: [route], calls: [] };
      callsOf.set(key, own);
      own.calls.push(call);
    }
  }

  const groups = new Map<string, UnreadRouteGroup>();
  for (const { routes, calls } of callsOf.values()) {
    const key = JSON.stringify(calls);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { routes: [...routes], calls });
    } else {
      group.routes.push(...routes);
    }
  }
  return [...groups.values()];
}
