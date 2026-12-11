/**
 * Whether running a unit may run a node: the node is written in the unit,
 * or in a function the unit calls, at any depth. A value the unit reads
 * from an enclosing function is the one it was left with between runs,
 * unless the unit itself writes it this way.
 *
 * The calls come from the run's facts: the calls each body runs, and the
 * function each call runs. A read of a subject has no store passed to it,
 * so the unit read that is under way sets one with `withUnitCalls`.
 * Without one, anything outside the unit may run.
 *
 * Only functions in the unit's own file are followed. A local is written
 * in the file that declares it, and nothing in another file can name it.
 */

import { Node } from "ts-morph";

import { runsAsItsOwnBody } from "../facts/assignments.js";
import { peelSyntax } from "../walk/unwrap.js";

import type { ResolutionStore } from "../facts/store.js";

let current: ResolutionStore | null = null;

/** Run `read` with the calls `store` knows about. */
export function withUnitCalls<T>(
  store: ResolutionStore | undefined,
  read: () => T,
): T {
  const outer = current;
  current = store ?? null;
  try {
    return read();
  } finally {
    current = outer;
  }
}

/** The store the unit read under way set, or null when none did. */
export function unitCallsStore(): ResolutionStore | null {
  return current;
}

/** Whether running `unit` may run `node`. */
export function mayRunIn(node: Node, unit: Node): boolean {
  if (node === unit || node.getAncestors().includes(unit)) {
    return true;
  }
  const reached = current === null ? null : functionsReached(current, unit);
  return (
    reached === null ||
    node.getAncestors().some((ancestor) => reached.has(ancestor))
  );
}

/** A unit that reaches more than this is read as able to run anything. */
export const MOST_FUNCTIONS = 64;

const reachedByStore = new WeakMap<
  ResolutionStore,
  WeakMap<Node, ReadonlySet<Node> | null>
>();

/** The functions in its file that a unit calls, at any depth, or null past `MOST_FUNCTIONS`. */
function functionsReached(
  store: ResolutionStore,
  unit: Node,
): ReadonlySet<Node> | null {
  const byUnit = reachedByStore.get(store) ?? new WeakMap();
  reachedByStore.set(store, byUnit);
  const known = byUnit.get(unit);
  if (known !== undefined) {
    return known;
  }

  const reached = new Set<Node>([unit]);
  let frontier: Node[] = [unit];
  while (frontier.length > 0 && reached.size <= MOST_FUNCTIONS) {
    frontier = calledFrom(store, frontier).filter(
      (fn) => !reached.has(fn) && fn.getSourceFile() === unit.getSourceFile(),
    );
    for (const fn of frontier) {
      reached.add(fn);
    }
  }
  const answer = reached.size > MOST_FUNCTIONS ? null : reached;
  byUnit.set(unit, answer);
  return answer;
}

/**
 * The functions the calls in these bodies run, each once. A function a
 * call is passed, as in `items.forEach(update)`, may run too.
 */
function calledFrom(store: ResolutionStore, bodies: readonly Node[]): Node[] {
  const calls = bodies
    .flatMap((fn) => store.callsRunBy(fn))
    .filter(Node.isCallExpression);
  const callees = calls.map((call) => call.getExpression());
  const passed = calls.flatMap((call) =>
    call.getArguments().filter(mayNameAFunction),
  );
  if (callees.length + passed.length === 0) {
    return [];
  }
  const found = store.resolveCalledFunctions([...callees, ...passed]);
  const called = [
    ...callees.map((callee) => found.get(callee)),
    ...passed.map((value) => found.get(value)).filter(isFunction),
  ];
  return [...new Set(called.filter((fn): fn is Node => fn != null))];
}

function mayNameAFunction(argument: Node): boolean {
  const bare = peelSyntax(argument);
  return Node.isIdentifier(bare) || Node.isPropertyAccessExpression(bare);
}

function isFunction(node: Node | null | undefined): node is Node {
  return node != null && runsAsItsOwnBody(node);
}
