/**
 * A start of web-tree-sitter that fails, in a process where nothing has
 * started it yet. A process that runs for hours, such as the MCP server,
 * has to be able to try again. This file stays apart from the other
 * grammar tests, because once anything in the process has started
 * web-tree-sitter there is no start left to fail.
 */

import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { Parser } from "web-tree-sitter";

import { treeSitterGrammar } from "./grammar.js";

const PYTHON_ADAPTER = path.resolve(
  import.meta.dirname,
  "../../../adapter/python",
);

describe("a start of web-tree-sitter that fails", () => {
  it("is tried again by the next parse, which then reads the grammar", async () => {
    vi.spyOn(Parser, "init").mockImplementationOnce(() =>
      Promise.reject(new Error("the WASM module could not be built")),
    );
    const python = treeSitterGrammar({
      language: "Python",
      file: "tree-sitter-python.wasm",
      from: pathToFileURL(path.join(PYTHON_ADAPTER, "src", "parser.ts")).href,
    });

    await expect(python.preload()).rejects.toThrow(
      "the WASM module could not be built",
    );
    const tree = await python.parse("x = 1\n");

    expect(tree.rootNode.type).toBe("module");
    expect(Parser.init).toHaveBeenCalledTimes(2);
  });
});
