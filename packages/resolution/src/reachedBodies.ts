/**
 * Reads back what `REACH_QUESTION` found: every body a run reaches, the
 * calls each one makes, and what each call may run.
 *
 * The rules follow every function a call may run, and a rule can't
 * subtract, so this leaves out two kinds and walks from the starting
 * bodies again over what is left. One is a method another one overrides.
 * The other is a function some caller passes, at a call that runs the
 * parameter it fills or passes that parameter on.
 */

import {
  functionsAround,
  isInline,
  isStarted,
  placeInlineFunctions,
} from "./inlineFunctions.js";
import {
  callsWithoutCaller,
  exceptAt,
  unlessRunsLater,
} from "./leftToCallers.js";
import { askResolution, resolutionProgram } from "./program.js";
import { REACH_QUESTION } from "./reach.js";
import { isLoop, settledOnce } from "./reachedCalls.js";
import { inSourceOrder } from "./runsCall.js";
import { stateWrittenFunctions } from "./writtenFunctions.js";

import type { Database, OnDemandRules } from "@suss/datalog";
import type { HandedPosition, InlineFunctions } from "./inlineFunctions.js";
import type { OneOfTypes } from "./interfaceImplementations.js";
import type { LeavesToCallers } from "./leftToCallers.js";
import type {
  FilledParameter,
  SettledCall,
  SettledFunctions,
} from "./reachedCalls.js";

/** The functions a call passes in one place. */
export interface HandedFunctions {
  /**
   * The argument's position at the call. A Rust `pool.with(f)` passes `f`
   * at 0, and `Pool::with(&pool, f)` at 1. For a function in a field of a
   * library's value it is the field, such as `Run` in
   * `&cobra.Command{Run: serve}`.
   */
  readonly position: HandedPosition;
  /** Empty when a function is passed there and suss can't say which, which leaves `mayVary` true. */
  readonly functions: readonly string[];
  /** Whether it passes something else at other times, as `CallReach.mayVary` says of what a call runs. */
  readonly mayVary: boolean;
  /** Whether they run in a task instead of during the call. */
  readonly asTask: boolean;
}

/** One call in a reached body. */
export interface CallReach {
  readonly call: string;
  /** Every function it may run that has a body to read. Empty when the rules settle on none. */
  readonly runs: readonly string[];
  /**
   * The parameter it calls, when what runs is up to whoever calls the
   * function that has it. The functions callers pass there are left out of
   * `runs`, and each one is in the `hands` of the call that passes it. Null
   * for a call that something else can run too, such as a route that starts
   * at the closure it is in. That one has them in `runs`, up to ten.
   */
  readonly callsParameter: string | null;
  /**
   * How many functions callers pass there, when it should list them and
   * there are more than ten. `callsKept` is then true as well. Null for
   * every other call.
   */
  readonly passedByCallers: number | null;
  /**
   * Whether it runs something else at other times. In
   * `func run(o Opts) { o.before() }`, each caller of `run` decides what
   * `o.before` is, and a field can be written again by a function the
   * value is passed to. Every function in `runs` is then one the call may
   * run and may not, even when there is only one.
   */
  readonly mayVary: boolean;
  /**
   * Set when the method it runs depends on which of several types a value
   * is. Unless `runs` has one function and every type was followed, each
   * function in `runs` is one the call may run and may not.
   */
  readonly oneOf: OneOfTypes | null;
  /**
   * Whether something can run here that `runs` doesn't have: a function
   * kept in a field, an entry or a variable, or a value the rules couldn't
   * follow to its end.
   */
  readonly callsKept: boolean;
  /**
   * The functions it passes, by where it passes them, for each place that
   * passes one. A call that passes its own function's parameter on leaves
   * out what callers pass there, the way `callsParameter` does.
   */
  readonly hands: readonly HandedFunctions[];
  /** Whether what it runs is a task, which runs beside the body the call is in. */
  readonly startsTask: boolean;
}

/** A body the run reaches. */
export interface BodyReach {
  /** Its calls in source order, those of each function in `inline` among them. */
  readonly calls: readonly CallReach[];
  /** The functions written inside it that run as part of it, so what they do is what it does. */
  readonly inline: readonly string[];
  /** False when all it does is counted with a function it is written in. */
  readonly hasUnit: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/** Every body reached from `roots`, the roots among them, in source order. */
export function reachedBodies(
  db: Database,
  roots: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, BodyReach> {
  stateWrittenFunctions(db, program);
  askResolution(db, roots, REACH_QUESTION, program);
  const settle = settledOnce(db);
  const starts = new Set(roots);

  // A call that turns out to run without its caller lists what callers
  // passed there, which can lead to more calls that do.
  let runLater = NONE;
  let listing = NONE;
  for (;;) {
    const found = walkFrom(db, roots, settle, exceptAt(listing));
    const calls = [...found.values()].flat();
    const inline = placeInlineFunctions(db, calls, starts);
    runLater = new Set([...runLater, ...inline.runLater]);
    const withMore = new Set([
      ...listing,
      ...callsWithoutCaller(db, {
        calls: calls.map((call) => ({
          call: call.call,
          functions: functionsBehind(call),
        })),
        settle,
        starts,
        runLater,
      }),
    ]);
    if (withMore.size === listing.size) {
      return bodiesOf(db, found, inline);
    }
    listing = withMore;
  }
}

/**
 * The calls of one body already asked about, in source order. It reads
 * that body alone, so it can't tell that another body starts a function
 * this one passes it, or runs a literal written here.
 */
export function readCallReach(db: Database, body: string): CallReach[] {
  const calls = callsIn(db, body, settledOnce(db), unlessRunsLater(db));
  const inline = placeInlineFunctions(db, calls, NONE);
  return calls.map((call) => placed(call, inline));
}

/** Every function a call leads to, run by it or passed on. */
export function functionsBehind(
  call: Pick<CallReach, "runs" | "hands">,
): string[] {
  return [...call.runs, ...call.hands.flatMap(({ functions }) => functions)];
}

/** The calls of each body reached. A function a call passes on isn't marked as a task yet. */
function walkFrom(
  db: Database,
  roots: readonly string[],
  settle: (call: string) => SettledCall,
  leaves: LeavesToCallers,
): Map<string, CallReach[]> {
  const found = new Map<string, CallReach[]>();
  const waiting = [...roots];
  for (let body = waiting.pop(); body !== undefined; body = waiting.pop()) {
    if (found.has(body)) {
      continue;
    }
    const calls = callsIn(db, body, settle, leaves);
    found.set(body, calls);
    waiting.push(...calls.flatMap(functionsBehind));
  }
  return found;
}

/** Each reached body with its own calls, and those of the functions that run as part of it. */
function bodiesOf(
  db: Database,
  calls: ReadonlyMap<string, readonly CallReach[]>,
  inline: InlineFunctions,
): Map<string, BodyReach> {
  const bodies = inSourceOrder(calls.keys());
  const placedIn = new Map<string, string[]>();
  const covered = new Set<string>();
  const addUnit = (body: string): void => {
    const parts = inlineIn(db, body, inline);
    placedIn.set(body, parts);
    for (const part of parts) {
      covered.add(part);
    }
  };

  for (const body of bodies) {
    if (!isInline(db, body) || inline.isBody(body)) {
      addUnit(body);
    }
  }
  // A literal whose outer function nothing reached has nowhere else to be
  // counted. The outermost comes first in source order.
  for (const body of bodies) {
    if (!placedIn.has(body) && !covered.has(body)) {
      addUnit(body);
    }
  }

  return new Map(
    bodies.map((body) => {
      const parts = placedIn.get(body) ?? inlineIn(db, body, inline);
      const own = new Set([body, ...parts]);
      return [
        body,
        {
          calls: (calls.get(body) ?? [])
            .filter(({ call }) => isCallOf(db, call, body, own))
            .map((call) => placed(call, inline)),
          inline: parts,
          hasUnit: placedIn.has(body),
        },
      ];
    }),
  );
}

/** Whether a call is written in the body or in a function that runs as part of it. */
function isCallOf(
  db: Database,
  call: string,
  body: string,
  own: ReadonlySet<string>,
): boolean {
  return functionsAround(db, call, body).every((fn) => own.has(fn));
}

function inlineIn(
  db: Database,
  body: string,
  inline: InlineFunctions,
): string[] {
  const inside = db
    .lookup("containsFn", 0, body)
    .map((row) => String(row[1]))
    .filter((fn) => isInline(db, fn) && inline.runsInPlace(fn));
  return inSourceOrder(
    new Set(inside.flatMap((fn) => [fn, ...inlineIn(db, fn, inline)])),
  );
}

/** The call with the functions it passes marked when they run in a task. */
function placed(call: CallReach, inline: InlineFunctions): CallReach {
  return {
    ...call,
    hands: call.hands.map((one) => ({
      ...one,
      asTask: inline.startsPassed(call.call, one.position),
    })),
  };
}

function callsIn(
  db: Database,
  body: string,
  settle: (call: string) => SettledCall,
  leaves: LeavesToCallers,
): CallReach[] {
  const calls = db
    .lookup("wantedReachedCall", 0, body)
    .map((row) => String(row[1]));
  return inSourceOrder(calls)
    .map((call) => reachOf(db, settle(call), leaves))
    .filter(
      ({ call, runs, callsParameter }) =>
        runs.length > 0 || callsParameter !== null || !isLoop(db, call),
    );
}

/** A call without the functions it leaves to its callers. */
function reachOf(
  db: Database,
  { call, runs, hands, oneOf, callsKept }: SettledCall,
  leaves: LeavesToCallers,
): CallReach {
  const own = withoutLeftOut(call, runs, leaves);
  return {
    call,
    runs: own.functions,
    callsParameter: own.leftOut?.key ?? null,
    passedByCallers: own.isTooMany ? (own.leftOut?.passed.size ?? null) : null,
    mayVary: own.mayVary,
    oneOf,
    callsKept: callsKept || own.isTooMany,
    hands: hands
      .map((hand) => {
        const passed = withoutLeftOut(call, hand, leaves);
        return {
          position: hand.position,
          functions: passed.functions,
          mayVary: passed.mayVary || passed.isTooMany || hand.hasDefault,
          asTask: false,
        };
      })
      .filter(({ functions, mayVary }) => functions.length > 0 || mayVary),
    startsTask: isStarted(db, call),
  };
}

function withoutLeftOut(
  call: string,
  settled: SettledFunctions,
  leaves: LeavesToCallers,
): {
  readonly functions: readonly string[];
  readonly mayVary: boolean;
  /** The parameter whose functions are left out, and whether that is for being more than ten. */
  readonly leftOut: FilledParameter | null;
  readonly isTooMany: boolean;
} {
  const { parameter, sometimes } = settled;
  const why = parameter === null ? null : leaves(call, parameter);
  const leftOut = why === null ? null : parameter;
  const functions = settled.functions.filter(
    (fn) => leftOut?.passed.has(fn) !== true,
  );
  return {
    functions,
    mayVary: functions.some((fn) => sometimes.has(fn)),
    leftOut,
    isTooMany: why === "tooMany",
  };
}
