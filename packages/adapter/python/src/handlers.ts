/**
 * The `except` clauses written around a node.
 */

import { handlersAround } from "@suss/extractor";

import { children, field } from "./ast.js";

import type { HandlersAround } from "@suss/extractor";
import type { PyNode } from "./parser.js";

const EXCEPT_CLAUSE_TYPES = new Set(["except_clause", "except_group_clause"]);

/** The clauses of a `try`, in the order Python tries them. */
export function exceptClausesOf(tryStatement: PyNode): PyNode[] {
  return children(tryStatement).filter((clause) =>
    EXCEPT_CLAUSE_TYPES.has(clause.type),
  );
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
