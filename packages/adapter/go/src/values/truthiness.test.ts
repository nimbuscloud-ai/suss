import { describe, expect, it } from "vitest";

import {
  constant,
  deferred,
  hole,
  record,
  text,
  unbounded,
} from "@suss/values";

import { goTruthiness } from "./truthiness.js";

import type { Value } from "@suss/values";

describe("Go's rule for a condition", () => {
  it("settles a branch on true and false alone", () => {
    expect(goTruthiness(constant(true))).toBe(true);
    expect(goTruthiness(constant(false))).toBe(false);
    expect(goTruthiness(deferred(() => constant(true)))).toBe(true);
  });

  it.each<[string, Value]>([
    ["a number", constant(0)],
    ["nil", constant(null)],
    ["a string", text("")],
    ["a slice", { kind: "sequence", items: [] }],
    ["a list of unknown length", unbounded(hole("value"))],
    ["a struct", record([], true)],
    ["a hole", hole("value")],
    ["a reference", { kind: "ref", id: 0 }],
  ])("leaves %s unsettled", (_kind, value) => {
    expect(goTruthiness(value)).toBeNull();
  });
});
