/**
 * Where a missing value goes from a test of it.
 *
 *   if not user:
 *       raise ValueError("no user")   # the program doesn't work without it
 *
 * A test helps only when the program goes on without the value. So this
 * looks at the arms a missing value can take and at the statements after
 * them, up to the end of the function. Environment reads and the fields a
 * client reads off a response both ask here. The TypeScript and Ruby
 * adapters apply the same rule to their own syntax.
 */

import { children, field, fields } from "./ast.js";
import {
  conditionOf,
  exitOf,
  firstExit,
  isShownBy,
  type Tested,
  testsInto,
} from "./presence.js";

import type { PyNode } from "./parser.js";

/**
 * Whether the statement that makes this test raises for a missing value.
 * A conditional expression, an `and` and an `or` give a value either way,
 * so they don't.
 */
export function raisesWithout(test: PyNode, tested: Tested): boolean {
  if (matchOf(test) !== null) {
    return absentPathRaises(test, tested);
  }
  const statement = test.parent;
  if (statement === null || statement.type === "conditional_expression") {
    return false;
  }
  return (
    statement.type === "assert_statement" ||
    (conditionOf(statement)?.id === test.id &&
      absentPathRaises(statement, tested))
  );
}

/**
 * Whether a missing value can end in a raise once it reaches this
 * branch point. For an `if`, an `elif` or a `match`, that is any branch a
 * missing value can take which raises, or falls through to a raise after
 * the whole statement. For a conditional expression, a loop or `and`, it
 * is what runs after the whole expression.
 */
export function absentPathRaises(owner: PyNode, tested: Tested): boolean {
  const match = matchOf(owner);
  if (match !== null) {
    return caseRaises(match, tested);
  }
  const test = field(owner, "condition");
  const statement = owner.type === "elif_clause" ? owner.parent : owner;
  if (
    (owner.type !== "if_statement" && owner.type !== "elif_clause") ||
    test === null ||
    statement === null
  ) {
    return continuationRaises(owner);
  }
  const arms: (PyNode | null)[] = [];
  if (!isShownBy(test, true, tested)) {
    arms.push(field(owner, "consequence"));
  }
  if (!isShownBy(test, false, tested)) {
    arms.push(alternativeAfter(statement, owner));
  }
  return arms.some((arm) => armRaises(arm, statement, tested));
}

/** The `elif` or `else` that runs when this clause's test fails, or null when the `if` falls through. */
function alternativeAfter(statement: PyNode, clause: PyNode): PyNode | null {
  const alternatives = fields(statement, "alternative");
  const at = alternatives.findIndex((one) => one.id === clause.id);
  return alternatives[at + 1] ?? null;
}

/** Whether one branch of an `if` raises, itself or in what runs after the `if`. */
function armRaises(
  arm: PyNode | null,
  statement: PyNode,
  tested: Tested,
): boolean {
  if (arm?.type === "elif_clause") {
    return absentPathRaises(arm, tested);
  }
  const body = arm?.type === "else_clause" ? field(arm, "body") : arm;
  const exit = body === null || body === undefined ? null : exitOf(body);
  return exit === "raise" || (exit === null && continuationRaises(statement));
}

/** The `match` that a node is, or is a case of. */
function matchOf(node: PyNode): PyNode | null {
  if (node.type === "match_statement") {
    return node;
  }
  return node.type === "case_clause" ? (node.parent?.parent ?? null) : null;
}

/** Whether a case that a missing value can take raises. With no such case, the value goes on past the `match`. */
function caseRaises(match: PyNode, tested: Tested): boolean {
  const exits = children(field(match, "body")).flatMap((clause) => {
    const body = field(clause, "consequence");
    const isShown =
      body === null ||
      testsInto(clause, body).some((passed) =>
        isShownBy(passed.test, passed.outcome, tested),
      );
    return isShown ? [] : [exitOf(body)];
  });
  return (
    exits.includes("raise") ||
    ((exits.length === 0 || exits.includes(null)) && continuationRaises(match))
  );
}

/**
 * Whether the statements that run after this node, up to the end of the
 * function, reach a `raise` before a `return`, `continue` or `break`.
 * A loop body that falls off its end goes round again, so the climb
 * stops at a loop as it does at a function.
 */
export function continuationRaises(from: PyNode): boolean {
  let current = from;
  let parent = current.parent;
  while (parent !== null) {
    if (parent.type === "block" || parent.type === "module") {
      const statements = children(parent);
      const at = statements.findIndex((one) => one.id === current.id);
      const exit = firstExit(statements.slice(at + 1));
      if (exit !== null) {
        return exit === "raise";
      }
    }
    if (PATH_END_TYPES.has(parent.type)) {
      return false;
    }
    current = parent;
    parent = current.parent;
  }
  return false;
}

const PATH_END_TYPES = new Set([
  "function_definition",
  "lambda",
  "class_definition",
  "while_statement",
  "for_statement",
  "return_statement",
]);
