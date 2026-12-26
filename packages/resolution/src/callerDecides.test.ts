// Which functions behind a call are there only for some callers, or only
// until something else is written over them, over facts written by hand.

import { describe, expect, it } from "vitest";

import {
  callFacts as calls,
  databaseOf,
  functionFacts as functions,
  handed,
} from "./handWrittenFacts.js";
import { reachedBodies } from "./index.js";

import type { Fact } from "./handWrittenFacts.js";
import type { CallReach } from "./index.js";

const MAIN = "f:0-100";
const SAVE = "f:200-300";
const LOG = "f:400-500";
const HELPER = "f:600-700";

const IN_HELPER = "f:610-620";
const CALLEE = "f:610-618";
const OPTIONS = "f:12-18";

/** `helper(options)`, called from `main` with an object that has `save` under `before`. */
const OPTIONS_PASSED: readonly Fact[] = [
  ...functions(MAIN, SAVE, LOG, HELPER),
  ["paramOf", HELPER, "0", "options"],
  ...calls(MAIN, "f:10-20", HELPER),
  ["callArg", "f:10-20", "0", OPTIONS],
  ["callOutsideTests", "f:10-20"],
  ["objectValue", OPTIONS],
  ["holdsProperty", OPTIONS, "before", SAVE],
];

/** A call in `helper` of what `CALLEE` comes to. */
const CALLS_CALLEE: readonly Fact[] = [
  ["makesCall", HELPER, IN_HELPER],
  ["call", IN_HELPER, CALLEE],
];

/** What the call in `helper` reaches from `main`. */
function callInHelper(...facts: readonly Fact[]): CallReach | undefined {
  const reached = reachedBodies(databaseOf([...OPTIONS_PASSED, ...facts]), [
    MAIN,
  ]);
  return reached.get(HELPER)?.calls.find(({ call }) => call === IN_HELPER);
}

describe("a function that comes from a caller", () => {
  it("is one the call may run when it is in a field of what the caller passed", () => {
    expect(
      callInHelper(...CALLS_CALLEE, [
        "readsProperty",
        CALLEE,
        "options",
        "before",
      ]),
    ).toMatchObject({ runs: [SAVE], mayVary: true, callsKept: false });
  });

  it("is certain when the function also comes to it for every caller", () => {
    const either: Fact[] = [
      ...CALLS_CALLEE,
      ["mayHold", CALLEE, "field"],
      ["writesAllStated", CALLEE],
      ["readsProperty", "field", "options", "before"],
    ];
    expect(callInHelper(...either, ["mayHold", CALLEE, SAVE])).toMatchObject({
      runs: [SAVE],
      mayVary: false,
    });
    expect(callInHelper(...either, ["mayHold", CALLEE, LOG])).toMatchObject({
      runs: [SAVE, LOG],
      mayVary: true,
    });
  });

  it("is one a call may pass on, by itself or in a list the caller made", () => {
    const passesOn: Fact[] = [
      ...calls(HELPER, IN_HELPER, "lib"),
      ["callArg", IN_HELPER, "0", "given"],
    ];
    expect(
      callInHelper(...passesOn, ["readsProperty", "given", "options", "before"])
        ?.hands,
    ).toEqual([handed(0, [SAVE], { mayVary: true })]);
    expect(
      callInHelper(
        ...passesOn,
        ["readsProperty", "given", "options", "steps"],
        ["holdsProperty", OPTIONS, "steps", "steps"],
        ["objectValue", "steps"],
        ["writtenEntryAt", "steps", "0", LOG, "value"],
      )?.hands,
    ).toEqual([handed(0, [LOG], { mayVary: true })]);
  });
});

describe("a function in a field that is written again", () => {
  /** `main` makes an object with `save` under `before`, and calls what is there. */
  const CALLS_BEFORE: readonly Fact[] = [
    ...functions(MAIN, SAVE, LOG, HELPER),
    ["binds", "options", OPTIONS],
    ["objectValue", OPTIONS],
    ["holdsProperty", OPTIONS, "before", "saves"],
    ["binds", "saves", SAVE],
    ["makesCall", MAIN, "f:30-40"],
    ["call", "f:30-40", "f:30-38"],
    ["readsProperty", "f:30-38", "options", "before"],
  ];

  function callOf(...facts: readonly Fact[]): CallReach | undefined {
    const reached = reachedBodies(databaseOf([...CALLS_BEFORE, ...facts]), [
      MAIN,
    ]);
    return reached.get(MAIN)?.calls.find(({ call }) => call === "f:30-40");
  }

  it("is certain when nothing writes there", () => {
    expect(callOf()).toMatchObject({
      runs: [SAVE],
      mayVary: false,
      callsKept: false,
    });
  });

  it("is one the call may run, with what a helper that is passed the value writes there", () => {
    expect(
      callOf(
        ["paramOf", HELPER, "0", "given"],
        ...calls(MAIN, "f:10-20", HELPER),
        ["callArg", "f:10-20", "0", "options"],
        ["callOutsideTests", "f:10-20"],
        ["storesProperty", "given", "before", LOG, "unplaced"],
      ),
    ).toMatchObject({ runs: [SAVE, LOG], mayVary: true, callsKept: false });
  });

  it("is one the call may run, and marked, when the write is through a value nothing leads to", () => {
    expect(
      callOf(["storesProperty", "other", "before", LOG, "unplaced"]),
    ).toMatchObject({ runs: [SAVE], mayVary: true, callsKept: true });
  });

  it("is certain when the write is a placeholder, or to a field of another name", () => {
    expect(
      callOf(
        ["storesProperty", "other", "before", "nil", "unplaced"],
        ["placeholderValue", "nil"],
        ["storesProperty", "other", "after", LOG, "unplaced"],
      ),
    ).toMatchObject({ runs: [SAVE], mayVary: false, callsKept: false });
  });
});
