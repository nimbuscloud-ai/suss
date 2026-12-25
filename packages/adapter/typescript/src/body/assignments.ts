/**
 * `total = 1`, `total += tax`, `queue ??= "orders"` and `count++`, with the
 * value each of them has where the source uses it.
 */

import { ts } from "ts-morph";

import { literal, operator } from "./members.js";
import { isPlainAssignment, withoutTypes } from "./syntax.js";
import {
  assign,
  copyOf,
  goesOnAfter,
  isPath,
  type OneTarget,
  partsOfTarget,
} from "./targets.js";

import type { Expression, Read } from "@suss/resolution/body";
import type { Making } from "./making.js";

const Kind = ts.SyntaxKind;

/** The value of an assignment, or null when nobody uses it. */
type Result = Read | Expression | null;

export function assignment(
  node: ts.BinaryExpression,
  making: Making,
  isUsed: boolean,
): Result {
  if (isPlainAssignment(node)) {
    return plainAssignment(node, making, isUsed);
  }
  return LOGICAL.has(node.operatorToken.kind)
    ? assignmentIfOpen(node, making, isUsed)
    : assignmentWithOperator(node, making, isUsed);
}

/** The ones that only write for some values of the left side. */
const LOGICAL: ReadonlySet<ts.SyntaxKind> = new Set([
  Kind.AmpersandAmpersandEqualsToken,
  Kind.BarBarEqualsToken,
  Kind.QuestionQuestionEqualsToken,
]);

/** In `row.total = sum()` the object runs before the value, and a write runs its value first. */
function plainAssignment(
  node: ts.BinaryExpression,
  making: Making,
  isUsed: boolean,
): Result {
  const target = withoutTypes(node.left);
  const step = making.written(node);
  if (
    ts.isArrayLiteralExpression(target) ||
    ts.isObjectLiteralExpression(target)
  ) {
    const value = making.readable(making.expression(node.right));
    assign(target, value(), step, making);
    return isUsed ? value() : null;
  }
  const { parts, make } = partsOfTarget(target, making);
  const made = making.eachInOrder([
    ...parts,
    () => making.expression(node.right),
  ]);
  const given = made.pop() as Expression;
  const to = made.map((part) =>
    isPath(part) || isPath(given) ? part : making.kept(part),
  );
  const again = isUsed ? twice(given, making) : () => given;
  making.push({
    kind: "write",
    ...step,
    to: make(to),
    value: again(),
    changesValue: false,
  });
  return isUsed ? again() : null;
}

/** A value to use in two places. */
const twice = (value: Expression, making: Making): (() => Expression) =>
  value.kind === "literal" ? () => ({ ...value }) : making.readable(value);

/** What `rows[at] += 1` reads and then writes. The object and the key run once. */
function targetToRead(
  target: ts.Expression,
  making: Making,
  nothingInBetween: boolean,
  parts: readonly Expression[],
): () => OneTarget {
  const again = parts.map((part) =>
    nothingInBetween && isPath(part)
      ? () => copyOf(part)
      : making.readable(part),
  );
  const { make } = partsOfTarget(target, making);
  return () => make(again.map((one) => one()));
}

function assignmentWithOperator(
  node: ts.BinaryExpression,
  making: Making,
  isUsed: boolean,
): Result {
  const left = withoutTypes(node.left);
  const before = making.eachInOrder(partsOfTarget(left, making).parts);
  const { steps, value: change } = making.apart(() =>
    making.expression(node.right),
  );
  const target = targetToRead(
    left,
    making,
    steps.length === 0 && isPath(change),
    before,
  );
  const current = steps.length === 0 ? target() : making.readable(target())();
  making.push(...steps);
  const result = operator(
    node,
    (ts.tokenToString(node.operatorToken.kind) ?? "").slice(0, -1),
    [current, change],
    making,
  );
  return writeResult(node, target, result, making, isUsed);
}

function writeResult(
  node: ts.Node,
  target: () => OneTarget,
  result: Expression,
  making: Making,
  isUsed: boolean,
): Result {
  // The variable may be written again before the value is used, so that reads a copy.
  const value = isUsed ? making.readable(result) : () => result;
  making.push({
    kind: "write",
    ...making.written(node),
    to: target(),
    value: value(),
    changesValue: false,
  });
  return isUsed ? value() : null;
}

/** `queue ??= "orders"` only writes when `queue` has nothing yet. */
function assignmentIfOpen(
  node: ts.BinaryExpression,
  making: Making,
  isUsed: boolean,
): Result {
  const left = withoutTypes(node.left);
  const { kind } = node.operatorToken;
  const before = making.eachInOrder(partsOfTarget(left, making).parts);
  const { steps, value } = making.apart(() => making.expression(node.right));
  const target = targetToRead(left, making, steps.length === 0, before);
  const result = isUsed ? making.readable(target()) : target;
  const write = (given: Expression) =>
    making.push({
      kind: "write",
      ...making.written(node),
      to: target(),
      value: given,
      changesValue: false,
    });
  making.push({
    kind: "if",
    ...making.added(node),
    test: goesOnAfter(kind, node.left, result(), making),
    steps: making.steps(() => {
      making.push(...steps);
      if (!isUsed) {
        write(value);
        return;
      }
      const kept = result() as Read;
      making.writeAdded(kept.variable, value);
      write({ ...kept });
    }),
    otherwise: [],
  });
  return isUsed ? result() : null;
}

/** `count++` gives the value from before, and `++count` the one after. */
export function changeByOne(
  node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  making: Making,
  isUsed: boolean,
): Result {
  const left = withoutTypes(node.operand);
  const before = making.eachInOrder(partsOfTarget(left, making).parts);
  const target = targetToRead(left, making, true, before);
  const givesBefore = isUsed && ts.isPostfixUnaryExpression(node);
  const current = givesBefore ? making.readable(target()) : target;
  const result = operator(
    node,
    node.operator === Kind.PlusPlusToken ? "+" : "-",
    [current(), literal(node, making, "number", "1")],
    making,
  );
  const after = writeResult(
    node,
    target,
    result,
    making,
    isUsed && !givesBefore,
  );
  return givesBefore ? current() : after;
}
