import { Node, SyntaxKind } from "ts-morph";

import { isFunctionRoot } from "../discovery/shared.js";

import type { GetAccessorDeclaration } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";

/**
 * Every value a function returns: an arrow's expression body, or what
 * each `return` in its body gives back, not counting those of a function
 * written inside it.
 */
export function returnedValues(
  fn: FunctionRoot | GetAccessorDeclaration,
): Node[] {
  const body = fn.getBody();
  if (body === undefined) {
    return [];
  }

  if (!Node.isBlock(body)) {
    return [body];
  }
  return body
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter(
      (statement) =>
        statement.getFirstAncestor((at) => at === fn || isFunctionRoot(at)) ===
        fn,
    )
    .flatMap((statement) => statement.getExpression() ?? []);
}
