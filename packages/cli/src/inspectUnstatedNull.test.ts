import { describe, expect, it } from "vitest";

import { formatBodyShape } from "./inspect.js";

import type { TypeShape } from "@suss/behavioral-ir";

const courier: TypeShape = {
  type: "record",
  properties: { name: { type: "text" } },
};

describe("a null in a printed body shape", () => {
  it("says when the document leaves it unstated", () => {
    expect(
      formatBodyShape({
        type: "union",
        variants: [courier, { type: "null", unstated: true }],
      }),
    ).toBe("{ name } | null (unstated)");
  });

  it("prints a stated null as it always has", () => {
    expect(
      formatBodyShape({ type: "union", variants: [courier, { type: "null" }] }),
    ).toBe("{ name } | null");
  });
});
