/**
 * Parses Go source with the tree-sitter grammar in `grammar/`, through
 * the extractor's grammar loader, into the tree `copyAndFree` makes.
 *
 * The grammar is tree-sitter-go 0.25.0 with one change, so that Go
 * 1.26's `new(expr)` parses. `grammar/README.md` says where it was built
 * from and how to build it again. This module has to stay directly under
 * `src`, because the loader finds the grammar one directory above it.
 */

import { treeSitterGrammar } from "@suss/extractor";

import type { MirroredNode, MirroredTree } from "@suss/extractor";

const GO = treeSitterGrammar({
  language: "Go",
  file: "tree-sitter-go.wasm",
  from: import.meta.url,
});

/** Where the grammar file is expected, for an error or a health report that gives its path. */
export const GO_GRAMMAR_PATH = GO.path;

export function parseGo(source: string): Promise<MirroredTree> {
  return GO.parse(source);
}

/** Loads the grammar ahead of time, for a caller that parses later through `parseGoSync`. */
export function preloadGoGrammar(): Promise<void> {
  return GO.preload();
}

/** Throws when nothing in this process has loaded the grammar yet. */
export function parseGoSync(source: string): MirroredTree {
  return GO.parseSync(source);
}

/**
 * The nodes tree-sitter could not fit into the grammar: each ERROR node,
 * and each token it supplied as missing. Recovery keeps an ERROR inside
 * the statement it started in, so the rest of the file still reads.
 */
export function syntaxErrors(root: MirroredNode): MirroredNode[] {
  const found: MirroredNode[] = [];
  const pending: MirroredNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.type === "ERROR" || node.isMissing) {
      found.push(node);
    }

    for (const child of node.children) {
      pending.push(child);
    }
  }
  return found.sort((a, b) => a.startIndex - b.startIndex);
}

export type { MirroredNode as GoNode, MirroredTree as GoTree };
