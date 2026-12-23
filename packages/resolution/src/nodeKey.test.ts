import { describe, expect, it } from "vitest";

import {
  byFileAndPlace,
  bySourceOrder,
  nodeOfKey,
  spanOfKey,
} from "./nodeKey.js";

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
