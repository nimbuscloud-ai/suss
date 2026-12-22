import { describe, expect, it } from "vitest";

import { summaryIdentifier } from "@suss/behavioral-ir";

import { compareChains, functionsFrom } from "./callChains.js";
import { callSpellings, functionOf, readCallFacts } from "./callFacts.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { CallEdge, CallPath, FunctionKey } from "./callFacts.js";

function edge(
  callee: string,
  to: string,
  recorded: CallEdge["recorded"] = "written",
): CallEdge {
  return { from: "", to, callee, recorded };
}

function unit(name: string, effects: Effect[]): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: `src/${name}.ts`,
      range: { start: 1, end: 9 },
      exportName: name,
    },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: [
      {
        id: `${name}:1`,
        conditions: [],
        output: { type: "return", value: null },
        effects,
        location: { start: 1, end: 9 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** Numbers that come out the same on every run. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * below);
  };
}

/** A project of 12 functions that call each other at random, half the calls possible ones. */
function randomProject(seed: number): BehavioralSummary[] {
  const random = randomFrom(seed);
  const names = Array.from({ length: 12 }, (_, at) => `f${at}`);
  const bare = names.map((name) => unit(name, []));
  return names.map((name) =>
    unit(
      name,
      Array.from({ length: 3 }, (): Effect => {
        const id = summaryIdentifier(
          bare[random(bare.length)] as BehavioralSummary,
        );
        return {
          type: "invocation",
          callee: `c${random(4)}`,
          args: [],
          async: false,
          ...(random(2) === 0 ? { summary: id } : { possibleSummaries: [id] }),
        };
      }),
    ),
  );
}

describe("compareChains", () => {
  const order = (...paths: CallPath[]): string[] =>
    [...paths]
      .sort(compareChains)
      .map((path) => callSpellings(path).join(" > "));

  it("puts fewer uncertain calls first, then fewer calls, then the callee that sorts first", () => {
    expect(
      order(
        [edge("a", "x", "possible")],
        [edge("b", "y"), edge("b", "x")],
        [edge("c", "x")],
        [edge("b", "x")],
      ),
    ).toEqual(["b", "c", "b > b", "a"]);
  });

  it("counts a job that runs later as one that runs", () => {
    expect(
      order([edge("a", "x"), edge("b", "y")], [edge("later", "y", "sent")]),
    ).toEqual(["later", "a > b"]);
  });
});

describe("functionsFrom", () => {
  it("finds the paths the reach question finds, best first", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const facts = readCallFacts(randomProject(seed));
      const out = new Map<FunctionKey, CallEdge[]>();
      for (const one of facts.edges()) {
        out.set(one.from, [...(out.get(one.from) ?? []), one]);
      }
      const start = functionOf(unit("f0", []));
      const [first, ...walked] = functionsFrom(start, out, 5000);
      expect(first).toEqual({ fn: start, path: [] });

      const asked = [...facts.reachedFrom([start])].sort(([, a], [, b]) =>
        compareChains(a, b),
      );
      expect(
        walked.map(({ fn, path }) => [
          fn,
          path.map(({ callee, to, recorded }) => ({ callee, to, recorded })),
        ]),
      ).toEqual(asked);
    }
  });

  it("stops once it has found as many functions as the limit", () => {
    const out = new Map([
      ["a", [edge("b", "b")]],
      ["b", [edge("c", "c")]],
    ]);
    expect([...functionsFrom("a", out, 2)].map(({ fn }) => fn)).toEqual([
      "a",
      "b",
    ]);
  });
});
