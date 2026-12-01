/**
 * The names a statement uses in a way that may change the container
 * behind them, or give it to something that could change it later. An
 * empty list or dict is false in Python, so a condition on one depends
 * on everything that ever had hold of it.
 *
 * The evaluator follows only a list, dict or tuple literal, never an
 * instance, so a use is safe when Python's own list, dict and tuple
 * neither change nor pass themselves on. Every use this file doesn't
 * list as safe counts as doing both. DESIGN.md has the reason for each.
 */

import { allChildren, children, field } from "../ast.js";
import { parameterShapes } from "../facts/values.js";
import { enclosingRoot, isWritten } from "./nameWrites.js";

import type { PyNode } from "../parser.js";

/** Parts of a compound statement whose statements the evaluator asks about one by one. */
const OWN_STATEMENTS = new Set([
  "block",
  "elif_clause",
  "else_clause",
  "except_clause",
  "except_group_clause",
]);

/** Code that may run long after the statement it is written in. */
const RUN_LATER = new Set([
  "function_definition",
  "lambda",
  "generator_expression",
]);

const LOOPS = new Set(["for_statement", "while_statement"]);

const CONDITION_HOLDERS = new Set([
  "if_statement",
  "elif_clause",
  "while_statement",
]);

/** Literals whose class is Python's own. Comparing with one can't run the project's code. */
const BUILT_IN_LITERALS = new Set([
  "none",
  "true",
  "false",
  "integer",
  "float",
  "string",
  "concatenated_string",
  "list",
  "dictionary",
  "tuple",
  "set",
]);

/** `escapingNames` for Python's sound lowering, which remembers what it read of each statement and function. */
export function containerUses(): (stmt: PyNode) => readonly string[] {
  const byStatement = new Map<number, readonly string[]>();
  const usedLaterByRoot = new Map<number, ReadonlyMap<string, number>>();

  const usedLaterIn = (root: PyNode): ReadonlyMap<string, number> => {
    let uses = usedLaterByRoot.get(root.id);
    if (uses === undefined) {
      uses = usedByLaterCode(root);
      usedLaterByRoot.set(root.id, uses);
    }
    return uses;
  };

  return (stmt) => {
    let names = byStatement.get(stmt.id);
    if (names === undefined) {
      const bound = nameBoundBy(stmt);
      names = [
        ...namesHandedOn(stmt),
        ...(bound !== null && isUsedLater(bound, stmt, usedLaterIn)
          ? [bound.text]
          : []),
      ];
      byStatement.set(stmt.id, names);
    }
    return names;
  };
}

/** The names a statement's head uses in any way that isn't safe. */
function namesHandedOn(stmt: PyNode): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: PyNode, outOfOrder: boolean): void => {
    if (node.type === "identifier") {
      if (isUse(node) && !leavesContainerAlone(node, outOfOrder)) {
        names.add(node.text);
      }
      return;
    }
    const inside =
      outOfOrder || RUN_LATER.has(node.type) || node.type === "finally_clause";
    for (const child of children(node)) {
      visit(child, inside);
    }
  };
  const runsLater = RUN_LATER.has(stmt.type);
  for (const part of children(stmt)) {
    if (runsLater || !OWN_STATEMENTS.has(part.type)) {
      visit(part, runsLater);
    }
  }
  return names;
}

/** The names that code in `root` which runs later uses in a way that isn't safe, with where the first such code starts. */
function usedByLaterCode(root: PyNode): ReadonlyMap<string, number> {
  const uses = new Map<string, number>();
  const visit = (node: PyNode, code: PyNode | null): void => {
    const within = code ?? (RUN_LATER.has(node.type) ? node : null);
    if (
      within !== null &&
      node.type === "identifier" &&
      !uses.has(node.text) &&
      isUse(node) &&
      !leavesContainerAlone(node, true)
    ) {
      uses.set(node.text, within.startIndex);
    }
    for (const child of children(node)) {
      visit(child, within);
    }
  };
  for (const part of children(root)) {
    visit(part, null);
  }
  return uses;
}

/** The name a plain assignment binds. */
function nameBoundBy(stmt: PyNode): PyNode | null {
  const assignment =
    stmt.type === "expression_statement" ? children(stmt)[0] : undefined;
  const target =
    assignment?.type === "assignment" ? field(assignment, "left") : null;
  return target?.type === "identifier" ? target : null;
}

/**
 * Whether code written before the binding, or in a loop the binding is
 * in, uses the name later. That code reads the name when it runs, so it
 * reaches a container bound after it was written.
 */
function isUsedLater(
  name: PyNode,
  stmt: PyNode,
  usedLaterIn: (root: PyNode) => ReadonlyMap<string, number>,
): boolean {
  const root = enclosingRoot(stmt);
  const written = root === null ? undefined : usedLaterIn(root).get(name.text);
  if (root === null || written === undefined) {
    return false;
  }
  return written < (outermostLoop(stmt, root)?.endIndex ?? stmt.startIndex);
}

function outermostLoop(node: PyNode, root: PyNode): PyNode | null {
  let loop: PyNode | null = null;
  let current = node.parent;
  while (current !== null && current.id !== root.id) {
    if (LOOPS.has(current.type)) {
      loop = current;
    }
    current = current.parent;
  }
  return loop;
}

/** Whether an identifier reads the name it spells, rather than spelling an attribute, a keyword or an assignment's target. */
function isUse(id: PyNode): boolean {
  const parent = id.parent;
  if (parent?.type === "attribute") {
    return field(parent, "attribute")?.id !== id.id;
  }
  if (parent?.type === "keyword_argument") {
    return field(parent, "name")?.id !== id.id;
  }
  return !(
    parent?.type === "assignment" && field(parent, "left")?.id === id.id
  );
}

/** Whether a use can neither change the container nor give it to something that could. */
function leavesContainerAlone(id: PyNode, outOfOrder: boolean): boolean {
  const use = withoutParentheses(id);
  return (
    isOnlyTested(use) ||
    isReadAtAKey(use) ||
    isTakenApart(use) ||
    isComparedSafely(use) ||
    isFormatted(use) ||
    (!outOfOrder && (isReturnedLocal(id) || isPassedToARunCall(use)))
  );
}

function withoutParentheses(node: PyNode): PyNode {
  let current = node;
  while (current.parent?.type === "parenthesized_expression") {
    current = current.parent;
  }
  return current;
}

/** The outermost expression whose value may be this one: `x` in `x or y`, and in `x if y else z`. */
function outermostWithItsValue(use: PyNode): PyNode {
  let current = use;
  for (;;) {
    const parent = current.parent;
    const passesItOn =
      parent?.type === "parenthesized_expression" ||
      parent?.type === "boolean_operator" ||
      (parent?.type === "conditional_expression" && !isTestOf(parent, current));
    if (parent === null || !passesItOn) {
      return current;
    }
    current = parent;
  }
}

/** Whether `node` is the middle of `a if node else b`. */
function isTestOf(conditional: PyNode, node: PyNode): boolean {
  return children(conditional)[1]?.id === node.id;
}

/** A truth test asks the container for its length, and the answer is a bool. */
function isOnlyTested(use: PyNode): boolean {
  const tested = outermostWithItsValue(use);
  const parent = tested.parent;
  if (parent === null) {
    return false;
  }
  if (parent.type === "conditional_expression") {
    return isTestOf(parent, tested);
  }
  if (CONDITION_HOLDERS.has(parent.type)) {
    return field(parent, "condition")?.id === tested.id;
  }
  if (parent.type === "assert_statement") {
    return children(parent)[0]?.id === tested.id;
  }
  return parent.type === "not_operator" || parent.type === "if_clause";
}

/** Reading an entry gives away the entry. The key is asked for its hash or its index, and never sees the container. */
function isReadAtAKey(use: PyNode): boolean {
  const parent = use.parent;
  return (
    parent?.type === "subscript" &&
    field(parent, "value")?.id === use.id &&
    !isWritten(parent)
  );
}

/** A loop, a `*` or a `**` hands out the entries. */
function isTakenApart(use: PyNode): boolean {
  const parent = use.parent;
  if (parent?.type === "for_statement" || parent?.type === "for_in_clause") {
    return field(parent, "right")?.id === use.id;
  }
  return parent?.type === "list_splat" || parent?.type === "dictionary_splat";
}

/**
 * `is` doesn't run any code, and `in` compares entries of the container
 * on its right. Any other comparison may call a method of the other side
 * with the container, and is safe only when the other side is a literal.
 */
function isComparedSafely(use: PyNode): boolean {
  const parent = use.parent;
  if (parent?.type !== "comparison_operator") {
    return false;
  }
  const operators = allChildren(parent).filter((child) => !child.isNamed);
  if (operators.every(({ text }) => text === "is" || text === "is not")) {
    return true;
  }
  const [left, right, ...rest] = children(parent);
  const operator = operators[0]?.text;
  if (rest.length > 0 || left === undefined || right === undefined) {
    return false;
  }
  if (operator === "in" || operator === "not in") {
    return right.id === use.id;
  }
  return BUILT_IN_LITERALS.has((left.id === use.id ? right : left).type);
}

/** An f-string asks each entry for its repr, and an entry isn't given the container. */
function isFormatted(use: PyNode): boolean {
  return use.parent?.type === "interpolation";
}

/** A local has no other name left once its function returns it. A parameter's argument may still have the caller's. */
function isReturnedLocal(id: PyNode): boolean {
  const root = enclosingRoot(id);
  return (
    outermostWithItsValue(id).parent?.type === "return_statement" &&
    root?.type === "function_definition" &&
    !parameterShapes(root).some(({ name }) => name === id.text)
  );
}

/** Where the evaluator runs the call itself, it follows the argument into the function or widens it. */
function isPassedToARunCall(use: PyNode): boolean {
  const argument = use.parent?.type === "keyword_argument" ? use.parent : use;
  const call = argument.parent?.parent;
  if (argument.parent?.type !== "argument_list" || call?.type !== "call") {
    return false;
  }
  const result = withoutParentheses(
    call.parent?.type === "await" ? call.parent : call,
  );
  const statement = result.parent;
  if (statement?.type === "assignment") {
    return (
      field(statement, "left")?.type === "identifier" &&
      statement.parent?.type === "expression_statement"
    );
  }
  return (
    statement?.type === "expression_statement" ||
    statement?.type === "return_statement"
  );
}
