/**
 * A call on the right of a `&&` or a `||`, which Go only runs when the
 * tests on its left come out one way.
 *
 * A path that took `first && send(w)` as true ran the call, so it counts
 * as one in a statement of its own does. A path that took it as false
 * doesn't say whether the call ran. That path goes on from the call's
 * paths that come back, and also from the ones where the left was false.
 */

import { FUNCTION_TYPES } from "../facts/names.js";

import type { ConditionInfo, RawCondition } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { Step } from "./state.js";

type Test = ConditionInfo<GoNode>;
type Polarity = Test["polarity"];

/** How the left of each operator has to come out for the right to run. */
const RUNS_RIGHT_WHEN: Readonly<Record<string, Polarity>> = {
  "&&": "positive",
  "||": "negative",
};

const OPPOSITE: Record<Polarity, Polarity> = {
  positive: "negative",
  negative: "positive",
};

function operatorOf(node: GoNode): string {
  return node.childForFieldName("operator")?.text ?? "";
}

/** The tests in the node's own statement that come before it, in the order they run, each the way round that lets the node run. */
export function testsBefore(node: GoNode): Test[] {
  const tests: Test[] = [];
  for (
    let at = node;
    at.parent !== null &&
    at.parent.type !== "statement_list" &&
    !FUNCTION_TYPES.has(at.parent.type);
    at = at.parent
  ) {
    const polarity = RUNS_RIGHT_WHEN[operatorOf(at.parent)];
    const left = at.parent.childForFieldName("left");
    if (polarity !== undefined && left !== null && at.fieldName === "right") {
      tests.unshift({
        sourceText: left.text,
        polarity,
        source: "explicit",
        expression: left,
      });
    }
  }
  return tests;
}

type NeedsPart = (node: GoNode, polarity: Polarity, wanted: Test) => boolean;

/** Whether an expression can only come out one way when a part of it came out as wanted, by the expression's type. */
const NEEDS_IN: Record<string, NeedsPart> = {
  parenthesized_expression: (node, polarity, wanted) =>
    node.namedChildren.some((inner) => needs(inner, polarity, wanted)),
  unary_expression: (node, polarity, wanted) => {
    const operand = node.childForFieldName("operand");
    return (
      operatorOf(node) === "!" &&
      operand !== null &&
      needs(operand, OPPOSITE[polarity], wanted)
    );
  },
  // A true `&&` needs both sides true, and a false `||` needs both false.
  binary_expression: (node, polarity, wanted) =>
    RUNS_RIGHT_WHEN[operatorOf(node)] === polarity &&
    ["left", "right"].some((side) => {
      const part = node.childForFieldName(side);
      return part !== null && needs(part, polarity, wanted);
    }),
};

function needs(node: GoNode, polarity: Polarity, wanted: Test): boolean {
  return node.id === wanted.expression?.id
    ? polarity === wanted.polarity
    : (NEEDS_IN[node.type]?.(node, polarity, wanted) ?? false);
}

function hasRun(tests: readonly Test[], path: readonly Test[]): boolean {
  return tests.every((wanted) =>
    path.some(
      ({ expression, polarity }) =>
        expression !== null && needs(expression, polarity, wanted),
    ),
  );
}

/** The tests a call ran after, and each way they can come out that leaves it out. */
export interface EitherWay {
  readonly ran: readonly RawCondition[];
  readonly leftOut: readonly (readonly RawCondition[])[];
}

function eitherWay(
  tests: readonly Test[],
  read: (test: Test) => RawCondition,
): EitherWay {
  return {
    ran: tests.map(read),
    leftOut: tests.map((test, at) => [
      ...tests.slice(0, at).map(read),
      read({ ...test, polarity: OPPOSITE[test.polarity] }),
    ]),
  };
}

/** The steps of a path, where each call it may have run says so. */
export function decidedOn(
  path: readonly Test[],
  steps: readonly Step[],
  read: (test: Test) => RawCondition,
): Step[] {
  return steps.map((step) =>
    step.kind !== "called" || hasRun(step.after, path)
      ? step
      : { ...step, mayHaveRun: eitherWay(step.after, read) },
  );
}
