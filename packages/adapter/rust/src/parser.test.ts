import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  parseRust,
  parseRustSync,
  preloadRustGrammar,
  RUST_GRAMMAR_PATH,
} from "./parser.js";

import type { RustNode } from "./parser.js";

function firstOfType(root: RustNode, type: string): RustNode | undefined {
  return root.descendantsOfType(type)[0];
}

describe("parseRust", () => {
  it("parses a file into a tree rooted at source_file", async () => {
    const tree = await parseRust("pub fn open() -> u16 { 200 }\n");
    expect(tree.rootNode.type).toBe("source_file");
    expect(tree.rootNode.hasError).toBe(false);
  });

  it("reads a variable named raw after & as a borrow of that variable, which tree-sitter-rust 0.24.0 cannot", async () => {
    const tree = await parseRust(
      [
        "fn checkout(raw: &[u8]) -> usize {",
        "    let body = &raw;",
        "    body.len()",
        "}",
        "",
      ].join("\n"),
    );

    expect(tree.rootNode.hasError).toBe(false);
    const borrow = firstOfType(tree.rootNode, "reference_expression");
    expect(borrow?.childForFieldName("value")?.text).toBe("raw");
  });

  it("reads a raw borrow, &raw const", async () => {
    const tree = await parseRust(
      "fn pointer(basket: u32) { let p = &raw const basket; }\n",
    );

    expect(tree.rootNode.hasError).toBe(false);
    const borrow = firstOfType(tree.rootNode, "reference_expression");
    expect(borrow?.children.map((child) => child.type)).toEqual([
      "&",
      "raw",
      "const",
      "identifier",
    ]);
  });

  it('reads an unsafe extern "C" block, which tree-sitter-rust 0.24.0 rejects', async () => {
    const tree = await parseRust(
      'unsafe extern "C" {\n    fn ledger_total(id: u32) -> u64;\n}\n',
    );

    expect(tree.rootNode.hasError).toBe(false);
    expect(firstOfType(tree.rootNode, "foreign_mod_item")).toBeDefined();
  });

  it("keeps a syntax error inside the statement it is in", async () => {
    const tree = await parseRust(
      [
        "fn first() -> u16 { 200 }",
        "fn broken() { let = ; }",
        "fn last() -> u16 { 404 }",
        "",
      ].join("\n"),
    );

    expect(tree.rootNode.hasError).toBe(true);
    const names = tree.rootNode
      .descendantsOfType("function_item")
      .map((fn) => fn.childForFieldName("name")?.text);
    expect(names).toEqual(["first", "broken", "last"]);
  });

  it("parses synchronously once the grammar is loaded", async () => {
    await preloadRustGrammar();
    expect(parseRustSync("struct Basket;\n").rootNode.type).toBe("source_file");
  });
});

describe("the vendored grammar", () => {
  it("is the file grammar/README.md records", () => {
    const readme = fs.readFileSync(
      path.join(path.dirname(RUST_GRAMMAR_PATH), "README.md"),
      "utf8",
    );
    const digest = createHash("sha256")
      .update(fs.readFileSync(RUST_GRAMMAR_PATH))
      .digest("hex");

    expect(path.basename(RUST_GRAMMAR_PATH)).toBe("tree-sitter-rust.wasm");
    expect(readme).toContain(digest);
  });
});
