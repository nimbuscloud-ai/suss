/**
 * The text that `<<~SQL` starts. The tree has it after the statement, and
 * it belongs to the place where the statement starts it.
 */

import { children } from "../ast.js";

import type { RbNode, RbTree } from "../parser.js";

const heredocsByTree = new WeakMap<RbTree, ReadonlyMap<number, RbNode>>();

/** The parts of the text that a `heredoc_beginning` starts. */
export function heredocOf(beginning: RbNode): RbNode[] {
  const { tree } = beginning;
  let bodies = heredocsByTree.get(tree);
  if (bodies === undefined) {
    bodies = heredocBodies(tree.rootNode);
    heredocsByTree.set(tree, bodies);
  }
  return children(bodies.get(beginning.id));
}

/** Each heredoc's text, by the id of the node that starts it. Several started on one line have theirs in that order. */
function heredocBodies(root: RbNode): Map<number, RbNode> {
  const bodies = new Map<number, RbNode>();
  const waiting: RbNode[] = [];
  for (const node of root.descendantsOfType([
    "heredoc_beginning",
    "heredoc_body",
  ])) {
    if (node.type === "heredoc_beginning") {
      waiting.push(node);
      continue;
    }
    const beginning = waiting.shift();
    if (beginning !== undefined) {
      bodies.set(beginning.id, node);
    }
  }
  return bodies;
}
