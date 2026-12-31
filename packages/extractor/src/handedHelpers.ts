/**
 * Helpers that hand a response on to other helpers.
 *
 *   def load(url):
 *       res = requests.get(url)
 *       check(res)          # check calls require_ok, which raises
 *
 * A helper's paths include those of the helpers it hands the response to,
 * at any depth. Each one is read once in a run, however many callers it
 * has, so the time grows with the number of helpers and not with the
 * number of ways through them.
 *
 * Helpers that call each other in a circle can't be read into each other,
 * so a call between two of them stays unread. That goes by the calls
 * alone. If it went by which helper was read first, a run in another
 * order would give another result.
 */

import { sharedInRun } from "@suss/resolution";

import type { Database } from "@suss/datalog";
import type { RawBranch } from "./index.js";

/** How to follow a value from one helper to the next. */
export interface PassedOn<Helper> {
  /** The same for two helpers that come out the same when they are read. */
  keyOf: (helper: Helper) => string;
  /** The helpers that this one passes the value on to. */
  passesTo: (helper: Helper) => readonly Helper[];
}

/** Whether a value that `from` passes to `to` can get back to `from`. */
export function comesBack<Helper>(
  from: Helper,
  to: Helper,
  { keyOf, passesTo }: PassedOn<Helper>,
): boolean {
  const start = keyOf(from);
  const seen = new Set<string>();
  const waiting = [to];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const key = keyOf(next);
    if (key === start) {
      return true;
    }

    if (!seen.has(key)) {
      seen.add(key);
      waiting.push(...passesTo(next));
    }
  }
  return false;
}

/** A project function that a call hands the response to. */
export interface HandedHelper<N> {
  /** Its key in the facts. */
  key: string;
  definition: N;
  /** The parameters the response or its parsed body is in. */
  handed: ReadonlySet<string>;
}

/** What an adapter that keeps its facts in a database says about its helpers. */
export interface HandedHelperReading<N> {
  facts: Database | undefined;
  /** What a read of the helper depends on besides its own text, as JSON. */
  dependsOn: (helper: HandedHelper<N>) => unknown;
  /** The helper's paths, read the way the caller's are. */
  read: (helper: HandedHelper<N>) => RawBranch[];
  /** The helpers it hands the response on to. */
  handsTo: (helper: HandedHelper<N>) => HandedHelper<N>[];
}

function keyFor<N>(
  what: string,
  helper: HandedHelper<N>,
  reading: HandedHelperReading<N>,
): string {
  return JSON.stringify([
    what,
    helper.key,
    [...helper.handed].sort(),
    reading.dependsOn(helper),
  ]);
}

function onceInRun<N, T>(
  what: string,
  helper: HandedHelper<N>,
  reading: HandedHelperReading<N>,
  work: () => T,
): T {
  const { facts } = reading;
  return facts === undefined
    ? work()
    : sharedInRun(facts, keyFor(what, helper, reading), work);
}

/** The helper's own paths. They're shared by its callers, which have no use for its effects. */
export function pathsOfHelper<N>(
  helper: HandedHelper<N>,
  reading: HandedHelperReading<N>,
): readonly RawBranch[] {
  return onceInRun("helper paths", helper, reading, () =>
    reading.read(helper).map((path) => ({ ...path, effects: [] })),
  );
}

/** Whether `from` gets the response back from `to`. */
export function handsBackTo<N>(
  from: HandedHelper<N>,
  to: HandedHelper<N>,
  reading: HandedHelperReading<N>,
): boolean {
  return comesBack(from, to, {
    keyOf: (helper) => keyFor("helper", helper, reading),
    passesTo: (helper) =>
      onceInRun("helper hands to", helper, reading, () =>
        reading.handsTo(helper),
      ),
  });
}
