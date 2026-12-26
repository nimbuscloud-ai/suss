import { describe, expect, it } from "vitest";

import { helperTesting, ownConditions } from "./helperTests.js";
import { diffSummaries, parseSummary } from "./index.js";
import { withWrapperMetadata } from "./metadata.js";

import type { BehavioralSummary, Predicate, Transition } from "./index.js";

const HANDLE = { file: "src/handle.ts", name: "handle" };

const statusIs = (value: number): Predicate => ({
  type: "comparison",
  left: { type: "dependency", name: "fetch", accessChain: ["status"] },
  op: "eq",
  right: { type: "literal", value },
});

const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

function path(
  conditions: Predicate[],
  tested: Predicate[],
  more: Partial<Transition> = {},
): Transition {
  return {
    id: `t:${JSON.stringify(conditions)}`,
    conditions,
    output: { type: "return", value: null },
    effects: [],
    location: { start: 3, end: 3 },
    isDefault: false,
    ...(tested.length === 0
      ? {}
      : {
          metadata: withWrapperMetadata(undefined, {
            tested: [{ from: HANDLE, conditions: tested }],
          }),
        }),
    ...more,
  };
}

function client(transitions: Transition[]): BehavioralSummary {
  return {
    kind: "client",
    location: {
      file: "src/client.ts",
      range: { start: 1, end: 9 },
      exportName: "loadLines",
    },
    identity: {
      name: "loadLines",
      exportPath: ["loadLines"],
      boundaryBinding: null,
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("ownConditions", () => {
  it("leaves out what the helper tests, and keeps the unit's own test beside it", () => {
    const both = path(
      [statusIs(409), not(statusIs(422))],
      [not(statusIs(422))],
    );

    expect(ownConditions(both)).toEqual([statusIs(409)]);
  });

  it("gives every condition of a path from a summary without the field", () => {
    const conditions = [statusIs(409), not(statusIs(422))];

    expect(ownConditions(path(conditions, []))).toEqual(conditions);
  });

  it("finds the test after another one was put in front of it or taken out", () => {
    const tested = [statusIs(422)];
    const [before, own] = [statusIs(200), statusIs(409)];

    expect(ownConditions(path([before, own, statusIs(422)], tested))).toEqual([
      before,
      own,
    ]);
    expect(ownConditions(path([own], tested))).toEqual([own]);
  });

  it("finds the test in a summary read from a file, whose keys can come in another order", () => {
    const written = client([
      path([statusIs(409), statusIs(422)], [statusIs(422)]),
    ]);
    const { transitions } = parseSummary(JSON.parse(JSON.stringify(written)));
    const reordered = {
      ...(transitions[0] as Transition),
      conditions: [
        { right: { value: 422, type: "literal" }, op: "eq", ...statusIs(422) },
      ] as Predicate[],
    };

    expect(ownConditions(reordered)).toEqual([]);
  });
});

describe("helperTesting", () => {
  it("gives the helper for its test and nothing for the unit's own", () => {
    const both = path([statusIs(409), statusIs(422)], [statusIs(422)]);

    expect(helperTesting(both, statusIs(422))).toEqual(HANDLE);
    expect(helperTesting(both, statusIs(409))).toBeUndefined();
  });
});

describe("a diff of a unit whose helper tests the status", () => {
  it("has nothing to say when a test moved into the helper", () => {
    const diff = diffSummaries(
      client([path([statusIs(422)], [])]),
      client([path([statusIs(422)], [statusIs(422)])]),
    );

    expect(diff.changedTransitions).toEqual([]);
    expect(diff.addedTransitions).toEqual([]);
    expect(diff.removedTransitions).toEqual([]);
  });

  it("reports a guard in front of the helper's test as one change", () => {
    const diff = diffSummaries(
      client([path([statusIs(422)], [statusIs(422)])]),
      client([path([statusIs(200), statusIs(410)], [statusIs(410)])]),
    );

    expect(diff.changedTransitions).toHaveLength(1);
    expect(diff.addedTransitions).toEqual([]);
    expect(diff.removedTransitions).toEqual([]);
  });

  it("still reports a change in what a wrapper records beside it", () => {
    const wrapped = (caught: boolean) =>
      client([
        path([statusIs(422)], [], {
          metadata: withWrapperMetadata(undefined, {
            tested: [{ from: HANDLE, conditions: [statusIs(422)] }],
            caught,
          }),
        }),
      ]);

    expect(
      diffSummaries(wrapped(false), wrapped(true)).changedTransitions,
    ).toHaveLength(1);
  });
});
