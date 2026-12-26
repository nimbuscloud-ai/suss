/**
 * Finds what in a statement may fail, for the value engine: a handler
 * starts from the state before it. Each language says what its own nodes
 * do, and the search over them is shared.
 */

import type { Failing } from "./language.js";

/** Runs at another time than the statement around it, as a function's body or a statement inside it does. */
export const RUNS_ELSEWHERE = "elsewhere";

export interface FailingSyntax<N> {
  childrenOf(node: N): readonly N[];
  /** What the node itself does, or null when only something in it may fail. */
  failing(node: N): Failing | typeof RUNS_ELSEWHERE | null;
}

/** What `statement` evaluates itself that may fail. One call decides it, and a read counts when there is none. */
export function failingIn<N>(
  statement: N,
  syntax: FailingSyntax<N>,
): Failing | null {
  if (syntax.failing(statement) === "call") {
    return "call";
  }
  let found: Failing | null = null;
  const pending = [...syntax.childrenOf(statement)];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const does = syntax.failing(node);
    if (does === "call") {
      return "call";
    }
    if (does !== RUNS_ELSEWHERE) {
      found = does ?? found;
      pending.push(...syntax.childrenOf(node));
    }
  }
  return found;
}
