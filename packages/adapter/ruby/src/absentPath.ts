/**
 * Where a missing value goes from a test of it.
 *
 *   raise ArgumentError unless user   # the program doesn't work without it
 *
 * A test helps only when the program goes on without the value. So this
 * looks at the arms a missing value can take and at the statements after
 * them, up to the end of the method. Environment reads and the fields a
 * client reads off a response both ask here. The TypeScript and Python
 * adapters apply the same rule to their own syntax.
 */

import { children, field } from "./ast.js";
import {
  BRANCHES,
  CASE_TYPES,
  conditionOf,
  exitOf,
  firstExit,
  isShownBy,
  STATEMENT_LIST_TYPES,
  type Tested,
  testsInto,
} from "./presence.js";

import type { RbNode } from "./parser.js";

/**
 * Whether the statement that makes this test raises for a missing value.
 * A ternary, an `&&` and an `||` give a value either way, so they don't.
 */
export function raisesWithout(test: RbNode, tested: Tested): boolean {
  if (caseOf(test) !== null) {
    return absentPathRaises(test, tested);
  }
  const statement = test.parent;
  return (
    statement !== null &&
    statement.type !== "conditional" &&
    conditionOf(statement)?.id === test.id &&
    absentPathRaises(statement, tested)
  );
}

/**
 * Whether a missing value can end in a raise from this branch point:
 * some branch a missing value can take raises, or falls through to a
 * raise after the whole statement. For a loop or `&&`, only what runs
 * after the whole expression is checked.
 */
export function absentPathRaises(owner: RbNode, tested: Tested): boolean {
  const cases = caseOf(owner);
  if (cases !== null) {
    return clauseRaises(cases, tested);
  }
  const branches = BRANCHES[owner.type];
  const test = field(owner, "condition");
  if (branches === undefined || test === null || LOOP_TYPES.has(owner.type)) {
    return continuationRaises(owner);
  }
  const arms: (RbNode | null)[] = [];
  if (!isShownBy(test, true, tested)) {
    arms.push(armOf(owner, branches.whenTrue));
  }
  if (!isShownBy(test, false, tested)) {
    arms.push(armOf(owner, branches.whenFalse));
  }
  return arms.some((arm) => armRaises(arm, owner, tested));
}

const LOOP_TYPES = new Set([
  "while",
  "while_modifier",
  "until",
  "until_modifier",
]);

function armOf(owner: RbNode, name: string | undefined): RbNode | null {
  return name === undefined ? null : field(owner, name);
}

/** Whether one branch of a conditional raises, either in the branch or in what runs after the conditional. */
function armRaises(arm: RbNode | null, owner: RbNode, tested: Tested): boolean {
  if (arm?.type === "elsif") {
    return absentPathRaises(arm, tested);
  }
  const exit = arm === null ? null : exitOf(arm);
  return exit === "raise" || (exit === null && continuationRaises(owner));
}

const CLAUSE_TYPES = new Set(["when", "in_clause"]);

/** The `case` that a node is, or is a clause of. */
function caseOf(node: RbNode): RbNode | null {
  if (CASE_TYPES.has(node.type)) {
    return node;
  }
  return CLAUSE_TYPES.has(node.type) ? node.parent : null;
}

/** Whether a clause that a missing value can take raises. With no such clause, the value goes on past the `case`. */
function clauseRaises(cases: RbNode, tested: Tested): boolean {
  const exits = children(cases).flatMap((clause) => {
    const isElse = clause.type === "else";
    const body = isElse ? clause : field(clause, "body");
    if (body === null) {
      return [];
    }
    const passed = isElse ? testsInto(cases, clause) : testsInto(clause, body);
    return passed.some(({ test, outcome }) => isShownBy(test, outcome, tested))
      ? []
      : [exitOf(body)];
  });
  return (
    exits.includes("raise") ||
    ((exits.length === 0 || exits.includes(null)) && continuationRaises(cases))
  );
}

/**
 * Whether the statements after this node, up to the end of the method,
 * reach a `raise` before a `return`, `next` or `break`. A loop or block
 * body that reaches its end returns control to its caller, so the climb
 * stops there, as it does at a method.
 */
export function continuationRaises(from: RbNode): boolean {
  let current = from;
  let parent = current.parent;
  while (parent !== null) {
    if (STATEMENT_LIST_TYPES.has(parent.type)) {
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
  "method",
  "singleton_method",
  "lambda",
  "block",
  "do_block",
  "return",
  ...LOOP_TYPES,
]);
