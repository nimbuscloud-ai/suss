/** The values an expression such as `dev ? a : b` picks between. */

import { Node, SyntaxKind } from "ts-morph";

/** Which operands an operator may give. The left of `dev && rule` is only the result when it counts as false. */
const PICKS: Partial<Record<SyntaxKind, "both" | "right">> = {
  [SyntaxKind.AmpersandAmpersandToken]: "right",
  [SyntaxKind.BarBarToken]: "both",
  [SyntaxKind.QuestionQuestionToken]: "both",
};

/** Both arms of a conditional, or the operands of `&&`, `||` and `??` that may be the result. Null for any other expression. */
export function pickedValues(expression: Node): Node[] | null {
  if (Node.isConditionalExpression(expression)) {
    return [expression.getWhenTrue(), expression.getWhenFalse()];
  }
  const picks = Node.isBinaryExpression(expression)
    ? PICKS[expression.getOperatorToken().getKind()]
    : undefined;
  if (picks === undefined || !Node.isBinaryExpression(expression)) {
    return null;
  }
  return picks === "right"
    ? [expression.getRight()]
    : [expression.getLeft(), expression.getRight()];
}
