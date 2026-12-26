import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import { areInBody, readsAtPlaces } from "./readsAtPlaces.js";
import { readShapeOf } from "./responseReads.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { ResponseRead } from "./responseReads.js";

const unknown: TypeShape = { type: "unknown" };
const record = (
  properties: Record<string, TypeShape>,
  more: object = {},
): TypeShape => ({ type: "record", properties, ...more });

/** What `shown` reads after `const shown = data ?? previous`, given the members read off it. */
const readsOff = (
  segments: readonly string[],
  more: Omit<ResponseRead, "path"> = {},
  places: ReadonlyArray<readonly string[]> = [["data"], ["previous"]],
) =>
  readsAtPlaces(
    places.map((place) => [{ path: [...place, ...segments], ...more }]),
    "shown",
  );

describe("areInBody", () => {
  it.each<[string, string[][], boolean]>([
    ["a field of the body", [["json", "data"]], true],
    [
      "one of two fields",
      [
        ["json", "a"],
        ["body", "b"],
      ],
      true,
    ],
    ["a field or the status", [["json", "data"], ["status"]], false],
    ["the whole body", [["json"]], false],
    ["not in the response", [], false],
  ])(
    "tells whether a value that is %s is always a field",
    (_what, places, is) => {
      expect(areInBody(places, ["json", "body"])).toBe(is);
    },
  );
});

describe("readsAtPlaces", () => {
  it("leaves the reads of a value with one place as they are", () => {
    const read: ResponseRead = { path: ["data", "title"], readElsewhere: 1 };

    expect(readsAtPlaces([[read]], "shown")).toEqual([read]);
  });

  it("asks for one of two places when the value itself is used", () => {
    // use(data ?? previous)
    expect(readShapeOf(readsOff([]))).toEqual(
      record(
        { data: optionalShape(unknown), previous: optionalShape(unknown) },
        { requiredAnyOf: [{ keys: ["data", "previous"] }] },
      ),
    );
  });

  it("asks for a field at neither place alone, and lets both be null", () => {
    // (data ?? previous).title
    const title = record({ title: optionalShape(unknown) }, { nullSafe: true });

    expect(readShapeOf(readsOff(["title"]))).toEqual(
      record({ data: title, previous: title }),
    );
  });

  it("still says that an object inside a place may not be null", () => {
    // (data ?? previous).author.name
    const author = record({ name: optionalShape(unknown) });
    const place = record({ author }, { nullSafe: true });

    expect(readShapeOf(readsOff(["author", "name"]))).toEqual(
      record({ data: place, previous: place }),
    );
  });

  it("keeps the default of a read, with the field at every place", () => {
    // (data ?? previous).title ?? "Untitled"
    const reads = readsOff(["title"], {
      whenMissing: { is: "another", of: "title", among: 2 },
    });

    expect(readShapeOf(reads)).toMatchObject({
      readsWithDefault: [
        {
          paths: [
            ["data", "title"],
            ["previous", "title"],
          ],
        },
      ],
    });
  });

  it("takes the place before the step that differs", () => {
    // const page = (first ?? second).page; page.id
    const page = record({ id: optionalShape(unknown) });
    const reads = readsOff(["id"], {}, [
      ["first", "page"],
      ["second", "page"],
    ]);

    expect(readShapeOf(reads)).toEqual(
      record({
        first: record({ page }, { nullSafe: true }),
        second: record({ page }, { nullSafe: true }),
      }),
    );
  });
});
