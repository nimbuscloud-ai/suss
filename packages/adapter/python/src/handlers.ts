/**
 * The `except` clauses written around a node, the classes each lists and
 * the name it binds, and the caught error a raise raises again.
 */

import { handlersAround } from "@suss/extractor";

import { calledName, children, field, positionalArguments } from "./ast.js";

import type { HandlersAround } from "@suss/extractor";
import type { PyNode } from "./parser.js";

const EXCEPT_CLAUSE_TYPES = new Set(["except_clause", "except_group_clause"]);

/** Whether a node is an `except` or `except*` clause. */
export function isExceptClause(node: PyNode): boolean {
  return EXCEPT_CLAUSE_TYPES.has(node.type);
}

/** The clauses of a `try`, in the order Python tries them. */
export function exceptClausesOf(tryStatement: PyNode): PyNode[] {
  return children(tryStatement).filter(isExceptClause);
}

/** The tries with an `except` that cover a node, innermost first, up to the body `stopsAt` says it runs in. */
export function exceptsAround(
  node: PyNode,
  stopsAt: (node: PyNode) => boolean,
): HandlersAround<PyNode, PyNode>[] {
  return handlersAround(node, {
    parentOf: (one) => one.parent,
    stopsAt,
    clausesOver: (parent, child) =>
      parent.type === "try_statement" && field(parent, "body")?.id === child.id
        ? exceptClausesOf(parent)
        : [],
  });
}

/** The classes an `except` lists, and the name it gives what it caught. */
export function exceptParts(clause: PyNode): {
  listed: PyNode[];
  target: PyNode | null;
  name: string | null;
} {
  const written = children(clause).filter(
    (child) => child.type !== "block" && child.type !== "comment",
  );
  const [only] = written;
  if (only?.type !== "as_pattern") {
    return { listed: written, target: null, name: null };
  }
  const [value, target] = children(only);
  return {
    listed: value === undefined ? [] : [value],
    target: target ?? null,
    name: target?.text ?? null,
  };
}

export function bodyOf(clause: PyNode): PyNode | null {
  return children(clause).find((child) => child.type === "block") ?? null;
}

/** The `except` a node is written in that binds the caught error to this name, up to the function it is written in. */
export function clauseBinding(node: PyNode, name: string): PyNode | null {
  for (let parent = node.parent; parent !== null; parent = parent.parent) {
    if (isExceptClause(parent) && exceptParts(parent).name === name) {
      return parent;
    }

    if (parent.type === "function_definition" || parent.type === "lambda") {
      return null;
    }
  }
  return null;
}

const SAME_ERROR_METHODS = new Set(["with_traceback"]);

/** The expression for the caught error that a raise of this one raises again. */
export function errorOf(raised: PyNode): PyNode | null {
  if (raised.type === "parenthesized_expression") {
    const [inner] = children(raised);
    return inner === undefined ? null : errorOf(inner);
  }
  const callee = raised.type === "call" ? field(raised, "function") : null;
  if (callee === null) {
    return raised;
  }
  if (callee.type === "attribute") {
    return SAME_ERROR_METHODS.has(calledName(raised)) ||
      field(callee, "attribute")?.text === "__class__"
      ? field(callee, "object")
      : null;
  }
  return callee.type === "call" && field(callee, "function")?.text === "type"
    ? (positionalArguments(callee)[0] ?? null)
    : null;
}

/** The part of each of these that gives a name a value. */
const BINDS: Record<string, (node: PyNode) => PyNode | null> = {
  assignment: (node) => field(node, "left"),
  augmented_assignment: (node) => field(node, "left"),
  for_statement: (node) => field(node, "left"),
  named_expression: (node) => field(node, "name"),
  as_pattern_target: (node) => node,
};

/** Whether anything in a node gives this name a value. */
export function rebinds(node: PyNode, name: string): boolean {
  const target = BINDS[node.type]?.(node) ?? null;
  const written = target === null ? [] : [target, ...children(target)];
  return (
    written.some((one) => one.text === name) ||
    children(node).some((child) => rebinds(child, name))
  );
}
