/**
 * The key every Rust fact joins a node on, and the key a value written
 * as an expression joins on.
 *
 * A node's key is its file and its byte span in the file. A macro's or
 * an attribute's tokens are parsed again as a tree of their own, whose
 * indexes count from the start of those tokens. That tree is recorded
 * with where its text starts in the file and the node it was read out
 * of, so a node in it gets the key it would have had in the file's tree,
 * and a walk that climbs out of it reaches the code around the macro.
 */

import { COMMENTS } from "../parser.js";

import type { RustNode, RustTree } from "../parser.js";

/** Where a tree parsed again from a macro's or an attribute's tokens came from. */
export interface ReparsedFrom {
  /** Where the tree's text starts in the file. */
  readonly offset: number;
  /** The macro call or attribute node the tokens were read out of. */
  readonly outer: RustNode;
}

const REPARSED = new WeakMap<RustTree, ReparsedFrom>();

export function recordReparsedTree(tree: RustTree, from: ReparsedFrom): void {
  REPARSED.set(tree, from);
}

function offsetOf(node: RustNode): number {
  return REPARSED.get(node.tree)?.offset ?? 0;
}

/** Where a node starts in its file, for a node of a tree parsed again too. */
export function fileStart(node: RustNode): number {
  return node.startIndex + offsetOf(node);
}

export function fileEnd(node: RustNode): number {
  return node.endIndex + offsetOf(node);
}

const LINE_STARTS = new WeakMap<RustTree, readonly number[]>();

/** Where each line of a file's tree starts. */
function lineStartsOf(tree: RustTree): readonly number[] {
  const known = LINE_STARTS.get(tree);
  if (known !== undefined) {
    return known;
  }
  const starts = [0];
  for (let at = tree.source.indexOf("\n"); at !== -1; ) {
    starts.push(at + 1);
    at = tree.source.indexOf("\n", at + 1);
  }
  LINE_STARTS.set(tree, starts);
  return starts;
}

/** The tree of the file a node is in, past every tree parsed again around it. */
export function fileTreeOf(node: RustNode): RustTree {
  let tree = node.tree;
  for (let from = REPARSED.get(tree); from !== undefined; ) {
    tree = from.outer.tree;
    from = REPARSED.get(tree);
  }
  return tree;
}

/** The line a node starts on in its file, counted from 1, for a node of a tree parsed again too. */
export function fileLine(node: RustNode): number {
  if (!REPARSED.has(node.tree)) {
    return node.startPosition.row + 1;
  }
  const starts = lineStartsOf(fileTreeOf(node));
  const start = fileStart(node);
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= start) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low + 1;
}

/** The node around this one: its parent, or at the root of a tree parsed again, the node its tokens were read out of. */
export function outerOf(node: RustNode): RustNode | null {
  return node.parent ?? REPARSED.get(node.tree)?.outer ?? null;
}

/** A node's key: its file and byte span, the way every tree-sitter adapter keys one. */
export function nodeKey(file: string, node: RustNode): string {
  return `${file}:${fileStart(node)}-${fileEnd(node)}`;
}

function firstNamed(node: RustNode): RustNode | null {
  return node.namedChildren.find((child) => !COMMENTS.has(child.type)) ?? null;
}

/**
 * The wrappers that leave a value the one inside them. A reference is
 * the value it refers to here, since Rust reads a field or calls a
 * method through either one the same way.
 */
const PEELS: Readonly<Record<string, (node: RustNode) => RustNode | null>> = {
  parenthesized_expression: firstNamed,
  reference_expression: (node) => node.childForFieldName("value"),
  unary_expression: (node) =>
    node.children[0]?.type === "*" ? firstNamed(node) : null,
  await_expression: firstNamed,
  generic_function: (node) => node.childForFieldName("function"),
};

/** The expression a value is written as once the wrappers around it are taken off. */
export function peeledValue(expression: RustNode): RustNode {
  const inner = PEELS[expression.type]?.(expression) ?? null;
  return inner === null ? expression : peeledValue(inner);
}

/** The key a value written as `expression` joins on. */
export function valueKeyOf(file: string, expression: RustNode): string {
  return nodeKey(file, peeledValue(expression));
}
