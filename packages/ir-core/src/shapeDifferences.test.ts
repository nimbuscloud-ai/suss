import { describe, expect, it } from "vitest";

import { bodyShapesMatch, compareBodyShapes, type TypeShape } from "./index.js";

const rec = (props: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties: props,
});
const text: TypeShape = { type: "text" };
const integer: TypeShape = { type: "integer" };
const nil: TypeShape = { type: "null" };
const optional = (shape: TypeShape): TypeShape => ({
  type: "union",
  variants: [shape, { type: "undefined" }],
});
const either = (...variants: TypeShape[]): TypeShape => ({
  type: "union",
  variants,
});

const courier = rec({ id: integer, name: text });
const parcel = rec({ id: integer, courier });

describe("compareBodyShapes", () => {
  it("names the field inside a list where the code may return null", () => {
    const actual: TypeShape = {
      type: "array",
      items: rec({ id: integer, courier: either(courier, nil) }),
    };
    const declared: TypeShape = { type: "array", items: parcel };

    const { verdict, differences } = compareBodyShapes(actual, declared);

    expect(verdict).toBe("nomatch");
    expect(differences).toEqual([
      {
        path: "[].courier",
        actual: nil,
        declared: courier,
        declaredParent: parcel,
        oneOf: true,
        unevaluated: false,
      },
    ]);
  });

  it("reports every place the shapes part, not only the first", () => {
    const declared = rec({ id: integer, label: text, weight: integer });
    const actual = rec({ id: text, weight: either(integer, nil) });

    const paths = compareBodyShapes(actual, declared).differences.map(
      (d) => d.path,
    );

    expect(paths).toEqual(["id", "label", "weight"]);
  });

  it("records a required key the code leaves out as undefined", () => {
    const declared = rec({ id: integer, label: text });

    const [missing] = compareBodyShapes(
      rec({ id: integer }),
      declared,
    ).differences;

    expect(missing).toMatchObject({
      path: "label",
      actual: { type: "undefined" },
      declared: text,
    });
  });

  it("reports a null on an optional field against the whole union", () => {
    const declared = rec({ note: optional(text) });

    const [difference] = compareBodyShapes(
      rec({ note: either(text, nil) }),
      declared,
    ).differences;

    expect(difference).toMatchObject({
      path: "note",
      actual: nil,
      declared: optional(text),
      oneOf: true,
    });
  });

  it("marks a string suss could not evaluate against an enum, and nothing else", () => {
    const status = either(
      { type: "literal", value: "queued" },
      { type: "literal", value: "sent" },
    );

    const [unread] = compareBodyShapes(
      rec({ status: text }),
      rec({ status }),
    ).differences;
    const [wrongType] = compareBodyShapes(
      rec({ status: integer }),
      rec({ status }),
    ).differences;

    expect(unread?.unevaluated).toBe(true);
    expect(wrongType?.unevaluated).toBe(false);
  });

  it("names the field inside a declared object that may also be null", () => {
    const declared = either(rec({ id: integer }), nil);

    const { differences } = compareBodyShapes(rec({ id: text }), declared);

    expect(differences.map((d) => [d.path, d.actual, d.declared])).toEqual([
      ["id", text, integer],
    ]);
  });

  it("marks a number or a boolean suss could not evaluate against a literal of that type", () => {
    const [count] = compareBodyShapes(
      { type: "number" },
      { type: "literal", value: 1.5 },
    ).differences;
    const [flag] = compareBodyShapes(
      { type: "boolean" },
      { type: "literal", value: true },
    ).differences;

    expect([count?.unevaluated, flag?.unevaluated]).toEqual([true, true]);
  });

  it("stays unknown when only one side is a ref", () => {
    expect(compareBodyShapes({ type: "ref", name: "Parcel" }, parcel)).toEqual({
      verdict: "unknown",
      differences: [],
    });
  });

  it("has no differences when the verdict is not nomatch", () => {
    const unknownPart = rec({ id: { type: "unknown" }, label: text });

    expect(
      compareBodyShapes(unknownPart, rec({ id: text, label: text })),
    ).toEqual({ verdict: "unknown", differences: [] });
    expect(compareBodyShapes(parcel, parcel)).toEqual({
      verdict: "match",
      differences: [],
    });
  });

  describe("a set of keys the declared object needs one of", () => {
    const twoKeys: TypeShape = {
      type: "record",
      properties: {
        trackingCode: optional(text),
        tracking_code: optional(text),
        note: optional(text),
      },
      requiredAnyOf: [{ keys: ["trackingCode", "tracking_code"] }],
    };

    it("reports both keys when the code gives neither", () => {
      expect(compareBodyShapes(rec({ note: text }), twoKeys)).toEqual({
        verdict: "nomatch",
        differences: [
          {
            path: "",
            keys: ["trackingCode", "tracking_code"],
            actual: { type: "undefined" },
            declared: twoKeys,
            declaredParent: twoKeys,
            oneOf: false,
            unevaluated: false,
          },
        ],
      });
    });

    it("matches when the code gives either key", () => {
      expect(bodyShapesMatch(rec({ trackingCode: text }), twoKeys)).toBe(
        "match",
      );
      expect(bodyShapesMatch(rec({ tracking_code: text }), twoKeys)).toBe(
        "match",
      );
    });

    it("says the code may leave both out when the key it gives may be undefined", () => {
      const [difference] = compareBodyShapes(
        rec({ trackingCode: optional(text) }),
        twoKeys,
      ).differences;

      expect(difference).toMatchObject({
        keys: ["trackingCode", "tracking_code"],
        oneOf: true,
      });
    });

    it("gives the path of the object inside a list", () => {
      const [difference] = compareBodyShapes(
        { type: "array", items: rec({ note: text }) },
        { type: "array", items: twoKeys },
      ).differences;

      expect(difference).toMatchObject({
        path: "[]",
        keys: ["trackingCode", "tracking_code"],
      });
    });

    it("lets the code leave out both keys when the object doesn't list them", () => {
      const { requiredAnyOf: _, ...withoutSets } = twoKeys as Extract<
        TypeShape,
        { type: "record" }
      >;

      expect(bodyShapesMatch(rec({ note: text }), withoutSets)).toBe("match");
    });
  });

  it("gives the same verdict as bodyShapesMatch", () => {
    const pairs: Array<[TypeShape, TypeShape]> = [
      [rec({ id: integer }), rec({ id: integer, label: text })],
      [either(parcel, nil), parcel],
      [
        { type: "dictionary", values: integer },
        { type: "dictionary", values: text },
      ],
      [rec({ a: integer }), { type: "dictionary", values: integer }],
    ];
    for (const [actual, declared] of pairs) {
      expect(compareBodyShapes(actual, declared).verdict).toBe(
        bodyShapesMatch(actual, declared),
      );
    }
  });
});
