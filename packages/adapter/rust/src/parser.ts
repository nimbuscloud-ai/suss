/**
 * Parses Rust source with the tree-sitter grammar in `grammar/`, through
 * the extractor's grammar loader, into the tree `copyAndFree` makes.
 *
 * The grammar is tree-sitter-rust v0.24.2 from its GitHub release. The
 * npm package stops at 0.24.0, which reads `&raw` as the start of a raw
 * borrow and rejects `unsafe extern "C"` blocks. `grammar/README.md` says
 * where the file came from and how to fetch it again. This module has to
 * stay directly under `src`, because the loader finds the grammar one
 * directory above it.
 */

import { treeSitterGrammar } from "@suss/extractor";

import type { MirroredNode, MirroredTree } from "@suss/extractor";

const RUST = treeSitterGrammar({
  language: "Rust",
  file: "tree-sitter-rust.wasm",
  from: import.meta.url,
});

/** The node types the grammar gives a comment, which it can put between any two tokens. */
export const COMMENTS: ReadonlySet<string> = new Set([
  "line_comment",
  "block_comment",
]);

/** Where the grammar file is expected, for an error or a health report that gives its path. */
export const RUST_GRAMMAR_PATH = RUST.path;

export function parseRust(source: string): Promise<MirroredTree> {
  return RUST.parse(source);
}

/** Loads the grammar ahead of time, for a caller that parses later through `parseRustSync`. */
export function preloadRustGrammar(): Promise<void> {
  return RUST.preload();
}

/** Throws when the grammar hasn't been loaded in this process yet. */
export function parseRustSync(source: string): MirroredTree {
  return RUST.parseSync(source);
}

export type { MirroredNode as RustNode, MirroredTree as RustTree };
