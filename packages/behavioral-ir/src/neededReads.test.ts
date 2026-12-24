import { describe, expect, it } from "vitest";

import {
  copesWithout,
  fieldsWithDefault,
  neededKeys,
  needsNothingOf,
  optionalShape,
  shapeWhereSent,
} from "./neededReads.js";

import type { TypeShape } from "@suss/ir-core";

type ReadRecord = Extract<TypeShape, { type: "record" }>;

const needed: TypeShape = { type: "unknown" };
const optional = optionalShape(needed);

const record = (
  properties: Record<string, TypeShape>,
  extra: Partial<ReadRecord> = {},
): ReadRecord => ({ type: "record", properties, ...extra });

describe("neededKeys", () => {
  it("lists each field alone, and together the fields the code takes one of", () => {
    expect(
      neededKeys(
        record(
          { id: needed, message: optional, error: optional, hint: optional },
          { requiredAnyOf: [{ keys: ["message", "error"] }] },
        ),
      ),
    ).toEqual([["id"], ["message", "error"]]);
  });

  it("needs an object that nothing is needed of, unless it's read with ?.", () => {
    const problem = { title: optional };
    expect(neededKeys(record({ problem: record(problem) }))).toEqual([
      ["problem"],
    ]);
    expect(
      neededKeys(record({ problem: record(problem, { nullSafe: true }) })),
    ).toEqual([]);
  });
});

describe("copesWithout", () => {
  it("needs an object some field of which is needed", () => {
    expect(copesWithout(record({ title: needed }, { nullSafe: true }))).toBe(
      false,
    );
    expect(copesWithout(optionalShape(record({ title: needed })))).toBe(true);
    expect(copesWithout(needed)).toBe(false);
    expect(copesWithout(undefined)).toBe(false);
  });
});

describe("needsNothingOf", () => {
  it("is false for an object none of whose fields are read", () => {
    expect(needsNothingOf(record({}))).toBe(false);
    expect(needsNothingOf(record({ title: optional }))).toBe(true);
  });
});

describe("fieldsWithDefault", () => {
  it("lists each choice as paths from the top, inside an optional object too", () => {
    const page = record(
      { total: optional },
      { readsWithDefault: [{ paths: [["total"]] }] },
    );
    const choice = [["items"], ["page", "items"]];

    expect(
      fieldsWithDefault(
        record(
          { id: needed, page: optionalShape(page) },
          { readsWithDefault: [{ paths: choice }] },
        ),
      ),
    ).toEqual([choice, [["page", "total"]]]);
    expect(fieldsWithDefault(needed)).toEqual([]);
  });
});

describe("shapeWhereSent", () => {
  it("takes the undefined off, and leaves any other shape alone", () => {
    const text: TypeShape = { type: "text" };
    const nothing: TypeShape = { type: "undefined" };
    const orNull: TypeShape = {
      type: "union",
      variants: [text, { type: "null" }],
    };

    expect(optionalShape(optional)).toBe(optional);
    expect(shapeWhereSent(optional)).toEqual(needed);
    expect(shapeWhereSent(orNull)).toEqual(orNull);
    expect(
      shapeWhereSent({
        type: "union",
        variants: [text, { type: "null" }, nothing],
      }),
    ).toEqual(orNull);
    expect(shapeWhereSent(nothing)).toEqual(nothing);
    const onlyMissing: TypeShape = { type: "union", variants: [nothing] };
    expect(shapeWhereSent(onlyMissing)).toEqual(onlyMissing);
  });
});
