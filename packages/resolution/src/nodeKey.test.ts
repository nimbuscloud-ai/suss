import { describe, expect, it } from "vitest";

import { hasNoSource } from "./name-values/stated.js";
import {
  byFileAndPlace,
  bySourceOrder,
  fileOfKey,
  nameOfKey,
  nodeOfKey,
  partsOfKey,
  spanOfKey,
} from "./nodeKey.js";
import { variantKey } from "./receiverSelf.js";
import { restEntryKey } from "./restParameters.js";

import type { SpannedNode } from "./nodeKey.js";

/** A tree over byte spans, nested the way a parse tree is. */
class FakeNode implements SpannedNode<FakeNode> {
  readonly children: FakeNode[] = [];
  parent: FakeNode | null = null;

  constructor(
    readonly startIndex: number,
    readonly endIndex: number,
    children: FakeNode[] = [],
    readonly type = "node",
  ) {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }

  /** The deepest node at the start byte, which a search that ignores the end byte returns. */
  descendantForIndex(start: number, end: number): FakeNode | null {
    const inside = this.children.find(
      (child) => child.startIndex <= start && start < child.endIndex,
    );
    return inside === undefined ? this : inside.descendantForIndex(start, end);
  }
}

const leaf = new FakeNode(4, 8);
const call = new FakeNode(0, 8, [new FakeNode(0, 3), leaf]);
const root = new FakeNode(0, 20, [call, new FakeNode(10, 20)]);
const roots = new Map([["a.rb", root]]);

describe("the order of node keys", () => {
  const inSourceOrder = ["a.rb:0-20", "b.rb:0-20", "a.rb:0-8", "a.rb:10-20"];

  it("goes by place first, and by file for two nodes at one place", () => {
    const keys = [...inSourceOrder, "a.rb#name"];
    expect([...keys].reverse().sort(bySourceOrder)).toEqual(keys);
  });

  it("can go through one file after another", () => {
    expect([...inSourceOrder].reverse().sort(byFileAndPlace)).toEqual([
      "a.rb:0-20",
      "a.rb:0-8",
      "a.rb:10-20",
      "b.rb:0-20",
    ]);
  });
});

describe("nodeOfKey", () => {
  it("finds the node whose span the key states", () => {
    expect(nodeOfKey(roots, "a.rb:4-8")).toBe(leaf);
    expect(nodeOfKey(roots, "a.rb:0-8")).toBe(call);
    expect(nodeOfKey(roots, "a.rb:0-20")).toBe(root);
  });

  it("passes over a node the adapter never keys for its parent of the same span", () => {
    const content = new FakeNode(10, 15, [], "content");
    const word = new FakeNode(10, 15, [content], "word");
    const list = new FakeNode(9, 16, [word], "list");
    const one = new Map([["w.rb", new FakeNode(0, 20, [list])]]);
    expect(nodeOfKey(one, "w.rb:10-15")).toBe(content);
    expect(nodeOfKey(one, "w.rb:10-15", new Set(["content"]))).toBe(word);
    expect(nodeOfKey(one, "w.rb:9-16", new Set(["list"]))).toBeNull();
  });

  it("returns null for a name key, an unknown file or a span no node has", () => {
    expect(nodeOfKey(roots, "a.rb#name")).toBeNull();
    expect(nodeOfKey(roots, "b.rb:4-8")).toBeNull();
    expect(nodeOfKey(roots, "a.rb:5-8")).toBeNull();
    expect(nodeOfKey(roots, "a.rb:0-5")).toBeNull();
    expect(nodeOfKey(roots, "a.rb:8-8")).toBeNull();
    expect(nodeOfKey(roots, "a.rb:10-25")).toBeNull();
  });
});

describe("partsOfKey", () => {
  const FILE = "/app/c#/a:b.py";

  it.each([
    ["a node", "12-40", null],
    ["what a write gives", "12-40=", null],
    ["a join", "join4", null],
    ["a join of one body in the file", "join0.3", null],
    ["a join of a method", "12-40:join3", null],
    ["what a test group describes", "12-40:subject", null],
    ["a name of the file", null, "Order"],
    ["a name of a function", "12-40", "order"],
    ["a name with a colon", "12-40", "association:items"],
    ["an entry of a rest parameter", "12-40", restEntryKey("args", 0)],
  ])("takes the key of %s apart", (_what, place, name) => {
    const scope = place === null ? FILE : `${FILE}:${place}`;
    const key = name === null ? scope : `${scope}#${name}`;
    expect(partsOfKey(key)).toEqual({ file: FILE, place, scope, name });
    expect(fileOfKey(key)).toBe(FILE);
    expect(nameOfKey(key)).toBe(name ?? key);
  });

  it("finds the file of a method that runs on a subclass", () => {
    const key = variantKey(`${FILE}:12-40`, {
      file: "/app/other/sub.py:9",
      name: "Sub#1",
    });
    expect(partsOfKey(key)).toMatchObject({ file: FILE, place: "12-40" });
  });

  it("tells a value the source doesn't write out from a node and a name", () => {
    const without = ["12-40=", "join4", "join0.3", "12-40:join3"];
    for (const place of without) {
      expect(hasNoSource(`${FILE}:${place}`)).toBe(true);
      expect(hasNoSource(`${FILE}:${place}#order`)).toBe(false);
    }

    expect(hasNoSource(`${FILE}:12-40`)).toBe(false);
    expect(hasNoSource(`${FILE}:12-40:subject`)).toBe(false);
    expect(hasNoSource(FILE)).toBe(false);
  });
});

describe("spanOfKey", () => {
  it("reads the file and the byte span of a node key, a file path with colons included", () => {
    expect(spanOfKey("/app/a:b.rb:4-8")).toEqual({
      file: "/app/a:b.rb",
      start: 4,
      end: 8,
    });
  });

  it("returns null for a name key", () => {
    expect(spanOfKey("a.rb:4-8#key")).toBeNull();
    expect(spanOfKey("a.rb#key")).toBeNull();
  });
});
