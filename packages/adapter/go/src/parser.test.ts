import { describe, expect, it } from "vitest";

import {
  parseGo,
  parseGoSync,
  preloadGoGrammar,
  syntaxErrors,
} from "./parser.js";

import type { GoNode } from "./parser.js";

/** The node a `new(...)` call passes, by the text of the call. */
function newArgument(root: GoNode, call: string): GoNode | null {
  const found = root
    .descendantsOfType("call_expression")
    .find((node) => node.text === call);
  return found?.childForFieldName("arguments")?.namedChild(0) ?? null;
}

describe("parseGo", () => {
  it("parses a file into a tree rooted at source_file", async () => {
    const tree = await parseGo("package shop\n\nfunc Open() {}\n");
    expect(tree.rootNode.type).toBe("source_file");
    expect(syntaxErrors(tree.rootNode)).toEqual([]);
  });

  it("reads Go 1.26's new with a value, which tree-sitter-go 0.25.0 cannot", async () => {
    const source = [
      "package shop",
      "",
      "func open(cfg Config) Basket {",
      "\treturn Basket{",
      "\t\tOpenedAt: new(clock.Now()),",
      "\t\tLimit:    new(int(cfg.limit)),",
      '\t\tLabel:    new("basket"),',
      "\t\tSize:     new(cfg.size + 1),",
      "\t}",
      "}",
      "",
    ].join("\n");
    const tree = await parseGo(source);

    expect(syntaxErrors(tree.rootNode)).toEqual([]);
    expect(newArgument(tree.rootNode, "new(clock.Now())")?.type).toBe(
      "call_expression",
    );
    expect(newArgument(tree.rootNode, 'new("basket")')?.type).toBe(
      "interpreted_string_literal",
    );
    expect(newArgument(tree.rootNode, "new(cfg.size + 1)")?.type).toBe(
      "binary_expression",
    );
    const literal = tree.rootNode.descendantsOfType("literal_value")[0];
    expect(literal?.namedChildren.map((field) => field.type)).toEqual([
      "keyed_element",
      "keyed_element",
      "keyed_element",
      "keyed_element",
    ]);
  });

  it("still reads new with a type as a type", async () => {
    const source = [
      "package shop",
      "",
      "func open() {",
      "\ta := new(Basket)",
      "\tb := new([]int)",
      "\tc := make(map[string]int, 4)",
      "}",
      "",
    ].join("\n");
    const tree = await parseGo(source);

    expect(syntaxErrors(tree.rootNode)).toEqual([]);
    expect(newArgument(tree.rootNode, "new(Basket)")?.type).toBe(
      "type_identifier",
    );
    expect(newArgument(tree.rootNode, "new([]int)")?.type).toBe("slice_type");
  });

  it("keeps a syntax error inside the statement it starts in", async () => {
    const source = [
      "package shop",
      "",
      "func broken() {",
      "\tx := (1 +",
      "}",
      "",
      "func fine() int { return 2 }",
      "",
    ].join("\n");
    const tree = await parseGo(source);

    const errors = syntaxErrors(tree.rootNode);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.startPosition.row).toBe(3);
    const names = tree.rootNode
      .descendantsOfType("function_declaration")
      .map((fn) => fn.childForFieldName("name")?.text);
    expect(names).toContain("fine");
  });

  it("parses several files at once with one compiled grammar", async () => {
    const [a, b] = await Promise.all([
      parseGo("package a\n"),
      parseGo("package b\n"),
    ]);
    expect(a.rootNode.text).toBe("package a\n");
    expect(b.rootNode.text).toBe("package b\n");
  });

  it("parses without waiting once the grammar is loaded", async () => {
    await preloadGoGrammar();
    const tree = parseGoSync("package shop\n\nvar total = new(0)\n");
    expect(syntaxErrors(tree.rootNode)).toEqual([]);
  });
});
