/**
 * Whether an exception gets past the handlers written around the code that
 * raised it. A call and a raise are asked the same question, and so is a
 * route about the error handlers registered on it.
 */

import type {
  CatchClause,
  CaughtBy,
  CaughtClasses,
  ClassTest,
  RaisedAgain,
} from "@suss/behavioral-ir";

/** What the run knows of the class of one exception, and of the statuses it sets. */
export interface ExceptionRead {
  exceptionType: string | null;
  exceptionAncestors?: readonly string[] | undefined;
  ancestryIncomplete?: boolean | undefined;
  statusFields?: Readonly<Record<string, number>> | undefined;
  statusUnread?: readonly string[] | undefined;
}

/** How an exception reaches the code that called: thrown while the call runs, or rejecting the promise it returned. */
export type Arrival = "thrown" | "rejected";

export type Answer = "yes" | "maybe" | "no";

/** Whether a handler that lists these classes catches this exception. One without a list catches any. */
export function catchMatch(
  listed: CaughtClasses,
  exception: ExceptionRead,
): Answer {
  if (listed.catches === undefined) {
    return listed.mayCatchAny === true ? "maybe" : "yes";
  }
  const ancestors = exception.exceptionAncestors;
  if (exception.exceptionType === null || ancestors === undefined) {
    return "maybe";
  }
  const classes = new Set([exception.exceptionType, ...ancestors]);
  if (listed.catches.some((name) => classes.has(name))) {
    return "yes";
  }
  const unread =
    exception.ancestryIncomplete === true &&
    listed.mayCatchUnreadClasses === true;
  return unread || listed.mayCatchAny === true ? "maybe" : "no";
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
