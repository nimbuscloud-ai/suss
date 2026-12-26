/**
 * Whether a call leaves the functions its callers pass to those callers.
 *
 * In `func withTx(fn func()) { fn() }`, the call `withTx(save)` already
 * lists `save`. Listing it at `fn()` too would have every caller of
 * `withTx` reach what all the others pass.
 *
 * A closure can run where no such call did. A route that starts at the
 * function `auth(list)` returns calls `next()`, and the call that passed
 * `list` is in the startup code. That call has to list what callers pass,
 * and says it may run each one. DESIGN.md, under "What depends on the
 * caller", has the cases.
 */

import { writtenSourcesOf } from "./callee.js";
import { functionsAround, isInline, ownersOf } from "./inlineFunctions.js";
import { MOST_FOLLOWED } from "./interfaceImplementations.js";

import type { Database } from "@suss/datalog";
import type { FilledParameter, SettledCall } from "./reachedCalls.js";

/**
 * Why a call leaves what callers pass to a parameter out of what it lists,
 * or null when it lists them. `toCallers` is when each caller's own call
 * lists what it passes. `tooMany` is when this call should list them, and
 * there are more than ten. A longer list says nothing about which one it is.
 */
type LeftOut = "toCallers" | "tooMany";

export type LeavesToCallers = (
  call: string,
  parameter: FilledParameter,
) => LeftOut | null;

function listedUpToTen({ passed }: FilledParameter): LeftOut | null {
  return passed.size > MOST_FOLLOWED ? "tooMany" : null;
}

/** Leaves a function out except at the calls in `listing`. */
export function exceptAt(listing: ReadonlySet<string>): LeavesToCallers {
  return (call, parameter) =>
    listing.has(call) ? listedUpToTen(parameter) : "toCallers";
}

/** For a body read by itself, where nothing says what else runs a closure in it. */
export function unlessRunsLater(db: Database): LeavesToCallers {
  return (call, parameter) =>
    parameter.passed.size === 0 ||
    isAroundOwner(db, { call, parameter, test: (fn) => isInline(db, fn) })
      ? "toCallers"
      : listedUpToTen(parameter);
}

interface CallWithin {
  readonly call: string;
  readonly parameter: FilledParameter;
  readonly test: (fn: string, owner: string) => boolean;
}

/** Whether a function around the call that has the parameter passes the test, with every function between them. */
function isAroundOwner(
  db: Database,
  { call, parameter, test }: CallWithin,
): boolean {
  return ownersOf(db, parameter.key).some((owner) =>
    functionsAround(db, call, owner).every((fn) => test(fn, owner)),
  );
}

/** What one walk over the reached bodies found. */
export interface Walked {
  readonly calls: readonly {
    readonly call: string;
    /** Every function it runs or passes on. */
    readonly functions: readonly string[];
  }[];
  readonly settle: (call: string) => SettledCall;
  /** The bodies the run starts at. */
  readonly starts: ReadonlySet<string>;
  /** The inline functions found to run after the function around them returned. */
  readonly runLater: ReadonlySet<string>;
}

/** The calls whose callers are not on every way there, so they have to list what callers pass. */
export function callsWithoutCaller(db: Database, walked: Walked): string[] {
  const leadingTo = new Map<string, string[]>();
  for (const { call, functions } of walked.calls) {
    for (const fn of functions) {
      leadingTo.set(fn, [...(leadingTo.get(fn) ?? []), call]);
    }
  }

  function runsInPlace(fn: string): boolean {
    return (
      isInline(db, fn) && !walked.runLater.has(fn) && !walked.starts.has(fn)
    );
  }

  /** Whether `call` runs in the same body as `other`, which it can come after. */
  function runsWith(call: string, other: string): boolean {
    const [madeIn] = functionsAround(db, other, null);
    return (
      madeIn !== undefined &&
      functionsAround(db, call, null).includes(madeIn) &&
      functionsAround(db, call, madeIn).every(runsInPlace)
    );
  }

  /** Whether `fn` only runs for a caller of `owner`, the function around it. */
  function runsForCaller(fn: string, owner: string): boolean {
    return (
      runsInPlace(fn) ||
      (!walked.starts.has(fn) &&
        (leadingTo.get(fn) ?? []).every(
          (call) =>
            functionsAround(db, call, null).includes(owner) ||
            expressionsFor(db, call, fn).every((expression) =>
              callsBehind(db, expression, owner)?.every((made) =>
                runsWith(call, made),
              ),
            ),
        ))
    );
  }

  return walked.calls
    .map(({ call }) => call)
    .filter((call) => {
      const { runs, hands } = walked.settle(call);
      return [runs, ...hands].some(
        ({ parameter }) =>
          parameter !== null &&
          parameter.passed.size > 0 &&
          !isAroundOwner(db, { call, parameter, test: runsForCaller }),
      );
    });
}

/** The expressions a call reaches `fn` through. */
function expressionsFor(db: Database, call: string, fn: string): string[] {
  return [
    ...db.lookup("wantedCallRuns", 0, call),
    ...db.lookup("wantedCallHands", 0, call),
    ...db.lookup("wantedCallGives", 0, call),
  ]
    .filter((row) => row.at(-1) === fn)
    .map((row) => String(row.at(-2)));
}

/**
 * The calls of `owner` an expression has the result of, as `wrapped` does
 * after `wrapped := keyFunc(fn)`. Null when something else can be there.
 */
function callsBehind(
  db: Database,
  expression: string,
  owner: string,
): readonly string[] | null {
  const sources = writtenSourcesOf(db, expression);
  const made = sources.length === 0 ? [expression] : sources;
  const areCalls = made.every((source) =>
    db.lookup("wantedCallRuns", 0, source).some((row) => row[2] === owner),
  );
  return areCalls ? made : null;
}
