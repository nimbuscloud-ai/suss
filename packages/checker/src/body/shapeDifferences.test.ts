import { describe, expect, it } from "vitest";

import {
  CODE_AGAINST_SCHEMA,
  describeShape,
  differencesText,
  lowWhenOnlyUnevaluated,
  shapeCauses,
} from "./shapeDifferences.js";

import type { Finding, TypeShape } from "@suss/behavioral-ir";
import type { ShapeDifference } from "@suss/ir-core";

const TEXT: TypeShape = { type: "text" };
const NULL: TypeShape = { type: "null" };
const UNDEFINED: TypeShape = { type: "undefined" };
const PARCEL: TypeShape = { type: "record", properties: { id: TEXT } };

const literal = (value: string): TypeShape => ({ type: "literal", value });
const union = (...variants: TypeShape[]): TypeShape => ({
  type: "union",
  variants,
});

function difference(overrides: Partial<ShapeDifference> = {}): ShapeDifference {
  return {
    path: "courier",
    actual: TEXT,
    declared: PARCEL,
    declaredParent: PARCEL,
    oneOf: false,
    unevaluated: false,
    ...overrides,
  };
}

const said = (...differences: ShapeDifference[]): string =>
  differencesText(differences, CODE_AGAINST_SCHEMA);

const causes = (...differences: ShapeDifference[]) =>
  shapeCauses(differences, "spec.yml", CODE_AGAINST_SCHEMA);

describe("differencesText", () => {
  it.each([
    [
      "a value of another type",
      {},
      "courier: the code returns a string, and the declared schema says an object",
    ],
    [
      "one of several values",
      { oneOf: true },
      "courier: the code may return a string, and the declared schema says an object",
    ],
    [
      "a key the code leaves out",
      { actual: UNDEFINED, declared: TEXT },
      "courier: the code leaves it out, and the declared schema requires a string",
    ],
    [
      "a key one path leaves out",
      { actual: UNDEFINED, declared: TEXT, oneOf: true },
      "courier: the code may leave it out, and the declared schema requires a string",
    ],
    [
      "a value suss could not evaluate",
      { declared: literal("sent"), unevaluated: true },
      'courier: the code returns a string suss could not evaluate, and the declared schema allows only "sent"',
    ],
    [
      "the whole body",
      { path: "" },
      "the body: the code returns a string, and the declared schema says an object",
    ],
    [
      "two keys the code leaves out where one is required",
      { path: "", keys: ["trackingCode", "tracking_code"], actual: UNDEFINED },
      "trackingCode or tracking_code: the code leaves both out, and the declared schema requires one of them",
    ],
    [
      "three keys one path may leave out, inside a list",
      {
        path: "[]",
        keys: ["code", "tracking", "ref"],
        actual: UNDEFINED,
        oneOf: true,
      },
      "[].code or [].tracking or [].ref: the code may leave all 3 out, and the declared schema requires one of them",
    ],
  ])("describes %s", (_name, overrides, text) => {
    expect(said(difference(overrides))).toBe(text);
  });

  it.each([
    [7, "; and 1 more place"],
    [8, "; and 2 more places"],
  ])("counts the places past the sixth of %i", (count, rest) => {
    const places = Array.from({ length: count }, (_, at) =>
      difference({ path: `field${at}` }),
    );

    expect(said(...places)).toMatch(new RegExp(`field5: [^;]+${rest}$`));
  });
});

describe("shapeCauses", () => {
  it("gives every null the document marks optional one cause", () => {
    const optional = { actual: NULL, declared: union(TEXT, UNDEFINED) };
    const found = causes(
      difference({ ...optional, path: "courier" }),
      difference({ ...optional, path: "depot" }),
    );

    expect(found).toHaveLength(1);
    expect(found[0]?.key).toBe("shape spec.yml null-where-optional");
  });

  it("gives every null where the document has an object one cause", () => {
    const found = causes(
      difference({ actual: NULL, path: "courier" }),
      difference({ actual: NULL, path: "depot" }),
    );

    expect(found.map((cause) => cause.key)).toEqual([
      "shape spec.yml null-where-object",
    ]);
  });

  it("gives one type against one enum a single cause wherever it appears", () => {
    const status = union(union(literal("sent"), literal("held")), UNDEFINED);
    const found = causes(
      difference({ declared: status, path: "status" }),
      difference({ declared: status, path: "items[].status" }),
    );

    expect(found).toHaveLength(1);
    expect(found[0]?.description).toBe(
      'the code returns a string, and the declared schema says "sent" or "held", or nothing',
    );
  });

  it("keeps the same field of two declared objects apart", () => {
    const depot: TypeShape = { type: "record", properties: { name: TEXT } };
    const found = causes(
      difference({ path: "parcel.courier" }),
      difference({ path: "depot.courier", declaredParent: depot }),
    );

    expect(found).toHaveLength(2);
    expect(found[0]?.description).toContain("courier: ");
  });

  it("names the body when the bodies differ as a whole", () => {
    const [cause] = causes(difference({ path: "", declaredParent: null }));

    expect(cause?.description).toMatch(/^the body: /);
  });

  it("names each key of a set the code leaves out", () => {
    const [cause] = causes(
      difference({ path: "", keys: ["code", "tracking"], actual: UNDEFINED }),
    );

    expect(cause?.description).toBe(
      "code or tracking: the code leaves both out, and the declared schema requires one of them",
    );
  });
});

describe("lowWhenOnlyUnevaluated", () => {
  const finding = { kind: "providerContractViolation" } as Finding;
  const unevaluated = difference({ unevaluated: true, path: "status" });

  it("marks a finding low when suss evaluated none of its places", () => {
    const marked = lowWhenOnlyUnevaluated(
      finding,
      [unevaluated],
      CODE_AGAINST_SCHEMA,
    );

    expect(marked.confidence).toEqual({
      level: "low",
      reasons: [
        "suss could not evaluate the value the code returns at status, so it may be one the declared schema allows",
      ],
    });
  });

  it.each([
    ["one place was evaluated", [unevaluated, difference()]],
    ["there are no places", []],
  ])("leaves it alone when %s", (_name, places) => {
    expect(lowWhenOnlyUnevaluated(finding, places, CODE_AGAINST_SCHEMA)).toBe(
      finding,
    );
  });
});

describe("describeShape", () => {
  it.each([
    ["a named type", { type: "ref", name: "Parcel" }, "Parcel"],
    ["a list", { type: "array", items: TEXT }, "a list"],
    [
      "an enum longer than the limit",
      union(...["a", "b", "c", "d", "e"].map(literal)),
      'one of 5 values such as "a"',
    ],
    [
      "values beside a type",
      union(literal("sent"), TEXT, NULL),
      '"sent", a string or null',
    ],
    ["a union of one", union(TEXT), "a string"],
  ] as Array<[string, TypeShape, string]>)(
    "describes %s",
    (_name, shape, text) => {
      expect(describeShape(shape)).toBe(text);
    },
  );
});
