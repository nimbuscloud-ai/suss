/**
 * stackOrder.ts, whether one registration comes before another in the
 * order the framework runs them.
 *
 * Express keeps one stack per app or router and runs it in the order
 * things were registered. Middleware registered before a route runs in
 * front of it, and an error handler registered after it catches what
 * it throws. Source order is the order things run only within one
 * function, so two registrations in different functions or files have
 * no order here, and a caller treats them as it did before order was
 * read.
 */

import { findEnclosingFunction } from "./shared.js";

import type { Node } from "ts-morph";

/** A registration: the call, and where among its arguments the thing registered is. */
export interface StackPlace {
  call: Node;
  position: number;
}

export type StackOrder = "before" | "after" | "unknown";

/** Where `a` comes relative to `b` in the stack they are both registered on. */
export function orderOf(a: StackPlace, b: StackPlace): StackOrder {
  if (a.call === b.call) {
    return orderOfNumbers(a.position, b.position);
  }
  if (
    a.call.getSourceFile() !== b.call.getSourceFile() ||
    findEnclosingFunction(a.call) !== findEnclosingFunction(b.call)
  ) {
    return "unknown";
  }
  return orderOfNumbers(a.call.getStart(), b.call.getStart());
}

function orderOfNumbers(a: number, b: number): StackOrder {
  if (a === b) {
    return "unknown";
  }
  return a < b ? "before" : "after";
}
