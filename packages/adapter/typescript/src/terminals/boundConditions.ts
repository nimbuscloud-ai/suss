// boundConditions.ts: whether a test in a function is true once each of its
// parameters is the argument one call passed, so a helper read for that call
// can leave out what can't run. The terminals README lists the tests decided.

import { Node, SyntaxKind } from "ts-morph";

import { numberValueOf, stringValueOf } from "../discovery/resolveValue.js";
import { peelParens } from "../walk/unwrap.js";

import type { BinaryExpression, Expression, Node as TsNode } from "ts-morph";
import type { ConditionInfo } from "../conditions.js";

type Substitutions = ReadonlyMap<string, Expression>;

type LiteralKind =
  | "undefined"
  | "null"
  | "number"
  | "string"
  | "boolean"
  | "object"
  | "array"
  | "function";

const LITERAL_KINDS: Partial<Record<SyntaxKind, LiteralKind>> = {
  [SyntaxKind.NumericLiteral]: "number",
  [SyntaxKind.StringLiteral]: "string",
  [SyntaxKind.NoSubstitutionTemplateLiteral]: "string",
  [SyntaxKind.TemplateExpression]: "string",
  [SyntaxKind.TrueKeyword]: "boolean",
  [SyntaxKind.FalseKeyword]: "boolean",
  [SyntaxKind.NullKeyword]: "null",
  [SyntaxKind.ObjectLiteralExpression]: "object",
  [SyntaxKind.ArrayLiteralExpression]: "array",
  [SyntaxKind.ArrowFunction]: "function",
  [SyntaxKind.FunctionExpression]: "function",
};

const TYPE_OF: Record<LiteralKind, string> = {
  undefined: "undefined",
  null: "object",
  number: "number",
  string: "string",
  boolean: "boolean",
  object: "object",
  array: "object",
  function: "function",
};

const NUMBER_COMPARISONS: Record<string, (a: number, b: number) => boolean> = {
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  "===": (a, b) => a === b,
  "==": (a, b) => a === b,
  "!==": (a, b) => a !== b,
  "!=": (a, b) => a !== b,
};

const EQUALITIES: Record<string, { strict: boolean; equal: boolean }> = {
  "===": { strict: true, equal: true },
  "!==": { strict: true, equal: false },
  "==": { strict: false, equal: true },
  "!=": { strict: false, equal: false },
};

/** Whether `condition` is true with the call's arguments, or null when they don't settle it. */
export function isTrueWithArguments(
  condition: TsNode,
  substitutions: Substitutions,
): boolean | null {
  const test = peelParens(condition);
  if (!Node.isBinaryExpression(test)) {
    return null;
  }
  return (
    numberComparison(test, substitutions) ??
    nullishCheck(test, substitutions) ??
    typeOfCheck(test, substitutions) ??
    instanceOfCheck(test, substitutions)
  );
}

/** False when the call's arguments make one of a path's tests come out the other way. */
export function pathCanRun(
  conditions: readonly ConditionInfo[],
  substitutions: Substitutions,
): boolean {
  return conditions.every(({ expression, polarity }) => {
    const isTrue =
      expression === null
        ? null
        : isTrueWithArguments(expression, substitutions);
    return isTrue === null || isTrue === (polarity === "positive");
  });
}

/** A parameter becomes what the call passed for it. */
function bound(node: TsNode, substitutions: Substitutions): TsNode {
  const peeled = peelParens(node);
  const passed = Node.isIdentifier(peeled)
    ? substitutions.get(peeled.getText())
    : undefined;
  return passed === undefined ? peeled : peelParens(passed);
}

function literalKindOf(node: TsNode): LiteralKind | null {
  if (Node.isIdentifier(node) && node.getText() === "undefined") {
    return "undefined";
  }
  return LITERAL_KINDS[node.getKind()] ?? null;
}

function numberComparison(
  test: BinaryExpression,
  substitutions: Substitutions,
): boolean | null {
  const compare = NUMBER_COMPARISONS[test.getOperatorToken().getText()];
  if (compare === undefined) {
    return null;
  }
  const left = numberValueOf(bound(test.getLeft(), substitutions), undefined);
  const right = numberValueOf(bound(test.getRight(), substitutions), undefined);
  return left === null || right === null ? null : compare(left, right);
}

// `=== null` and `!== null` stay undecided.
function nullishCheck(
  test: BinaryExpression,
  substitutions: Substitutions,
): boolean | null {
  const equality = EQUALITIES[test.getOperatorToken().getText()];
  if (equality === undefined) {
    return null;
  }
  const sides: [TsNode, TsNode][] = [
    [test.getLeft(), test.getRight()],
    [test.getRight(), test.getLeft()],
  ];
  for (const [written, tested] of sides) {
    const against = literalKindOf(peelParens(written));
    if (against === "undefined" || (against === "null" && !equality.strict)) {
      const kind = literalKindOf(bound(tested, substitutions));
      if (kind === null) {
        return null;
      }
      const nullish = equality.strict
        ? kind === "undefined"
        : kind === "undefined" || kind === "null";
      return nullish === equality.equal;
    }
  }
  return null;
}

function typeOfCheck(
  test: BinaryExpression,
  substitutions: Substitutions,
): boolean | null {
  const equality = EQUALITIES[test.getOperatorToken().getText()];
  if (equality === undefined) {
    return null;
  }
  const sides: [TsNode, TsNode][] = [
    [test.getLeft(), test.getRight()],
    [test.getRight(), test.getLeft()],
  ];
  for (const [typeOf, name] of sides) {
    const operand = peelParens(typeOf);
    const typeName = Node.isTypeOfExpression(operand)
      ? stringValueOf(name, undefined)
      : null;
    if (Node.isTypeOfExpression(operand) && typeName !== null) {
      const kind = literalKindOf(bound(operand.getExpression(), substitutions));
      return kind === null
        ? null
        : (TYPE_OF[kind] === typeName) === equality.equal;
    }
  }
  return null;
}

// `{} instanceof Object` is true, so that class stays undecided.
function instanceOfCheck(
  test: BinaryExpression,
  substitutions: Substitutions,
): boolean | null {
  if (test.getOperatorToken().getKind() !== SyntaxKind.InstanceOfKeyword) {
    return null;
  }
  const kind = literalKindOf(bound(test.getLeft(), substitutions));
  const className = peelParens(test.getRight()).getText();
  return kind === "object" && className !== "Object" ? false : null;
}
