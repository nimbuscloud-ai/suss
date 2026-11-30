/**
 * The Rust language adapter. So far it parses Rust source. The CLI does
 * not call it yet.
 */

export {
  parseRust,
  parseRustSync,
  preloadRustGrammar,
  RUST_GRAMMAR_PATH,
} from "./parser.js";

export type { RustNode, RustTree } from "./parser.js";
