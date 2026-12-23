/**
 * stackOrder.ts, whether one registration comes before another in the
 * order the framework runs them.
 *
 * Express keeps one stack per app or router and runs it in the order
 * things were registered. Middleware registered before a route runs in
 * front of it, and an error handler registered after it catches what
 * it throws. Source order is the order things run only within one
 * function. Two registrations in different functions are put in order
 * at the calls that lead to them, where one call leading to each is
 * written in the same function: `registerRoutes(app)` before
 * `app.use(handleError)` puts every route the helper registers first.
 */

import { findEnclosingFunction } from "./shared.js";

import type { Node } from "ts-morph";

/** A registration: the call, and where among its arguments the thing registered is. */
export interface StackPlace {
  call: Node;
  position: number;
}

export type StackOrder = "before" | "after" | "unknown";

/** The call itself and every call that runs it, as the store's `callsLeadingTo` gives them. */
export type CallsLeadingTo = (call: Node) => readonly Node[];

/**
 * Where `a` comes relative to `b` in the stack they are both registered
 * on. Unknown when no calls leading to the two share a function, or
 * when two pairs that do disagree, as a helper called once before the
 * other registration and once after it.
 */
export function orderOf(
  a: StackPlace,
  b: StackPlace,
  leadingTo?: CallsLeadingTo,
): StackOrder {
  const direct = orderInOneFunction(a, b);
  if (direct !== "unknown" || a.call === b.call || leadingTo === undefined) {
    return direct;
  }
  const found = new Set<StackOrder>();
  for (const one of leadingTo(a.call)) {
    for (const other of leadingTo(b.call)) {
      if (one !== other) {
        found.add(orderInOneFunction(atCall(one), atCall(other)));
      }
    }
  }
  found.delete("unknown");
  return found.size === 1 ? ([...found][0] as StackOrder) : "unknown";
}

function orderInOneFunction(a: StackPlace, b: StackPlace): StackOrder {
  if (a.call === b.call) {
    return orderOfNumbers(a.position, b.position);
  }
  const one = writtenPlaceOf(a.call);
  const other = writtenPlaceOf(b.call);
  if (one.runsIn !== other.runsIn) {
    return "unknown";
  }
  return orderOfNumbers(one.start, other.start);
}

/** Where a call is written, which every registration on its app is compared with. */
interface WrittenPlace {
  /** The function whose body the call runs in, or the file for one at the top level. */
  runsIn: Node;
  start: number;
}

const writtenPlaces = new WeakMap<Node, WrittenPlace>();

function writtenPlaceOf(call: Node): WrittenPlace {
  const known = writtenPlaces.get(call);
  if (known !== undefined) {
    return known;
  }
  const place: WrittenPlace = {
    runsIn: findEnclosingFunction(call) ?? call.getSourceFile(),
    start: call.getStart(),
  };
  writtenPlaces.set(call, place);
  return place;
}

function atCall(call: Node): StackPlace {
  return { call, position: 0 };
}

function orderOfNumbers(a: number, b: number): StackOrder {
  if (a === b) {
    return "unknown";
  }
  return a < b ? "before" : "after";
}
