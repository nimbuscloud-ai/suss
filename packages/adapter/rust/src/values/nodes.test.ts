import { describe, expect, it } from "vitest";

import { parseRust } from "../parser.js";
import { evaluatedValue } from "./evaluator.js";
import { derived, readsOf, requiredField, requiredValue } from "./nodes.js";

import type { RustNode } from "../parser.js";

function named(root: RustNode): RustNode[] {
  return [root, ...root.namedChildren.flatMap(named)];
}

describe("a child the grammar always writes", () => {
  it("reads one, and throws for one a node's type doesn't have", async () => {
    const tree = await parseRust("fn main() { route(x); }");
    const [call] = tree.rootNode.descendantsOfType("call_expression");
    if (call === undefined) {
      throw new Error("no call");
    }
    expect(requiredField(call, "function").text).toBe("route");
    expect(requiredValue(requiredField(call, "arguments")).text).toBe("x");
    expect(() => requiredField(call, "body")).toThrow(
      "found no body in a call_expression",
    );
    expect(() => requiredValue(requiredField(call, "function"))).toThrow(
      "found no value at 0 in a identifier",
    );
    expect(() => readsOf(derived("test", call))).toThrow(
      "found no value a test node reads",
    );
  });

  it("is there in every node of code that doesn't compile", async () => {
    const tree = await parseRust(
      [
        "fn main(v: Option<u8>) {",
        "    let = 3;",
        "    if { 1 } else { 2 };",
        "    let x = route.;",
        "    let y = a + ;",
        "    let z = Point { x: , };",
        "    let m = match v { Some(p) => , _ => 1 };",
        "    let w = |a, | ;",
        "    call(1, ;",
        "    x += ;",
        "    for in parts {}",
        "}",
        "fn other( { }",
      ].join("\n"),
    );
    const values = named(tree.rootNode).map((node) => evaluatedValue(node));
    expect(values.length).toBeGreaterThan(40);
  });

  it("is there in every node of a program cut off, or with a few characters cut out, all along its length", async () => {
    const program = [
      "struct Point { x: u8, y: u8 }",
      "struct Wrapped(u8);",
      "enum Shape { Dot, Line(u8), Box { w: u8 } }",
      "fn main(v: Option<u8>, s: Shape, parts: Vec<u8>) -> u8 {",
      "    let (x, y) = (1, 2);",
      "    let p = Point { x, y };",
      "    #[allow(unused)] let q = Point { x: 3, /* rest */ ..p };",
      "    let &mut (ref a, ref mut b) = &mut (1, 2);",
      "    if let Shape::Box { w, .. } | Shape::Line(w) = s { total = w; }",
      "    let Wrapped(inner) = Wrapped(4);",
      "    let mut total = p.x + q.y * 2;",
      "    total += 1;",
      "    if let Some(n) = v { total = n; } else if total > 3 { total = 0; }",
      "    let label = match s { Shape::Dot => 0, Shape::Line(n) | Shape::Box { w: n } => n };",
      "    let picked = match (total, label) { (0, _) => 1, (a @ 1..=3, b) if b > a => a, _ => 2 };",
      "    let f = |a: u8, b| a + b;",
      "    for (i, part) in parts.iter().enumerate() { if i == 0 { continue; } total = f(total, *part); }",
      "    while total > 10 { total -= 1; }",
      "    let r = loop { break total; };",
      "    let t = (r, !true, -(total as i8), &total, parts[0], v?);",
      "    unsafe { total = total.wrapping_add(1); }",
      '    format!("{}/{}", t.0, label).len() as u8 + inner + picked',
      "}",
    ].join("\n");
    const broken = [];
    // Every third character gives the same result and takes four times as long.
    for (let at = 3; at < program.length; at += 11) {
      broken.push(
        program.slice(0, at),
        program.slice(0, at) + program.slice(at + 4),
      );
    }
    let read = 0;
    for (const source of broken) {
      const tree = await parseRust(source);
      for (const node of named(tree.rootNode)) {
        evaluatedValue(node);
        read += 1;
      }
    }
    expect(read).toBeGreaterThan(10000);
  });
});
