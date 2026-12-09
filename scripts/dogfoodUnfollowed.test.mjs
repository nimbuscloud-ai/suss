import assert from "node:assert/strict";
import { test } from "node:test";

import { countUnfollowedCalls } from "./dogfoodUnfollowed.mjs";

function unfollowedGap(callee, description) {
  return {
    type: "unfollowedCall",
    conditions: [],
    consequence: "unknown",
    description:
      description ??
      `The call to ${callee} runs through a parameter, and the callers in this run don't pass it a function by name. What runs there is missing from this summary`,
    ...(callee === undefined ? {} : { callee }),
  };
}

function makeSummary({
  name,
  file = "packages/alpha/src/index.ts",
  start = 10,
  end = 40,
  kind = "caller",
  recognition = "package-exports:@suss/alpha",
  target = "targetA",
  gaps = [],
  calls = [],
  receiverConstruction,
}) {
  return {
    kind,
    location: {
      workspace: "@suss/alpha",
      file,
      range: { start, end },
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding:
        kind === "test"
          ? null
          : {
              transport: "in-process",
              recognition,
              semantics:
                recognition === "reachable"
                  ? { name: "function-call" }
                  : {
                      name: "function-call",
                      package: "@suss/beta",
                      exportPath: [target],
                    },
            },
    },
    inputs: [],
    transitions:
      calls.length === 0
        ? []
        : [
            {
              conditions: [],
              effects: calls.map(({ callee, summary }) => ({
                type: "invocation",
                callee,
                summary,
              })),
            },
          ],
    gaps,
    confidence: { level: "high", reasons: [] },
    ...(receiverConstruction === undefined ? {} : { receiverConstruction }),
  };
}

test("multiple caller summaries for one function count each callee once", () => {
  const sharedGaps = [
    unfollowedGap("options.onEvent"),
    unfollowedGap("options.onMetric"),
  ];
  const summaries = [
    makeSummary({ name: "runTask", target: "readA", gaps: sharedGaps }),
    makeSummary({ name: "runTask", target: "readB", gaps: sharedGaps }),
    makeSummary({ name: "runTask", target: "readC", gaps: sharedGaps }),
  ];
  assert.equal(countUnfollowedCalls(summaries), 2);
});

test("a library summary and caller summaries for one function count each pair once", () => {
  const gap = unfollowedGap("options.onEvent");
  const summaries = [
    makeSummary({ name: "runTask", kind: "library", gaps: [gap] }),
    makeSummary({ name: "runTask", kind: "caller", target: "a", gaps: [gap] }),
    makeSummary({ name: "runTask", kind: "caller", target: "b", gaps: [gap] }),
  ];
  assert.equal(countUnfollowedCalls(summaries), 1);
});

test("distinct functions in one file calling the same callee count separately", () => {
  const gap = unfollowedGap("cb");
  const summaries = [
    makeSummary({ name: "apply", start: 10, end: 20, gaps: [gap] }),
    makeSummary({ name: "apply", start: 30, end: 40, gaps: [gap] }),
  ];
  assert.equal(countUnfollowedCalls(summaries), 2);
});

test("receiver-construction copies of one written function count once", () => {
  const gap = unfollowedGap("this.handler.run");
  const summaries = [
    makeSummary({
      name: "dispatch",
      receiverConstruction: "HandlerA",
      gaps: [gap],
    }),
    makeSummary({
      name: "dispatch",
      receiverConstruction: "HandlerB",
      gaps: [gap],
    }),
  ];
  assert.equal(countUnfollowedCalls(summaries), 1);
});

test("non-unfollowed gaps are ignored and a nameless unfollowed gap falls back to description", () => {
  const summaries = [
    makeSummary({
      name: "runTask",
      target: "a",
      gaps: [
        {
          type: "unreadOutcome",
          conditions: [],
          consequence: "unknown",
          description: "unread outcome",
        },
        unfollowedGap(undefined, "The call couldn't be followed"),
      ],
    }),
    makeSummary({
      name: "runTask",
      target: "b",
      gaps: [unfollowedGap(undefined, "The call couldn't be followed")],
    }),
  ];
  assert.equal(countUnfollowedCalls(summaries), 1);
});

test("test units and helpers only tests reach are excluded while shared helpers stay counted", () => {
  const testOnlyHelper = makeSummary({
    name: "testOnlyHelper",
    file: "packages/alpha/src/helpers.ts",
    start: 1,
    end: 10,
    kind: "library",
    recognition: "reachable",
    gaps: [unfollowedGap("onlyFromTest")],
  });
  const sharedHelper = makeSummary({
    name: "sharedHelper",
    file: "packages/alpha/src/helpers.ts",
    start: 20,
    end: 30,
    kind: "library",
    recognition: "reachable",
    gaps: [unfollowedGap("fromSourceAndTest")],
  });
  const testUnit = makeSummary({
    name: "runs helpers",
    file: "packages/alpha/src/index.test.ts",
    start: 1,
    end: 20,
    kind: "test",
    gaps: [unfollowedGap("inTest")],
    calls: [
      {
        callee: "testOnlyHelper",
        summary: "packages/alpha/src/helpers.ts::testOnlyHelper",
      },
      {
        callee: "sharedHelper",
        summary: "packages/alpha/src/helpers.ts::sharedHelper",
      },
    ],
  });
  const sourceEntry = makeSummary({
    name: "entry",
    file: "packages/alpha/src/index.ts",
    start: 1,
    end: 20,
    kind: "library",
    gaps: [],
    calls: [
      {
        callee: "sharedHelper",
        summary: "packages/alpha/src/helpers.ts::sharedHelper",
      },
    ],
  });

  assert.equal(
    countUnfollowedCalls([testUnit, sourceEntry, testOnlyHelper, sharedHelper]),
    1,
  );
});
