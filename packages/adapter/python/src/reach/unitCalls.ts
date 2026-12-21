/**
 * Which functions running a unit may run: the unit, the functions written
 * inside it, and the functions it calls, at any depth. A value the unit
 * reads from a function around it is the one it was left with between
 * runs, unless one of these writes it.
 *
 * The calls come from the facts: the calls each body runs, and the
 * function each call's callee settles on. Only functions in the unit's own
 * file are followed, since a local is written in the file that binds it.
 */

import { callsRunBy, resolveCalls, settledFunction } from "../facts/resolve.js";
import { nodeOfResolutionKey, resolutionKeyOf } from "../values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "../parser.js";

/** A unit that reaches more than this is read as able to run anything. */
export const MOST_FUNCTIONS = 64;

const reachedByDb = new WeakMap<Database, Map<string, PyNode[] | null>>();

/**
 * The functions running `unit` may run, the unit first, or null past
 * `MOST_FUNCTIONS`, when anything may run.
 */
export function functionsRunWith(
  unit: PyNode,
  facts: Database,
): readonly PyNode[] | null {
  const unitKey = resolutionKeyOf(unit, facts);
  if (unitKey === null) {
    return [unit];
  }
  const byUnit = reachedByDb.get(facts) ?? new Map<string, PyNode[] | null>();
  reachedByDb.set(facts, byUnit);
  const known = byUnit.get(unitKey);
  if (known !== undefined) {
    return known;
  }

  const reached = new Map<string, PyNode>([[unitKey, unit]]);
  let frontier = [unitKey];
  while (frontier.length > 0 && reached.size <= MOST_FUNCTIONS) {
    const next: string[] = [];
    for (const key of [
      ...calledFrom(frontier, facts),
      ...nestedIn(frontier, facts),
    ]) {
      const fn = reached.has(key) ? null : nodeOfResolutionKey(key, facts);
      if (fn !== null && fn.tree === unit.tree) {
        reached.set(key, fn);
        next.push(key);
      }
    }
    frontier = next;
  }
  const answer = reached.size > MOST_FUNCTIONS ? null : [...reached.values()];
  byUnit.set(unitKey, answer);
  return answer;
}

/**
 * The keys of the functions the calls in these bodies settle on. A
 * function a call is passed, as in `map(bump, rows)`, may run too.
 */
function calledFrom(bodies: readonly string[], facts: Database): string[] {
  const calls = bodies.flatMap((body) => callsRunBy(facts, body));
  const values = calls.flatMap((call) => [
    ...facts.lookup("call", 0, call).map((row) => String(row[1])),
    ...facts.lookup("callArg", 0, call).map((row) => String(row[2])),
    ...facts.lookup("callKeywordArg", 0, call).map((row) => String(row[2])),
  ]);
  if (values.length === 0) {
    return [];
  }
  resolveCalls(facts, values);
  return values.flatMap((value) => settledFunction(facts, value) ?? []);
}

/** The keys of the functions written directly inside these bodies. */
function nestedIn(bodies: readonly string[], facts: Database): string[] {
  return bodies.flatMap((body) =>
    facts.lookup("containsFn", 0, body).map((row) => String(row[1])),
  );
}
