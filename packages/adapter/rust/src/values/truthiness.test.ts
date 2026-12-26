import { describe, expect, it } from "vitest";

import {
  constant,
  deferred,
  hole,
  record,
  text,
  unbounded,
} from "@suss/values";

import { rustTruthiness } from "./truthiness.js";

import type { Value } from "@suss/values";

describe("Rust's rule for a condition", () => {
  it("settles a branch on true and false alone", () => {
    expect(rustTruthiness(constant(true))).toBe(true);
    expect(rustTruthiness(constant(false))).toBe(false);
    expect(rustTruthiness(deferred(() => constant(true)))).toBe(true);
  });

  it.each<[string, Value]>([
    ["a number", constant(0)],
    ["a string", text("")],
    ["a vector", { kind: "sequence", items: [] }],
    ["a list of unknown length", unbounded(hole("value"))],
    ["a struct", record([], true)],
    ["a hole", hole("value")],
    ["a reference", { kind: "ref", id: 0 }],
  ])("leaves %s unsettled", (_kind, value) => {
    expect(rustTruthiness(value)).toBeNull();
  });
});
