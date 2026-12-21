import { describe, expect, it } from "vitest";

import { parseRust } from "../parser.js";
import {
  fileLine,
  nodeKey,
  outerOf,
  peeledValue,
  recordReparsedTree,
  valueKeyOf,
} from "./keys.js";

import type { RustNode } from "../parser.js";

function named(root: RustNode, type: string, text: string): RustNode {
  const found = root.descendantsOfType(type).find((node) => node.text === text);
  if (found === undefined) {
    throw new Error(`no ${type} ${text}`);
  }
  return found;
}

describe("nodeKey", () => {
  it("keys a node of a tree parsed again from tokens the way the file's tree keys it", async () => {
    const source = "fn shop() { route!(struct Basket;); }\n";
    const file = await parseRust(source);
    const tokens = "struct Basket;";
    const again = await parseRust(tokens);
    const call = named(
      file.rootNode,
      "macro_invocation",
      "route!(struct Basket;)",
    );
    recordReparsedTree(again, { offset: source.indexOf(tokens), outer: call });

    const basket = named(again.rootNode, "type_identifier", "Basket");
    expect(nodeKey("src/lib.rs", basket)).toBe(
      `src/lib.rs:${source.indexOf("Basket")}-${source.indexOf("Basket") + 6}`,
    );
    expect(outerOf(again.rootNode)).toBe(call);
    expect(outerOf(basket)?.type).toBe("struct_item");
  });
});

describe("fileLine", () => {
  it("counts the lines of the file for a node of a tree parsed again from tokens, nested or not", async () => {
    const source = [
      "fn shop() {",
      "    route!(",
      "        struct Basket;",
      "        wrap!(",
      "            struct Crate;",
      "        )",
      "    );",
      "}",
      "",
    ].join("\n");
    const first = (root: RustNode, type: string): RustNode =>
      root.descendantsOfType(type)[0] as RustNode;
    const file = await parseRust(source);
    const outerTokens = source.slice(
      source.indexOf("struct Basket"),
      source.indexOf("        )") + "        )".length,
    );
    const outer = await parseRust(outerTokens);
    recordReparsedTree(outer, {
      offset: source.indexOf(outerTokens),
      outer: first(file.rootNode, "macro_invocation"),
    });
    const innerTokens = "struct Crate;";
    const inner = await parseRust(innerTokens);
    recordReparsedTree(inner, {
      offset: source.indexOf(innerTokens),
      outer: first(outer.rootNode, "macro_invocation"),
    });

    expect(fileLine(first(file.rootNode, "function_item"))).toBe(1);
    expect(fileLine(named(outer.rootNode, "type_identifier", "Basket"))).toBe(
      3,
    );
    expect(fileLine(named(inner.rootNode, "type_identifier", "Crate"))).toBe(5);
  });
});

describe("valueKeyOf", () => {
  it.each([
    ["(basket)"],
    ["&basket"],
    ["&mut basket"],
    ["*basket"],
    ["basket.await"],
    ["(&(basket))"],
  ])("keys %s on the name inside it", async (written) => {
    const tree = await parseRust(`fn shop() { let total = ${written}; }\n`);
    const value = tree.rootNode
      .descendantsOfType("let_declaration")[0]
      ?.childForFieldName("value") as RustNode;

    expect(peeledValue(value).text).toBe("basket");
    expect(valueKeyOf("src/lib.rs", value)).toBe(
      nodeKey("src/lib.rs", named(tree.rootNode, "identifier", "basket")),
    );
  });

  it("keys a turbofish on the function, and leaves `?` and a negation alone", async () => {
    const tree = await parseRust(
      "fn shop() { let a = parse::<u8>; let b = total?; let c = -total; }\n",
    );
    const [a, b, c] = tree.rootNode
      .descendantsOfType("let_declaration")
      .map((one) => peeledValue(one.childForFieldName("value") as RustNode));

    expect([a?.text, b?.type, c?.type]).toEqual([
      "parse",
      "try_expression",
      "unary_expression",
    ]);
  });
});
