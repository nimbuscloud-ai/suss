import { describe, expect, it } from "vitest";

import { withWrapperMetadata } from "./metadata.js";
import {
  registrationConditions,
  wrapperChain,
  wrapperFor,
  wrapperIndex,
  wrappersAround,
} from "./wrapperChain.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  WrapperReference,
} from "./index.js";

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

describe("registrationConditions", () => {
  const test = (sourceText: string): Predicate => ({
    type: "opaque",
    sourceText,
    reason: "complexExpression",
  });
  const check: WrapperReference = { file: "src/a.ts", name: "check" };
  const outcome = (
    conditions: Predicate[],
    from: WrapperReference = check,
  ): Transition => ({
    id: "denied",
    conditions,
    output: { type: "delegate", to: "next" },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: false,
    metadata: withWrapperMetadata(undefined, { from }),
  });
  const registered = (...applied: WrapperReference[]): BehavioralSummary => ({
    ...unit("route", "src/routes.ts", 1),
    metadata: withWrapperMetadata(undefined, { applied }),
  });

  it("gives what the registration tests, without the outcome's own conditions", () => {
    const route = registered({ ...check, conditions: [test("signed_in")] });

    expect(
      registrationConditions(
        route,
        outcome([test("signed_in"), test("banned")]),
      ),
    ).toEqual([test("signed_in")]);
  });

  it("takes the registration an outcome starts with when there are two", () => {
    const route = registered(
      check,
      { ...check, conditions: [test("signed_in")] },
      { ...check, conditions: [test("local")] },
    );

    expect(registrationConditions(route, outcome([test("local")]))).toEqual([
      test("local"),
    ]);
    expect(registrationConditions(route, outcome([test("banned")]))).toEqual(
      [],
    );
  });

  it("gives nothing for the unit's own outcome, or a wrapper that always runs", () => {
    const route = registered(check, {
      ...check,
      line: 8,
      conditions: [test("local")],
    });
    const { metadata: _metadata, ...own } = outcome([test("local")]);

    expect(registrationConditions(route, own)).toEqual([]);
    expect(registrationConditions(route, outcome([test("local")]))).toEqual([]);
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
