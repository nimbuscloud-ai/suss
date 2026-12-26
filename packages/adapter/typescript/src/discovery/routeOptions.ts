/**
 * routeOptions.ts: the object a registration call takes that sets what
 * its route does, as Fastify's `app.route({ method, url, handler })` and
 * `app.get(url, { preHandler }, handler)` do.
 *
 * The pack says which keys to look under. This reads them out of the
 * object, wherever it is written, and says in a sentence which part it
 * could not read. A route somebody registered is still a route, so the
 * caller lists it with whatever part was read.
 */

import { Node, type ObjectLiteralExpression } from "ts-morph";

import { routePatternFromArgument } from "../resolve/routePath.js";
import {
  arrayElementsOf,
  objectLiteralOf,
  propertiesOf,
  propertyNameOf,
  propertyValueOf,
  stringValueOf,
} from "./resolveValue.js";

import type { RouteHook, RouteOptions } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { WrittenRoutePath } from "../resolve/routePath.js";

/** A method or a path is null when the options state it as something suss could not read. */
export interface OptionsRoute extends WrittenRoutePath {
  method: string | null;
}

export interface ReadRouteOptions {
  /** One route for each method. Empty when the pack says the call states the route itself. */
  routes: OptionsRoute[];
  /** What the handler's key is set to, which is a method when it is written as one. */
  handler: Node | null;
  /** The functions under each hook's key, in the order they run. */
  hooks: { hook: RouteHook; stage: number; values: Node[] }[];
  /** Which part could not be read, as a sentence for the summary. */
  unread: string | null;
}

export function readRouteOptions(
  value: Node,
  options: RouteOptions,
  resolution: ResolutionStore | undefined,
): ReadRouteOptions {
  const object = objectLiteralOf(value, resolution);
  if (object === null) {
    return {
      routes: statesRoute(options) ? [{ method: null, path: null }] : [],
      handler: null,
      hooks: [],
      unread: statesRoute(options)
        ? "This route's options come from something suss couldn't read, so its method, path, handler and hooks aren't known"
        : "This route's options come from something suss couldn't read, so any hooks they set aren't known",
    };
  }

  const set = settingsOf(object, resolution);
  const methods = methodsIn(set, options, resolution);
  const written = pathIn(set, options, resolution);
  return {
    routes: statesRoute(options)
      ? methods.map((method) => ({ method, ...written }))
      : [],
    handler: valueAlong(options.handler, set, resolution),
    hooks: options.hooks.flatMap((hook, stage) => {
      const setTo = set.get(hook.option);
      if (setTo === undefined) {
        return [];
      }
      const values = arrayElementsOf(setTo, resolution) ?? [setTo];
      return [{ hook, stage, values }];
    }),
    unread: unreadPartOf(object, options, methods, written.path, resolution),
  };
}

/** Whether the object states the route's method and path, or the call around it does. */
export function statesRoute(options: RouteOptions): boolean {
  return options.method !== undefined && options.path !== undefined;
}

/** What each key of the object is set to. A method written into it is set to itself. */
function settingsOf(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
): ReadonlyMap<string, Node> {
  const set = new Map<string, Node>();
  for (const property of propertiesOf(object, resolution)) {
    const name = propertyNameOf(property);
    const value = Node.isMethodDeclaration(property)
      ? property
      : propertyValueOf(property);
    if (name !== null && value !== null) {
      set.set(name, value);
    }
  }
  return set;
}

/** What the keys lead to, each one looked up in the object the one before it is set to. */
function valueAlong(
  keys: readonly string[],
  set: ReadonlyMap<string, Node>,
  resolution: ResolutionStore | undefined,
): Node | null {
  const [key, ...rest] = keys;
  const value = key === undefined ? undefined : set.get(key);
  if (value === undefined || rest.length === 0) {
    return value ?? null;
  }
  const inside = objectLiteralOf(value, resolution);
  return inside === null
    ? null
    : valueAlong(rest, settingsOf(inside, resolution), resolution);
}

/** Each method the route is registered for, with null for one that does not read. */
function methodsIn(
  set: ReadonlyMap<string, Node>,
  options: RouteOptions,
  resolution: ResolutionStore | undefined,
): (string | null)[] {
  const written =
    options.method === undefined ? undefined : set.get(options.method);
  if (written === undefined) {
    return [null];
  }
  const listed = arrayElementsOf(written, resolution) ?? [written];
  const read = listed.map(
    (one) => stringValueOf(one, resolution)?.toUpperCase() ?? null,
  );
  return [...new Set(read)];
}

function pathIn(
  set: ReadonlyMap<string, Node>,
  options: RouteOptions,
  resolution: ResolutionStore | undefined,
): WrittenRoutePath {
  const key = options.path?.find((name) => set.has(name));
  const written = key === undefined ? undefined : set.get(key);
  return written === undefined
    ? { path: null }
    : routePatternFromArgument(written, resolution);
}

function unreadPartOf(
  object: ObjectLiteralExpression,
  options: RouteOptions,
  methods: readonly (string | null)[],
  path: string | null,
  resolution: ResolutionStore | undefined,
): string | null {
  if (spreadsSomethingUnread(object, resolution)) {
    return "This route's options spread something suss couldn't read, which may set its hooks or replace what else they say";
  }
  if (!statesRoute(options)) {
    return null;
  }
  const parts = [
    ...(methods.includes(null) ? ["method"] : []),
    ...(path === null ? ["path"] : []),
  ];
  return parts.length === 0
    ? null
    : `suss couldn't read the ${parts.join(" and ")} in this route's options`;
}

export function spreadsSomethingUnread(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
  within: ReadonlySet<Node> = new Set(),
): boolean {
  if (within.has(object)) {
    return false;
  }
  const inside = new Set(within).add(object);
  return object.getProperties().some((property) => {
    if (!Node.isSpreadAssignment(property)) {
      return false;
    }
    const spread = objectLiteralOf(property.getExpression(), resolution);
    return (
      spread === null || spreadsSomethingUnread(spread, resolution, inside)
    );
  });
}
