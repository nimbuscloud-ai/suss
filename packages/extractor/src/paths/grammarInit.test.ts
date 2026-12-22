/**
 * Two grammars loading at once in a process where nothing has started
 * web-tree-sitter yet, as the preload before a why question does. This
 * file stays apart from the other grammar tests, because once anything in
 * the process has started web-tree-sitter the loads can no longer race.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { Parser } from "web-tree-sitter";

import { treeSitterGrammar } from "./grammar.js";

const ADAPTERS = path.resolve(import.meta.dirname, "../../../adapter");
const RUNTIME = createRequire(import.meta.url).resolve(
  "web-tree-sitter/web-tree-sitter.wasm",
);

function grammarIn(adapter: string, language: string, file: string) {
  return treeSitterGrammar({
    language,
    file,
    from: pathToFileURL(path.join(ADAPTERS, adapter, "src", "parser.ts")).href,
  });
}

/** Options for `Parser.init` that delay starting its WASM, the way a busy CI runner can. */
function slowStart(delayMs: number) {
  const bytes = fs.readFileSync(RUNTIME);
  return {
    instantiateWasm(
      imports: WebAssembly.Imports,
      receive: (
        instance: WebAssembly.Instance,
        module: WebAssembly.Module,
      ) => void,
    ) {
      setTimeout(() => {
        void WebAssembly.instantiate(bytes, imports).then(
          ({ instance, module }) => {
            receive(instance, module);
          },
        );
      }, delayMs);
      return {};
    },
  };
}

describe("two grammars loading at once", () => {
  it("parses with both when the first start of web-tree-sitter is slow", async () => {
    const init = Parser.init.bind(Parser);
    let starts = 0;
    vi.spyOn(Parser, "init").mockImplementation((options) => {
      starts += 1;
      return init(starts === 1 ? { ...options, ...slowStart(300) } : options);
    });
    const python = grammarIn("python", "Python", "tree-sitter-python.wasm");
    const ruby = grammarIn("ruby", "Ruby", "tree-sitter-ruby.wasm");

    await Promise.all([python.preload(), ruby.preload()]);

    expect(python.parseSync("x = 1\n").rootNode.type).toBe("module");
    expect(ruby.parseSync("x = 1\n").rootNode.type).toBe("program");
  });
});
