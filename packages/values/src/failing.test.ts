import { describe, expect, it } from "vitest";

import { failingIn, RUNS_ELSEWHERE } from "./failing.js";

import type { FailingSyntax } from "./failing.js";

/** A node as its kind and what is in it. */
type Written = readonly [string, ...Written[]];

const syntax: FailingSyntax<Written> = {
  childrenOf: ([, ...inside]) => inside,
  failing: ([kind]) => {
    if (kind === "call" || kind === "read") {
      return kind;
    }
    return kind === "function" ? RUNS_ELSEWHERE : null;
  },
};

describe("failingIn", () => {
  it.each<[string, Written, "call" | "read" | null]>([
    ["nothing", ["statement", ["name"]], null],
    ["a read", ["statement", ["name"], ["sum", ["read"]]], "read"],
    ["a call after a read", ["statement", ["read"], ["call"]], "call"],
    ["a read after a call", ["statement", ["call"], ["read"]], "call"],
    ["a call in a read", ["statement", ["read", ["call"]]], "call"],
    ["a call in a function", ["statement", ["function", ["call"]]], null],
    ["a statement that is a call", ["call", ["name"]], "call"],
    ["a function that is the statement", ["function", ["name"]], null],
  ])("finds %s", (_case, written, expected) => {
    expect(failingIn(written, syntax)).toBe(expected);
  });
});
