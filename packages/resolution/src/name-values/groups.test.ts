import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { groupsLeadingToEachOther } from "./groups.js";

const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20261224;

const groupsOf = (edges: Record<string, string>, ...starts: string[]) =>
  groupsLeadingToEachOther(starts, (node) => [...(edges[node] ?? "")]).map(
    (group) => group.sort().join(""),
  );

/** Every node some path leads to from this one, itself included only when a path comes back. */
function reachedFrom(node: number, edges: readonly number[][]): Set<number> {
  const reached = new Set(edges[node]);
  for (const one of reached) {
    edges[one]?.forEach((next) => reached.add(next));
  }
  return reached;
}

describe("groupsLeadingToEachOther", () => {
  it("puts a group after the ones it leads to", () => {
    expect(groupsOf({ a: "b", b: "c", c: "b" }, "a")).toEqual(["bc", "a"]);
  });

  it("leaves out what the starts don't lead to", () => {
    expect(groupsOf({ a: "b", c: "a" }, "a", "b")).toEqual(["b", "a"]);
  });

  it("goes through a long chain", () => {
    const length = 50_000;
    const groups = groupsLeadingToEachOther([0], (node) => [
      (node + 1) % length,
    ]);
    expect(groups.map((group) => group.length)).toEqual([length]);
  });

  it("groups the nodes that reach each other, in every random graph", () => {
    const graphs = fc.array(fc.array(fc.nat({ max: 9 }), { maxLength: 3 }), {
      minLength: 10,
      maxLength: 10,
    });
    fc.assert(
      fc.property(graphs, (edges) => {
        const groups = groupsLeadingToEachOther(
          edges.keys(),
          (node) => edges[node] ?? [],
        );
        expect(groups.flat().sort()).toEqual([...edges.keys()]);
        const done = new Set<number>();
        for (const group of groups) {
          group.forEach((node) => done.add(node));
          for (const node of group) {
            const reached = reachedFrom(node, edges);
            const both = [...edges.keys()].filter(
              (one) =>
                one === node ||
                (reached.has(one) && reachedFrom(one, edges).has(node)),
            );
            expect([...group].sort()).toEqual(both);
            expect([...reached].filter((one) => !done.has(one))).toEqual([]);
          }
        }
      }),
      { numRuns: 500, seed: PROPERTY_SEED },
    );
  });
});
