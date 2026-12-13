// boundConditions.ts: whether a test in a function is true once each of its
// parameters is the argument one call passed, so a helper read for that call
// can leave out what can't run. The terminals README lists the tests decided.

import { Node, SyntaxKind } from "ts-morph";

import { numberValueOf, stringValueOf } from "../discovery/resolveValue.js";
import { peelParens } from "../walk/unwrap.js";

import type {
  BinaryExpression,
  Expression,
  Identifier,
  Node as TsNode,
} from "ts-morph";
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

/** A name in a test, as what the call passed when it is one of the helper's parameters. */
type Bind = (node: TsNode) => TsNode;

/** Whether `condition` in `helper` is true with the call's arguments, or null when they don't settle it. */
export function isTrueWithArguments(
  condition: TsNode,
  substitutions: Substitutions,
  helper: TsNode,
): boolean | null {
  const test = peelParens(condition);
  if (!Node.isBinaryExpression(test)) {
    return null;
  }
  const bind: Bind = (node) => bound(node, substitutions, helper);
  return (
    numberComparison(test, bind) ??
    nullishCheck(test, bind) ??
    typeOfCheck(test, bind) ??
    instanceOfCheck(test, bind)
  );
}

/** False when the call's arguments make one of a path's tests in `helper` come out the other way. */
export function pathCanRun(
  conditions: readonly ConditionInfo[],
  substitutions: Substitutions,
  helper: TsNode,
): boolean {
  return conditions.every(({ expression, polarity }) => {
    const isTrue =
      expression === null
        ? null
        : isTrueWithArguments(expression, substitutions, helper);
    return isTrue === null || isTrue === (polarity === "positive");
  });
}

/**
 * A parameter of the helper becomes what the call passed for it. A name
 * that resolves elsewhere stays, such as a callback's parameter of the
 * same name.
 */
function bound(
  node: TsNode,
  substitutions: Substitutions,
  helper: TsNode,
): TsNode {
  const peeled = peelParens(node);
  const passed =
    Node.isIdentifier(peeled) && isParameterOf(peeled, helper)
      ? substitutions.get(peeled.getText())
      : undefined;
  return passed === undefined ? peeled : peelParens(passed);
}

/** Whether `name` resolves to a parameter of `helper`, or to a name destructured out of one. */
function isParameterOf(name: Identifier, helper: TsNode): boolean {
  return (name.getSymbol()?.getDeclarations() ?? []).some((declaration) => {
    const parameter = Node.isParameterDeclaration(declaration)
      ? declaration
      : declaration.getFirstAncestorByKind(SyntaxKind.Parameter);
    return parameter?.getParent() === helper;
  });
}

function literalKindOf(node: TsNode): LiteralKind | null {
  if (Node.isIdentifier(node) && node.getText() === "undefined") {
    return "undefined";
  }
  return LITERAL_KINDS[node.getKind()] ?? null;
}

function numberComparison(test: BinaryExpression, bind: Bind): boolean | null {
  const compare = NUMBER_COMPARISONS[test.getOperatorToken().getText()];
  if (compare === undefined) {
    return null;
  }
  const left = numberValueOf(bind(test.getLeft()), undefined);
  const right = numberValueOf(bind(test.getRight()), undefined);
  return left === null || right === null ? null : compare(left, right);
}

// `=== null` and `!== null` stay undecided.
function nullishCheck(test: BinaryExpression, bind: Bind): boolean | null {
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
      const kind = literalKindOf(bind(tested));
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

function typeOfCheck(test: BinaryExpression, bind: Bind): boolean | null {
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
      const kind = literalKindOf(bind(operand.getExpression()));
      return kind === null
        ? null
        : (TYPE_OF[kind] === typeName) === equality.equal;
    }
  }
  return null;
}

// `{} instanceof Object` is true, so that class stays undecided.
function instanceOfCheck(test: BinaryExpression, bind: Bind): boolean | null {
  if (test.getOperatorToken().getKind() !== SyntaxKind.InstanceOfKeyword) {
    return null;
  }
  const kind = literalKindOf(bind(test.getLeft()));
  const className = peelParens(test.getRight()).getText();
  return kind === "object" && className !== "Object" ? false : null;
}
