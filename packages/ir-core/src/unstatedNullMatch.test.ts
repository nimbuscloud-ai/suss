import { describe, expect, it } from "vitest";

import { bodyShapesMatch, compareBodyShapes, type TypeShape } from "./index.js";

const courier: TypeShape = {
  type: "record",
  properties: { name: { type: "text" } },
};
const UNSTATED: TypeShape = { type: "null", unstated: true };
const STATED: TypeShape = { type: "null" };

const parcel = (courierShape: TypeShape): TypeShape => ({
  type: "record",
  properties: { id: { type: "integer" }, courier: courierShape },
});

describe("an unstated null on the declared side", () => {
  it("accepts a null the code returns", () => {
    expect(
      bodyShapesMatch(
        parcel({ type: "union", variants: [courier, STATED] }),
        parcel({ type: "union", variants: [courier, UNSTATED] }),
      ),
    ).toBe("match");
  });

  it("still rejects a value of another type", () => {
    const { verdict, differences } = compareBodyShapes(
      parcel({ type: "text" }),
      parcel({ type: "union", variants: [courier, UNSTATED] }),
    );
    expect(verdict).toBe("nomatch");
    expect(differences.map((d) => d.path)).toEqual(["courier"]);
  });
});

describe("an unstated null on the actual side", () => {
  it("matches a declared shape that never allows null", () => {
    expect(
      bodyShapesMatch(
        parcel({ type: "union", variants: [courier, UNSTATED] }),
        parcel(courier),
      ),
    ).toBe("match");
  });

  it("matches a declared shape that states null", () => {
    expect(
      bodyShapesMatch(
        parcel({ type: "union", variants: [courier, UNSTATED] }),
        parcel({ type: "union", variants: [courier, STATED] }),
      ),
    ).toBe("match");
  });

  it("leaves the other variants to decide", () => {
    expect(
      bodyShapesMatch(
        { type: "union", variants: [{ type: "text" }, UNSTATED] },
        { type: "integer" },
      ),
    ).toBe("nomatch");
  });
});

describe("a stated null", () => {
  it("on the actual side still fails a declared shape that never allows null", () => {
    const { verdict, differences } = compareBodyShapes(
      parcel({ type: "union", variants: [courier, STATED] }),
      parcel(courier),
    );
    expect(verdict).toBe("nomatch");
    expect(differences).toMatchObject([
      { path: "courier", actual: STATED, declared: courier, oneOf: true },
    ]);
  });
});
