/**
 * Where else a call may go when the deployment sets a part of its path.
 *
 * `/api/${process.env.AREA}/orders` comes out as `/api/{AREA}/orders`,
 * and pairing reads `{AREA}` as one segment, since that is the likeliest
 * value. It may also be `sales/eu`. So a call that no route takes is
 * tried again with any number of segments there, and a finding about it
 * is low when something takes it then.
 */

import { readHttpMetadata } from "@suss/behavioral-ir";
import { groundBinding, routeOf, routePathsMeet } from "@suss/ir-core";

import {
  type RestCall,
  respondsTo,
  routeMethod,
  routePath,
} from "./restRoute.js";
import { coversCall, entryLabel } from "./servedBeside.js";
import { requestsLabel, unreadRouteTaking } from "./unreadRoutes.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  ServedBesideEntry,
} from "@suss/behavioral-ir";
import type { Deployment } from "@suss/ir-core";

/** What serves requests in the service a call goes to. */
export interface Serving {
  readonly routes: readonly BehavioralSummary[];
  readonly beside: ReadonlyMap<string, readonly ServedBesideEntry[]>;
}

/** Why something in the service may take a call that nothing there takes as it's written, or null when nothing does, whatever the deployment sets. */
export function whyWiderCallMayFit(
  consumer: BehavioralSummary,
  written: BoundaryBinding,
  call: RestCall,
  serving: Serving,
  deployed: Deployment,
): string | null {
  const { unreadPath } = readHttpMetadata(consumer) ?? {};
  if (unreadPath?.fits === undefined || written.semantics.name !== "rest") {
    return null;
  }

  const { semantics } = written;
  for (const fit of unreadPath.fits) {
    const wider = groundBinding(
      { ...written, semantics: { ...semantics, path: fit } },
      deployed,
    );
    const path = routeOf(wider.semantics)?.path ?? null;
    const taker = path === null ? null : takerOf(serving, call, path);
    if (taker !== null) {
      return `${unreadPath.why}; ${taker} may serve the call then`;
    }
  }
  return null;
}

/** The first thing in the service that takes the call only at this wider path, with its file and line. */
function takerOf(
  { routes, beside }: Serving,
  call: RestCall,
  path: string,
): string | null {
  for (const route of routes) {
    const label = labelIfTaken(route, { ...call, path });
    if (label !== null) {
      const { file, range } = route.location;
      return `${label} at ${file}:${range.start}`;
    }
  }

  const entry = [...beside.values()]
    .flat()
    .find(
      (one) =>
        coversCall(one, call.method, path) &&
        !coversCall(one, call.method, call.path),
    );
  return entry === undefined ? null : entryLabel(entry);
}

function labelIfTaken(route: BehavioralSummary, call: RestCall): string | null {
  const { method } = call;
  const path = routePath(route);
  if (
    path !== null &&
    routePathsMeet(path, call.path) &&
    (method === null || respondsTo(route, method))
  ) {
    return requestsLabel([routeMethod(route) ?? "*"], [path]);
  }
  return unreadRouteTaking(route, call)?.serves ?? null;
}
