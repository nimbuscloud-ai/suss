/**
 * Loads a tree-sitter grammar compiled to WASM and parses source with it,
 * for an adapter that reads its language through web-tree-sitter.
 *
 * The grammar is a `.wasm` file in the adapter package's `grammar`
 * directory. The adapter passes the file's name and its own
 * `import.meta.url`, and the loader looks one directory above that
 * module, which is the package root from `src` and from `dist` alike.
 *
 * The grammar is compiled once per process, the first time something
 * parses with it. Each parse gets a parser of its own, and the tree comes
 * back copied by `copyAndFree`, with web-tree-sitter's own tree freed.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Language, Parser } from "web-tree-sitter";

import { copyAndFree } from "./mirroredTree.js";

import type { MirroredTree } from "./mirroredTree.js";

export interface GrammarFile {
  /** The language's name in an error, such as "Go". */
  language: string;
  /** The file's name in the package's `grammar` directory, such as `tree-sitter-go.wasm`. */
  file: string;
  /** The `import.meta.url` of the adapter module that parses, one directory below the package root. */
  from: string;
}

export interface Grammar {
  /** Where the `.wasm` file is expected, whether or not it is there. */
  readonly path: string;
  /** Loads the grammar when nothing in this process has yet, then parses. */
  parse(source: string): Promise<MirroredTree>;
  /** Loads the grammar ahead of time, for a caller that parses later through `parseSync`. */
  preload(): Promise<void>;
  /** Parses without waiting. Throws when nothing in this process has loaded the grammar yet. */
  parseSync(source: string): MirroredTree;
}

let treeSitterStart: Promise<void> | null = null;

/**
 * Starts web-tree-sitter once per process, and every caller waits on that
 * one start. Two `Parser.init` calls that overlap each build a WASM module,
 * and the one that finishes last replaces the module every later parse
 * uses, so a grammar loaded under the other can't be read any more. A
 * start that fails is forgotten, so a process that runs for hours, such
 * as the MCP server, tries again on the next call.
 */
export function initTreeSitter(): Promise<void> {
  treeSitterStart ??= Parser.init().catch((error: unknown) => {
    treeSitterStart = null;
    throw error;
  });
  return treeSitterStart;
}

/** Keyed by the grammar's path, so two modules that load one file compile it once. */
const loading = new Map<string, Promise<Language>>();
/** Filled when a load finishes, so a synchronous parse can use it without waiting again. */
const loaded = new Map<string, Language>();

export function treeSitterGrammar(grammar: GrammarFile): Grammar {
  const grammarPath = path.join(
    path.dirname(fileURLToPath(grammar.from)),
    "..",
    "grammar",
    grammar.file,
  );
  const load = (): Promise<Language> => loadOnce(grammarPath, grammar.language);

  return {
    path: grammarPath,
    parse: async (source) => parseWith(await load(), source),
    preload: async () => {
      await load();
    },
    parseSync: (source) => {
      const language = loaded.get(grammarPath);
      if (language === undefined) {
        throw new Error(
          `the ${grammar.language} grammar has not been loaded yet; call preload first`,
        );
      }
      return parseWith(language, source);
    },
  };
}

/**
 * A missing file stays failed, so every later parse reports it the same
 * way. A load that failed because web-tree-sitter didn't start is
 * forgotten, so the next parse starts it again.
 */
function loadOnce(grammarPath: string, language: string): Promise<Language> {
  const started = loading.get(grammarPath);
  if (started !== undefined) {
    return started;
  }

  const load = (async () => {
    if (!fs.existsSync(grammarPath)) {
      throw new Error(
        `${language} grammar not found at ${grammarPath}. See grammar/README.md.`,
      );
    }
    try {
      await initTreeSitter();
    } catch (error) {
      loading.delete(grammarPath);
      throw error;
    }
    const compiled = await Language.load(grammarPath);
    loaded.set(grammarPath, compiled);
    return compiled;
  })();
  loading.set(grammarPath, load);
  return load;
}

/**
 * A new parser for every call, so that parses running at the same time
 * do not fight over one parser's language.
 */
function parseWith(language: Language, source: string): MirroredTree {
  const parser = new Parser();
  parser.setLanguage(language);
  try {
    const tree = parser.parse(source);
    if (tree === null) {
      throw new Error("tree-sitter produced no tree for this source");
    }
    return copyAndFree(source, tree);
  } finally {
    parser.delete();
  }
}
