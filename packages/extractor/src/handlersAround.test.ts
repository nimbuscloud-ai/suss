import { describe, expect, it } from "vitest";

import { handlersAround } from "./handlersAround.js";

import type { HandlerSyntax } from "./handlersAround.js";

interface ToyNode {
  name: string;
  parent?: ToyNode;
  /** The clauses this node has over each of its parts, by the part's name. */
  over?: Record<string, string[]>;
  ownCode?: true;
}

const TOY: HandlerSyntax<ToyNode, string> = {
  parentOf: (node) => node.parent,
  stopsAt: (node) => node.ownCode === true,
  clausesOver: (parent, child) => parent.over?.[child.name] ?? [],
};

function chain(...nodes: ToyNode[]): ToyNode {
  for (let i = 0; i < nodes.length - 1; i++) {
    (nodes[i] as ToyNode).parent = nodes[i + 1];
  }
  return nodes[0] as ToyNode;
}

describe("handlersAround", () => {
  it("lists each construct that covers the node, innermost first", () => {
    const call = chain(
      { name: "call" },
      { name: "body", over: {} },
      { name: "inner", over: { body: ["Missing"] } },
      { name: "outer", over: { inner: ["Stuck", "Gone"] } },
    );
    expect(
      handlersAround(call, TOY).map(({ at, clauses }) => [at.name, clauses]),
    ).toEqual([
      ["inner", ["Missing"]],
      ["outer", ["Stuck", "Gone"]],
    ]);
  });

  it("leaves out a construct whose clauses do not cover the part the node is in", () => {
    const call = chain(
      { name: "call" },
      { name: "handler" },
      { name: "try", over: { body: ["Missing"] } },
    );
    expect(handlersAround(call, TOY)).toEqual([]);
  });

  it("stops at code that runs on its own, such as a callback", () => {
    const call = chain(
      { name: "call" },
      { name: "body" },
      { name: "callback", ownCode: true, over: { body: ["Missing"] } },
      { name: "outer", over: { callback: ["Stuck"] } },
    );
    expect(handlersAround(call, TOY)).toEqual([]);
  });

  it("finds nothing for a node at the top", () => {
    expect(handlersAround({ name: "top" }, TOY)).toEqual([]);
  });
});
