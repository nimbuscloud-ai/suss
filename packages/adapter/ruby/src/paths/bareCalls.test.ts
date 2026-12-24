import { describe, expect, it } from "vitest";

import { parseRuby } from "../parser.js";
import {
  isBareMethodCall,
  localNamesIn,
  localsVisibleIn,
} from "./bareCalls.js";

import type { RbNode } from "../parser.js";

/** Every identifier in the source, in document order. */
async function identifiersIn(source: string): Promise<RbNode[]> {
  const tree = await parseRuby(source);
  const found: RbNode[] = [];
  const visit = (node: RbNode): void => {
    if (node.type === "identifier") {
      found.push(node);
    }
    for (const child of node.namedChildren) {
      if (child !== null) {
        visit(child);
      }
    }
  };
  visit(tree.rootNode);
  return found;
}

/**
 * With no locals declared, the only thing keeping a name from reading as a
 * call is the position it is written in.
 */
describe("an identifier in name position, with no locals declared", () => {
  it("is not a call on the left of an assignment", async () => {
    const [left, right] = await identifiersIn("total = subtotal");
    expect(isBareMethodCall(left as RbNode, new Set())).toBe(false);
    expect(isBareMethodCall(right as RbNode, new Set())).toBe(true);
  });

  it("is not a call on the left of an operator assignment", async () => {
    const [left, right] = await identifiersIn("total += subtotal");
    expect(isBareMethodCall(left as RbNode, new Set())).toBe(false);
    expect(isBareMethodCall(right as RbNode, new Set())).toBe(true);
  });

  it("is not a call as the name a def gives", async () => {
    const [name] = await identifiersIn("def helper; end");
    expect(isBareMethodCall(name as RbNode, new Set())).toBe(false);
  });

  it("is not a call as the name a parameter with a default gives", async () => {
    const [, page, limit] = await identifiersIn("def index(page = limit); end");
    expect(isBareMethodCall(page as RbNode, new Set())).toBe(false);
    expect(isBareMethodCall(limit as RbNode, new Set())).toBe(true);
  });
});

describe("localsVisibleIn", () => {
  it("includes locals from enclosing methods and enclosing blocks for a define_method block", async () => {
    const tree = await parseRuby(
      [
        "def make_all(names, suppress_errors: false)",
        "  names.each do |kind|",
        '    define_method(:"run_#{kind}") do |arg|',
        "      local_val = arg",
        "      raise unless suppress_errors",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );
    let innerBlock: RbNode | null = null;
    const findInner = (node: RbNode): void => {
      if (node.type === "do_block" && node.text.includes("local_val")) {
        innerBlock = node;
      }
      for (const child of node.namedChildren) {
        if (child !== null) {
          findInner(child);
        }
      }
    };
    findInner(tree.rootNode);
    expect(innerBlock).not.toBeNull();
    const visible = localsVisibleIn(innerBlock as unknown as RbNode);
    expect(visible.has("arg")).toBe(true);
    expect(visible.has("local_val")).toBe(true);
    expect(visible.has("kind")).toBe(true);
    expect(visible.has("names")).toBe(true);
    expect(visible.has("suppress_errors")).toBe(true);
  });
});

describe("localNamesIn", () => {
  it("binds no local for an assignment through a setter or an index", async () => {
    const tree = await parseRuby(
      [
        "def update",
        "  response.status = 404",
        "  params[:page] = 1",
        "  total, self.count = 1, 2",
        "end",
      ].join("\n"),
    );
    const method = tree.rootNode.namedChild(0) as RbNode;
    expect([...localNamesIn(method)]).toEqual(["total"]);
  });

  it.each([
    { body: "case row\nin { id:, tags: [first, *rest] } then id\nend" },
    { body: "row => { id:, tags: [first, *rest] }" },
    { body: "row in { id: ^seen, tags: [id, first, *rest] }" },
    { body: "/(?<id>\\d+)-(?<first>\\w)(?<rest>.*)/ =~ row" },
  ])("binds the names a match writes, in $body", async ({ body }) => {
    const tree = await parseRuby(`def load\n${body}\nend\n`);
    const method = tree.rootNode.namedChild(0) as RbNode;
    expect([...localNamesIn(method)]).toEqual(["id", "first", "rest"]);
  });

  it("binds nothing for a regular expression that isn't written out on the left", async () => {
    const tree = await parseRuby(
      "def load\n/(?<id>\\d)#{more}/ =~ row\nrow =~ /(?<id>\\d)/\nend\n",
    );
    const method = tree.rootNode.namedChild(0) as RbNode;
    expect([...localNamesIn(method)]).toEqual([]);
  });
});
