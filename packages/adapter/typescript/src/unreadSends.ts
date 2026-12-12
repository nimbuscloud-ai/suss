/**
 * Which paths of a handler that sends its own response get a response
 * suss didn't read.
 *
 * A return, or the end of the body, gets that response only on a path
 * that sent nothing suss read. The sends are marks the path engine
 * records, and a send in a return counts as passed before the return.
 * A send on a line of its own, or in a callback, settles every path
 * through it, as the Express pack reads it. A send under a test in its
 * own statement, as in `missing && res.json(body)`, settles only the
 * paths where the test is true. Past eight ways for one path to skip its
 * sends, the path keeps the unread response once, under an opaque
 * condition saying none of them ran.
 */

import { unmodeledFlowCondition } from "@suss/extractor";

import { crossesNestedFunctionScope } from "./walk/descent.js";

import type { CaughtThrow } from "@suss/extractor";
import type { Node } from "ts-morph";
import type { ConditionInfo, FunctionRoot } from "./conditions.js";
import type {
  PathConditionsResult,
  TerminalPaths,
} from "./paths/pathConditions.js";
import type { FoundTerminal } from "./terminals/shared.js";

const MAX_WAYS = 8;
const TOO_MANY_WAYS = `none of the sends on this path ran, in more than ${MAX_WAYS} ways`;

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
 * Each way past the sends keeps the throws a handler caught on its path.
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
    caught: readonly (readonly CaughtThrow<Node>[])[],
  ): UnsentPaths => {
    const ways = paths.map((path, at) =>
      unsentWays(path, passed[at] ?? [], sends, result.conditionalMarks, func),
    );
    return {
      paths: ways.flat(),
      // Each way a path is split into is a path of its own, with its own array.
      caughtThrows: ways.flatMap((each, at) =>
        each.map(() => [...(caught[at] ?? [])]),
      ),
    };
  };
  const toUnread = unread.map(
    (node) =>
      [
        node,
        unsent(
          result.byTerminal.get(node) ?? [],
          result.marks.get(node) ?? [],
          result.caughtThrows?.get(node) ?? [],
        ),
      ] as const,
  );
  const offTheEnd = unsent(
    result.fallthrough,
    result.fallthroughMarks,
    result.fallthroughCaughtThrows ?? [],
  );
  return {
    ...result,
    byTerminal: new Map(toUnread.map(([node, kept]) => [node, kept.paths])),
    caughtThrows: new Map(
      toUnread.map(([node, kept]) => [node, kept.caughtThrows]),
    ),
    fallthrough: offTheEnd.paths,
    fallthroughCaughtThrows: offTheEnd.caughtThrows,
  };
}

interface UnsentPaths {
  paths: TerminalPaths;
  caughtThrows: (readonly CaughtThrow<Node>[])[];
}

function unsentWays(
  path: readonly ConditionInfo[],
  passed: readonly Node[],
  sends: ReadonlySet<Node>,
  underTests: ReadonlyMap<Node, readonly ConditionInfo[]>,
  func: FunctionRoot,
): ConditionInfo[][] {
  const sent = passed.filter((mark) => sends.has(mark));
  const settles = (mark: Node) =>
    !underTests.has(mark) || crossesNestedFunctionScope(mark, func);
  if (sent.some(settles)) {
    return [];
  }
  let ways: ConditionInfo[][] = [[...path]];
  for (const mark of sent) {
    ways = ways.flatMap((way) => waysPast(way, underTests.get(mark) ?? []));
    if (ways.length > MAX_WAYS) {
      return [[...path, unmodeledFlowCondition(TOO_MANY_WAYS)]];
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
