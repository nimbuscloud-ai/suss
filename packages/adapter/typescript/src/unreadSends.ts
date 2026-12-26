/**
 * Which paths of a handler that sends its own response get a response
 * suss didn't read.
 *
 * A return, or the end of the body, gets that response only on a path
 * nothing settled. A send suss read settles a path, as do a call to the
 * continuation and a call it is handed to. A send in a return counts as
 * passed before the return, and one on a line of its own or in a
 * callback settles every path through it. One under a test in its own
 * statement, `missing && res.json(body)`, settles only the paths where
 * the test is true. Past eight ways for one path to skip its sends, the
 * path keeps the unread response once, under an opaque condition.
 */

import { Node } from "ts-morph";

import { unmodeledFlowCondition } from "@suss/extractor";

import { argumentsPassing, parameterPositionOf } from "./terminals/shared.js";
import { crossesNestedFunctionScope } from "./walk/descent.js";

import type { CaughtThrow } from "@suss/extractor";
import type { CallExpression } from "ts-morph";
import type { ConditionInfo, FunctionRoot } from "./conditions.js";
import type {
  PathConditionsResult,
  TerminalPaths,
} from "./paths/pathConditions.js";
import type { InvocationEffectLocation } from "./resolve/invocationEffects.js";
import type { FoundTerminal } from "./terminals/shared.js";

const MAX_WAYS = 8;
const TOO_MANY_WAYS = `none of the sends on this path ran, in more than ${MAX_WAYS} ways`;

/**
 * What settles a path, so it doesn't also send a response suss didn't
 * read: a send suss read, a call to the continuation, or a call the
 * continuation is handed to.
 */
export function settlingMarks(
  terminals: readonly FoundTerminal[],
  invocations: readonly InvocationEffectLocation[],
  continuations: readonly number[],
  func: FunctionRoot,
): Set<Node> {
  const ending = terminals.filter(
    ({ terminal }) =>
      terminal.kind === "delegate" ||
      (terminal.kind === "response" && terminal.unreadSend !== true),
  );
  const handingOn = invocations.filter(
    ({ node }) =>
      Node.isCallExpression(node) &&
      (callsContinuation(node, func, continuations) ||
        continuations.some(
          (position) => argumentsPassing(node, func, position).length > 0,
        )),
  );
  return new Set([
    ...ending.map(({ node }) => node),
    ...handingOn.map(({ node }) => node),
  ]);
}

/** Whether `call` calls a continuation `func` was given. */
export function callsContinuation(
  call: CallExpression,
  func: FunctionRoot,
  continuations: readonly number[],
): boolean {
  const position = parameterPositionOf(call.getExpression(), func);
  return position !== null && continuations.includes(position);
}

/**
 * The paths to each of `unread`, and off the end of the body, that sent
 * nothing suss read, with the tests that kept its sends from running, and
 * the marks and caught throws of the path each way came from.
 */
export function pathsWithNothingSent(
  unread: readonly Node[],
  settling: ReadonlySet<Node>,
  unfollowed: readonly Node[],
  pathsPassing: (marks: readonly Node[]) => PathConditionsResult,
  func: FunctionRoot,
): Omit<PathConditionsResult, "fallthroughEnds"> {
  const result = pathsPassing([...settling, ...unfollowed]);
  const unsent = (
    paths: TerminalPaths,
    passed: readonly (readonly Node[])[],
    caught: readonly (readonly CaughtThrow<Node>[])[],
  ): UnsentPaths => {
    const ways = paths.map((path, at) =>
      unsentWays(
        path,
        passed[at] ?? [],
        settling,
        result.conditionalMarks,
        func,
      ),
    );
    return {
      ways: ways.flat(),
      // Each way a path is split into is a path of its own, with its own arrays.
      marks: ways.flatMap((each, at) =>
        each.map(() => [...(passed[at] ?? [])]),
      ),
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
    byTerminal: new Map(toUnread.map(([node, kept]) => [node, kept.ways])),
    marks: new Map(toUnread.map(([node, kept]) => [node, kept.marks])),
    caughtThrows: new Map(
      toUnread.map(([node, kept]) => [node, kept.caughtThrows]),
    ),
    fallthrough: offTheEnd.ways,
    fallthroughMarks: offTheEnd.marks,
    fallthroughCaughtThrows: offTheEnd.caughtThrows,
  };
}

interface UnsentPaths {
  ways: TerminalPaths;
  marks: Node[][];
  caughtThrows: (readonly CaughtThrow<Node>[])[];
}

/**
 * The statement through which a path last handed the response object to
 * code suss can't follow, written on one line, or null when it made none.
 */
export function lastUnfollowedText(
  passed: readonly Node[],
  unfollowed: ReadonlySet<Node>,
): string | null {
  const last = passed.filter((mark) => unfollowed.has(mark)).at(-1);
  if (last === undefined) {
    return null;
  }
  const text = last.getText();
  return text.includes("\n") && Node.isCallExpression(last)
    ? `${last.getExpression().getText()}(...)`
    : text;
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
