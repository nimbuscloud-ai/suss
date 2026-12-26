import { describe, expect, it } from "vitest";

import { NOT_COUNTED } from "./body.js";
import { tryAt } from "./tryAt.js";

import type { Step, Try } from "./body.js";

const tried = (start: number, end: number, ...steps: Step[]): Try => ({
  kind: "try",
  number: NOT_COUNTED,
  start,
  end,
  isWritten: true,
  steps,
  handlers: [],
  otherwise: [],
  cleanup: [],
});

describe("tryAt", () => {
  const inner = tried(12, 18);
  const outer = tried(10, 20, inner);
  const steps = [tried(0, 5), outer];

  it("finds the try that starts there, also inside another one", () => {
    expect(tryAt(steps, { start: 10, end: 20 })).toBe(outer);
    expect(tryAt(steps, { start: 12, end: 18 })).toBe(inner);
  });

  it("takes the outer one of two that start in the same place", () => {
    const around = tried(12, 18, inner);
    expect(tryAt([around], { start: 12, end: 18 })).toBe(around);
  });

  it("tells a try from the one around it that it starts together with", () => {
    const first = tried(10, 14);
    expect(tryAt([tried(10, 20, first)], { start: 10, end: 14 })).toBe(first);
  });

  it("doesn't find a place without a try", () => {
    expect(tryAt(steps, { start: 13, end: 14 })).toBeNull();
    expect(tryAt(steps, { start: 30, end: 40 })).toBeNull();
  });
});
