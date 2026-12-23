/** `a || b` and `a ?? b`, where the value is one side or the other. */

import { type BinaryExpression, Node, SyntaxKind } from "ts-morph";

export function isFallback(node: Node | undefined): node is BinaryExpression {
  if (!Node.isBinaryExpression(node)) {
    return false;
  }
  const operator = node.getOperatorToken().getKind();
  return (
    operator === SyntaxKind.BarBarToken ||
    operator === SyntaxKind.QuestionQuestionToken
  );
}
