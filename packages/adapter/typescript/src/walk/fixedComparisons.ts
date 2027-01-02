/**
 * How TypeScript writes a comparison with fixed values: `x === "a"`,
 * `["a", "b"].includes(x)` and `new Set(["a"]).has(x)`. The shared rule
 * works out which way each comes out when `x` is missing.
 */

import { type Expression, Node } from "ts-morph";

import { eitherWayRound } from "@suss/extractor";

import { caseArmOf } from "../paths/caseArms.js";
import { symbolBehind } from "../resolve/functionBehind.js";
import { writesUndefined } from "./undefinedValue.js";
import { peelSyntax } from "./unwrap.js";

import type {
  ComparisonReading,
  FixedComparison,
  FixedValue,
} from "@suss/extractor";

type Is = (expression: Node) => boolean;

/** How TypeScript compares the value that `is` picks. */
export const comparisonsOf = (is: Is): ComparisonReading<Node> => ({
  comparisonsAt,
  fixedValue,
  whenMissing: (node) => (staysMissing(node, is) ? null : undefined),
});

/** `x?.trim()` is undefined whenever `x` is, and `x.trim()` throws. */
function staysMissing(node: Node, is: Is): boolean {
  const value = peelSyntax(node);
  return is(value) || isSkipped(value, is);
}

/** Whether a `?.` skips this link. It skips the rest of its chain too, which parentheses end: `(x?.a).b` throws. */
function isSkipped(link: Node, is: Is): boolean {
  if (Node.isNonNullExpression(link)) {
    return isSkipped(link.getExpression(), is);
  }
  if (
    !Node.isPropertyAccessExpression(link) &&
    !Node.isElementAccessExpression(link) &&
    !Node.isCallExpression(link)
  ) {
    return false;
  }
  return link.hasQuestionDotToken()
    ? staysMissing(link.getExpression(), is)
    : isSkipped(link.getExpression(), is);
}

const EQUALITIES: Readonly<Record<string, boolean>> = {
  "===": true,
  "==": true,
  "!==": false,
  "!=": false,
};

function comparisonsAt(node: Node): FixedComparison<Node>[] {
  if (Node.isBinaryExpression(node)) {
    const whenEqual = EQUALITIES[node.getOperatorToken().getText()];
    return whenEqual === undefined
      ? []
      : eitherWayRound<Node>(node.getLeft(), node.getRight(), whenEqual);
  }
  if (Node.isCaseClause(node)) {
    const arm = caseArmOf(node);
    return arm === null
      ? []
      : [{ value: arm.subject, fixed: arm.labels, whenEqual: true }];
  }
  if (!Node.isCallExpression(node)) {
    return [];
  }
  const callee = node.getExpression();
  const [value] = node.getArguments();
  if (!Node.isPropertyAccessExpression(callee) || value === undefined) {
    return [];
  }
  const fixed = listedIn(callee.getExpression(), callee.getName());
  return fixed === null ? [] : [{ value, fixed, whenEqual: true }];
}

/** The values of a written-out list that `includes` or `has` looks in. */
function listedIn(receiver: Node, method: string): Expression[] | null {
  const list = writtenAt(receiver);
  if (method === "includes" && Node.isArrayLiteralExpression(list)) {
    return list.getElements();
  }
  if (
    method !== "has" ||
    !Node.isNewExpression(list) ||
    list.getExpression().getText() !== "Set"
  ) {
    return null;
  }
  const [only] = list.getArguments();
  const values = only === undefined ? undefined : writtenAt(only);
  return Node.isArrayLiteralExpression(values) ? values.getElements() : null;
}

function fixedValue(node: Node): FixedValue | undefined {
  const written = writtenAt(node);
  if (writesUndefined(written)) {
    return null;
  }
  return Node.isStringLiteral(written) ||
    Node.isNoSubstitutionTemplateLiteral(written) ||
    Node.isNumericLiteral(written) ||
    Node.isTrueLiteral(written) ||
    Node.isFalseLiteral(written)
    ? written.getLiteralValue()
    : undefined;
}

/** The expression, or what the `const` it is the name of was declared as. */
function writtenAt(node: Node): Node {
  const peeled = peelSyntax(node);
  return peelSyntax(constantBehind(peeled) ?? peeled);
}

/** What a `const` was declared as, when the expression is its name. */
export function constantBehind(expression: Node): Expression | null {
  if (!Node.isIdentifier(expression)) {
    return null;
  }
  const declaration = symbolBehind(expression)?.getValueDeclaration();
  return Node.isVariableDeclaration(declaration) &&
    declaration.getVariableStatement()?.getDeclarationKind() === "const" &&
    Node.isIdentifier(declaration.getNameNode())
    ? (declaration.getInitializer() ?? null)
    : null;
}
