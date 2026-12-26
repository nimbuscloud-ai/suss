// Whether a call that comes to a function may run something else as well,
// over facts written by hand.

import { describe, expect, it } from "vitest";

import {
  databaseOf,
  functionFacts as functions,
  handed,
} from "./handWrittenFacts.js";
import { reachedBodies } from "./index.js";

import type { Fact } from "./handWrittenFacts.js";
import type { CallReach } from "./index.js";

const MAIN = "f:0-100";
const SAVE = "f:200-300";
const PICK = "f:400-500";
const CALL = "f:30-40";

/** `main` calls the name `step`, which has `save` or `other`. */
const CALLS_STEP: readonly Fact[] = [
  ...functions(MAIN, SAVE),
  ["makesCall", MAIN, CALL],
  ["call", CALL, "step"],
  ["mayHold", "step", SAVE],
  ["mayHold", "step", "other"],
  ["writesAllStated", "step"],
];

function callIn(body: string, facts: readonly Fact[]): CallReach | undefined {
  return reachedBodies(databaseOf(facts), [body]).get(body)?.calls[0];
}

function callOfStep(...facts: readonly Fact[]): CallReach | undefined {
  return callIn(MAIN, [...CALLS_STEP, ...facts]);
}

const CERTAIN = { runs: [SAVE], mayVary: false, callsKept: false };
const POSSIBLE = { runs: [SAVE], mayVary: true, callsKept: true };

describe("what else a call may run", () => {
  it("counts a member of something outside the run, a call of it, and an import", () => {
    expect(
      callOfStep(["readsProperty", "other", "lib", "Trace"]),
    ).toMatchObject(POSSIBLE);
    expect(callOfStep(["call", "other", "lib"])).toMatchObject(POSSIBLE);
    expect(callOfStep(["imports", "other", "lib", "Trace"])).toMatchObject(
      POSSIBLE,
    );
  });

  it("counts a value that no fact says anything about", () => {
    expect(callOfStep()).toMatchObject(POSSIBLE);
    expect(callOfStep(["writtenValue", "other"])).toMatchObject(POSSIBLE);
  });

  it("counts one that a helper gives back", () => {
    expect(
      callOfStep(
        ...functions(PICK),
        ["call", "other", PICK],
        ["returnsValue", PICK, SAVE],
        ["returnsValue", PICK, "traced"],
        ["readsProperty", "traced", "lib", "Trace"],
      ),
    ).toMatchObject(POSSIBLE);
  });

  it("counts a function that has no body the run read", () => {
    expect(
      callOfStep(...functions("other"), ["noBody", "other"]),
    ).toMatchObject(POSSIBLE);
  });

  it("leaves out a placeholder, an object, and a function the rules find", () => {
    expect(callOfStep(["placeholderValue", "other"])).toMatchObject(CERTAIN);
    expect(callOfStep(["objectValue", "other"])).toMatchObject(CERTAIN);
    expect(callOfStep(["collectionValue", "other"])).toMatchObject(CERTAIN);
    expect(callOfStep(["binds", "other", SAVE])).toMatchObject(CERTAIN);
  });

  it("counts a function wrapped by a call as what the call gives back", () => {
    const closure = "f:410-490";
    const wrapped = callIn(MAIN, [
      ...functions(MAIN, PICK, closure),
      ["paramOf", PICK, "0", "next"],
      ["returnsValue", PICK, closure],
      ["containsFn", PICK, closure],
      ["makesCall", closure, "f:420-430"],
      ["call", "f:420-430", "next"],
      ["unwraps", PICK, "0"],
      ["makesCall", MAIN, CALL],
      ["call", CALL, "f:20-40"],
      ["call", "f:20-40", PICK],
      ["callArg", "f:20-40", "0", "help"],
      ["callOutsideTests", "f:20-40"],
      ["imports", "help", "lib", "Help"],
    ]);
    expect(wrapped).toMatchObject({
      runs: [closure],
      mayVary: false,
      callsKept: false,
    });
  });
});

/** `Server` declares the field `hook`, and `s` is one. */
const SERVER: readonly Fact[] = [
  ["objectValue", "Server"],
  ["holdsProperty", "Server", "hook", "Server.hook"],
  ["noValue", "Server.hook"],
  ["instanceOf", "s", "Server"],
];

describe("a field that a call's function may come from", () => {
  it("is something else while only its declaration is found", () => {
    expect(
      callOfStep(...SERVER, ["readsProperty", "other", "s", "hook"]),
    ).toMatchObject(POSSIBLE);
  });

  it("is certain when the object it is read from was written with it", () => {
    expect(
      callOfStep(
        ["readsProperty", "other", "options", "before"],
        ["objectValue", "options"],
        ["holdsProperty", "options", "before", SAVE],
      ),
    ).toMatchObject(CERTAIN);
  });

  it("is something else when the object itself may be another one", () => {
    const readsHook = (...facts: readonly Fact[]) =>
      callIn(MAIN, [
        ...functions(MAIN, SAVE),
        ...SERVER,
        ["makesCall", MAIN, CALL],
        ["call", CALL, "f:30-38"],
        ["readsProperty", "f:30-38", "o", "hook"],
        ["instanceOf", "o", "Server"],
        ["mayHold", "o", "made"],
        ["mayHold", "o", "another"],
        ["writesAllStated", "o"],
        ["call", "made", "Server"],
        ["allocates", "made", "Server"],
        ["holdsProperty", "made", "hook", SAVE],
        ...facts,
      ]);
    expect(readsHook(["imports", "another", "lib", "Default"])).toMatchObject(
      POSSIBLE,
    );
    expect(readsHook(["placeholderValue", "another"])).toMatchObject(CERTAIN);
  });

  it("ignores the interface's own declaration of a method", () => {
    const readsMethod: readonly Fact[] = [
      ["objectValue", "Store"],
      ["holdsProperty", "Store", "Save", "Store.Save"],
      ...functions("Store.Save"),
      ["noBody", "Store.Save"],
      ["instanceOf", "store", "Store"],
      ["readsProperty", "other", "store", "Save"],
    ];
    expect(callOfStep(...readsMethod)).toMatchObject(POSSIBLE);
    expect(
      callOfStep(
        ...readsMethod,
        ["objectValue", "Pg"],
        ["holdsProperty", "Pg", "Save", SAVE],
        ["mayHold", "store", "pg"],
        ["writesAllStated", "store"],
        ["instanceOf", "pg", "Pg"],
        ["allocates", "pg", "Pg"],
      ),
    ).toMatchObject(CERTAIN);
  });
});

/** `pick(step)`, whose callers pass it `save`. */
const PICKS: readonly Fact[] = [
  ...functions(MAIN, SAVE, PICK),
  ["paramOf", PICK, "0", "step"],
  ["makesCall", MAIN, CALL],
  ["call", CALL, "pick"],
  ["binds", "pick", PICK],
  ["callArg", CALL, "0", SAVE],
  ["callOutsideTests", CALL],
];

describe("a parameter that a function gives a default of its own", () => {
  const DEFAULT = "f:600-700";

  /** `if step == nil { step = default }` in `pick`. */
  const DEFAULTED: readonly Fact[] = [
    ...PICKS,
    ...functions(DEFAULT),
    ["mayHold", "step", DEFAULT],
  ];

  it("leaves a mark on the call, which can't list the default", () => {
    const calls: readonly Fact[] = [
      ["makesCall", PICK, "f:410-420"],
      ["call", "f:410-420", "step"],
    ];
    expect(callIn(PICK, [...PICKS, ...calls])).toMatchObject({
      callsParameter: "step",
      callsKept: false,
    });
    expect(callIn(PICK, [...DEFAULTED, ...calls])).toMatchObject({
      callsParameter: "step",
      callsKept: true,
    });
  });

  it("leaves a mark where it is passed on, as an argument or in a library's struct", () => {
    const missing = (position: number | string) =>
      handed(position, [], { mayVary: true });

    const asArgument: readonly Fact[] = [
      ["makesCall", PICK, "f:410-420"],
      ["call", "f:410-420", "lib.Do"],
      ["callArg", "f:410-420", "0", "step"],
    ];
    expect(callIn(PICK, [...DEFAULTED, ...asArgument])?.hands).toEqual([
      missing(0),
    ]);
    expect(callIn(PICK, [...PICKS, ...asArgument])?.hands).toEqual([]);

    const inStruct: readonly Fact[] = [
      ["makesCall", PICK, "f:410-420"],
      ["call", "f:410-420", "lib.Server"],
      ["holdsProperty", "f:410-420", "Handler", "step"],
    ];
    expect(callIn(PICK, [...DEFAULTED, ...inStruct])?.hands).toEqual([
      missing("Handler"),
    ]);
    expect(
      callIn(PICK, [...DEFAULTED, ...inStruct, ["objectValue", "lib.Server"]])
        ?.hands,
    ).toEqual([]);
  });

  // `s := default; if step != nil { s = step }; s()`
  it("isn't certain when a variable takes the parameter or the default", () => {
    const call = callIn(PICK, [
      ...PICKS,
      ...functions(DEFAULT),
      ["mayHold", "s", DEFAULT],
      ["mayHold", "s", "step"],
      ["writesAllStated", "s"],
      ["makesCall", PICK, "f:410-420"],
      ["call", "f:410-420", "s"],
    ]);
    expect(call).toMatchObject({
      runs: [DEFAULT],
      mayVary: true,
      callsKept: false,
      callsParameter: "step",
    });
  });

  // `func either(a, b) { if … { return a }; return b }` and `either(save, lib.Help)()`
  it("counts the argument a call gives back", () => {
    const either = (second: Fact) =>
      callIn(MAIN, [
        ...functions(MAIN, SAVE, PICK),
        ["paramOf", PICK, "0", "a"],
        ["paramOf", PICK, "1", "b"],
        ["returnsValue", PICK, "a"],
        ["returnsValue", PICK, "b"],
        ["makesCall", MAIN, CALL],
        ["call", CALL, "f:20-40"],
        ["call", "f:20-40", "pick"],
        ["binds", "pick", PICK],
        ["callArg", "f:20-40", "0", SAVE],
        ["callArg", "f:20-40", "1", "second"],
        ["callOutsideTests", "f:20-40"],
        ["writtenValue", "second"],
        second,
      ]);
    expect(either(["imports", "second", "lib", "Help"])).toMatchObject(
      POSSIBLE,
    );
    expect(either(["placeholderValue", "second"])).toMatchObject({
      runs: [SAVE],
      mayVary: true,
      callsKept: false,
    });
  });
});

describe("an entry of a table that the run can't follow", () => {
  /** `steps[k]()`, where `steps` has `save` and `other`. */
  const TABLE: readonly Fact[] = [
    ...functions(MAIN, SAVE),
    ["objectValue", "steps"],
    ["holdsProperty", "steps", "a", SAVE],
    ["holdsProperty", "steps", "b", "other"],
    ["writtenEntryAt", "steps", "0", SAVE, "value"],
    ["writtenEntryAt", "steps", "1", "other", "value"],
    ["makesCall", MAIN, CALL],
  ];
  const HELP: Fact = ["imports", "other", "lib", "Help"];

  it("leaves a mark on a call that may pick it", () => {
    const picks: readonly Fact[] = [
      ["call", CALL, "f:30-38"],
      ["choosesEntry", "f:30-38", "steps"],
    ];
    expect(callIn(MAIN, [...TABLE, ...picks, HELP])).toMatchObject(POSSIBLE);
    expect(
      callIn(MAIN, [...TABLE, ...picks, ["binds", "other", SAVE]]),
    ).toMatchObject(CERTAIN);
  });

  it("leaves the other entries certain in a call that is passed the whole table", () => {
    const passes: readonly Fact[] = [
      ["call", CALL, "lib.Do"],
      ["callArg", CALL, "0", "steps"],
    ];
    expect(callIn(MAIN, [...TABLE, ...passes, HELP])?.hands).toEqual([
      handed(0, [SAVE]),
    ]);
  });

  it("runs the closure a call in the table gives back", () => {
    const closure = "f:410-490";
    const made: readonly Fact[] = [
      ...functions(PICK, closure),
      ["call", "other", PICK],
      ["returnsValue", PICK, closure],
      ["call", CALL, "f:30-38"],
      ["choosesEntry", "f:30-38", "steps"],
    ];
    expect(callIn(MAIN, [...TABLE, ...made])).toMatchObject({
      runs: [SAVE, closure],
      callsKept: false,
    });
  });

  it("passes on an entry that was added later", () => {
    const added = "f:600-700";
    const call = callIn(MAIN, [
      ...TABLE,
      ...functions(added),
      ["binds", "other", SAVE],
      ["holdsUnderKey", "steps", added],
      ["call", CALL, "lib.Do"],
      ["callArg", CALL, "0", "steps"],
    ]);
    expect(call?.hands).toEqual([handed(0, [SAVE, added])]);
  });
});
