import { beforeAll, describe, expect, it } from "vitest";

import { parseRust } from "../parser.js";
import { rustLowering, WITHOUT_FACTS } from "./lowering.js";
import { derived, isDerived } from "./nodes.js";

import type { RustNode } from "../parser.js";

let calls: RustNode[] = [];

beforeAll(async () => {
  const tree = await parseRust(
    [
      "fn main(base: String, parts: Vec<String>, found: Option<String>) {",
      '    let a = String::from("/a");',
      '    let b = base.join("x");',
      '    let c = parts.join("/");',
      '    let d = found.unwrap_or("/d".to_string());',
      "    let e = http::StatusCode::from_u16(404);",
      "    let f = client.send(base);",
      "    let g = store(parts);",
      "}",
    ].join("\n"),
  );
  calls = tree.rootNode
    .descendantsOfType("let_declaration")
    .map((statement) => statement.childForFieldName("value"))
    .filter((value): value is RustNode => value?.type === "call_expression");
});

describe("which calls only read what they are given", () => {
  it("leaves the arguments of every call a row reads alone", () => {
    const lowering = rustLowering(WITHOUT_FACTS);
    const alone = calls.map(
      (call) => lowering.leavesArgumentsAlone?.(call) ?? false,
    );
    expect(alone).toEqual([true, true, true, true, true, false, false]);
  });

  it("finds no function to run, and no row, for a made-up node or a node that isn't a call", () => {
    const lowering = rustLowering(WITHOUT_FACTS);
    const [call] = calls;
    if (call === undefined) {
      throw new Error("no call");
    }
    const notCall = call.childForFieldName("arguments") ?? call;
    const madeUp = derived("into", call);
    for (const node of [notCall, madeUp]) {
      expect(lowering.callable?.(node)).toBeNull();
      expect(lowering.leavesArgumentsAlone?.(node)).toBe(false);
    }
  });

  it("places a node inside a panic! at the statement that panics", async () => {
    const tree = await parseRust(
      'fn main(n: u8) { let x = match n { 0 => panic!("{}", inner), _ => 1 }; }',
    );
    const inner = tree.rootNode
      .descendantsOfType("identifier")
      .find((node) => node.text === "inner");
    if (inner === undefined) {
      throw new Error("no inner");
    }
    const last = rustLowering(WITHOUT_FACTS).siteOf(inner)?.path.at(-1);
    expect(
      last !== undefined && isDerived(last)
        ? [last.derived, last.node.type]
        : null,
    ).toEqual(["into", "macro_invocation"]);
  });

  it("finds a made-up node's site where it is written", () => {
    const lowering = rustLowering(WITHOUT_FACTS);
    const [call] = calls;
    if (call === undefined) {
      throw new Error("no call");
    }
    expect(lowering.siteOf(derived("into", call))).toBe(lowering.siteOf(call));
  });

  it("reads a struct with named fields as no function to call", async () => {
    const tree = await parseRust("struct Point { x: u8 }");
    const [struct] = tree.rootNode.descendantsOfType("struct_item");
    if (struct === undefined) {
      throw new Error("no struct");
    }
    expect(rustLowering(WITHOUT_FACTS).functionOf(struct)).toBeNull();
  });
});
