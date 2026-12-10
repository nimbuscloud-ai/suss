/**
 * Which paths of a handler that sends its own response get a response
 * suss didn't read.
 *
 * A return, or the end of the body, gets that response only on a path
 * that sent nothing suss read. Each send is a mark the path engine
 * records as a path passes it, and a send written in a return counts as
 * passed before the return. A send on a line of its own settles every
 * path through it. So does a send in a callback the handler passes on,
 * since the Express pack reads that callback's sends as the handler's
 * own. A send under a test in its own statement, as in
 * `missing && res.json(body)` or one arm of a ternary, settles only the
 * paths where the test is true, and the unread response goes on the rest.
 */

import { crossesNestedFunctionScope } from "./walk/descent.js";

import type { Node } from "ts-morph";
import type { ConditionInfo, FunctionRoot } from "./conditions.js";
import type {
  PathConditionsResult,
  TerminalPaths,
} from "./paths/pathConditions.js";
import type { FoundTerminal } from "./terminals/shared.js";

/** Past this many ways for one path to send nothing, the path gets no unread response. */
const MAX_WAYS = 8;

/** The sends suss read: every response terminal but the unread one. */
export function sendsOf(terminals: readonly FoundTerminal[]): Set<Node> {
  return new Set(
    terminals
      .filter(
        ({ terminal }) =>
          terminal.kind === "response" && terminal.unreadSend !== true,
      )
      .map(({ node }) => node),
  );
}

/**
 * The paths to each of `unread`, and off the end of the body, that sent
 * nothing suss read, each with the tests that kept every send it passed
 * from running. `pathsPassing` runs the path engine with `sends` as marks.
 */
export function pathsWithNothingSent(
  unread: readonly Node[],
  sends: ReadonlySet<Node>,
  pathsPassing: (marks: readonly Node[]) => PathConditionsResult,
  func: FunctionRoot,
): PathConditionsResult {
  const result = pathsPassing([...sends]);
  const unsent = (
    paths: TerminalPaths,
    passed: readonly (readonly Node[])[],
  ): TerminalPaths =>
    paths.flatMap((path, at) =>
      unsentWays(path, passed[at] ?? [], sends, result.conditionalMarks, func),
    );
  return {
    ...result,
    byTerminal: new Map(
      unread.map((node) => [
        node,
        unsent(result.byTerminal.get(node) ?? [], result.marks.get(node) ?? []),
      ]),
    ),
    fallthrough: unsent(result.fallthrough, result.fallthroughMarks),
  };
}

function unsentWays(
  path: readonly ConditionInfo[],
  passed: readonly Node[],
  sends: ReadonlySet<Node>,
  underTests: ReadonlyMap<Node, readonly ConditionInfo[]>,
  func: FunctionRoot,
): ConditionInfo[][] {
  let ways: ConditionInfo[][] = [[...path]];
  for (const mark of passed) {
    if (!sends.has(mark)) {
      continue;
    }
    const tests = underTests.get(mark);
    if (tests === undefined || crossesNestedFunctionScope(mark, func)) {
      return [];
    }
    ways = ways.flatMap((way) => waysPast(way, tests));
    if (ways.length > MAX_WAYS) {
      return [];
    }
  }
  return ways;
}

/**
 * The ways past one send whose tests are all needed for it to run: the
 * first test fails, or the first passes and the second fails, and so on.
 * A way whose tests contradict each other goes nowhere and is dropped.
 */
function waysPast(
  way: readonly ConditionInfo[],
  tests: readonly ConditionInfo[],
): ConditionInfo[][] {
  return tests.flatMap((test, at) => {
    const taken = [...tests.slice(0, at), negated(test)].reduce<
      ConditionInfo[] | null
    >(
      (sofar, next) => (sofar === null ? null : withTest(sofar, next)),
      [...way],
    );
    return taken === null ? [] : [taken];
  });
}

function withTest(
  way: ConditionInfo[],
  test: ConditionInfo,
): ConditionInfo[] | null {
  const same = way.find((one) => sameTest(one, test));
  if (same === undefined) {
    return [...way, test];
  }
  return same.polarity === test.polarity ? way : null;
}

function sameTest(a: ConditionInfo, b: ConditionInfo): boolean {
  if (a.expression !== null || b.expression !== null) {
    return a.expression === b.expression;
  }
  return a.sourceText === b.sourceText;
}

function negated(test: ConditionInfo): ConditionInfo {
  return {
    ...test,
    polarity: test.polarity === "positive" ? "negative" : "positive",
  };
}
