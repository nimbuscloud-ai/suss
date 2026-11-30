/**
 * The Go language adapter. So far it parses Go source. The CLI does not
 * call it yet.
 */

export {
  GO_GRAMMAR_PATH,
  parseGo,
  parseGoSync,
  preloadGoGrammar,
  syntaxErrors,
} from "./parser.js";

export type { GoNode, GoTree } from "./parser.js";
