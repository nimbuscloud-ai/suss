import { describe, expect, it } from "vitest";

import { copyOfSummary } from "./summaryCopy.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function summary(): BehavioralSummary {
  return {
    location: { file: "app/orders.py" },
    definitions: { Order: { type: "record", properties: {} } },
    transitions: [{ id: "one", effects: [{ type: "invocation" }] }],
    gaps: [],
    metadata: { kept: true },
  } as unknown as BehavioralSummary;
}

describe("copyOfSummary", () => {
  it("has the same text, with the fields in the same order", () => {
    const original = summary();
    expect(JSON.stringify(copyOfSummary(original))).toBe(
      JSON.stringify(original),
    );
  });

  it("stays as it was when a later step changes the original", () => {
    const original = summary();
    const copy = copyOfSummary(original);
    original.transitions[0]?.effects.pop();
    original.gaps.push({} as (typeof original.gaps)[number]);
    original.metadata = {};
    expect(copy).toEqual(summary());
  });

  it("shares the type definitions, which no step changes", () => {
    const original = summary();
    expect(copyOfSummary(original).definitions).toBe(original.definitions);
  });

  it("gives a summary with no type definitions none", () => {
    const { definitions: _, ...without } = summary();
    expect(copyOfSummary(without)).toEqual(without);
    expect("definitions" in copyOfSummary(without)).toBe(false);
  });
});
