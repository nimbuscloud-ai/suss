import { describe, expect, it } from "vitest";

import { olderPackFields } from "./olderPackFields.js";

/** A pack as plain JavaScript may have it, with fields the types no longer allow. */
const packWith = (...wraps: object[]) => ({
  name: "acme-web",
  discovery: wraps.map((one) => ({ wraps: one as never })),
});

describe("olderPackFields", () => {
  it("lists every entry that has to change, each once", () => {
    const use = {
      method: "use",
      targetPosition: 0,
      variadic: true,
      inStackOrder: true,
    };
    expect(
      olderPackFields(
        packWith(use, use, { method: "onError", targetPosition: 0 }),
      ),
    ).toBe(
      [
        "The acme-web pack was written for an older version of suss. To use it with this one, change its `wraps` entries:",
        '  `use`: replace `variadic: true` with `variadic: { pathCovers: "everythingBelow" }`, or with `"whatItMatches"` if a path covers only the routes it matches.',
        '  `use`: replace `inStackOrder: true` with `runs: "inOrder"`.',
        '  `onError`: add `runs: "whereverWritten"`, or `"inOrder"` if the framework runs the wrapper only for the routes registered after it.',
      ].join("\n"),
    );
  });

  it("accepts a pack with the new fields, and wrappers a constructor takes", () => {
    expect(
      olderPackFields({
        name: "acme-web",
        discovery: [
          {},
          {
            wraps: {
              method: "use",
              targetPosition: 0,
              variadic: { pathCovers: "whatItMatches" },
              runs: "inOrder",
            },
          },
          { wraps: { constructorOption: "defaultHook", targetPosition: 0 } },
        ],
      }),
    ).toBeNull();
  });
});
