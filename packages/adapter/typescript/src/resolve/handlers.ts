/**
 * The `try` statements a node is written in, and which part of each.
 */

import { type CatchClause, Node } from "ts-morph";

import { handlersAround } from "@suss/extractor";

import type { HandlersAround } from "@suss/extractor";

/** The tries whose `catch` covers a node, innermost first, up to the body `stopsAt` says it runs in. */
export function catchesAround(
  node: Node,
  stopsAt: (node: Node) => boolean,
): HandlersAround<Node, CatchClause>[] {
  return handlersAround<Node, CatchClause>(node, {
    parentOf: (one) => one.getParent(),
    stopsAt,
    clausesOver: (parent, child) => {
      if (!Node.isTryStatement(parent) || parent.getTryBlock() !== child) {
        return [];
      }
      const clause = parent.getCatchClause();
      return clause === undefined ? [] : [clause];
    },
  });
}

/** The innermost `try` a node is in, when the node is in its `catch`. */
export function tryCaughtBy(
  node: Node,
  stopsAt: (node: Node) => boolean,
): Node | null {
  const [innermost] = handlersAround<Node, Node>(node, {
    parentOf: (one) => one.getParent(),
    stopsAt,
    clausesOver: (parent, child) =>
      Node.isTryStatement(parent) ? [child] : [],
  });
  return innermost?.clauses.some(Node.isCatchClause) === true
    ? innermost.at
    : null;
}
