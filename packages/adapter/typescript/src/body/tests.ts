/**
 * What decides a branch in TypeScript, as the few tests a body can have.
 * Whatever isn't one of them is a test for a true value.
 */

import { ts } from "ts-morph";

import { isTrue, not } from "@suss/resolution/body";

import { isChain, throughChain } from "./chains.js";
import { literal } from "./members.js";
import { withoutTypes } from "./syntax.js";
import { isPath } from "./targets.js";

import type { Expression, Place, Test } from "@suss/resolution/body";
import type { Making } from "./making.js";

const Kind = ts.SyntaxKind;

export function testOf(node: ts.Expression, making: Making): Test {
  const at = withoutTypes(node);
  if (isChain(at)) {
    return throughChain<Test>(
      at,
      making,
      (value) => isTrue(making.at(at), value),
      (test, rest) => making.bothTests("every", making.at(at), test, rest),
    );
  }
  if (ts.isPrefixUnaryExpression(at) && at.operator === Kind.ExclamationToken) {
    return not(making.at(at), making.test(at.operand));
  }
  const test = ts.isBinaryExpression(at) ? binaryTest(at, making) : null;
  return test ?? isTrue(making.at(at), making.expression(at));
}

function binaryTest(node: ts.BinaryExpression, making: Making): Test | null {
  const { kind } = node.operatorToken;
  const both = BOTH.get(kind);
  if (both !== undefined) {
    const first = making.test(node.left);
    return making.bothTests(both, making.at(node), first, () =>
      making.test(node.right),
    );
  }
  return COMPARISONS.get(kind)?.(node, making) ?? null;
}

const BOTH: ReadonlyMap<ts.SyntaxKind, "every" | "some"> = new Map([
  [Kind.AmpersandAmpersandToken, "every"],
  [Kind.BarBarToken, "some"],
]);

/** Whether an operator gives a test. */
export const isComparison = (kind: ts.SyntaxKind): boolean =>
  COMPARISONS.has(kind);

// ---------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------

type ComparisonOf = (node: ts.BinaryExpression, making: Making) => Test;

/** `==` takes `null` and `undefined` for the same, and `===` doesn't. */
const isEqual =
  (isStrict: boolean): ComparisonOf =>
  (node, making) => {
    const type = typeTest(node, making);
    if (type !== null) {
      return type;
    }
    const place = making.at(node);
    const [of, to] = operands(node, making);
    if (!isStrict && isNothingWritten(to)) {
      return { kind: "isNothing", ...place, of };
    }
    return !isStrict && isNothingWritten(of)
      ? { kind: "isNothing", ...place, of: to }
      : { kind: "isEqual", ...place, of, to };
  };

const ordered =
  (operator: "<" | "<=" | ">" | ">="): ComparisonOf =>
  (node, making) => {
    const [of, to] = operands(node, making);
    return { kind: "compare", ...making.at(node), operator, of, to };
  };

const turnedRound =
  (comparison: ComparisonOf): ComparisonOf =>
  (node, making) =>
    not(making.at(node), comparison(node, making));

const COMPARISONS: ReadonlyMap<ts.SyntaxKind, ComparisonOf> = new Map([
  [Kind.EqualsEqualsToken, isEqual(false)],
  [Kind.EqualsEqualsEqualsToken, isEqual(true)],
  [Kind.ExclamationEqualsToken, turnedRound(isEqual(false))],
  [Kind.ExclamationEqualsEqualsToken, turnedRound(isEqual(true))],
  [Kind.LessThanToken, ordered("<")],
  [Kind.LessThanEqualsToken, ordered("<=")],
  [Kind.GreaterThanToken, ordered(">")],
  [Kind.GreaterThanEqualsToken, ordered(">=")],
  [
    Kind.InstanceOfKeyword,
    (node, making) => {
      const [of, one] = operands(node, making);
      return { kind: "isA", ...making.at(node), of, classes: [one] };
    },
  ],
  // The key runs before the object, and the test lists it after.
  [
    Kind.InKeyword,
    (node, making) => {
      const { left } = node;
      const [key, of] = making.eachInOrder([
        () =>
          ts.isPrivateIdentifier(left)
            ? literal(left, making, "text", left.text)
            : making.expression(left),
        () => making.expression(node.right),
      ]) as [Expression, Expression];
      return {
        kind: "hasKey",
        ...making.at(node),
        key: isPath(key) || isPath(of) ? key : making.kept(key),
        of,
      };
    },
  ],
]);

const operands = (
  node: ts.BinaryExpression,
  making: Making,
): [Expression, Expression] =>
  making.inOrder([node.left, node.right]) as [Expression, Expression];

const isNothingWritten = (value: Expression): boolean =>
  value.kind === "literal" &&
  (value.is === "nothing" || value.is === "undefined");

/** `typeof row === "string"`, on either side. */
function typeTest(node: ts.BinaryExpression, making: Making): Test | null {
  const left = withoutTypes(node.left);
  const right = withoutTypes(node.right);
  const [asked, text] = ts.isTypeOfExpression(left)
    ? [left, right]
    : [right, left];
  if (!ts.isTypeOfExpression(asked) || !ts.isStringLiteralLike(text)) {
    return null;
  }
  const of = making.expression(asked.expression);
  return typeIs(making.at(node), of, text, making);
}

function typeIs(
  place: Place,
  of: Expression,
  text: ts.StringLiteralLike,
  making: Making,
): Test {
  return text.text === "undefined"
    ? {
        kind: "isEqual",
        ...place,
        of,
        to: literal(text, making, "undefined", "undefined"),
      }
    : {
        kind: "isA",
        ...place,
        of,
        classes: [literal(text, making, "text", text.text)],
      };
}
