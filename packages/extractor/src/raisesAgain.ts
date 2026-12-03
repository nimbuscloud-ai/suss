/**
 * Reads which paths through a handler raise what it caught again, and what
 * each of them tests about its class.
 *
 *   except HTTPException as error:
 *       if isinstance(error, NotFound):
 *           raise
 *       return None
 *
 * The path that raises is under a test on the class alone, so whether the
 * error goes on can be decided for each class. A path under any other
 * condition may or may not run.
 */

import {
  enumerateOrDegrade,
  type StructuredPathConditionsInput,
} from "./paths/enumeratePaths.js";

import type {
  CatchClause,
  CaughtClasses,
  ClassTest,
  RaisedAgain,
} from "@suss/behavioral-ir";
import type { ConditionInfo } from "./paths/structuredStatement.js";

/** What a condition tests about the error a handler caught, as an adapter reads it off the expression. */
export type CaughtTest<Cond> =
  | { kind: "class"; listed: CaughtClasses }
  | { kind: "not"; operand: Cond }
  | { kind: "and" | "or"; operands: readonly Cond[] };

export interface HandlerBody<Cond, Terminal>
  extends StructuredPathConditionsInput<Cond, Terminal> {
  /** Every place the body raises what it caught. */
  again: readonly Terminal[];
  /** Every other place the body ends at. */
  otherEnds: readonly Terminal[];
  /**
   * Whether this place may not raise the caught error on after all: a
   * handler inside this one is around it, the name may have been bound
   * to something else, or the error goes to code the run did not read.
   */
  unsure: (again: Terminal) => boolean;
  /** What a condition tests about the caught error, or null for anything else. */
  testOf: (condition: Cond) => CaughtTest<Cond> | null;
}

type Read = Required<Pick<RaisedAgain, "tests">> & { unread: boolean };

/** The paths that raise the caught error again: true when every path does, undefined when none does. */
export function raisesAgainOf<Cond, Terminal>(
  body: HandlerBody<Cond, Terminal>,
): CatchClause["raisesAgain"] {
  if (body.again.length === 0) {
    return undefined;
  }
  const { byTerminal, fallthrough } = enumerateOrDegrade(body, [
    ...body.again,
    ...body.otherEnds,
  ]);
  const pathsTo = (end: Terminal) => byTerminal.get(end) ?? [];
  const raised = body.again.flatMap((end) =>
    pathsTo(end).map((path) => raisedOn(path, body.testOf, body.unsure(end))),
  );
  if (raised.length === 0) {
    return undefined;
  }
  const everyPath =
    fallthrough.length === 0 &&
    !body.otherEnds.some((end) => pathsTo(end).length > 0) &&
    !body.again.some(body.unsure);
  return everyPath ? true : raised;
}

function raisedOn<Cond>(
  path: readonly ConditionInfo<Cond>[],
  testOf: (condition: Cond) => CaughtTest<Cond> | null,
  unsure: boolean,
): RaisedAgain {
  const { tests, unread } = together(
    path.map(({ expression, polarity }) =>
      expression === null
        ? NOT_READ
        : testsOn(expression, polarity === "positive", testOf),
    ),
  );
  const conditional = unread || unsure;
  return { tests, ...(conditional ? { conditional: true as const } : {}) };
}

const NOT_READ: Read = { tests: [], unread: true };

/** The class tests a path passes by going one way at this condition. */
function testsOn<Cond>(
  condition: Cond,
  matches: boolean,
  testOf: (condition: Cond) => CaughtTest<Cond> | null,
): Read {
  const test = testOf(condition);
  if (test === null) {
    return NOT_READ;
  }
  if (test.kind === "class") {
    return { tests: [{ ...test.listed, matches }], unread: false };
  }
  if (test.kind === "not") {
    return testsOn(test.operand, !matches, testOf);
  }
  const sides = test.operands.map((side) => testsOn(side, matches, testOf));
  const bothHold = (test.kind === "and") === matches;
  return bothHold ? together(sides) : either(sides);
}

function together(reads: readonly Read[]): Read {
  return {
    tests: reads.flatMap((one) => one.tests),
    unread: reads.some((one) => one.unread),
  };
}

/** `e instanceof A || e instanceof B` is one test for either class. Any other choice is not read. */
function either(reads: readonly Read[]): Read {
  const single = reads.flatMap(({ tests, unread }) =>
    tests.length === 1 && !unread ? tests : [],
  );
  const listed = single.length === reads.length && single.every(matchesAList);
  return listed
    ? { tests: [{ ...anyOf(single), matches: true }], unread: false }
    : NOT_READ;
}

function matchesAList(test: ClassTest): boolean {
  return test.matches && test.catches !== undefined;
}

function anyOf(tests: readonly CaughtClasses[]): CaughtClasses {
  const any = (field: "mayCatchUnreadClasses" | "mayCatchAny") =>
    tests.some((test) => test[field] === true) ? { [field]: true } : {};
  return {
    catches: tests.flatMap((test) => test.catches ?? []),
    ...any("mayCatchUnreadClasses"),
    ...any("mayCatchAny"),
  };
}
