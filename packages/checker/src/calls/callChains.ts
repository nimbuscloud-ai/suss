/**
 * Which chain of calls to show when several lead to one function, and a
 * walk that finds the best chain to everything a function reaches.
 *
 * The reach questions keep a chain per function as datalog tags, and
 * `inspect --diff` walks the edges itself. Both order chains here, so they
 * show the same one. This package's README says why the order counts the
 * calls that may run another function.
 */

import type { CallEdge, CallHop, CallPath, FunctionKey } from "./callFacts.js";

/** How many calls on a path may run another function instead. */
export function possibleCallsOn(path: CallPath): number {
  let count = 0;
  for (const hop of path) {
    count += hop.recorded === "possible" ? 1 : 0;
  }
  return count;
}

/**
 * Orders two paths to one function: fewer calls that may run another
 * function first, then fewer calls, then the callee that sorts first. A
 * job that runs later does run, so it counts as certain.
 */
export function compareChains(a: CallPath, b: CallPath): number {
  return (
    possibleCallsOn(a) - possibleCallsOn(b) ||
    a.length - b.length ||
    compareCallees(a, b)
  );
}

/** Orders two paths of one length by their first call that differs. */
function compareCallees(a: CallPath, b: CallPath): number {
  if (a === b) {
    return 0;
  }
  for (const [at, hop] of a.entries()) {
    const order = compareHops(hop, b[at] ?? hop);
    if (order !== 0) {
      return order;
    }
  }
  return 0;
}

function compareHops(a: CallHop, b: CallHop): number {
  return compareText(a.callee, b.callee) || compareText(a.to ?? "", b.to ?? "");
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** A function a walk found, and the best path to it. */
export interface ReachedFunction {
  readonly fn: FunctionKey;
  readonly path: CallPath;
}

/** The last call of a path, and the path before it, for a function the walk hasn't settled yet. */
interface Step {
  readonly before: CallPath;
  readonly edge: CallEdge;
}

/**
 * Each function the calls out of `start` lead to, the start first, in the
 * order `compareChains` puts their best paths. It stops adding functions
 * once it has found `limit` of them.
 *
 * One round takes every path with the same number of calls that may run
 * another function, shortest first. The next round takes the paths with
 * one more such call. So the first path found to a function is its best.
 */
export function* functionsFrom(
  start: FunctionKey,
  out: ReadonlyMap<FunctionKey, readonly CallEdge[]>,
  limit: number,
): Generator<ReachedFunction> {
  const found = new Set<FunctionKey>();
  let round: Map<FunctionKey, Step>[] = [];
  let next: Map<FunctionKey, Step>[] = [];
  const settle = (fn: FunctionKey, path: CallPath): ReachedFunction => {
    found.add(fn);
    for (const edge of out.get(fn) ?? []) {
      if (!found.has(edge.to)) {
        const later = edge.recorded === "possible" ? next : round;
        later[path.length] ??= new Map();
        keepBest(later[path.length] as Map<FunctionKey, Step>, {
          before: path,
          edge,
        });
      }
    }
    return { fn, path };
  };

  yield settle(start, []);
  while (round.length > 0 || next.length > 0) {
    for (let length = 0; length < round.length; length += 1) {
      if (found.size >= limit) {
        return;
      }
      for (const step of [...(round[length]?.values() ?? [])].sort(
        compareSteps,
      )) {
        if (!found.has(step.edge.to)) {
          yield settle(step.edge.to, [...step.before, step.edge]);
        }
      }
    }
    round = next;
    next = [];
  }
}

function keepBest(steps: Map<FunctionKey, Step>, step: Step): void {
  const known = steps.get(step.edge.to);
  if (known === undefined || compareSteps(step, known) < 0) {
    steps.set(step.edge.to, step);
  }
}

/** Orders two paths of one length that have the same number of uncertain calls. */
function compareSteps(a: Step, b: Step): number {
  return compareCallees(a.before, b.before) || compareHops(a.edge, b.edge);
}
