import { describe, expect, it } from "vitest";

import { BodiesByTree } from "./bodiesByTree.js";

describe("BodiesByTree", () => {
  const root = { tree: {} };

  it("makes the bodies of a file once, for callers with its path and without", () => {
    const made: string[] = [];
    const bodies = new BodiesByTree((path) => made.push(path));
    expect([bodies.of(root, "a.rb"), bodies.of(root)]).toEqual([1, 1]);
    expect(made).toEqual(["a.rb"]);
  });

  it("makes them again when somebody needs the path that was left out", () => {
    const bodies = new BodiesByTree((path) => `bodies of ${path}`);
    expect(bodies.of(root)).toBe("bodies of ");
    expect(bodies.of(root, "a.rb")).toBe("bodies of a.rb");
    expect(bodies.of(root)).toBe("bodies of a.rb");
  });
});
