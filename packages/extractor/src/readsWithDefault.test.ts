import { describe, expect, it } from "vitest";

import { fieldsWithDefault } from "@suss/behavioral-ir";

import { mergeReadShapes } from "./helperHandOff.js";
import { type ResponseRead, readShapeOf } from "./responseReads.js";

/** One value of the choice `of`, which picks between `among` values. */
const oneOf =
  (of: string, among: number) =>
  (path: string): ResponseRead => ({
    path: path === "" ? [] : path.split("."),
    whenMissing: { is: "another", of, among },
  });

const shapeOf = (reads: readonly ResponseRead[]) =>
  readShapeOf(reads) ?? { type: "unknown" };

/** Each choice with a default as `a|b.c`. */
function defaulted(shape: ReturnType<typeof shapeOf>): string[] {
  return fieldsWithDefault(shape).map((paths) =>
    paths.map((path) => path.join(".")).join("|"),
  );
}

describe("the fields a client has a default for", () => {
  it("lists the fields one expression takes the first of before its default", () => {
    const one = oneOf("items ?? []", 2);
    const three = oneOf("a ?? b ?? []", 3);
    expect(defaulted(shapeOf([one("items"), three("a"), three("b")]))).toEqual([
      "items",
      "a|b",
    ]);
  });

  it("lists nothing for a choice between fields alone", () => {
    const either = oneOf("a ?? b", 2);
    expect(defaulted(shapeOf([either("a"), either("b")]))).toEqual([]);
  });

  it("lists nothing for a choice that may take the response itself", () => {
    const orWhole = oneOf("res.items ?? res ?? []", 3);
    expect(defaulted(shapeOf([orWhole("items"), orWhole("")]))).toEqual([]);
  });

  it("puts fields of two objects on the object that has both", () => {
    const inBody = oneOf("body.data.items ?? body.items ?? []", 3);
    const total = oneOf("body.data.total ?? 0", 2);
    const shape = shapeOf([
      inBody("body.data.items"),
      inBody("body.items"),
      total("body.data.total"),
    ]);

    expect(shape).toMatchObject({
      properties: {
        body: {
          readsWithDefault: [{ paths: [["data", "items"], ["items"]] }],
          properties: {
            data: { readsWithDefault: [{ paths: [["total"]] }] },
          },
        },
      },
    });
    expect(shape).not.toHaveProperty("readsWithDefault");
  });

  it("lists a choice made twice once, in one reader or in two", () => {
    const [first, again] = [oneOf("items ?? []", 2), oneOf("items || []", 2)];
    const shape = shapeOf([first("items"), again("items")]);
    expect(defaulted(shape)).toEqual(["items"]);

    const other = shapeOf([oneOf("total ?? 0", 2)("total")]);
    const merged = mergeReadShapes(shape, mergeReadShapes(shape, other));
    expect(defaulted(merged ?? shape)).toEqual(["items", "total"]);
  });
});
