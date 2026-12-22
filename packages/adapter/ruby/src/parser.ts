/**
 * Parses Ruby source with the tree-sitter grammar in `grammar/`, through
 * the extractor's grammar loader, into the tree `copyAndFree` makes.
 *
 * tree-sitter runs as WASM, so the package needs no native build step.
 * The rest of the adapter goes through `parseRuby` and the node helpers,
 * so moving to a different Ruby grammar would change only this module.
 * This module has to stay directly under `src`, because the loader finds
 * the grammar one directory above it.
 */

import { treeSitterGrammar } from "@suss/extractor";

import type { MirroredNode, MirroredTree } from "@suss/extractor";

const RUBY = treeSitterGrammar({
  language: "Ruby",
  file: "tree-sitter-ruby.wasm",
  from: import.meta.url,
});

export function parseRuby(source: string): Promise<MirroredTree> {
  return RUBY.parse(source);
}

/** Loads the grammar ahead of time, for a caller that parses later through `parseRubySync`. */
export function preloadRubyGrammar(): Promise<void> {
  return RUBY.preload();
}

/** Throws when nothing in this process has loaded the grammar yet. */
export function parseRubySync(source: string): MirroredTree {
  return RUBY.parseSync(source);
}

export type { MirroredNode as RbNode, MirroredTree as RbTree };
