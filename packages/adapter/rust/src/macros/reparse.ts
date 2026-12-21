/**
 * Parses the tokens of a macro call or an attribute again, as Rust.
 *
 * tree-sitter leaves what is written inside `name!(..)` and `#[..]` as a
 * token tree, a flat run of tokens with no expressions in it. The readers
 * in this folder wrap some of that text so it parses as an expression or
 * as items, and parse it on its own. Each such tree is recorded with where
 * its text starts in the file and the node it was read out of, so a node
 * in it is keyed at its place in the file and a walk up from it goes on
 * through the macro call.
 *
 * Parsing waits for nothing, so load the grammar first with
 * `preloadRustGrammar`.
 */

import { fileStart, recordReparsedTree } from "../facts/keys.js";
import { parseRustSync } from "../parser.js";

import type { RustNode } from "../parser.js";

/** Text taken from the file, and the offset in the file it starts at. */
export interface TakenText {
  readonly text: string;
  readonly at: number;
}

/**
 * Parses `before`, the text, then `after`, as a file of its own, and
 * returns its root. `outer` is the node the text was read out of.
 */
export function reparse(
  taken: TakenText,
  wrap: { readonly before: string; readonly after: string },
  outer: RustNode,
): RustNode {
  const tree = parseRustSync(`${wrap.before}${taken.text}${wrap.after}`);
  recordReparsedTree(tree, {
    offset: taken.at - wrap.before.length,
    outer,
  });
  return tree.rootNode;
}

/** The text from the start of `first` to the end of `last`, two nodes of one tree. */
export function takenBetween(first: RustNode, last: RustNode): TakenText {
  return {
    text: first.tree.source.slice(first.startIndex, last.endIndex),
    at: fileStart(first),
  };
}
