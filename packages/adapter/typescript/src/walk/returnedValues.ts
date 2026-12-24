import { Node, type ReturnStatement, SyntaxKind } from "ts-morph";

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
  return body === undefined || Node.isBlock(body)
    ? returnsOf(fn).flatMap((statement) => statement.getExpression() ?? [])
    : [body];
}

/** Each `return` a function runs itself, with or without a value. */
export function returnsOf(
  fn: FunctionRoot | GetAccessorDeclaration,
): ReturnStatement[] {
  const body = fn.getBody();
  return Node.isBlock(body)
    ? body
        .getDescendantsOfKind(SyntaxKind.ReturnStatement)
        .filter(
          (statement) =>
            statement.getFirstAncestor(
              (at) => at === fn || isFunctionRoot(at),
            ) === fn,
        )
    : [];
}
