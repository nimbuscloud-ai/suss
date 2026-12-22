/**
 * Parses Python source with the tree-sitter grammar in `grammar/`, through
 * the extractor's grammar loader, into the tree `copyAndFree` makes.
 *
 * tree-sitter runs as WASM, so the adapter needs no native build step.
 * The rest of the adapter reaches the parser only through this module
 * and the node helpers in the `ast` module, so a different Python grammar
 * would be a change here alone. This module has to stay directly under
 * `src`, because the loader finds the grammar one directory above it.
 */

import { treeSitterGrammar } from "@suss/extractor";

import type { MirroredNode, MirroredTree } from "@suss/extractor";

const PYTHON = treeSitterGrammar({
  language: "Python",
  file: "tree-sitter-python.wasm",
  from: import.meta.url,
});

export function parsePython(source: string): Promise<MirroredTree> {
  return PYTHON.parse(source);
}

/** Loads the grammar ahead of time, for a caller that parses later through `parsePythonSync`. */
export function preloadPythonGrammar(): Promise<void> {
  return PYTHON.preload();
}

/** Throws when nothing in this process has loaded the grammar yet. */
export function parsePythonSync(source: string): MirroredTree {
  return PYTHON.parseSync(source);
}

export type { MirroredNode as PyNode, MirroredTree as PyTree };
