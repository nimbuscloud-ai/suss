/**
 * routePath.ts: read the path a route serves out of the argument that
 * states it. The argument is evaluated over the abstract value domain
 * and spelled by `@suss/values`, so a TypeScript route reads the same
 * as one in any other language.
 */

import { routePatternOf, unreadInRoutePattern } from "@suss/values";

import { evaluatedValue } from "../values/evaluator.js";

import type { Node } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

/** A route's path as one argument states it. */
export interface WrittenRoutePath {
  /** Null when suss couldn't read it. */
  path: string | null;
  /** The holes in the path that are values suss couldn't read, and not path parameters. */
  unreadParts?: readonly string[];
}

/**
 * The route pattern a server registers at a call site, such as Express's
 * `router.get("/:pk/:filename?", ...)`, where a `?` marks an optional
 * parameter rather than a query.
 */
export function routePatternFromArgument(
  arg: Node,
  resolution?: ResolutionStore,
): WrittenRoutePath {
  const value = evaluatedValue(arg, resolution);
  const path = routePatternOf(value) ?? null;
  const unreadParts = path === null ? [] : unreadInRoutePattern(value);
  return unreadParts.length === 0 ? { path } : { path, unreadParts };
}
