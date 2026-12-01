/**
 * Reads of a node's syntax that are worked out once per tree, for a class
 * body that every route using the class goes through. A read kept here
 * may only look at the node and what is inside it. An edit makes another
 * tree, and nothing read from the old one is kept. Whoever reached the
 * node has been charged for its file already.
 */

import type { PyNode } from "./parser.js";

/** The value kept under an id, worked out the first time it is asked for. */
export function kept<T>(memo: Map<number, T>, id: number, read: () => T): T {
  if (memo.has(id)) {
    return memo.get(id) as T;
  }
  const value = read();
  memo.set(id, value);
  return value;
}

/** The same read, worked out once for each node of a tree. */
export function oncePerTree<T>(read: (node: PyNode) => T): (node: PyNode) => T {
  const byTree = new WeakMap<PyNode["tree"], Map<number, T>>();
  return (node) => {
    const memo = byTree.get(node.tree) ?? new Map<number, T>();
    byTree.set(node.tree, memo);
    return kept(memo, node.id, () => read(node));
  };
}
