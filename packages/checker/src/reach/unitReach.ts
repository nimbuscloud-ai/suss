/**
 * What a set of units reaches: the boundaries they touch themselves, and
 * the boundaries touched by every function their calls lead to.
 *
 * `suss ask "what does <unit> reach"` and `suss map` both answer through
 * `touchesReached`, so the tables a route reaches on the map are the ones
 * ask lists for it. They differ only in how the call paths are found.
 * ask runs one fixpoint per question, and map runs one fixpoint for every
 * route at once and hands each route its own paths.
 */

import { possibleCallsOn } from "../calls/callChains.js";
import { functionOf } from "../calls/callFacts.js";
import { touchesOfUnits } from "./touches.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  CallFacts,
  CallHop,
  CallPath,
  CallRecord,
  FunctionKey,
} from "../calls/callFacts.js";
import type { TargetTouch } from "./touches.js";

/** A touch, and the calls from the unit in the question to the unit that makes it. */
export interface ReachedTouch extends TargetTouch {
  through?: string[];
}

/**
 * The touches of `start`, then the touches of each function in `reached`,
 * the ones that surely run first. `direct` is what `start` touches itself,
 * which a caller may have narrowed already. A unit's own boundary is left out, since
 * listing that a route serves itself would bury what it calls.
 */
export function touchesReached(
  direct: readonly TargetTouch[],
  reached: ReadonlyMap<FunctionKey, CallPath>,
  facts: CallFacts,
): ReachedTouch[] {
  const own = direct.filter((touch) => !servesItself(touch));
  const already = new Set(own.map((touch) => touchKey(touch)));
  const found: ReachedTouch[] = [];
  for (const [fn, through, possible] of surestFirst(reached, facts)) {
    for (const touch of touchesOfUnits(facts.units.get(fn) ?? [])) {
      if (servesItself(touch) || already.has(touchKey(touch))) {
        continue;
      }
      already.add(touchKey(touch));
      found.push({ ...touch, through, ...(possible ? { possible } : {}) });
    }
  }
  return [...own, ...found];
}

/** The functions the calls out of `start` lead to, with the best path to each. */
export function reachedFunctions(
  start: readonly BehavioralSummary[],
  facts: CallFacts,
): Map<FunctionKey, CallPath> {
  return facts.reachedFrom(start.map((unit) => functionOf(unit)));
}

/**
 * The functions that surely run first, and the nearest first among those,
 * so the path shown for a boundary is the best one. The boolean says
 * whether a call on the path may run another function.
 */
export function surestFirst(
  paths: ReadonlyMap<FunctionKey, CallPath>,
  facts: CallFacts,
): Array<[FunctionKey, string[], boolean]> {
  return [...paths]
    .map(([fn, path]) => ({
      fn,
      through: path.map((hop) => hopSpelling(hop, facts)),
      possible: possibleCallsOn(path),
    }))
    .sort(
      (a, b) =>
        a.possible - b.possible ||
        a.through.length - b.through.length ||
        a.through.join(" ").localeCompare(b.through.join(" ")),
    )
    .map(({ fn, through, possible }) => [fn, through, possible > 0]);
}

/**
 * A call that picks its function at run time may never pick the one this
 * path goes through, and an enqueued job or a started task runs later, so
 * those hops say so.
 */
export function hopSpelling(hop: CallHop, facts: CallFacts): string {
  if (hop.inBackground === true) {
    return `${hop.callee} (runs in the background)`;
  }

  const picked = hop.to === null ? undefined : facts.units.get(hop.to)?.[0];
  if (picked === undefined) {
    return hop.callee;
  }
  return HOP_SPELLING[hop.recorded]?.(hop.callee, picked) ?? hop.callee;
}

const HOP_SPELLING: Partial<
  Record<CallRecord, (callee: string, picked: BehavioralSummary) => string>
> = {
  possible: (callee, picked) =>
    `${callee}, which may run ${picked.identity.name}`,
  sent: (callee, picked) =>
    `${callee}, which ${picked.identity.name} runs later`,
};

function touchKey(touch: TargetTouch): string {
  return `${touch.touched.label} ${touch.touched.relation}`;
}

export function servesItself(touch: TargetTouch): boolean {
  return (
    touch.touched.relation === "provides" &&
    touch.touched.binding === touch.summary.identity.boundaryBinding
  );
}
