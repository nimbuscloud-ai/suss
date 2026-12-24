/**
 * Whether an exception gets past the handlers written around the code that
 * raised it. A call and a raise are asked the same question, and so is a
 * route about the error handlers registered on it.
 */

import type {
  CatchClause,
  CaughtBy,
  CaughtClasses,
  ClassLibraries,
  ClassTest,
  ExceptionClass,
  Output,
  RaisedAgain,
  UnreadSubclasses,
} from "@suss/behavioral-ir";
import type { RawBranch } from "./index.js";

/** What the run knows of the class of one exception, and of the statuses it sets. */
export interface ExceptionRead {
  exceptionType: string | null;
  exceptionAncestors?: readonly string[] | undefined;
  ancestryIncomplete?: boolean | undefined;
  mayBeSubclass?: "read" | "any" | undefined;
  subclassesFrom?: UnreadSubclasses | undefined;
  unreadFrom?: readonly string[] | undefined;
  orClasses?: readonly ExceptionClass[] | undefined;
  statusFields?: Readonly<Record<string, number>> | undefined;
  statusUnread?: readonly string[] | undefined;
}

/** The fields of a throw a handler's list is matched against, without its message or status. */
export function thrownClassOf(thrown: ExceptionRead): ExceptionRead {
  return {
    exceptionType: thrown.exceptionType,
    exceptionAncestors: thrown.exceptionAncestors,
    ancestryIncomplete: thrown.ancestryIncomplete,
    mayBeSubclass: thrown.mayBeSubclass,
    subclassesFrom: thrown.subclassesFrom,
    unreadFrom: thrown.unreadFrom,
  };
}

/** The libraries a class's unread subclasses and parents come from, with only the fields the run read. */
export function classLibrariesOf(read: ExceptionRead): ClassLibraries {
  const { subclassesFrom, unreadFrom } = read;
  return {
    ...(subclassesFrom === undefined ? {} : { subclassesFrom }),
    ...(unreadFrom === undefined ? {} : { unreadFrom: [...unreadFrom] }),
  };
}

/** A throw without the libraries composition matched its class with, or the same output when it has none. */
export function withoutClassLibraries(output: Output): Output {
  if (
    output.type !== "throw" ||
    (output.subclassesFrom === undefined && output.unreadFrom === undefined)
  ) {
    return output;
  }
  const { subclassesFrom: _, unreadFrom: __, ...rest } = output;
  return rest;
}

/** How an exception reaches the code that called: thrown while the call runs, or rejecting the promise it returned. */
export type Arrival = "thrown" | "rejected";

export type Answer = "yes" | "maybe" | "no";

/** Whether a handler that lists these classes catches this exception. One without a list catches any. */
export function catchMatch(
  listed: CaughtClasses,
  exception: ExceptionRead,
): Answer {
  return agreed(
    [exception, ...(exception.orClasses ?? [])].map((one) =>
      classCaught(listed, one),
    ),
  );
}

/** Whether the run couldn't tell the class of an exception, as for `raise errors[key]`. */
export function classUnread(exception: ExceptionRead): boolean {
  return (
    exception.exceptionType === null ||
    exception.exceptionAncestors === undefined
  );
}

/** Whether a handler that lists these classes catches an exception of this one class. */
function classCaught(listed: CaughtClasses, exception: ExceptionRead): Answer {
  if (listed.catches === undefined) {
    return listed.mayCatchAny === true ? "maybe" : "yes";
  }

  if (classUnread(exception)) {
    return "maybe";
  }
  const classes = new Set([
    exception.exceptionType,
    ...(exception.exceptionAncestors ?? []),
  ]);
  if (listed.catches.some((name) => classes.has(name))) {
    return "yes";
  }
  return listsUnreadParent(listed, exception) ||
    listed.mayCatchAny === true ||
    listsPossibleSubclass(listed, exception)
    ? "maybe"
    : "no";
}

/**
 * Whether a listed class may be over an unread class among the parents of
 * an exception. Without the libraries those classes come from, any listed
 * class an unread class may be under counts.
 */
function listsUnreadParent(
  listed: CaughtClasses,
  exception: ExceptionRead,
): boolean {
  if (exception.ancestryIncomplete !== true) {
    return false;
  }
  const libraries = exception.unreadFrom;
  return (listed.catches ?? []).some((name) => {
    const read = listed.catchesAncestry?.[name];
    if (read === undefined || libraries === undefined) {
      return listed.mayCatchUnreadClasses === true;
    }
    return (
      read.subclassesFrom !== undefined &&
      mayBeUnder(read.subclassesFrom, libraries)
    );
  });
}

/**
 * Whether a listed class may be under the class of an exception that may
 * be of a class under its own. A listed class whose ancestry reaches a
 * class the run did not read is under it only if such a class can be.
 */
function listsPossibleSubclass(
  listed: CaughtClasses,
  exception: ExceptionRead,
): boolean {
  const raised = exception.exceptionType;
  if (exception.mayBeSubclass === undefined || raised === null) {
    return false;
  }
  return (listed.catches ?? []).some((name) => {
    const read = listed.catchesAncestry?.[name];
    if (read === undefined) {
      return true;
    }
    return (
      read.ancestors.includes(raised) ||
      (read.incomplete === true &&
        unreadMayBeUnderRaised(exception, read.unreadFrom))
    );
  });
}

/** Whether an unread class from one of these libraries may be under the class an exception raised again is of. */
function unreadMayBeUnderRaised(
  exception: ExceptionRead,
  libraries: readonly string[] | undefined,
): boolean {
  if (exception.mayBeSubclass !== "any") {
    return false;
  }
  return (
    exception.subclassesFrom === undefined ||
    libraries === undefined ||
    mayBeUnder(exception.subclassesFrom, libraries)
  );
}

/** A new kind of `UnreadSubclasses` without an entry here fails the build. */
type UnderBy = {
  [K in UnreadSubclasses["from"]]: (
    subclasses: Extract<UnreadSubclasses, { from: K }>,
    libraries: readonly string[],
  ) => boolean;
};

const UNDER_BY: UnderBy = {
  anyLibrary: () => true,
  library: (subclasses, libraries) => libraries.includes(subclasses.library),
};

/** Whether an unread class from one of these libraries may be under a class whose unread subclasses are these. */
function mayBeUnder(
  subclasses: UnreadSubclasses,
  libraries: readonly string[],
): boolean {
  return (
    UNDER_BY[subclasses.from] as (
      one: UnreadSubclasses,
      libraries: readonly string[],
    ) => boolean
  )(subclasses, libraries);
}

/**
 * Whether an exception gets out of a call or a raise written under these
 * handlers. A folded call has one set of them for each place it is
 * written, and the exception gets out when it gets out of any.
 */
export function getsOut(
  caughtBy: readonly (readonly CaughtBy[])[] | undefined,
  exception: ExceptionRead,
  arrival: Arrival,
): Answer {
  return (caughtBy ?? [[]])
    .map((around) => getsPastAll(around, exception, arrival))
    .reduce(likelier, "no");
}

/**
 * Why `getsOut` answered maybe, when the first handler on the way that
 * may catch the exception is one the adapter said may not see it, and
 * gave the reason. Undefined for a doubt from anything else.
 */
export function whyMaybeCaught(
  caughtBy: readonly (readonly CaughtBy[])[] | undefined,
  exception: ExceptionRead,
  arrival: Arrival,
): string | undefined {
  const place = (caughtBy ?? []).find(
    (around) => getsPastAll(around, exception, arrival) === "maybe",
  );
  const first = place?.find(
    (one) => getsPast(one, exception, arrival) === "maybe",
  );
  // The reason is for an error thrown as the code runs, the only kind it's set for.
  return arrival === "thrown" && first?.thrown === "may"
    ? first.reason
    : undefined;
}

/**
 * Whether a `catch` around that catches the exception first passes it to
 * a function the caller passed in, `next(err)`, so it leaves by that call
 * rather than as a throw.
 */
export function handedOnBy(
  caughtBy: readonly (readonly CaughtBy[])[] | undefined,
  exception: ExceptionRead,
): boolean {
  return (caughtBy ?? []).some((around) =>
    around.some(
      (one) =>
        one.clauses.find((clause) => catchMatch(clause, exception) !== "no")
          ?.handsOn === true,
    ),
  );
}

/** Whether a branch's raise leaves the unit, past the handlers the adapter found around it. */
export function raiseLeaves(
  branch: Pick<RawBranch, "terminal" | "raised" | "caughtBy">,
): Answer {
  if (branch.caughtBy === undefined) {
    return "yes";
  }
  return getsOut(branch.caughtBy, exceptionOfBranch(branch), "thrown");
}

/** The reason a branch's raise may get past the handlers around it, when the adapter gave one. */
export function whyRaiseMayLeave(
  branch: Pick<RawBranch, "terminal" | "raised" | "caughtBy">,
): string | undefined {
  return whyMaybeCaught(branch.caughtBy, exceptionOfBranch(branch), "thrown");
}

/** Whether the `catch` among these handlers that catches the branch's throw passes it to a function the caller passed in. */
export function throwHandedOn(
  branch: Pick<RawBranch, "terminal" | "raised">,
  caughtBy: readonly (readonly CaughtBy[])[],
): boolean {
  return handedOnBy(caughtBy, exceptionOfBranch(branch));
}

function exceptionOfBranch(
  branch: Pick<RawBranch, "terminal" | "raised">,
): ExceptionRead {
  const ancestry = branch.terminal.exceptionAncestry;
  return (
    branch.raised ?? {
      exceptionType: branch.terminal.exceptionType,
      exceptionAncestors: ancestry?.ancestors,
      ancestryIncomplete: ancestry?.incomplete,
      mayBeSubclass: branch.terminal.mayBeSubclass,
      ...branch.terminal.libraries,
    }
  );
}

/** The exception has to get past the innermost `try`, and then past each one outside it. */
function getsPastAll(
  around: readonly CaughtBy[],
  exception: ExceptionRead,
  arrival: Arrival,
): Answer {
  return around.reduce<Answer>(
    (so, one) =>
      so === "no" ? "no" : unlikelier(so, getsPast(one, exception, arrival)),
    "yes",
  );
}

function getsPast(
  one: CaughtBy,
  exception: ExceptionRead,
  arrival: Arrival,
): Answer {
  const sees = one[arrival];
  if (sees === "no") {
    return "yes";
  }
  const past = getsPastClauses(one.clauses, exception);
  return sees === "may" && past === "no" ? "maybe" : past;
}

/**
 * Which of one try's handlers may catch an exception raised in its body,
 * by their place among `clauses`, and whether one surely does. The first
 * clause that surely catches it is the last that may run.
 */
export function handlersCatching(
  clauses: readonly CaughtClasses[],
  exception: ExceptionRead,
): { handlers: number[]; surely: boolean } {
  const handlers: number[] = [];
  for (const [at, clause] of clauses.entries()) {
    const caught = catchMatch(clause, exception);
    if (caught !== "no") {
      handlers.push(at);
    }
    if (caught === "yes") {
      return { handlers, surely: true };
    }
  }
  return { handlers, surely: false };
}

/** The first clause that catches the exception is the only one that runs. */
function getsPastClauses(
  clauses: readonly CatchClause[],
  exception: ExceptionRead,
): Answer {
  const possible: Answer[] = [];
  for (const clause of clauses) {
    const caught = catchMatch(clause, exception);
    if (caught !== "no") {
      possible.push(raisesAgain(clause.raisesAgain, exception));
    }
    if (caught === "yes") {
      return agreed(possible);
    }
  }
  return agreed([...possible, "yes"]);
}

/** Whether a handler raises what it caught again. */
function raisesAgain(
  paths: true | readonly RaisedAgain[] | undefined,
  exception: ExceptionRead,
): Answer {
  if (paths === true) {
    return "yes";
  }
  return (paths ?? [])
    .map((path) => runsFor(path, exception))
    .reduce(likelier, "no");
}

function runsFor(path: RaisedAgain, exception: ExceptionRead): Answer {
  const tested = passesTests(path.tests, exception);
  return path.conditional === true ? unlikelier(tested, "maybe") : tested;
}

/** Whether an exception passes every class test on a path. */
export function passesTests(
  tests: readonly ClassTest[],
  exception: ExceptionRead,
): Answer {
  return tests.map((test) => passes(test, exception)).reduce(unlikelier, "yes");
}

const OPPOSITE: Record<Answer, Answer> = {
  yes: "no",
  maybe: "maybe",
  no: "yes",
};

function passes(test: ClassTest, exception: ExceptionRead): Answer {
  const matched = catchMatch(test, exception);
  return test.matches ? matched : OPPOSITE[matched];
}

/** What every way agrees on, or maybe. */
function agreed(ways: readonly Answer[]): Answer {
  const [first = "yes", ...rest] = ways;
  return rest.every((one) => one === first) ? first : "maybe";
}

const RANK: Record<Answer, number> = { no: 0, maybe: 1, yes: 2 };

function likelier(a: Answer, b: Answer): Answer {
  return RANK[a] >= RANK[b] ? a : b;
}

export function unlikelier(a: Answer, b: Answer): Answer {
  return RANK[a] <= RANK[b] ? a : b;
}
