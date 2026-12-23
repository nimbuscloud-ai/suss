import { describe, expect, it } from "vitest";

import { parseSummary } from "./index.js";
import { withWrapperMetadata } from "./metadata.js";
import {
  wrapperChain,
  wrapperFor,
  wrapperIndex,
  wrapperOutcomesFor,
  wrappersAround,
} from "./wrapperChain.js";

import type { BehavioralSummary, WrapperReference } from "./index.js";

function unit(name: string, file: string, line: number): BehavioralSummary {
  return {
    kind: "middleware",
    location: { file, range: { start: line, end: line + 5 }, exportName: name },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("wrapperIndex", () => {
  const first = unit("use", "src/app.ts", 3);
  const second = unit("use", "src/app.ts", 9);
  const index = wrapperIndex([first, second]);

  it("takes the one that starts on the line the reference gives", () => {
    expect(
      wrapperFor(index, { file: "src/app.ts", name: "use", line: 9 }),
    ).toBe(second);
  });

  it("takes the first of that name when the reference gives no line", () => {
    expect(wrapperFor(index, { file: "src/app.ts", name: "use" })).toBe(first);
  });

  it("falls back to the first when no summary starts on that line", () => {
    expect(
      wrapperFor(index, { file: "src/app.ts", name: "use", line: 40 }),
    ).toBe(first);
  });

  it("takes the function a factory returns when both are on one line", () => {
    const factory = unit("requires", "src/guards.ts", 2);
    const returned = unit("requires", "src/guards.ts", 2);
    returned.identity.nameKind = "label";

    expect(
      wrapperFor(wrapperIndex([factory, returned]), {
        file: "src/guards.ts",
        name: "requires",
        line: 2,
      }),
    ).toBe(returned);
  });

  it("finds nothing for a file the run has no summaries from", () => {
    expect(
      wrapperFor(index, { file: "src/other.ts", name: "use" }),
    ).toBeUndefined();
  });
});

describe("wrapperOutcomesFor", () => {
  const guard = unit("requireCaller", "src/guard.ts", 3);
  const index = wrapperIndex([guard]);
  const basicAuth: WrapperReference = {
    file: "hono/basic-auth",
    name: "basicAuth",
    library: {
      refuses: [{ when: "the request has no valid credentials", status: 401 }],
    },
  };

  it("gives a project's wrapper its summary", () => {
    expect(
      wrapperOutcomesFor(index, {
        file: "src/guard.ts",
        name: "requireCaller",
      }),
    ).toBe(guard);
  });

  it("writes a library's outcomes out as a summary, which the run has none of", () => {
    const summary = wrapperOutcomesFor(index, basicAuth);

    expect(parseSummary(summary)).toMatchObject({
      kind: "middleware",
      identity: { name: "basicAuth" },
      transitions: [
        {
          conditions: [
            {
              type: "opaque",
              sourceText: "the request has no valid credentials",
            },
          ],
          output: {
            type: "response",
            statusCode: { type: "literal", value: 401 },
          },
        },
      ],
      gaps: [],
    });
    expect(wrapperFor(index, basicAuth)).toBeUndefined();
  });

  it("marks it as read in part when the library may send something else", () => {
    const library = { refuses: [], mayAlso: "a strategy may respond" };

    expect(
      wrapperOutcomesFor(index, { ...basicAuth, library })?.gaps,
    ).toMatchObject([
      { type: "unreadOutcome", description: "a strategy may respond" },
    ]);
  });

  it("gives nothing for a library's wrapper no pack lists", () => {
    expect(
      wrapperOutcomesFor(index, { file: "helmet", name: "default" }),
    ).toBeUndefined();
  });
});

describe("wrapperChain", () => {
  it("gives the wrappers a unit records, in the order they run", () => {
    const applied = [
      { file: "src/a.ts", name: "outer" },
      { file: "src/b.ts", name: "inner" },
    ];
    const route: BehavioralSummary = {
      ...unit("route", "src/routes.ts", 1),
      metadata: withWrapperMetadata(undefined, { applied }),
    };

    expect(wrapperChain(route)).toEqual(applied);
  });

  it("gives nothing for a unit with no wrappers", () => {
    expect(wrapperChain(unit("route", "src/routes.ts", 1))).toEqual([]);
  });
});

describe("wrappersAround", () => {
  const outer = unit("outer", "src/a.ts", 3);
  const route: BehavioralSummary = {
    ...unit("route", "src/routes.ts", 1),
    metadata: withWrapperMetadata(undefined, {
      applied: [
        { file: "src/a.ts", name: "outer" },
        { file: "src/vendor.ts", name: "fromAPackage" },
      ],
    }),
  };

  it("gives the summary behind each reference the run has one for", () => {
    expect(wrappersAround([route, outer])(route)).toEqual([outer]);
  });

  it("gives nothing for a unit that records no wrappers", () => {
    expect(wrappersAround([route, outer])(outer)).toEqual([]);
  });
});
