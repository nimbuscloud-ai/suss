/**
 * The calls a Go function starts with a `go` statement. They run in a
 * goroutine of their own, outside the request or the job the function
 * serves, so their calls are not effects of the function's paths, and
 * the lowering reads the `go` statement as an ordinary statement. A
 * caller that discovers units can make each one a unit of its own, the
 * way a scheduled callback is.
 */

import { laterCallOf, ownNodesOfType, runsWithLaterCall } from "./syntax.js";

import type { GoNode } from "../parser.js";

export interface SpawnedCall {
  /** The `go` statement. */
  readonly statement: GoNode;
  /** The call it starts. */
  readonly call: GoNode;
  /** The function literal the call runs, or null for a function declared elsewhere. */
  readonly literal: GoNode | null;
}

const GO_STATEMENTS = new Set(["go_statement"]);

/** Every call `fn`'s own body starts in a goroutine, in source order. */
export function spawnedCallsOf(fn: GoNode): SpawnedCall[] {
  const body = fn.childForFieldName("body");
  if (body === null) {
    return [];
  }
  return ownNodesOfType(body, GO_STATEMENTS).flatMap((statement) => {
    const { call, literal } = laterCallOf(statement);
    return call === null ? [] : [{ statement, call, literal }];
  });
}

/** The spawned call a node runs in, or null when it runs on the path. Its arguments are evaluated on the path. */
export function spawnedCallAt(
  node: GoNode,
  spawned: readonly SpawnedCall[],
): SpawnedCall | null {
  return spawned.find((one) => runsWithLaterCall(node, one)) ?? null;
}
