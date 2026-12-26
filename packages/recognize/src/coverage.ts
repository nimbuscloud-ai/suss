/**
 * Whether a call that registers a wrapper has run by the time a later one
 * registers a route, when either can be inside functions the program
 * calls on the way. The adapter says how two calls in one function stand;
 * this follows that down through the calls to each.
 */

import type { Coverage, RouterFlow } from "@suss/extractor";
import type { RanAt } from "./runOrder.js";

/** Whether the call placed first has run by the time the other does. A call with no place is read as written before it. */
export function coverageBetween(
  before: RanAt | undefined,
  after: RanAt | undefined,
  flow: RouterFlow,
): Coverage {
  if (before === undefined || after === undefined) {
    return "always";
  }
  if (before.root !== after.root) {
    const isLost =
      flow.mayRunUnseen(before.root) || flow.mayRunUnseen(after.root);
    return isLost ? "sometimes" : coverageByReturn(before, flow);
  }
  const at = before.steps.findIndex((step, i) => step !== after.steps[i]);
  const [left, right] = [before.steps[at], after.steps[at]];
  if (left === undefined || right === undefined) {
    // One is a call the other runs inside, or one call hands the router over twice.
    return "sometimes";
  }
  return leastOf([
    flow.covers(left, right),
    ...before.steps.slice(at + 1).map((step) => flow.runsByReturn(step)),
  ]);
}

/** Whether one call runs inside the function another calls. */
export function runsInside(
  inner: RanAt | undefined,
  outer: RanAt | undefined,
): boolean {
  return (
    inner !== undefined &&
    outer !== undefined &&
    inner.root === outer.root &&
    inner.steps.length > outer.steps.length &&
    outer.steps.every((step, i) => step === inner.steps[i])
  );
}

/** Whether a call has run by the time everything around it returns. */
export function coverageByReturn(
  at: RanAt | undefined,
  flow: RouterFlow,
): Coverage {
  return leastOf((at?.steps ?? []).map((step) => flow.runsByReturn(step)));
}

function leastOf(each: readonly Coverage[]): Coverage {
  if (each.includes("never")) {
    return "never";
  }
  return each.includes("sometimes") ? "sometimes" : "always";
}
