// Where a function literal runs: with the function it is written in, in a
// task beside it, or later, when another call runs it.

import { describe, expect, it } from "vitest";

import {
  callFacts as calls,
  databaseOf,
  functionFacts as functions,
  handed,
} from "./handWrittenFacts.js";
import { reachedBodies } from "./index.js";
import { askResolution } from "./program.js";
import { REACH_QUESTION } from "./reach.js";
import { readCallReach } from "./reachedBodies.js";

import type { Fact } from "./handWrittenFacts.js";
import type { BodyReach } from "./index.js";

const MAIN = "f:0-100";
const OUTER = "f:20-90";
const INNER = "f:40-80";
const LOG = "f:400-500";

const HELPER = "f:600-700";
const HELPER_PARAMETER = "work";
const LATER = "f:800-900";

const PASSES_OUTER = "f:16-92";
const LOGS_IN_OUTER = "f:25-35";

/** `main` around `OUTER` around `INNER`, both inline, and each calling `log`. */
const NESTED: readonly Fact[] = [
  ...functions(MAIN, OUTER, INNER, LOG),
  ["containsFn", MAIN, OUTER],
  ["inlineFn", OUTER],
  ["containsFn", OUTER, INNER],
  ["inlineFn", INNER],
  ...calls(MAIN, "f:5-15", LOG),
  ...calls(OUTER, LOGS_IN_OUTER, LOG),
  ...calls(INNER, "f:45-55", LOG),
];

/** A call of something that is no name, such as a literal or a parameter. */
function callsDirectly(caller: string, call: string, callee: string): Fact[] {
  return [
    ["makesCall", caller, call],
    ["call", call, callee],
  ];
}

function started(call: string): Fact {
  return ["startsTask", call, call];
}

function passes(call: string, value: string): Fact[] {
  return [
    ["callArg", call, "0", value],
    ["callOutsideTests", call],
  ];
}

/** `main` passes `OUTER` to `helper(work)`. */
const PASSED: readonly Fact[] = [
  ...NESTED,
  ...functions(HELPER),
  ["paramOf", HELPER, "0", HELPER_PARAMETER],
  ...calls(MAIN, PASSES_OUTER, HELPER),
  ...passes(PASSES_OUTER, OUTER),
];

/** `later` runs what `helper` put in a table. */
const STORED: readonly Fact[] = [
  ...functions(LATER),
  ["objectValue", "table"],
  ["holdsUnderKey", "table", HELPER_PARAMETER],
  ["makesCall", LATER, "f:810-820"],
  ["call", "f:810-820", "f:810-818"],
  ["choosesEntry", "f:810-818", "table"],
];

function reach(
  facts: readonly Fact[],
  ...roots: readonly string[]
): Map<string, BodyReach> {
  return reachedBodies(databaseOf(facts), roots.length > 0 ? roots : [MAIN]);
}

function callsOf(body: BodyReach | undefined): string[] {
  return (body?.calls ?? []).map(({ call }) => call);
}

/** Each call of a body that starts a task, and each one that passes a function to run in one. */
function tasksOf(body: BodyReach | undefined): string[] {
  return (body?.calls ?? [])
    .filter(
      ({ startsTask, hands }) => startsTask || hands.some((one) => one.asTask),
    )
    .map(({ call }) => call);
}

/** Expects that `OUTER` runs as part of `main` and nowhere else. */
function expectInPlace(reached: ReadonlyMap<string, BodyReach>): void {
  expect(reached.get(MAIN)?.inline).toEqual([OUTER, INNER]);
  expect(callsOf(reached.get(MAIN))).toContain(LOGS_IN_OUTER);
  expect(reached.get(OUTER)?.hasUnit).toBe(false);
}

/** Expects that `OUTER` is a unit, and that `main` does nothing of what it does. */
function expectApart(reached: ReadonlyMap<string, BodyReach>): void {
  expect(reached.get(MAIN)?.inline).toEqual([]);
  expect(callsOf(reached.get(MAIN))).not.toContain(LOGS_IN_OUTER);
  expect(reached.get(OUTER)?.hasUnit).toBe(true);
  expect(callsOf(reached.get(OUTER))).toEqual([LOGS_IN_OUTER, "f:45-55"]);
}

describe("a literal called where it is written", () => {
  const CALLED: readonly Fact[] = [
    ...NESTED,
    ...callsDirectly(MAIN, "f:20-92", OUTER),
  ];

  it("runs as part of the function around it", () => {
    const reached = reach(CALLED);
    expectInPlace(reached);
    expect(callsOf(reached.get(MAIN))).toEqual([
      "f:5-15",
      "f:20-92",
      LOGS_IN_OUTER,
      "f:45-55",
    ]);
    expect(tasksOf(reached.get(MAIN))).toEqual([]);
  });

  it("is a task when the call is started, and its calls are still followed", () => {
    const reached = reach([...CALLED, started("f:20-92")]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual(["f:20-92"]);
    expect(reached.has(LOG)).toBe(true);
  });

  it("keeps a task it starts itself out of its own calls", () => {
    const reached = reach([
      ...CALLED,
      started("f:20-92"),
      ...callsDirectly(OUTER, "f:40-82", INNER),
      started("f:40-82"),
    ]);
    expect(reached.get(OUTER)?.inline).toEqual([]);
    expect(callsOf(reached.get(OUTER))).toEqual([LOGS_IN_OUTER, "f:40-82"]);
    expect(callsOf(reached.get(INNER))).toEqual(["f:45-55"]);
  });

  it("has a unit of its own when the run starts at it", () => {
    expect(reach(CALLED, MAIN, OUTER).get(OUTER)?.hasUnit).toBe(true);
  });

  it("isn't counted when the adapter doesn't state it as inline", () => {
    const reached = reach([
      ...functions(MAIN, OUTER, LOG),
      ["containsFn", MAIN, OUTER],
      ...calls(OUTER, LOGS_IN_OUTER, LOG),
    ]);
    expect(reached.get(MAIN)).toEqual({ calls: [], inline: [], hasUnit: true });
    expect(reached.has(LOG)).toBe(false);
  });
});

describe("a literal passed to a call", () => {
  it("runs as part of the function around it when the callee is a library's", () => {
    expectInPlace(
      reach([
        ...NESTED,
        ...callsDirectly(MAIN, PASSES_OUTER, "library"),
        ...passes(PASSES_OUTER, OUTER),
      ]),
    );
  });

  it("runs as part of the function around it when the callee calls its parameter", () => {
    const reached = reach([
      ...PASSED,
      ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
    ]);
    expectInPlace(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([]);
  });

  it("is a task when the call it is passed to is started", () => {
    const reached = reach([...PASSED, started(PASSES_OUTER)]);
    expectApart(reached);
    expect(reached.get(MAIN)?.calls[1]?.hands).toEqual([
      handed(0, [OUTER], { asTask: true }),
    ]);
  });

  it("is a task when the call starts that argument", () => {
    const reached = reach([
      ...NESTED,
      ...callsDirectly(MAIN, PASSES_OUTER, "spawn"),
      ...passes(PASSES_OUTER, "argument"),
      ["binds", "argument", OUTER],
      ["startsTask", PASSES_OUTER, "argument"],
    ]);
    expectApart(reached);
    expect(reached.get(MAIN)?.calls[1]).toMatchObject({
      startsTask: false,
      hands: [{ position: 0, functions: [OUTER], asTask: true }],
    });
  });

  it("is a task when the callee starts its parameter", () => {
    const reached = reach([
      ...PASSED,
      ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
      started("f:610-620"),
    ]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([PASSES_OUTER]);
  });

  it("is a task when the callee calls its parameter inside a literal it starts", () => {
    const literal = "f:610-690";
    const reached = reach([
      ...PASSED,
      ...functions(literal),
      ["containsFn", HELPER, literal],
      ["inlineFn", literal],
      ...callsDirectly(HELPER, "f:610-692", literal),
      started("f:610-692"),
      ...callsDirectly(literal, "f:620-630", HELPER_PARAMETER),
    ]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([PASSES_OUTER]);
  });

  it("is a task when the callee passes it on to a function that starts it", () => {
    const starts = "f:1000-1100";
    const reached = reach([
      ...PASSED,
      ...functions(starts),
      ...calls(HELPER, "f:610-620", starts),
      ...passes("f:610-620", HELPER_PARAMETER),
      ["paramOf", starts, "0", "job"],
      ...callsDirectly(starts, "f:1010-1020", "job"),
      started("f:1010-1020"),
    ]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([PASSES_OUTER]);
  });

  it("runs as part of the function around it when the callee starts it on one path and calls it on another", () => {
    const reached = reach([
      ...PASSED,
      ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
      started("f:610-620"),
      ...callsDirectly(HELPER, "f:630-640", HELPER_PARAMETER),
    ]);
    expectInPlace(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([]);
  });

  it("runs as part of the function around it when that function passes it to itself", () => {
    const reached = reach([
      ...NESTED,
      ["paramOf", MAIN, "0", HELPER_PARAMETER],
      ...calls(MAIN, PASSES_OUTER, MAIN),
      ...passes(PASSES_OUTER, OUTER),
      ...callsDirectly(OUTER, "f:60-65", HELPER_PARAMETER),
    ]);
    expectInPlace(reached);
  });

  it("runs as part of the function around it when the callee passes it to itself before calling it", () => {
    const reached = reach([
      ...PASSED,
      ...calls(HELPER, "f:610-620", HELPER),
      ...passes("f:610-620", HELPER_PARAMETER),
      ...callsDirectly(HELPER, "f:630-640", HELPER_PARAMETER),
    ]);
    expectInPlace(reached);
  });

  it("is a task when the callee passes it on inside a literal it starts", () => {
    const literal = "f:610-690";
    const calling = "f:1000-1100";
    const reached = reach([
      ...PASSED,
      ...functions(literal, calling),
      ["containsFn", HELPER, literal],
      ["inlineFn", literal],
      ...callsDirectly(HELPER, "f:610-692", literal),
      started("f:610-692"),
      ...calls(literal, "f:620-630", calling),
      ...passes("f:620-630", HELPER_PARAMETER),
      ["paramOf", calling, "0", "job"],
      ...callsDirectly(calling, "f:1010-1020", "job"),
    ]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([PASSES_OUTER]);
  });

  it("is marked for a function that is no literal too", () => {
    const reached = reach([
      ...functions(MAIN, HELPER, LOG),
      ["paramOf", HELPER, "0", HELPER_PARAMETER],
      ...calls(MAIN, PASSES_OUTER, HELPER),
      ...passes(PASSES_OUTER, LOG),
      ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
      started("f:610-620"),
    ]);
    expect(reached.get(MAIN)?.calls[0]?.hands).toEqual([
      handed(0, [LOG], { asTask: true }),
    ]);
  });
});

describe("a literal in a field of a library's value", () => {
  const COMMAND: readonly Fact[] = [
    ...NESTED,
    ["makesCall", MAIN, PASSES_OUTER],
    ["call", PASSES_OUTER, "lib.Command"],
    ["holdsProperty", PASSES_OUTER, "Run", OUTER],
  ];

  it("is a unit, since the library calls it later", () => {
    expectApart(reach(COMMAND));
  });

  it("is a task when the call on that value is started", () => {
    const reached = reach([
      ...NESTED,
      ["storesProperty", "command", "Run", OUTER, "name"],
      ["makesCall", MAIN, PASSES_OUTER],
      ["call", PASSES_OUTER, "command.Execute"],
      ["readsProperty", "command.Execute", "command", "Execute"],
      started(PASSES_OUTER),
    ]);
    expectApart(reached);
    expect(tasksOf(reached.get(MAIN))).toEqual([PASSES_OUTER]);
    expect(reached.get(MAIN)?.calls[1]?.hands).toEqual([
      handed("Run", [OUTER], { asTask: true }),
    ]);
  });
});

describe("a literal the callee stores", () => {
  it("is a unit that the stored call points to, once a run reaches that call", () => {
    const facts = [...PASSED, ...STORED];
    expectInPlace(reach(facts));

    const reached = reach(facts, MAIN, LATER);
    expectApart(reached);
    expect(reached.get(LATER)?.calls[0]?.runs).toEqual([OUTER]);
  });

  it("is a unit, and still part of the function around it, when the callee calls it as well", () => {
    const reached = reach(
      [
        ...PASSED,
        ...STORED,
        ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
      ],
      MAIN,
      LATER,
    );
    expect(reached.get(LATER)?.calls[0]?.runs).toEqual([OUTER]);
    expect(reached.get(OUTER)?.hasUnit).toBe(true);
    expect(reached.get(MAIN)?.inline).toEqual([OUTER, INNER]);
    expect(callsOf(reached.get(MAIN))).toContain(LOGS_IN_OUTER);
  });
});

describe("a call of a parameter", () => {
  const FROM_ELSEWHERE = "f:1000-1100";

  /** `helper` calls what it is passed, and a function no run reaches passes it `log`. */
  const SHARED: readonly Fact[] = [
    ...PASSED,
    ...callsDirectly(HELPER, "f:610-620", HELPER_PARAMETER),
    ...functions(FROM_ELSEWHERE),
    ...calls(FROM_ELSEWHERE, "f:1010-1020", HELPER),
    ...passes("f:1010-1020", LATER),
    ...functions(LATER),
  ];

  it("lists none of the functions its callers pass, so one caller doesn't run what another passes", () => {
    const reached = reach(SHARED);
    expect(reached.get(HELPER)?.calls).toMatchObject([
      { runs: [], callsParameter: HELPER_PARAMETER },
    ]);
    expect(reached.has(LATER)).toBe(false);
  });

  it("keeps a function that the callee puts there itself", () => {
    const reached = reach([
      ...SHARED,
      ["mayHold", "either", HELPER_PARAMETER],
      ["mayHold", "either", LOG],
      ["writesAllStated", "either"],
      ...callsDirectly(HELPER, "f:630-640", "either"),
    ]);
    expect(reached.get(HELPER)?.calls[1]).toMatchObject({
      runs: [LOG],
      callsParameter: HELPER_PARAMETER,
    });
  });

  // `func helper(work) func() { return func() { work() } }`, and `later`
  // calls what `helper` returned.
  it("lists them when it is written in a function that runs later", () => {
    const returned = "f:610-690";
    const reached = reach(
      [
        ...PASSED,
        ...functions(returned, LATER),
        ["containsFn", HELPER, returned],
        ["returnsValue", HELPER, returned],
        ...callsDirectly(returned, "f:620-630", HELPER_PARAMETER),
        ["binds", "handler", PASSES_OUTER],
        ...calls(LATER, "f:810-820", "handler"),
      ],
      MAIN,
      LATER,
    );
    expect(reached.get(LATER)?.calls[0]?.runs).toEqual([returned]);
    expect(reached.get(returned)?.calls).toMatchObject([
      { runs: [OUTER], callsParameter: null },
    ]);
    expectApart(reached);
  });

  // `func helper(work) func() { return func() { calls(work) } }`, where
  // `calls` runs its parameter there and then.
  it("runs later than the function that passed it when the call passing it on does", () => {
    const [returned, runsIt] = ["f:610-690", "f:1200-1300"];
    const reached = reach(
      [
        ...PASSED,
        ...functions(returned, runsIt),
        ["containsFn", HELPER, returned],
        ["returnsValue", HELPER, returned],
        ...calls(returned, "f:620-630", runsIt),
        ...passes("f:620-630", HELPER_PARAMETER),
        ["paramOf", runsIt, "0", "job"],
        ...callsDirectly(runsIt, "f:1210-1220", "job"),
      ],
      MAIN,
      returned,
    );
    expect(reached.get(returned)?.calls[0]?.hands).toEqual([
      handed(0, [OUTER], { mayVary: true }),
    ]);
    expectApart(reached);
  });

  it("says how many there are, and lists none, when more than ten callers pass one", () => {
    const returned = "f:610-690";
    const callers = Array.from({ length: 10 }, (_, at) => 2000 + at * 100);
    const facts = [
      ...PASSED,
      ...functions(returned),
      ["containsFn", HELPER, returned] satisfies Fact,
      ["returnsValue", HELPER, returned] satisfies Fact,
      ...callsDirectly(returned, "f:620-630", HELPER_PARAMETER),
      ...callsDirectly(returned, "f:640-650", "lib.Do"),
      ...passes("f:640-650", HELPER_PARAMETER),
      ...callers.flatMap((start) => {
        const [caller, passed] = [
          `f:${start}-${start + 40}`,
          `f:${start + 50}-${start + 90}`,
        ];
        const call = `f:${start + 10}-${start + 20}`;
        return [
          ...functions(caller, passed),
          ...calls(caller, call, HELPER),
          ...passes(call, passed),
        ];
      }),
    ];
    const reached = reach(facts, MAIN, returned);
    expect(reached.get(returned)?.calls).toMatchObject([
      {
        runs: [],
        callsParameter: HELPER_PARAMETER,
        passedByCallers: 11,
        callsKept: true,
      },
      {
        passedByCallers: null,
        callsKept: false,
        hands: [handed(0, [], { mayVary: true })],
      },
    ]);
    expectApart(reached);
  });

  // `func helper(work) { register(func() { work() }) }`, where `register`
  // puts what it is passed in a table that `later` runs.
  it("lists them when it is written in a literal that turns out to run later", () => {
    const literal = "f:610-690";
    const register = "f:1200-1300";
    const reached = reach(
      [
        ...PASSED,
        ...functions(literal, register, LATER),
        ["containsFn", HELPER, literal],
        ["inlineFn", literal],
        ...calls(HELPER, "f:605-692", register),
        ...passes("f:605-692", literal),
        ...callsDirectly(literal, "f:620-630", HELPER_PARAMETER),
        ["paramOf", register, "0", "job"],
        ["objectValue", "table"],
        ["holdsUnderKey", "table", "job"],
        ["makesCall", LATER, "f:810-820"],
        ["call", "f:810-820", "f:810-818"],
        ["choosesEntry", "f:810-818", "table"],
      ],
      MAIN,
      LATER,
    );
    expect(reached.get(LATER)?.calls[0]?.runs).toEqual([literal]);
    expect(reached.get(literal)?.calls).toMatchObject([
      { runs: [OUTER], callsParameter: null },
    ]);
    expectApart(reached);
  });

  // `wrapped := helper(outer)` and `wrapped()` in one function, where
  // `helper` returns a literal that calls what it was passed.
  it("lists none when the function that made it is the one that runs it", () => {
    const returned = "f:610-690";
    const reached = reach([
      ...PASSED,
      ...functions(returned),
      ["containsFn", HELPER, returned],
      ["returnsValue", HELPER, returned],
      ...callsDirectly(returned, "f:620-630", HELPER_PARAMETER),
      ["binds", "wrapped", PASSES_OUTER],
      ...callsDirectly(MAIN, "f:93-99", "wrapped"),
    ]);
    expect(reached.get(MAIN)?.calls.at(-1)?.runs).toEqual([returned]);
    expect(reached.get(returned)?.calls).toMatchObject([
      { runs: [], callsParameter: HELPER_PARAMETER },
    ]);
  });

  it("lists them in a body read by itself only when that body may run later", () => {
    const literal = "f:610-690";
    const facts: readonly Fact[] = [
      ...PASSED,
      ...functions(literal),
      ["containsFn", HELPER, literal],
      ...callsDirectly(literal, "f:620-630", HELPER_PARAMETER),
    ];
    const read = (...more: readonly Fact[]) => {
      const db = databaseOf([...facts, ...more]);
      askResolution(db, [literal], REACH_QUESTION);
      return readCallReach(db, literal);
    };
    expect(read()).toMatchObject([{ runs: [OUTER], callsParameter: null }]);
    expect(read(["inlineFn", literal])).toMatchObject([
      { runs: [], callsParameter: HELPER_PARAMETER },
    ]);
  });

  it("says which parameter it is when no caller passes a function", () => {
    const returned = "f:610-690";
    const reached = reach(
      [
        ...functions(HELPER, returned),
        ["paramOf", HELPER, "0", HELPER_PARAMETER],
        ["containsFn", HELPER, returned],
        ...callsDirectly(returned, "f:620-630", HELPER_PARAMETER),
      ],
      returned,
    );
    expect(reached.get(returned)?.calls).toMatchObject([
      { runs: [], callsParameter: HELPER_PARAMETER },
    ]);
  });
});

describe("every body a run reaches", () => {
  // `var work = func() { ... }` in `main`, and `later` calls `lib.Do(work)`.
  it("is a unit when a library is given it and the function around it isn't reached", () => {
    const reached = reach(
      [
        ...NESTED,
        ...functions(LATER),
        ["makesCall", LATER, "f:810-820"],
        ["call", "f:810-820", "lib.Do"],
        ...passes("f:810-820", OUTER),
        ...passes("f:812-815", INNER),
        ["makesCall", LATER, "f:812-815"],
        ["call", "f:812-815", "lib.Do"],
      ],
      LATER,
    );
    expect(reached.get(OUTER)).toMatchObject({
      inline: [INNER],
      hasUnit: true,
    });
    expect(reached.get(INNER)?.hasUnit).toBe(false);
  });

  it("is a unit, or runs as part of one, when the function around it isn't reached", () => {
    const reached = reach(
      [...NESTED, ...calls(LATER, "f:810-820", OUTER)],
      LATER,
    );
    expect(reached.get(OUTER)).toMatchObject({
      inline: [INNER],
      hasUnit: true,
    });
    expect(reached.has(MAIN)).toBe(false);
  });
});
