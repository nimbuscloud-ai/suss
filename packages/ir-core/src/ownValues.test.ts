/**
 * Every object inherits members such as `constructor` and `toString`, so
 * a lookup of a name a record doesn't have can find one of those. These
 * tests use such names as the field and type names suss reads.
 */

import { describe, expect, it } from "vitest";

import {
  compareBodyShapes,
  type TypeShape,
  withChildShapes,
  withDefinitionsInlined,
} from "./index.js";

const text: TypeShape = { type: "text" };
const integer: TypeShape = { type: "integer" };

/** `Object.fromEntries` makes `__proto__` a key of its own, as `JSON.parse` does. */
const rec = (...fields: Array<[string, TypeShape]>): TypeShape => ({
  type: "record",
  properties: Object.fromEntries(fields),
});

const INHERITED = ["constructor", "toString", "__proto__"];

describe.each(INHERITED)("a body field called %s", (name) => {
  it("is reported when the code leaves it out", () => {
    const compared = compareBodyShapes(
      rec(["id", text]),
      rec(["id", text], [name, text]),
    );
    expect(compared.verdict).toBe("nomatch");
    expect(compared.differences).toMatchObject([
      { path: name, actual: { type: "undefined" }, declared: text },
    ]);
  });

  it("is compared when the code sends it", () => {
    expect(
      compareBodyShapes(rec([name, text]), rec([name, text])).verdict,
    ).toBe("match");
    expect(
      compareBodyShapes(rec([name, integer]), rec([name, text])).verdict,
    ).toBe("nomatch");
  });

  it("doesn't count as one of the keys a body needs one of", () => {
    const declared: TypeShape = {
      type: "record",
      properties: {},
      requiredAnyOf: [{ keys: [name, "email"] }],
    };
    expect(compareBodyShapes(rec(["id", text]), declared).verdict).toBe(
      "nomatch",
    );
  });

  it("is kept when the shapes inside a record are rebuilt", () => {
    const rebuilt = withChildShapes(rec([name, text]), () => integer);
    expect(rebuilt).toEqual(rec([name, integer]));
    expect(Object.keys((rebuilt as { properties: object }).properties)).toEqual(
      [name],
    );
  });
});

describe.each(INHERITED)("a type called %s", (name) => {
  const ref: TypeShape = { type: "ref", name, def: name };

  it("stays a ref when the table has no definition of it", () => {
    expect(withDefinitionsInlined(ref, {})).toBe(ref);
  });

  it("is replaced by the definition when the table has one", () => {
    expect(
      withDefinitionsInlined(ref, Object.fromEntries([[name, text]])),
    ).toBe(text);
  });
});
