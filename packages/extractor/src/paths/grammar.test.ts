import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { treeSitterGrammar } from "./grammar.js";

/** An adapter package that ships a grammar, standing in for the new adapters' own. */
const ADAPTER = path.resolve(import.meta.dirname, "../../../adapter/python");
const PYTHON = path.join(ADAPTER, "grammar", "tree-sitter-python.wasm");

const moduleIn = (relative: string): string =>
  pathToFileURL(path.join(ADAPTER, relative)).href;

const pythonFrom = (relative: string) =>
  treeSitterGrammar({
    language: "Python",
    file: "tree-sitter-python.wasm",
    from: moduleIn(relative),
  });

const SOURCE = "def handler(order):\n    return order.total\n";

describe("treeSitterGrammar", () => {
  it("finds the package's grammar from a module in src and from the build in dist", () => {
    expect(pythonFrom("src/parser.ts").path).toBe(PYTHON);
    expect(pythonFrom("dist/index.js").path).toBe(PYTHON);
  });

  it("parses into a copied tree", async () => {
    const tree = await pythonFrom("src/parser.ts").parse(SOURCE);
    expect(tree.rootNode.type).toBe("module");
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.namedChildren[0]?.type).toBe("function_definition");
    expect(tree.rootNode.text).toBe(SOURCE);
  });

  it("parses at the same time without one parse taking another's tree", async () => {
    const grammar = pythonFrom("src/parser.ts");
    const sources = [
      "a = 1\n",
      "def b():\n    pass\n",
      "class C:\n    x = 2\n",
    ];
    const trees = await Promise.all(sources.map((one) => grammar.parse(one)));
    expect(trees.map((tree) => tree.rootNode.text)).toEqual(sources);
    expect(trees.map((tree) => tree.rootNode.namedChildren[0]?.type)).toEqual([
      "expression_statement",
      "function_definition",
      "class_definition",
    ]);
  });

  it("parses without waiting once any module in the process has loaded that file", async () => {
    await pythonFrom("src/parser.ts").preload();
    const tree = pythonFrom("dist/index.js").parseSync(SOURCE);
    expect(tree.rootNode.type).toBe("module");
  });

  it("refuses to parse without waiting before anything has loaded the file", () => {
    const grammar = treeSitterGrammar({
      language: "Example",
      file: "tree-sitter-example.wasm",
      from: moduleIn("src/parser.ts"),
    });
    expect(() => grammar.parseSync(SOURCE)).toThrow(
      "the Example grammar has not been loaded yet; call preload first",
    );
  });

  it("says where it looked when the grammar is missing, on every parse", async () => {
    const grammar = treeSitterGrammar({
      language: "Example",
      file: "tree-sitter-example.wasm",
      from: moduleIn("src/parser.ts"),
    });
    const missing = `Example grammar not found at ${path.join(ADAPTER, "grammar", "tree-sitter-example.wasm")}. See grammar/README.md.`;
    await expect(grammar.parse(SOURCE)).rejects.toThrow(missing);
    await expect(grammar.preload()).rejects.toThrow(missing);
  });
});
