/**
 * Whether a variable declared without a value may still be undefined where
 * a name reads it, as `ok` is in `let ok; if (admin) { ok = true; } return
 * ok;`. The store lists what is written to a variable and leaves this
 * start out, so a reader that needs every value it can have asks here.
 *
 * It goes by how the statements are nested. A write is sure to run when it
 * is earlier in a list of statements around the read, or in both branches
 * of an `if` there. Two tests that rule each other out aren't compared,
 * and a write in a loop or a `switch` never counts as sure.
 */

import { Node, SyntaxKind } from "ts-morph";

import { writeNodesOf } from "../facts/assignments.js";
import { peelSyntax } from "../walk/unwrap.js";

import type { VariableDeclaration } from "ts-morph";

export function mayBeUnset(name: Node): boolean {
  if (!Node.isIdentifier(name)) {
    return false;
  }
  const declaration = name
    .getSymbol()
    ?.getDeclarations()
    .find(Node.isVariableDeclaration);
  return (
    declaration !== undefined &&
    startsUnset(declaration) &&
    !isSetBefore(name, new Set(writeNodesOf(declaration)))
  );
}

/** A loop or a `catch` gives its variable a value, and so does whatever a `declare` describes. */
function startsUnset(declaration: VariableDeclaration): boolean {
  const statement = declaration.getVariableStatement();
  return (
    declaration.getInitializer() === undefined &&
    statement !== undefined &&
    !statement.isAmbient()
  );
}

function isSetBefore(read: Node, writes: ReadonlySet<Node>): boolean {
  return read.getAncestors().some((around, at, all) => {
    const inside = at === 0 ? read : all[at - 1];
    const list = Node.isStatemented(around) ? around.getStatements() : [];
    const before = list.findIndex((statement) => statement === inside);
    return list
      .slice(0, Math.max(before, 0))
      .some((statement) => isSureToSet(statement, writes));
  });
}

/** Whether nothing gets past the statement without a write. */
function isSureToSet(
  statement: Node | undefined,
  writes: ReadonlySet<Node>,
): boolean {
  if (Node.isReturnStatement(statement) || Node.isThrowStatement(statement)) {
    return true;
  }

  if (Node.isBlock(statement)) {
    return statement.getStatements().some((one) => isSureToSet(one, writes));
  }

  if (Node.isIfStatement(statement)) {
    return (
      isSureToSet(statement.getThenStatement(), writes) &&
      isSureToSet(statement.getElseStatement(), writes)
    );
  }

  if (Node.isTryStatement(statement)) {
    const handler = statement.getCatchClause();
    return (
      isSureToSet(statement.getFinallyBlock(), writes) ||
      (isSureToSet(statement.getTryBlock(), writes) &&
        (handler === undefined || isSureToSet(handler.getBlock(), writes)))
    );
  }

  if (!Node.isExpressionStatement(statement)) {
    return false;
  }
  const written = peelSyntax(statement.getExpression());
  return writes.has(written) && !keepsUndefined(written);
}

/** `ok &&= value` leaves an undefined `ok` as it is. */
function keepsUndefined(write: Node): boolean {
  return (
    Node.isBinaryExpression(write) &&
    write.getOperatorToken().getKind() ===
      SyntaxKind.AmpersandAmpersandEqualsToken
  );
}
