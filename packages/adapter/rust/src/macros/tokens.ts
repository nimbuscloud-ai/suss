/** Reads a token tree, the tokens tree-sitter leaves inside a macro call or an attribute, by its delimiters and commas. */

import { COMMENTS } from "../attributes.js";
import { fileStart } from "../facts/keys.js";

import type { RustNode } from "../parser.js";
import type { TakenText } from "./reparse.js";

/** The `(`, `[` or `{` a token tree opens with. */
export function delimiterOf(tree: RustNode): string {
  return tree.child(0)?.type ?? "";
}

/** The tokens between a token tree's delimiters, comments left out. */
export function tokensIn(tree: RustNode): RustNode[] {
  return tree.children
    .slice(1, -1)
    .filter((token) => !COMMENTS.has(token.type));
}

/** The text between a token tree's delimiters, and where it starts in the file. */
export function textInside(tree: RustNode): TakenText {
  return { text: tree.text.slice(1, -1), at: fileStart(tree) + 1 };
}

/**
 * The tokens of a token tree, split at its commas. A trailing comma adds
 * no group. Null when two commas have nothing between them.
 */
export function tokenGroups(tree: RustNode): RustNode[][] | null {
  const groups: RustNode[][] = [[]];
  for (const token of tokensIn(tree)) {
    if (token.type === ",") {
      groups.push([]);
      continue;
    }
    groups[groups.length - 1]?.push(token);
  }

  const last = groups.at(-1);
  if (last?.length === 0) {
    groups.pop();
  }
  return groups.some((group) => group.length === 0) ? null : groups;
}

/** A path written as tokens or as one node, `serde_json::json`, with any spaces and a leading `::` taken out. */
export function pathText(tokens: readonly RustNode[]): string {
  return tokens
    .map((token) => token.text)
    .join("")
    .replace(/\s+/g, "")
    .replace(/^::/, "");
}
