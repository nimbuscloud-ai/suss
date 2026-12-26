/**
 * absentPath.ts: where a missing value goes from a test of it.
 *
 *   if (!x) {
 *     throw new Error("no x");   // the program doesn't work without x
 *   }
 *
 * A test helps only when the program goes on without the value. So this
 * looks at the arms a missing value can take and at the statements after
 * them, up to the end of the function. Environment reads and the fields a
 * client reads off a response both ask here.
 */

import { Node, SyntaxKind } from "ts-morph";

import { isFunctionRoot } from "../discovery/shared.js";
import {
  conditionOf,
  exitOf,
  firstExit,
  isShownBy,
  type Tested,
  testsInto,
} from "./presence.js";

import type { Statement, SwitchStatement } from "ts-morph";

/**
 * Whether the statement that makes this test throws for a missing value.
 * A ternary, an `&&` and an `||` give a value either way, so they don't.
 */
export function throwsWithout(test: Node, tested: Tested): boolean {
  if (Node.isCaseClause(test)) {
    return absentPathThrows(test, tested);
  }
  const statement = test.getParent();
  return (
    statement !== undefined &&
    !Node.isConditionalExpression(statement) &&
    (Node.isSwitchStatement(statement) || conditionOf(statement) === test) &&
    absentPathThrows(statement, tested)
  );
}

/**
 * Whether a missing value can end in a throw once it reaches this
 * branch point. For an `if` or a `switch`, that is any branch a missing
 * value can take which throws, or falls through to a throw after the
 * whole statement. For a ternary, a loop or `&&`, it is what runs after
 * the whole expression.
 */
export function absentPathThrows(owner: Node, tested: Tested): boolean {
  const cases = switchOf(owner);
  if (cases !== null) {
    return clauseThrows(cases, tested);
  }
  if (!Node.isIfStatement(owner)) {
    return continuationThrows(owner);
  }
  const test = owner.getExpression();
  const arms: (Node | undefined)[] = [];
  if (!isShownBy(test, true, tested)) {
    arms.push(owner.getThenStatement());
  }
  if (!isShownBy(test, false, tested)) {
    arms.push(owner.getElseStatement());
  }
  return arms.some((arm) => armThrows(arm, owner, tested));
}

/** Whether one branch of an `if` throws, itself or in what runs after the `if`. */
function armThrows(
  arm: Node | undefined,
  owner: Node,
  tested: Tested,
): boolean {
  if (arm !== undefined && Node.isIfStatement(arm)) {
    return absentPathThrows(arm, tested);
  }
  const exit = arm === undefined ? null : exitOf(arm);
  return exit === "throw" || (exit === null && continuationThrows(owner));
}

/** The `switch` that a node is, or is a clause of. */
function switchOf(node: Node): SwitchStatement | null {
  if (Node.isSwitchStatement(node)) {
    return node;
  }
  return Node.isCaseClause(node) || Node.isDefaultClause(node)
    ? (node.getFirstAncestorByKind(SyntaxKind.SwitchStatement) ?? null)
    : null;
}

/** Whether a clause that a missing value can take throws. A clause with no exit goes on into the next one. */
function clauseThrows(statement: SwitchStatement, tested: Tested): boolean {
  const clauses = statement.getClauses();
  const exits = clauses.flatMap((clause, at) =>
    testsInto(clause, clause).some((passed) =>
      isShownBy(passed.test, passed.outcome, tested),
    )
      ? []
      : [firstExit(clauses.slice(at).flatMap((one) => one.getStatements()))],
  );
  return (
    exits.includes("throw") ||
    ((exits.length === 0 || exits.includes(null)) &&
      continuationThrows(statement))
  );
}

/**
 * Whether the statements that run after this node, up to the end of the
 * function, reach a `throw` before a `return`, `continue` or `break`.
 * A loop body that falls off its end goes round again, so the climb
 * stops at a loop as it does at a function.
 */
export function continuationThrows(from: Node): boolean {
  let current = from;
  let parent = current.getParent();
  while (parent !== undefined) {
    if (Node.isBlock(parent) || Node.isSourceFile(parent)) {
      const statements = parent.getStatements();
      const after = statements.slice(
        statements.indexOf(current as Statement) + 1,
      );
      const exit = firstExit(after);
      if (exit !== null) {
        return exit === "throw";
      }
    }
    if (endsThePath(parent)) {
      return false;
    }
    current = parent;
    parent = current.getParent();
  }
  return false;
}

function endsThePath(node: Node): boolean {
  return (
    isFunctionRoot(node) ||
    Node.isIterationStatement(node) ||
    Node.isReturnStatement(node)
  );
}
