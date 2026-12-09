import { describe, expect, it } from "vitest";

import { withoutUnstatedNull } from "../unstatedNull.js";
import { flatVariants, hasStatedNull, withoutNull } from "./unionVariants.js";

import type { TypeShape } from "@suss/behavioral-ir";

const ABSENT: TypeShape = { type: "undefined" };
const either: TypeShape = {
  type: "record",
  properties: {
    email: { type: "union", variants: [{ type: "text" }, ABSENT] },
    phone: { type: "union", variants: [{ type: "text" }, ABSENT] },
  },
  requiredAnyOf: [{ keys: ["email", "phone"] }],
};

describe("withoutNull", () => {
  it("gives back the object itself, with the keys it needs one of", () => {
    expect(
      withoutNull({ type: "union", variants: [either, { type: "null" }] }),
    ).toBe(either);
  });

  it("keeps the other variants of a union as they are", () => {
    const other: TypeShape = { type: "record", properties: {} };
    expect(
      withoutNull({
        type: "union",
        variants: [either, { type: "null" }, other],
      }),
    ).toEqual({ type: "union", variants: [either, other] });
  });

  it("leaves a shape that's only null alone", () => {
    expect(withoutNull({ type: "null" })).toEqual({ type: "null" });
  });

  it("flattens nested unions and distinguishes stated from unstated null", () => {
    const nested: TypeShape = {
      type: "union",
      variants: [
        { type: "union", variants: [either, { type: "null" }] },
        { type: "text" },
      ],
    };
    expect(flatVariants(nested)).toEqual([
      either,
      { type: "null" },
      { type: "text" },
    ]);
    expect(hasStatedNull(nested)).toBe(true);
    expect(
      hasStatedNull({
        type: "union",
        variants: [either, { type: "null", unstated: true }],
      }),
    ).toBe(false);
  });
});

describe("withoutUnstatedNull", () => {
  it("keeps the keys a nested object needs one of", () => {
    const body: TypeShape = {
      type: "record",
      properties: {
        contact: {
          type: "union",
          variants: [either, { type: "null", unstated: true }],
        },
      },
    };
    expect(withoutUnstatedNull(body)).toEqual({
      type: "record",
      properties: { contact: either },
    });
  });
});
