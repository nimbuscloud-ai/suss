// What the rules say about a call whose callee comes from a parameter,
// over facts written by hand: `const relay = (fn, key) => fn(key)`.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { calleeChecksAt, calleesPassedAt, callerQuestions } from "./index.js";

type Fact = [string, ...string[]];

function load(...groups: readonly (readonly Fact[])[]): Database {
  const db = new Database();
  for (const [relation, ...row] of groups.flat()) {
    db.add(relation, row);
  }
  return db;
}

const functionCalled = (name: string): readonly Fact[] => [
  ["func", `${name}Fn`],
  ["binds", name, `${name}Fn`],
];

const callOf = (site: string, callee: string): readonly Fact[] => [
  ["call", site, callee],
  ["callOutsideTests", site],
];

/** `relay`, `load` and `store`, where `relay` has the parameters `fn` and `key`. */
const RELAY: readonly Fact[] = [
  ...["relay", "load", "store"].flatMap(functionCalled),
  ["paramOf", "relayFn", "0", "relay#fn"],
  ["paramNamed", "relayFn", "fn", "relay#fn"],
  ["paramOf", "relayFn", "1", "relay#key"],
];

/** `relay(<first>)`, written under the name `site`. */
const relayed = (site: string, first: string): readonly Fact[] => [
  ...callOf(site, "relay"),
  ["callArg", site, "0", first],
];

const BOTH_PASSED = [
  ...relayed("passesLoad", "load"),
  ...relayed("passesStore", "store"),
];

const FROM_FN = { parameter: "relay#fn", of: ["relayFn"], optional: false };

const checkOf = (db: Database, call = "inner") =>
  calleeChecksAt(db, [call]).get(call);

describe("how sure it is what a call runs", () => {
  it("is certain of a function called by its name", () => {
    const db = load(RELAY, callOf("inner", "load"));

    expect(checkOf(db)).toEqual({
      runsSeveral: false,
      certain: ["loadFn"],
      from: [],
    });
  });

  it("gives the parameter that decides, and is certain of none", () => {
    const db = load(RELAY, BOTH_PASSED, callOf("inner", "relay#fn"));

    expect(checkOf(db)).toEqual({
      runsSeveral: true,
      certain: [],
      from: [{ ...FROM_FN, methods: [null] }],
    });
  });

  it("gives the method of the parameter that the call runs", () => {
    const db = load(
      RELAY,
      [["readsProperty", "fn.run", "relay#fn", "run"]],
      callOf("inner", "fn.run"),
    );

    expect(checkOf(db)?.from).toEqual([{ ...FROM_FN, methods: ["run"] }]);
  });

  it("may call the parameter itself through a method that runs its receiver", () => {
    const db = load(
      RELAY,
      [
        ["runsReceiver", "call"],
        ["readsProperty", "fn.call", "relay#fn", "call"],
      ],
      callOf("inner", "fn.call"),
    );

    const [from] = checkOf(db)?.from ?? [];
    expect(new Set(from?.methods)).toEqual(new Set([null, "call"]));
  });

  it.each([
    ["a fallback, which takes any function passed", "fallbackBranch", false],
    ["a condition, which may leave it out", "conditionalBranch", true],
  ])("may come from the parameter through %s", (_, branch, optional) => {
    const db = load(
      RELAY,
      [
        [branch, "either", "relay#fn"],
        [branch, "either", "load"],
      ],
      callOf("inner", "either"),
    );

    expect(checkOf(db)).toMatchObject({
      certain: ["loadFn"],
      from: [{ ...FROM_FN, methods: [null], optional }],
    });
  });
});

describe("the questions a walk out through the callers asks", () => {
  it("lead from a call of a parameter to what each caller passes for it", () => {
    const db = load(RELAY, BOTH_PASSED, callOf("inner", "relay#fn"));
    const walk = callerQuestions(db);

    const [from] = walk.calleeChecksAt(["inner"]).get("inner")?.from ?? [];
    const relay = from?.of[0] ?? "";
    const callers = walk.callersOf([relay]).get(relay) ?? [];
    expect(walk.mayHaveUnreadCallers(relay)).toBe(false);
    const passed = walk.calleesPassedAt(
      callers.map(({ call }) => ({
        call,
        parameter: "relay#fn",
        method: null,
      })),
    );
    expect(new Set(passed.flatMap(({ functions }) => functions))).toEqual(
      new Set(["loadFn", "storeFn"]),
    );
  });
});

describe("what a call passes for a callee", () => {
  const passedAt = (db: Database, call: string, method: string | null = null) =>
    calleesPassedAt(db, [{ call, parameter: "relay#fn", method }])[0];

  it("is the function of each caller, asked together or alone", () => {
    const db = load(RELAY, BOTH_PASSED);
    const questions = ["passesStore", "passesLoad"].map((call) => ({
      call,
      parameter: "relay#fn",
      method: null,
    }));
    const passes = (fn: string) => ({
      passedOn: null,
      functions: [fn],
      isComplete: true,
    });

    expect(calleesPassedAt(db, questions)).toEqual([
      passes("storeFn"),
      passes("loadFn"),
    ]);
    expect(passedAt(load(RELAY, BOTH_PASSED), "passesLoad")).toEqual(
      passes("loadFn"),
    );
  });

  it("is the caller's own parameter when it passes one on", () => {
    const db = load(
      RELAY,
      functionCalled("twice"),
      [["paramOf", "twiceFn", "0", "twice#fn"]],
      relayed("passesOn", "twice#fn"),
      callOf("outer", "twice"),
      [["callArg", "outer", "0", "load"]],
    );

    expect(passedAt(db, "passesOn")?.passedOn).toEqual({
      parameter: "twice#fn",
      of: ["twiceFn"],
    });
  });

  it("is nothing for a value that leads to no function", () => {
    const db = load(RELAY, relayed("passesUnknown", "config"));

    expect(passedAt(db, "passesUnknown")).toEqual({
      passedOn: null,
      functions: [],
      isComplete: true,
    });
  });

  it("is the parameter's default only where the call passes nothing", () => {
    const db = load(
      RELAY,
      [["paramDefault", "relay#fn", "store"]],
      relayed("passesLoad", "load"),
      callOf("passesNone", "relay"),
    );

    expect(passedAt(db, "passesNone")?.functions).toEqual(["storeFn"]);
    expect(passedAt(db, "passesLoad")?.functions).toEqual(["loadFn"]);
  });

  it("is either function where a condition picks what is passed", () => {
    const db = load(
      RELAY,
      [
        ["conditionalBranch", "picked", "load"],
        ["conditionalBranch", "picked", "store"],
      ],
      relayed("passesPicked", "picked"),
    );

    expect(new Set(passedAt(db, "passesPicked")?.functions)).toEqual(
      new Set(["loadFn", "storeFn"]),
    );
  });

  it("is the method of an object that is passed", () => {
    const db = load(
      RELAY,
      [
        ["objectValue", "service"],
        ["holdsProperty", "service", "run", "load"],
        ["holdsProperty", "service", "stop", "store"],
      ],
      relayed("passesService", "service"),
    );

    expect(passedAt(db, "passesService", "run")).toEqual({
      passedOn: null,
      functions: ["loadFn"],
      isComplete: true,
    });
  });

  it("may be a subclass's method when nothing shows where the object was made", () => {
    const db = load(
      RELAY,
      [
        ["objectValue", "Base"],
        ["holdsProperty", "Base", "run", "loadFn"],
        ["objectValue", "Derived"],
        ["extends", "Derived", "Base"],
        ["holdsProperty", "Derived", "run", "storeFn"],
        ["call", "made", "Base"],
        ["writtenValue", "made"],
        ["instanceOf", "given", "Base"],
      ],
      relayed("passesMade", "made"),
      relayed("passesGiven", "given"),
    );

    expect(passedAt(db, "passesMade", "run")).toMatchObject({
      functions: ["loadFn"],
      isComplete: true,
    });
    expect(passedAt(db, "passesGiven", "run")?.isComplete).toBe(false);
  });
});
