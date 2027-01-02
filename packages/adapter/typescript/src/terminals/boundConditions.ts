// boundConditions.ts: whether a test in a function is true once each of its
// parameters is the argument one call passed, so a helper read for that call
// can leave out what can't run. The terminals README lists the tests decided.

import { Node, SyntaxKind } from "ts-morph";

import {
  numberValueOf,
  scalarValueOf,
  stringValueOf,
  valueWrittenAt,
  writtenInObject,
} from "../discovery/resolveValue.js";
import { passedFor } from "../helperArguments.js";
import { caseArmOf } from "../paths/caseArms.js";
import { peelParens, peelSyntax } from "../walk/unwrap.js";

import type {
  BinaryExpression,
  CaseClause,
  ObjectLiteralExpression,
  Node as TsNode,
} from "ts-morph";
import type { ConditionInfo } from "../conditions.js";
import type { Substitutions } from "../helperArguments.js";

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

const UNDEFINED_VALUE = Symbol("undefined-value");
const MAX_BOUND_DEPTH = 8;

type BoundResult = TsNode | typeof UNDEFINED_VALUE;

/** A name or property access in a test, resolved through the call's arguments. */
type Bind = (node: TsNode) => BoundResult;

/** Whether `condition` in the helper is true with the call's arguments, or null when they don't settle it. */
export function isTrueWithArguments(
  condition: TsNode,
  substitutions: Substitutions,
): boolean | null {
  const bind: Bind = (node) => bound(node, substitutions);
  if (Node.isCaseClause(condition)) {
    return caseArmMatch(condition, bind);
  }
  const test = peelSyntax(condition);
  if (
    Node.isPrefixUnaryExpression(test) &&
    test.getOperatorToken() === SyntaxKind.ExclamationToken
  ) {
    const inner = isTrueWithArguments(test.getOperand(), substitutions);
    return inner === null ? null : !inner;
  }
  if (!Node.isBinaryExpression(test)) {
    return null;
  }
  const operatorKind = test.getOperatorToken().getKind();
  if (operatorKind === SyntaxKind.AmpersandAmpersandToken) {
    const left = isTrueWithArguments(test.getLeft(), substitutions);
    if (left === false) {
      return false;
    }
    const right = isTrueWithArguments(test.getRight(), substitutions);
    if (right === false) {
      return false;
    }
    return left === true && right === true ? true : null;
  }
  if (operatorKind === SyntaxKind.BarBarToken) {
    const left = isTrueWithArguments(test.getLeft(), substitutions);
    if (left === true) {
      return true;
    }
    const right = isTrueWithArguments(test.getRight(), substitutions);
    if (right === true) {
      return true;
    }
    return left === false && right === false ? false : null;
  }
  if (operatorKind === SyntaxKind.InKeyword) {
    return inCheck(test, bind);
  }
  return (
    numberComparison(test, bind) ??
    equalityCheck(test, bind) ??
    nullishCheck(test, bind) ??
    typeOfCheck(test, bind) ??
    instanceOfCheck(test, bind)
  );
}

/** False when the call's arguments make one of a path's tests in the helper come out the other way. */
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

/** True when the call's arguments already settle this condition to hold on the branch. */
export function conditionSettledToTrue(
  info: ConditionInfo,
  substitutions: Substitutions,
): boolean {
  if (info.expression === null) {
    return false;
  }
  const isTrue = isTrueWithArguments(info.expression, substitutions);
  return isTrue !== null && isTrue === (info.polarity === "positive");
}

function caseArmMatch(clause: CaseClause, bind: Bind): boolean | null {
  const arm = caseArmOf(clause);
  if (arm === null) {
    return null;
  }
  let sawUndecided = false;
  for (const label of arm.labels) {
    const matched = strictValueEquality(bind(arm.subject), bind(label));
    if (matched === true) {
      return true;
    }
    if (matched === null) {
      sawUndecided = true;
    }
  }
  return sawUndecided ? null : false;
}

function bound(
  node: TsNode,
  substitutions: Substitutions,
  depth = 0,
): BoundResult {
  const peeled = peelSyntax(node);
  if (depth >= MAX_BOUND_DEPTH) {
    return peeled;
  }
  if (Node.isIdentifier(peeled) || Node.isShorthandPropertyAssignment(peeled)) {
    const passed = passedFor(peeled, substitutions);
    return passed === undefined
      ? peeled
      : bound(passed, substitutions, depth + 1);
  }
  const access = propertyKeyOfAccess(peeled);
  if (access !== null) {
    const target = bound(access.object, substitutions, depth + 1);
    if (target !== UNDEFINED_VALUE && Node.isObjectLiteralExpression(target)) {
      const written = valueWrittenAt(target, [access.key]);
      if (written !== null) {
        return bound(written, substitutions, depth + 1);
      }
      if (!hasSpreadOrComputed(target) && !(access.key in Object.prototype)) {
        return UNDEFINED_VALUE;
      }
    }
  }
  return peeled;
}

function propertyKeyOfAccess(
  node: TsNode,
): { object: TsNode; key: string } | null {
  if (Node.isPropertyAccessExpression(node)) {
    return { object: node.getExpression(), key: node.getName() };
  }
  if (Node.isElementAccessExpression(node)) {
    const arg = node.getArgumentExpression();
    const key = arg === undefined ? null : stringValueOf(arg, undefined);
    if (key !== null) {
      return { object: node.getExpression(), key };
    }
  }
  return null;
}

function hasSpreadOrComputed(object: ObjectLiteralExpression): boolean {
  const { spreads, properties } = writtenInObject(object);
  if (spreads.length > 0) {
    return true;
  }
  return properties.some((prop) => {
    const name =
      Node.isPropertyAssignment(prop) || Node.isMethodDeclaration(prop)
        ? prop.getNameNode()
        : null;
    return name !== null && Node.isComputedPropertyName(name);
  });
}

function literalKindOf(node: BoundResult): LiteralKind | null {
  if (node === UNDEFINED_VALUE) {
    return "undefined";
  }
  if (Node.isIdentifier(node) && node.getText() === "undefined") {
    return "undefined";
  }
  return LITERAL_KINDS[node.getKind()] ?? null;
}

type PrimitiveScalar = string | number | boolean | null | undefined;

function scalarLiteralOf(node: BoundResult): { value: PrimitiveScalar } | null {
  if (node === UNDEFINED_VALUE) {
    return { value: undefined };
  }
  if (Node.isIdentifier(node) && node.getText() === "undefined") {
    return { value: undefined };
  }
  if (Node.isNullLiteral(node)) {
    return { value: null };
  }
  const value = scalarValueOf(node, undefined);
  return value === null ? null : { value };
}

function strictValueEquality(
  left: BoundResult,
  right: BoundResult,
): boolean | null {
  const lScalar = scalarLiteralOf(left);
  const rScalar = scalarLiteralOf(right);
  if (lScalar !== null && rScalar !== null) {
    return lScalar.value === rScalar.value;
  }
  const lKind = literalKindOf(left);
  const rKind = literalKindOf(right);
  if (lKind !== null && rKind !== null && lKind !== rKind) {
    return false;
  }
  return null;
}

function numberComparison(test: BinaryExpression, bind: Bind): boolean | null {
  const compare = NUMBER_COMPARISONS[test.getOperatorToken().getText()];
  if (compare === undefined) {
    return null;
  }
  const left = boundNumber(bind(test.getLeft()));
  const right = boundNumber(bind(test.getRight()));
  return left === null || right === null ? null : compare(left, right);
}

function boundNumber(node: BoundResult): number | null {
  return node === UNDEFINED_VALUE ? null : numberValueOf(node, undefined);
}

function equalityCheck(test: BinaryExpression, bind: Bind): boolean | null {
  const equality = EQUALITIES[test.getOperatorToken().getText()];
  if (equality === undefined) {
    return null;
  }
  const left = bind(test.getLeft());
  const right = bind(test.getRight());
  if (equality.strict) {
    const strict = strictValueEquality(left, right);
    return strict === null ? null : strict === equality.equal;
  }
  const lScalar = scalarLiteralOf(left);
  const rScalar = scalarLiteralOf(right);
  if (lScalar !== null && rScalar !== null) {
    // biome-ignore lint/suspicious/noDoubleEquals: evaluates JS `==` between literal primitives
    return (lScalar.value == rScalar.value) === equality.equal;
  }
  const lKind = literalKindOf(left);
  const rKind = literalKindOf(right);
  if (
    (lKind === "null" || lKind === "undefined") &&
    (rKind === "object" || rKind === "array" || rKind === "function")
  ) {
    return false === equality.equal;
  }
  if (
    (rKind === "null" || rKind === "undefined") &&
    (lKind === "object" || lKind === "array" || lKind === "function")
  ) {
    return false === equality.equal;
  }
  return null;
}

// `=== null` and `!== null` stay undecided when not comparing literal values.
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
    const resolvedName = bind(name);
    const typeName =
      Node.isTypeOfExpression(operand) && resolvedName !== UNDEFINED_VALUE
        ? stringValueOf(resolvedName, undefined)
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

function inCheck(test: BinaryExpression, bind: Bind): boolean | null {
  const left = bind(test.getLeft());
  const key = left === UNDEFINED_VALUE ? null : stringValueOf(left, undefined);
  if (key === null) {
    return null;
  }
  const right = bind(test.getRight());
  if (right === UNDEFINED_VALUE || !Node.isObjectLiteralExpression(right)) {
    return null;
  }
  if (valueWrittenAt(right, [key]) !== null) {
    return true;
  }
  if (!hasSpreadOrComputed(right) && !(key in Object.prototype)) {
    return false;
  }
  return null;
}
