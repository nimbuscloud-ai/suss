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
  entersHandlerOrLoop,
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
  /** Whether one of those is a jump, like `continue`, so a raise of a kept error may still run. */
  goesOn: (end: Terminal) => boolean;
  /**
   * Whether this place may not raise the caught error on after all: a
   * handler inside this one is around it, the name may have been bound
   * to something else, or the error goes to code the run did not read.
   */
  unsure: (again: Terminal) => boolean;
  /** What a condition tests about the caught error, or null for anything else. */
  testOf: (condition: Cond) => CaughtTest<Cond> | null;
  /**
   * Set when the body keeps the caught error in a name that a raise after
   * the handler raises. Each path that leaves the body by its end then
   * raises it again, and `unsure` says that raise may not run.
   */
  kept?: { unsure: boolean } | undefined;
}

type Read = Required<Pick<RaisedAgain, "tests">> & { unread: boolean };

/** The paths that raise the caught error again: true when every path does, undefined when none does. */
export function raisesAgainOf<Cond, Terminal>(
  body: HandlerBody<Cond, Terminal>,
): CatchClause["raisesAgain"] {
  const { kept } = body;
  if (body.again.length === 0 && kept === undefined) {
    return undefined;
  }
  const { byTerminal, fallthrough } = pathsToEnds(body, [
    ...body.again,
    ...body.otherEnds,
  ]);
  const pathsTo = (end: Terminal) => byTerminal.get(end) ?? [];
  const raised = [
    ...body.again.flatMap((end) =>
      pathsTo(end).map((path) => raisedOn(path, body.testOf, body.unsure(end))),
    ),
    ...(kept === undefined
      ? []
      : [
          ...fallthrough.map((path) =>
            raisedOn(path, body.testOf, kept.unsure),
          ),
          ...body.otherEnds
            .filter(body.goesOn)
            .flatMap(pathsTo)
            .map((path) => raisedOn(path, body.testOf, true)),
        ]),
  ];
  if (raised.length === 0) {
    return undefined;
  }
  const leavesByItsEnd =
    fallthrough.length === 0 || (kept !== undefined && !kept.unsure);
  const everyPath =
    leavesByItsEnd &&
    !body.otherEnds.some((end) => pathsTo(end).length > 0) &&
    !body.again.some(body.unsure);
  return everyPath ? true : raised;
}

/** The paths to each place the code ends at. A `finally` that returns replaces the end a path had before it. */
function pathsToEnds<Cond, Terminal>(
  body: StructuredPathConditionsInput<Cond, Terminal>,
  ends: readonly Terminal[],
): ReturnType<typeof enumerateOrDegrade<Cond, Terminal>> {
  return enumerateOrDegrade({ ...body, isResult: () => true }, ends);
}

/** A raise after a handler that may raise the error the handler kept, and the code it is written in. */
export interface RaiseAfter<Cond, Terminal>
  extends StructuredPathConditionsInput<Cond, Terminal> {
  raise: Terminal;
  /** Every other place the code ends at. */
  otherEnds: readonly Terminal[];
  /** Whether a condition is tested once the handler is over. */
  afterHandler: (condition: Cond) => boolean;
  /** Whether this condition goes this way whenever the name the error was kept in is set, as `if failure:` does. */
  keptPasses: (condition: Cond, positive: boolean) => boolean;
}

/** Whether the raise surely runs once the handler has kept the error: after the handler, every path to it tests only that something was kept. */
export function raisesOnceKept<Cond, Terminal>(
  after: RaiseAfter<Cond, Terminal>,
): boolean {
  const { byTerminal } = pathsToEnds(after, [after.raise, ...after.otherEnds]);
  const paths = byTerminal.get(after.raise) ?? [];
  return (
    paths.length > 0 &&
    paths.every((path) => path.every((condition) => passes(condition, after)))
  );
}

function passes<Cond, Terminal>(
  condition: ConditionInfo<Cond>,
  after: RaiseAfter<Cond, Terminal>,
): boolean {
  const { expression, polarity } = condition;
  if (expression === null) {
    return entersHandlerOrLoop(condition);
  }
  return (
    !after.afterHandler(expression) ||
    after.keptPasses(expression, polarity === "positive")
  );
}

/** The class tests one path makes on an error. An error handler's paths are read this way. */
export function classTestsOn<Cond>(
  path: readonly ConditionInfo<Cond>[],
  testOf: (condition: Cond) => CaughtTest<Cond> | null,
): ClassTest[] {
  return raisedOn(path, testOf, false).tests;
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
    ? { tests: [{ ...caughtByAnyOf(single), matches: true }], unread: false }
    : NOT_READ;
}

function matchesAList(test: ClassTest): boolean {
  return test.matches && test.catches !== undefined;
}

/** What a test or a handler that lists several classes catches, from what each of them does. */
export function caughtByAnyOf(tests: readonly CaughtClasses[]): CaughtClasses {
  const any = (field: "mayCatchUnreadClasses" | "mayCatchAny") =>
    tests.some((test) => test[field] === true) ? { [field]: true } : {};
  const ancestry = Object.assign(
    {},
    ...tests.map((test) => test.catchesAncestry ?? {}),
  );
  return {
    catches: tests.flatMap((test) => test.catches ?? []),
    ...any("mayCatchUnreadClasses"),
    ...any("mayCatchAny"),
    ...(Object.keys(ancestry).length === 0
      ? {}
      : { catchesAncestry: ancestry }),
  };
}
