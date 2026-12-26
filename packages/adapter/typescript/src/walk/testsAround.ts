/**
 * testsAround.ts: the tests written around a node or inside it, for a
 * pass that asks what an outcome may depend on.
 *
 * It lists too many rather than too few. `if (a) { continue; }` in a loop
 * counts for every line of the loop, also the ones above it, since the
 * loop comes round again.
 */

import { Node, SyntaxKind } from "ts-morph";

import { isFunctionRoot } from "../discovery/shared.js";

import type { Expression } from "ts-morph";

/** What may decide whether a node runs, out to `func`, the function it's written in. */
export function testsAround(node: Node, func: Node): Expression[] {
  const tests: Expression[] = [];
  let at = node.getParent();
  while (at !== undefined && at !== func) {
    // A `continue` or a `return` elsewhere in a loop or a callback decides too.
    const mayLeave = Node.isIterationStatement(at) || isFunctionRoot(at);
    tests.push(...(mayLeave ? testsIn(at) : testOf(at)));
    at = at.getParent();
  }
  return tests;
}

/** Every test a node makes, or that something inside it makes. */
export function testsIn(node: Node): Expression[] {
  return [node, ...node.getDescendants()].flatMap(testOf);
}

/** Whether `node` is in what its own statement, or an expression in it, tests before it goes on. */
export function isInTest(node: Node): boolean {
  let inner = node;
  let outer = node.getParent();
  while (outer !== undefined && !Node.isStatement(inner)) {
    if (testOf(outer).some((test) => test === inner)) {
      return true;
    }

    inner = outer;
    outer = outer.getParent();
  }

  return false;
}

const SHORT_CIRCUITS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
]);

/** What a statement or an expression tests before it goes on to its parts. */
function testOf(node: Node): Expression[] {
  if (Node.isConditionalExpression(node)) {
    return [node.getCondition()];
  }
  if (Node.isForStatement(node)) {
    return [node.getCondition()].filter((one) => one !== undefined);
  }
  if (Node.isBinaryExpression(node)) {
    const operator = node.getOperatorToken().getKind();
    return SHORT_CIRCUITS.has(operator) ? [node.getLeft()] : [];
  }
  return Node.isIfStatement(node) ||
    Node.isSwitchStatement(node) ||
    Node.isCaseClause(node) ||
    Node.isWhileStatement(node) ||
    Node.isDoStatement(node)
    ? [node.getExpression()]
    : [];
}
