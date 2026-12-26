/**
 * Where a function written inside another one runs: as part of it, in a
 * task beside it, or later, when some other call runs it.
 *
 * `retry(func() { save() })` runs the literal as part of the function
 * around it when `retry` calls its parameter, and in a task when `retry`
 * starts it. A literal the callee stores runs from wherever the stored one
 * is called. The answer comes from following the argument forward, into
 * the parameter it fills and to the calls made of that parameter there.
 * DESIGN.md, under "Inline functions and tasks", has the cases.
 */

import { inSourceOrder } from "./runsCall.js";

import type { Database } from "@suss/datalog";

/** When a function runs, next to the function it is written in or passed from. */
type RunsWhen = "here" | "task" | "later";

const NOT_FOUND: ReadonlySet<RunsWhen> = new Set();

/** Where a call passes a function: an argument's position, or the field of a library's value it is in. */
export type HandedPosition = number | string;

/** A library calls a function kept in a field some time after the field was written. */
function isField(position: HandedPosition): position is string {
  return typeof position === "string";
}

/** A call with the functions it runs, and the ones it passes at each position. */
interface FollowedCall {
  readonly call: string;
  readonly runs: readonly string[];
  readonly hands: readonly {
    readonly position: HandedPosition;
    readonly functions: readonly string[];
  }[];
}

export interface InlineFunctions {
  /** Whether the function passed at this position runs in a task, by every use of it that was found. */
  startsPassed(call: string, position: HandedPosition): boolean;
  /** Whether what an inline function does belongs to the function it is written in. */
  runsInPlace(fn: string): boolean;
  /** Whether an inline function is a body of its own: a task, one a run starts at, or one that runs later. */
  isBody(fn: string): boolean;
  /** The inline functions that run after the function they are written in returned. */
  readonly runLater: ReadonlySet<string>;
}

export function placeInlineFunctions(
  db: Database,
  followed: readonly FollowedCall[],
  roots: ReadonlySet<string>,
): InlineFunctions {
  const byCall = new Map(followed.map((one) => [one.call, one]));
  const ranElsewhere = new Set(
    followed.flatMap(({ call, runs }) =>
      runs.filter((fn) => isInline(db, fn) && !db.has("call", [call, fn])),
    ),
  );
  const passedAt = new Map<
    string,
    { call: string; position: HandedPosition }[]
  >();
  for (const { call, hands } of followed) {
    for (const { position, functions } of hands) {
      for (const fn of functions.filter((one) => isInline(db, one))) {
        if (isFromCaller(db, call, position, fn)) {
          ranElsewhere.add(fn);
          continue;
        }
        const known = passedAt.get(fn) ?? [];
        known.push({ call, position });
        passedAt.set(fn, known);
      }
    }
  }

  const functionRuns = new Map<string, ReadonlySet<RunsWhen>>();
  const parameterRuns = new Map<string, ReadonlySet<RunsWhen>>();

  /** Every way an inline function was found to run. */
  function runsOf(fn: string): ReadonlySet<RunsWhen> {
    const known = functionRuns.get(fn);
    if (known !== undefined) {
      return known;
    }
    const found = new Set<RunsWhen>([
      ...db
        .lookup("call", 1, fn)
        .map((row) => (isStarted(db, String(row[0])) ? "task" : "here")),
      ...(passedAt.get(fn) ?? []).flatMap((at) => [
        ...passedRuns(at.call, at.position),
      ]),
      ...(ranElsewhere.has(fn) ? (["later"] as const) : []),
    ]);
    functionRuns.set(fn, found);
    return found;
  }

  /** How the functions a call runs use what it passes at one position. Empty when no use of it was found. */
  function passedRuns(
    call: string,
    position: HandedPosition,
  ): ReadonlySet<RunsWhen> {
    if (startsArgument(db, call, position)) {
      return new Set(["task"]);
    }

    if (isField(position)) {
      return new Set(["later"]);
    }
    const uses = (byCall.get(call)?.runs ?? [])
      .flatMap((fn) => parametersAt(db, fn, position))
      .flatMap((parameter) => [...runsOfParameter(parameter)]);
    return new Set(uses);
  }

  /** Every way a parameter's calls run. A function that passes its parameter to itself asks again while this works it out, and that counts for nothing. */
  function runsOfParameter(parameter: string): ReadonlySet<RunsWhen> {
    const known = parameterRuns.get(parameter);
    if (known !== undefined) {
      return known;
    }
    parameterRuns.set(parameter, NOT_FOUND);
    const [owner] = ownersOf(db, parameter);
    const found = new Set<RunsWhen>(
      owner === undefined
        ? []
        : [
            ...db.lookup("wantedCallOfParam", 1, parameter).map((row) => {
              const call = String(row[0]);
              return isStarted(db, call) ? "task" : runsAt(call, owner);
            }),
            ...db.lookup("wantedPassesParam", 2, parameter).flatMap((row) => {
              const call = String(row[0]);
              const at = runsAt(call, owner);
              return at === "here"
                ? [...passedRuns(call, Number(row[1]))]
                : [at];
            }),
          ],
    );
    parameterRuns.set(parameter, found);
    return found;
  }

  /** When a call written inside `owner` runs, next to `owner` itself. */
  function runsAt(call: string, owner: string): RunsWhen {
    for (const fn of functionsAround(db, call, owner)) {
      if (!isInline(db, fn)) {
        return "later";
      }
      if (isTask(runsOf(fn))) {
        return "task";
      }
      if (!runsInPlace(fn)) {
        return "later";
      }
    }
    return "here";
  }

  function isBody(fn: string): boolean {
    const found = runsOf(fn);
    return roots.has(fn) || found.has("later") || isTask(found);
  }

  function runsInPlace(fn: string): boolean {
    return runsOf(fn).has("here") || !isBody(fn);
  }

  return {
    startsPassed: (call, position) => isTask(passedRuns(call, position)),
    runsInPlace,
    isBody,
    runLater: new Set(
      [...ranElsewhere, ...passedAt.keys()].filter((fn) =>
        runsOf(fn).has("later"),
      ),
    ),
  };
}

/** Whether every use of a function that was found runs it in a task, so nothing waits for it. */
function isTask(found: ReadonlySet<RunsWhen>): boolean {
  return found.has("task") && !found.has("here");
}

export function isInline(db: Database, fn: string): boolean {
  return db.has("inlineFn", [fn]);
}

/** Whether something starts this call as a task, as a Go `go` statement does. */
export function isStarted(db: Database, call: string): boolean {
  return db.lookup("startsTask", 1, call).length > 0;
}

/** Whether a call starts what it passes at a position, because the call is started or because it is a call that starts tasks. */
function startsArgument(
  db: Database,
  call: string,
  position: HandedPosition,
): boolean {
  return (
    isStarted(db, call) ||
    db
      .lookup("callArg", 0, call)
      .some(
        (row) =>
          Number(row[1]) === position && db.has("startsTask", [call, row[2]]),
      )
  );
}

/**
 * Whether a call passes on a function that a caller passed first. The
 * reader leaves those out unless the call is in a function that runs
 * after the caller's own call, so one listed here runs later.
 */
function isFromCaller(
  db: Database,
  call: string,
  position: HandedPosition,
  fn: string,
): boolean {
  return db
    .lookup("wantedCallersPassOn", 0, call)
    .some((row) => Number(row[1]) === position && row[3] === fn);
}

function parametersAt(
  db: Database,
  fn: string,
  position: HandedPosition,
): string[] {
  return db
    .lookup("paramOf", 0, fn)
    .filter((row) => Number(row[1]) === position)
    .map((row) => String(row[2]));
}

/** The functions a parameter belongs to, which is one unless a language keys two alike. */
export function ownersOf(db: Database, parameter: string): string[] {
  return db.lookup("paramOf", 2, parameter).map((row) => String(row[0]));
}

/** The functions written between a call and `outer`, from the innermost out. Every function around the call when `outer` is null. */
export function functionsAround(
  db: Database,
  call: string,
  outer: string | null,
): string[] {
  const found: string[] = [];
  let at = innermostAround(db, "makesCall", call);
  while (at !== null && at !== outer && !found.includes(at)) {
    found.push(at);
    at = innermostAround(db, "containsFn", at);
  }
  return found;
}

/** The function `key` is written in. Ruby lists every block around a call, and the innermost starts last. */
function innermostAround(
  db: Database,
  relation: "makesCall" | "containsFn",
  key: string,
): string | null {
  const around = db.lookup(relation, 1, key).map((row) => String(row[0]));
  return inSourceOrder(around).at(-1) ?? null;
}
