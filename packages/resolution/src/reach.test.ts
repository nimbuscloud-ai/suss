// What a run reaches from the bodies it starts at, over facts written by
// hand, so what is under test is the rules and not any one language's facts.

import { describe, expect, it } from "vitest";

import { deriveOnDemand, profileEvaluation } from "@suss/datalog";

import { DependencyLedger, noDependencies } from "./dependencyLedger.js";
import {
  callFacts as calls,
  functionFacts as functions,
  handed,
  databaseOf as load,
} from "./handWrittenFacts.js";
import {
  ANSWER_RELATIONS,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
  stateImplementations,
} from "./index.js";
import { askResolution, observeDemand } from "./program.js";
import { closeGroup } from "./questionGroup.js";
import { REACH_QUESTION } from "./reach.js";
import {
  functionsBehind,
  reachedBodies,
  readCallReach,
} from "./reachedBodies.js";

import type { Database } from "@suss/datalog";
import type { Fact } from "./handWrittenFacts.js";
import type { CallReach } from "./reachedBodies.js";

/** The calls of each body reached. */
function reachOf(
  facts: readonly Fact[],
  ...roots: readonly string[]
): Map<string, readonly CallReach[]> {
  return new Map(
    [...reachedBodies(load(facts), roots)].map(([body, { calls }]) => [
      body,
      calls,
    ]),
  );
}

const MAIN = "f:0-100";
const SAVE = "f:200-300";
const LOG = "f:400-500";
const UNUSED = "f:600-700";

/** `main` calls `save`, which calls `log`, and `unused` calls `save` too. */
const CHAIN: readonly Fact[] = [
  ...functions(MAIN, SAVE, LOG, UNUSED),
  ...calls(MAIN, "f:10-20", SAVE),
  ...calls(SAVE, "f:210-220", LOG),
  ...calls(UNUSED, "f:610-620", SAVE),
];

describe("reachedBodies", () => {
  it("follows each call from the body it starts at, and leaves out what only calls in", () => {
    const reached = reachOf(CHAIN, MAIN);
    expect([...reached.keys()]).toEqual([MAIN, SAVE, LOG]);
    expect(reached.get(SAVE)).toEqual([
      {
        call: "f:210-220",
        runs: [LOG],
        callsParameter: null,
        passedByCallers: null,
        mayVary: false,
        oneOf: null,
        callsKept: false,
        hands: [],
        startsTask: false,
      },
    ]);
    expect(reached.get(LOG)).toEqual([]);
  });

  it("starts at a body that is no function, such as the code a file runs as it loads", () => {
    const reached = reachOf(
      [
        ...CHAIN,
        ["callAtLoad", "f", "f:110-120"],
        ["call", "f:110-120", "f:110-118"],
        ["binds", "f:110-118", SAVE],
      ],
      "f",
    );
    expect([...reached.keys()]).toEqual([SAVE, LOG, "f"]);
  });

  it("lists a call the rules settle on no function", () => {
    const reached = reachOf(
      [...CHAIN, ["makesCall", MAIN, "f:30-40"], ["call", "f:30-40", "lib"]],
      MAIN,
    );
    expect(reached.get(MAIN)).toContainEqual({
      call: "f:30-40",
      runs: [],
      callsParameter: null,
      passedByCallers: null,
      mayVary: false,
      oneOf: null,
      callsKept: false,
      hands: [],
      startsTask: false,
    });
  });

  it("leaves out a function declared with no body", () => {
    const reached = reachOf([...CHAIN, ["noBody", SAVE]], MAIN);
    expect([...reached.keys()]).toEqual([MAIN]);
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([]);
  });

  it("stops at a function that calls itself", () => {
    const reached = reachOf(
      [...functions(SAVE), ...calls(SAVE, "f:210-220", SAVE)],
      SAVE,
    );
    expect([...reached.keys()]).toEqual([SAVE]);
  });

  it("follows every function a call from a table may run", () => {
    const reached = reachOf(
      [
        ...functions(MAIN, SAVE, LOG),
        ["objectValue", "table"],
        ["holdsProperty", "table", "save", SAVE],
        ["holdsProperty", "table", "log", LOG],
        ["writtenEntryAt", "table", "0", SAVE, "value"],
        ["writtenEntryAt", "table", "1", LOG, "value"],
        ["makesCall", MAIN, "f:10-20"],
        ["call", "f:10-20", "f:10-18"],
        ["choosesEntry", "f:10-18", "table"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([SAVE, LOG]);
    expect([...reached.keys()]).toEqual([MAIN, SAVE, LOG]);
  });

  it("follows a call of what another call returns", () => {
    const reached = reachOf(
      [
        ...functions(MAIN, SAVE, LOG),
        ...calls(MAIN, "f:10-15", SAVE),
        ["returnsValue", SAVE, LOG],
        ["makesCall", MAIN, "f:10-17"],
        ["call", "f:10-17", "f:10-15"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.map(({ runs }) => runs)).toEqual([[LOG], [SAVE]]);
  });

  it("follows a call through an interface into its one implementation", () => {
    const reached = reachOf(
      [
        ...functions(MAIN, SAVE),
        ["objectValue", "Repo"],
        ["interfaceType", "Repo"],
        ["objectValue", "SqlRepo"],
        ["holdsProperty", "SqlRepo", "Save", SAVE],
        ["soleImplementation", "Repo", "Save", "SqlRepo"],
        ["instanceOf", "repo", "Repo"],
        ["makesCall", MAIN, "f:10-20"],
        ["call", "f:10-20", "f:10-18"],
        ["readsProperty", "f:10-18", "repo", "Save"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([SAVE]);
  });

  it("gives what a second question reaches without what only the first one did", () => {
    const db = load(CHAIN);
    expect([...reachedBodies(db, [UNUSED]).keys()]).toEqual([
      SAVE,
      LOG,
      UNUSED,
    ]);
    expect([...reachedBodies(db, [SAVE]).keys()]).toEqual([SAVE, LOG]);
  });
});

describe("a method called on a value that is one of several types", () => {
  const CALL = "f:10-20";

  /** `type Repo interface { Save(x) }`, and `main` calls `repo.Save(x)`. */
  const REPO: readonly Fact[] = [
    ...functions(MAIN),
    ["objectValue", "Repo"],
    ["interfaceType", "Repo"],
    ["holdsProperty", "Repo", "Save", "Repo.Save"],
    ["paramCount", "Repo.Save", "1"],
    ["methodType", "Repo.Save", "0", "int"],
    ["instanceOf", "repo", "Repo"],
    ["makesCall", MAIN, CALL],
    ["call", CALL, "f:10-18"],
    ["readsProperty", "f:10-18", "repo", "Save"],
  ];

  /** The type at `key`, with a `Save` that has a body. */
  function savingType(key: string): Fact[] {
    return [
      ["objectValue", key],
      ["holdsProperty", key, "Save", `${key}:save`],
      ["func", `${key}:save`],
      ["paramCount", `${key}:save`, "1"],
      ["methodType", `${key}:save`, "0", "int"],
    ];
  }

  function embeds(type: string, base: string): Fact[] {
    return [
      ["objectValue", type],
      ["extends", type, `${type}:base`],
      ["extendsNamed", type, base],
      ["binds", `${type}:base`, base],
    ];
  }

  function callIn(
    ...groups: readonly (readonly Fact[])[]
  ): Pick<CallReach, "runs" | "oneOf"> | undefined {
    const db = load(groups.flat());
    stateImplementations(db);
    const [call] = reachedBodies(db, [MAIN]).get(MAIN)?.calls ?? [];
    return call === undefined
      ? undefined
      : { runs: call.runs, oneOf: call.oneOf };
  }

  it("may run the method of each one", () => {
    expect(callIn(REPO, savingType("Pg"), savingType("Mem"))).toEqual({
      runs: ["Mem:save", "Pg:save"],
      oneOf: { types: 2, followed: "all" },
    });
  });

  it("runs the one method there is when only one type implements it", () => {
    expect(callIn(REPO, savingType("Pg"))).toEqual({
      runs: ["Pg:save"],
      oneOf: null,
    });
  });

  it("is not followed when the types have more than ten functions for it", () => {
    const types = Array.from({ length: 11 }, (_, at) => `Drive${at}`);

    expect(callIn(REPO, types.flatMap(savingType))).toEqual({
      runs: [],
      oneOf: { types: 11, followed: "none" },
    });
    expect(callIn(REPO, types.slice(1).flatMap(savingType))?.oneOf).toEqual({
      types: 10,
      followed: "all",
    });
  });

  it("runs one function when every type gets it from the type they embed", () => {
    const types = Array.from({ length: 11 }, (_, at) => `Drive${at}`);
    const drives = types.flatMap((type) => embeds(type, "Storage"));

    expect(callIn(REPO, savingType("Storage"), drives)).toEqual({
      runs: ["Storage:save"],
      oneOf: { types: 12, followed: "all" },
    });
  });

  it("runs the embedded method only for a type that doesn't declare its own", () => {
    const facts = [
      ...savingType("Base"),
      ["typeInTests", "Base"] satisfies Fact,
      ...embeds("Pg", "Base"),
      ...savingType("Pg"),
    ];

    expect(callIn(REPO, facts, savingType("Mem"))?.runs).toEqual([
      "Mem:save",
      "Pg:save",
    ]);
    expect(callIn(REPO, facts, embeds("Mem", "Base"))?.runs).toEqual([
      "Base:save",
      "Pg:save",
    ]);
  });

  it("may run something else when a type gets the method from a library", () => {
    const fromLibrary: Fact[] = [
      ["objectValue", "Lib"],
      ["extends", "Lib", "library"],
      ["extendsNamed", "Lib", "lib.Saver"],
      ["libraryType", "library"],
      ["libraryMethod", "library", "Save", "1"],
    ];

    expect(callIn(REPO, savingType("Pg"), fromLibrary)).toEqual({
      runs: ["Pg:save"],
      oneOf: { types: 2, followed: "some" },
    });
  });

  it("may run something else when a library type implements it too", () => {
    const library: Fact[] = [
      ["libraryValueType", "lib.Saver"],
      ["libraryMethod", "lib.Saver", "Save", "1"],
    ];

    expect(callIn(REPO, savingType("Pg"), library)).toEqual({
      runs: ["Pg:save"],
      oneOf: { types: 1, followed: "some" },
    });
    expect(callIn(REPO, library)).toEqual({ runs: [], oneOf: null });
  });

  it("may run something else when the one type that implements it wraps another", () => {
    const wrapping: Fact[] = [
      ["holdsProperty", "Traced", "inner", "Traced:inner"],
      ["instanceOf", "Traced:inner", "Repo"],
    ];

    expect(callIn(REPO, savingType("Traced"), wrapping)).toEqual({
      runs: ["Traced:save"],
      oneOf: { types: 1, followed: "some" },
    });
    expect(
      callIn(REPO, savingType("Traced"), wrapping, savingType("Pg")),
    ).toEqual({
      runs: ["Pg:save", "Traced:save"],
      oneOf: { types: 2, followed: "all" },
    });
  });

  it("runs the other type's method when one embeds the interface and doesn't declare that method", () => {
    const LIST: Fact[] = [
      ["holdsProperty", "Repo", "List", "Repo.List"],
      ["paramCount", "Repo.List", "0"],
    ];
    const listing = (type: string): Fact[] => [
      ["holdsProperty", type, "List", `${type}:list`],
      ["func", `${type}:list`],
      ["paramCount", `${type}:list`, "0"],
    ];
    const cached: Fact[] = [
      ...embeds("Cached", "Repo"),
      ["holdsProperty", "Cached", "Repo", "Cached:repo"],
      ["instanceOf", "Cached:repo", "Repo"],
      ...listing("Cached"),
    ];

    expect(callIn(REPO, LIST, savingType("Pg"), listing("Pg"), cached)).toEqual(
      { runs: ["Pg:save"], oneOf: { types: 2, followed: "all" } },
    );
  });

  it("may run something else when no type's method could be compared with the interface's", () => {
    const untyped = (type: string): Fact[] =>
      savingType(type).filter(([name]) => name !== "methodType");

    expect(callIn(REPO, untyped("Pg"))).toEqual({
      runs: ["Pg:save"],
      oneOf: { types: 1, followed: "some" },
    });
    expect(callIn(REPO, untyped("Pg"), untyped("Mem"))?.oneOf).toEqual({
      types: 2,
      followed: "some",
    });
    expect(callIn(REPO, untyped("Pg"), savingType("Mem"))?.oneOf).toEqual({
      types: 2,
      followed: "all",
    });
  });

  it("may run something else when one type's method has no body to read", () => {
    const assembly: Fact[] = [...savingType("Asm"), ["noBody", "Asm:save"]];

    expect(callIn(REPO, savingType("Pg"), assembly)).toEqual({
      runs: ["Pg:save"],
      oneOf: { types: 2, followed: "some" },
    });
  });

  it("may run something else when a library type implements it beside two in the run", () => {
    const library: Fact[] = [
      ["libraryValueType", "lib.Saver"],
      ["libraryMethod", "lib.Saver", "Save", "1"],
    ];

    expect(
      callIn(REPO, savingType("Pg"), savingType("Mem"), library)?.oneOf,
    ).toEqual({ types: 2, followed: "some" });
  });

  it("isn't followed when the interface embeds one the run didn't read", () => {
    const embedded: Fact[] = [
      ["extends", "Repo", "closer"],
      ["extendsNamed", "Repo", "lib.Closer"],
    ];

    expect(callIn(REPO, savingType("Pg"), savingType("Mem"), embedded)).toEqual(
      { runs: [], oneOf: { types: 2, followed: "none" } },
    );
  });

  it("doesn't count a type in test code", () => {
    const inTests: Fact[] = [...savingType("Fake"), ["typeInTests", "Fake"]];

    expect(callIn(REPO, savingType("Pg"), savingType("Mem"), inTests)).toEqual({
      runs: ["Mem:save", "Pg:save"],
      oneOf: { types: 2, followed: "all" },
    });
  });

  it("may run something else when a type that embeds one the run didn't read may implement it", () => {
    const unread: Fact[] = [
      ["objectValue", "Unread"],
      ["extends", "Unread", "db"],
      ["extendsNamed", "Unread", "sql.DB"],
      ["holdsProperty", "Repo", "Close", "Repo.Close"],
      ["paramCount", "Repo.Close", "0"],
    ];
    const closing = (type: string): Fact[] => [
      ["holdsProperty", type, "Close", `${type}:close`],
      ["paramCount", `${type}:close`, "0"],
    ];

    expect(
      callIn(REPO, unread, savingType("Pg"), closing("Pg"), closing("Unread")),
    ).toEqual({ runs: ["Pg:save"], oneOf: { types: 2, followed: "some" } });
  });

  it("runs a trait's default body only for a type that has none of its own", () => {
    const trait: Fact[] = [
      ...functions(MAIN, "Repo.Save"),
      ...REPO.filter(([name]) => name !== "paramCount"),
    ];
    const implementing = (type: string, own: boolean): Fact[] => [
      ["objectValue", type],
      ["extends", type, "Repo"],
      ...(own
        ? ([
            ["holdsProperty", type, "Save", `${type}:save`],
            ["func", `${type}:save`],
          ] satisfies Fact[])
        : []),
    ];

    expect(
      callIn(trait, implementing("Pg", true), implementing("Mem", true))?.runs,
    ).toEqual(["Mem:save", "Pg:save"]);
    expect(
      callIn(trait, implementing("Pg", true), implementing("Mem", false))?.runs,
    ).toEqual(["Pg:save", "Repo.Save"]);

    // A value that may be of a class with an override of its own too.
    const orSub: Fact[] = [
      ["mayHold", "repo", "sub"],
      ["writesAllStated", "repo"],
      ["instanceOf", "sub", "Sub"],
      ...embeds("Sub", "Base"),
      ...savingType("Base"),
      ...savingType("Sub"),
    ];
    expect(
      callIn(trait, implementing("Pg", true), implementing("Mem", true), orSub)
        ?.runs,
    ).toEqual(["Mem:save", "Pg:save", "Sub:save"]);
  });

  it("runs the method a type gets from fewer steps away", () => {
    const both = [
      ...embeds("Both", "Mid"),
      ...embeds("Mid", "Far"),
      ...savingType("Far"),
      ["extends", "Both", "Both:near"],
      ["extendsNamed", "Both", "Near"],
      ["binds", "Both:near", "Near"],
      ...savingType("Near"),
      ["typeInTests", "Far"],
      ["typeInTests", "Mid"],
      ["typeInTests", "Near"],
    ] satisfies Fact[];

    expect(callIn(REPO, savingType("Pg"), both)?.runs).toEqual([
      "Near:save",
      "Pg:save",
    ]);
  });
});

describe("a method another one overrides", () => {
  const BASE_RUN = "f:1000-1100";
  const SUB_RUN = "f:1200-1300";
  const IN_BASE = "f:1400-1500";
  const IN_SUB = "f:1600-1700";

  /** `Sub` extends `Base`, each has a `Run`, and each `Run` calls a function of its own. */
  const TYPES: readonly Fact[] = [
    ...functions(MAIN, BASE_RUN, SUB_RUN, IN_BASE, IN_SUB),
    ["objectValue", "Base"],
    ["objectValue", "Sub"],
    ["binds", "BaseRef", "Base"],
    ["extends", "Sub", "BaseRef"],
    ["holdsProperty", "Base", "Run", BASE_RUN],
    ["holdsProperty", "Sub", "Run", SUB_RUN],
    ["instanceOf", "base", "Base"],
    ["instanceOf", "sub", "Sub"],
    ...calls(BASE_RUN, "f:1010-1020", IN_BASE),
    ...calls(SUB_RUN, "f:1210-1220", IN_SUB),
  ];

  /** `main` calls `Run` on this value. */
  function runOn(value: string): Fact[] {
    return [
      ["makesCall", MAIN, "f:10-20"],
      ["call", "f:10-20", "f:10-18"],
      ["readsProperty", "f:10-18", value, "Run"],
    ];
  }

  it("isn't reached, and neither is anything only it calls", () => {
    const reached = reachOf([...TYPES, ...runOn("sub")], MAIN);
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([SUB_RUN]);
    expect([...reached.keys()]).toEqual([MAIN, SUB_RUN, IN_SUB]);
  });

  it("is reached from a value of the type that declares it", () => {
    const reached = reachOf([...TYPES, ...runOn("base")], MAIN);
    expect([...reached.keys()]).toEqual([MAIN, BASE_RUN, IN_BASE]);
  });

  it("is reached when the value may be of either type", () => {
    const either: Fact[] = [
      ["mayHold", "either", "sub"],
      ["mayHold", "either", "base"],
      ["writesAllStated", "either"],
    ];
    const reached = reachOf([...TYPES, ...either, ...runOn("either")], MAIN);
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([BASE_RUN, SUB_RUN]);
  });

  it("isn't passed on when the method is an argument", () => {
    const reached = reachOf(
      [
        ...TYPES,
        ["makesCall", MAIN, "f:10-20"],
        ["call", "f:10-20", "lib"],
        ["callArg", "f:10-20", "0", "f:12-18"],
        ["readsProperty", "f:12-18", "sub", "Run"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([handed(0, [SUB_RUN])]);
    expect(reached.has(BASE_RUN)).toBe(false);
  });

  it("is settled for each entry of a table by itself", () => {
    const reached = reachOf(
      [
        ...TYPES,
        ["objectValue", "table"],
        ["holdsProperty", "table", "sub", "f:30-40"],
        ["readsProperty", "f:30-40", "sub", "Run"],
        ["holdsProperty", "table", "base", "f:41-50"],
        ["readsProperty", "f:41-50", "base", "Run"],
        ["makesCall", MAIN, "f:10-20"],
        ["call", "f:10-20", "f:10-18"],
        ["choosesEntry", "f:10-18", "table"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.runs).toEqual([BASE_RUN, SUB_RUN]);
  });
});

describe("a function a call passes on", () => {
  it("is reached, with the position it is passed at", () => {
    const reached = reachOf(
      [
        ...CHAIN,
        ["callArg", "f:10-20", "1", "f:15-18"],
        ["binds", "f:15-18", UNUSED],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([handed(1, [UNUSED])]);
    expect(reached.has(UNUSED)).toBe(true);
  });

  it("is reached when it is what another call returns", () => {
    const reached = reachOf(
      [
        ...CHAIN,
        ["returnsValue", LOG, UNUSED],
        ["callArg", "f:10-20", "0", "f:12-18"],
        ...calls(MAIN, "f:12-18", LOG),
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([handed(0, [UNUSED])]);
  });

  it("isn't handed on again by a helper that passes its parameter on, so one caller doesn't reach what another passes", () => {
    const [HELPER, OTHER] = ["f:800-900", "f:1000-1100"];
    const passes = (caller: string, call: string, passed: string): Fact[] => [
      ...calls(caller, call, HELPER),
      ["callArg", call, "0", passed],
      ["callOutsideTests", call],
    ];
    const reached = reachOf(
      [
        ...functions(MAIN, SAVE, LOG, UNUSED, HELPER),
        ["paramOf", HELPER, "0", "work"],
        ...calls(HELPER, "f:810-820", "lib"),
        ["callArg", "f:810-820", "0", "work"],
        ["callArg", "f:810-820", "1", SAVE],
        ...passes(MAIN, "f:10-20", LOG),
        ...passes(OTHER, "f:1010-1020", UNUSED),
        ...passes(OTHER, "f:1030-1040", SAVE),
      ],
      MAIN,
    );
    expect(reached.get(HELPER)?.[0]?.hands).toEqual([handed(1, [SAVE])]);
    expect(reached.get(MAIN)?.[0]?.hands[0]?.functions).toEqual([LOG]);
    expect([...reached.keys()]).toEqual([MAIN, SAVE, LOG, HELPER]);
  });

  it("is listed by position, and every function a position may pass is there", () => {
    const reached = reachOf(
      [
        ...CHAIN,
        ["callArg", "f:10-20", "10", LOG],
        ["callArg", "f:10-20", "2", "either"],
        ["binds", "either", UNUSED],
        ["binds", "either", SAVE],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([
      handed(2, [SAVE, UNUSED]),
      handed(10, [LOG]),
    ]);
  });
});

describe("a list of functions", () => {
  const CALL = "f:10-20";

  /** A list of `save` and `log`, under the name `steps`. */
  const STEPS: readonly Fact[] = [
    ...functions(MAIN, SAVE, LOG),
    ["objectValue", "steps"],
    ["holdsProperty", "steps", "0", SAVE],
    ["holdsProperty", "steps", "1", LOG],
    ["writtenEntryAt", "steps", "0", SAVE, "value"],
    ["writtenEntryAt", "steps", "1", LOG, "value"],
  ];

  /** `runAll(all)`, whose body reads one entry of `all` and calls it. */
  const RUN_ALL: readonly Fact[] = [
    ...functions(UNUSED),
    ["paramOf", UNUSED, "0", "all"],
    ["makesCall", UNUSED, "f:610-620"],
    ["call", "f:610-620", "f:610-618"],
    ["choosesEntry", "f:610-618", "all"],
  ];

  it("hands on each one when it is an argument", () => {
    const reached = reachOf(
      [...STEPS, ...calls(MAIN, CALL, "lib"), ["callArg", CALL, "0", "steps"]],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([handed(0, [SAVE, LOG])]);
  });

  it("is left to the callers of a function that runs what it is passed", () => {
    const reached = reachOf(
      [
        ...STEPS,
        ...RUN_ALL,
        ...calls(MAIN, CALL, UNUSED),
        ["callArg", CALL, "0", "steps"],
        ["callOutsideTests", CALL],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[0]?.hands[0]?.functions).toEqual([SAVE, LOG]);
    expect(reached.get(UNUSED)).toMatchObject([
      { runs: [], callsParameter: "all" },
    ]);
  });

  it("isn't called a parameter when no caller was found to pass a function in it", () => {
    const reached = reachOf(RUN_ALL, UNUSED);
    expect(reached.get(UNUSED)).toMatchObject([
      { runs: [], callsParameter: null },
    ]);
  });
});

describe("a loop that calls what it goes over", () => {
  const LOOP = "f:10-20";

  /** `for range over` in `main`. */
  function loopIn(over: string): Fact[] {
    return [
      ...functions(MAIN),
      ["makesCall", MAIN, LOOP],
      ["loopsOver", LOOP, over],
    ];
  }

  it("runs the function, and the one a call returns", () => {
    const named = reachOf(
      [...loopIn("walk"), ...CHAIN, ["binds", "walk", SAVE]],
      MAIN,
    );
    expect(named.get(MAIN)?.[0]).toMatchObject({ call: LOOP, runs: [SAVE] });

    const returned = reachOf(
      [
        ...loopIn("f:14-20"),
        ...functions(SAVE, LOG),
        ...calls(MAIN, "f:14-20", SAVE),
        ["returnsValue", SAVE, LOG],
      ],
      MAIN,
    );
    expect(returned.get(MAIN)?.[0]).toMatchObject({ call: LOOP, runs: [LOG] });
  });

  it("isn't a call when what it goes over is no function", () => {
    expect(reachOf(loopIn("orders"), MAIN).get(MAIN)).toEqual([]);
  });

  it("calls the parameter it goes over once a caller passes a function there", () => {
    const over: Fact[] = [...loopIn("over"), ["paramOf", MAIN, "0", "over"]];
    expect(reachOf(over, MAIN).get(MAIN)).toEqual([]);

    const passed = reachOf(
      [
        ...over,
        ...functions(UNUSED, SAVE),
        ...calls(UNUSED, "f:610-620", MAIN),
        ["callArg", "f:610-620", "0", SAVE],
        ["callOutsideTests", "f:610-620"],
      ],
      UNUSED,
    );
    expect(passed.get(MAIN)).toMatchObject([
      { call: LOOP, runs: [], callsParameter: "over" },
    ]);
  });
});

describe("a function in a field of a value of a library's type", () => {
  const MADE = "f:10-40";

  /** `command := &lib.Command{Run: save}` in `main`. */
  const COMMAND: readonly Fact[] = [
    ...functions(MAIN, SAVE, LOG),
    ["makesCall", MAIN, MADE],
    ["call", MADE, "lib.Command"],
    ["holdsProperty", MADE, "Run", SAVE],
    ["binds", "command", MADE],
  ];

  /** `command.After = log`, and then `command.Execute()`. */
  const STORES_AND_RUNS: readonly Fact[] = [
    ["storesProperty", "command", "After", LOG, "name"],
    ["makesCall", MAIN, "f:50-60"],
    ["call", "f:50-60", "f:50-58"],
    ["readsProperty", "f:50-58", "command", "Execute"],
  ];

  it("is handed on where the value is written", () => {
    const reached = reachOf(COMMAND, MAIN);
    expect(reached.get(MAIN)?.[0]?.hands).toEqual([handed("Run", [SAVE])]);
    expect(reached.has(SAVE)).toBe(true);
  });

  it("is handed on by a later call on the value, or with it, when it was stored there", () => {
    const stored = [handed("After", [LOG])];

    const on = reachOf([...COMMAND, ...STORES_AND_RUNS], MAIN);
    expect(on.get(MAIN)?.[1]?.hands).toEqual(stored);

    const given = reachOf(
      [
        ...COMMAND,
        ["storesProperty", "command", "After", LOG, "name"],
        ["makesCall", MAIN, "f:50-60"],
        ["call", "f:50-60", "lib.Execute"],
        ["callArg", "f:50-60", "0", "command"],
      ],
      MAIN,
    );
    expect(given.get(MAIN)?.[1]?.hands).toEqual(stored);
  });

  it("is handed on through another name of the value", () => {
    const reached = reachOf(
      [
        ...COMMAND,
        ["binds", "other", "command"],
        ["storesProperty", "command", "After", LOG, "name"],
        ["makesCall", MAIN, "f:50-60"],
        ["call", "f:50-60", "f:50-58"],
        ["readsProperty", "f:50-58", "other", "Execute"],
      ],
      MAIN,
    );
    expect(reached.get(MAIN)?.[1]?.hands).toEqual([handed("After", [LOG])]);
  });

  // `command.Execute()` in a helper that `main` passes the value to.
  it("may be handed on when a caller put it there, and is when the helper writes it too", () => {
    const facts: readonly Fact[] = [
      ...COMMAND,
      ...functions(UNUSED),
      ...calls(MAIN, "f:50-60", UNUSED),
      ["callArg", "f:50-60", "0", "command"],
      ["callOutsideTests", "f:50-60"],
      ["paramOf", UNUSED, "0", "given"],
      ["makesCall", UNUSED, "f:610-620"],
      ["call", "f:610-620", "f:610-618"],
      ["readsProperty", "f:610-618", "given", "Execute"],
      ["storesProperty", "command", "After", LOG, "name"],
    ];
    const handsIn = (...more: readonly Fact[]) =>
      reachOf([...facts, ...more], MAIN).get(UNUSED)?.[0]?.hands;
    expect(handsIn()).toEqual([handed("After", [LOG], { mayVary: true })]);
    expect(handsIn(["storesProperty", "given", "After", LOG, "name"])).toEqual([
      handed("After", [LOG]),
    ]);
  });

  it("isn't when the type is the project's, or the call runs the project's own code", () => {
    const ours = reachOf(
      [...COMMAND, ...STORES_AND_RUNS, ["objectValue", "lib.Command"]],
      MAIN,
    );
    expect(ours.get(MAIN)?.map(({ hands }) => hands)).toEqual([[], []]);

    const run = reachOf(
      [
        ...COMMAND,
        ["storesProperty", "command", "After", LOG, "name"],
        ...functions(UNUSED),
        ...calls(MAIN, "f:50-60", UNUSED),
        ["callArg", "f:50-60", "0", "command"],
      ],
      MAIN,
    );
    expect(run.get(MAIN)?.[1]).toMatchObject({ runs: [UNUSED], hands: [] });
  });
});

describe("a call of a function the project keeps somewhere", () => {
  const CALL = "f:10-20";

  function keptBy(...facts: readonly Fact[]): boolean | undefined {
    const reached = reachOf(
      [
        ...functions(MAIN),
        ["makesCall", MAIN, CALL],
        ["call", CALL, "f:10-18"],
        ...facts,
      ],
      MAIN,
    );
    const [call] = reached.get(MAIN) ?? [];
    expect(call?.runs).toEqual([]);
    return call?.callsKept;
  }

  it("is known by the field, the entry or the variable the function is in", () => {
    const field = keptBy(
      ["readsProperty", "f:10-18", "job", "run"],
      ["instanceOf", "job", "Job"],
      ["objectValue", "Job"],
      ["holdsProperty", "Job", "run", "Job.run"],
    );
    const entry = keptBy(["choosesEntry", "f:10-18", "table"]);
    const name = keptBy(["binds", "f:10-18", "f:30-40"]);
    expect([field, entry, name]).toEqual([true, true, true]);
  });

  it("is no conversion to a type", () => {
    expect(keptBy(["binds", "f:10-18", "Kind"], ["objectValue", "Kind"])).toBe(
      false,
    );
  });

  it("is no call of a library's function, or of an interface's method", () => {
    const library = keptBy(
      ["readsProperty", "f:10-18", "client", "Do"],
      ["instanceOf", "client", "lib.Client"],
    );
    const method = keptBy(
      ["readsProperty", "f:10-18", "repo", "Save"],
      ["instanceOf", "repo", "Repo"],
      ["objectValue", "Repo"],
      ["interfaceType", "Repo"],
      ["holdsProperty", "Repo", "Save", "Repo.Save"],
    );
    expect([library, method]).toEqual([false, false]);
  });
});

describe("a call that starts a function declared elsewhere as a task", () => {
  it("is marked, and the call that works out its argument isn't", () => {
    const facts: Fact[] = [
      ...CHAIN,
      ["startsTask", "f:10-20", "f:10-20"],
      ...calls(MAIN, "f:12-15", LOG),
      ["callArg", "f:10-20", "0", "f:12-15"],
      ...calls(MAIN, "f:30-40", SAVE),
    ];
    const reached = reachOf(facts, MAIN);
    expect(
      reached
        .get(MAIN)
        ?.map(({ call, runs, startsTask }) => [call, runs, startsTask]),
    ).toEqual([
      ["f:10-20", [SAVE], true],
      ["f:12-15", [LOG], false],
      ["f:30-40", [SAVE], false],
    ]);
    expect(reached.get(SAVE)?.map(({ startsTask }) => startsTask)).toEqual([
      false,
    ]);
  });
});

describe("the rows a question reads", () => {
  /** `CHAIN`, and this many functions nothing reaches, each calling the next one and `save`. */
  function chainBeside(unreached: number): Database {
    const facts: Fact[] = [...CHAIN];
    for (let at = 0; at < unreached; at += 1) {
      const start = 1000 + at * 100;
      const key = `f:${start}-${start + 90}`;
      facts.push(
        ...functions(key),
        ...calls(key, `f:${start + 10}-${start + 20}`, SAVE),
        ...calls(
          key,
          `f:${start + 30}-${start + 40}`,
          `f:${start + 100}-${start + 190}`,
        ),
      );
    }
    return load(facts);
  }

  function rowsRead(db: Database): number {
    const { result, profile } = profileEvaluation(() =>
      reachedBodies(db, [MAIN]),
    );
    expect([...result.keys()]).toEqual([MAIN, SAVE, LOG]);
    return profile.examined;
  }

  // `reachedBody(g) <- reachedBody(f), reachedCall(f, r), callRuns(r, g)`
  // gives the same bodies and fails this: it asks which callers reach
  // each function in the project.
  it("do not grow with code nothing reaches", () => {
    expect(rowsRead(chainBeside(200))).toBe(rowsRead(chainBeside(2)));
  });
});

/**
 * The same rules without the three that grow the closure. An adapter whose
 * cache keeps each body apart has to know what each one depended on, so
 * it asks about one body at a time and goes on to the bodies that body's
 * calls run.
 */
const GROWS_THE_CLOSURE = RESOLUTION_QUESTIONS.filter(
  (one) =>
    one.head.relation === "reachedBody" &&
    one.body[0]?.relation !== REACH_QUESTION,
);

const ONE_BODY_AT_A_TIME = deriveOnDemand(
  [
    ...RESOLUTION_RULES,
    ...RESOLUTION_QUESTIONS.filter((one) => !GROWS_THE_CLOSURE.includes(one)),
  ],
  ANSWER_RELATIONS,
);

describe("asking about one body at a time", () => {
  const ORDERS = "/app/orders.go";
  const STORE = "/app/store.go";
  const LOGS = "/app/logs.go";
  const handler = `${ORDERS}:0-90`;
  const save = `${STORE}:0-90`;
  const audit = `${STORE}:100-190`;
  const write = `${LOGS}:0-90`;

  /** A handler in one file calls `save` in another, handing it `audit`, and `audit` calls `write` in a third. */
  const PROJECT: readonly Fact[] = [
    ...functions(handler, save, audit, write),
    ...calls(handler, `${ORDERS}:10-40`, save),
    ["callArg", `${ORDERS}:10-40`, "0", `${ORDERS}:20-30`],
    ["binds", `${ORDERS}:20-30`, audit],
    ...calls(audit, `${STORE}:110-120`, write),
  ];

  it("leaves three rules out", () => {
    expect(GROWS_THE_CLOSURE).toHaveLength(3);
  });

  it("reaches the same bodies, and charges each with its own files", () => {
    const db = load(PROJECT);
    const ledger = new DependencyLedger([ORDERS, STORE, LOGS]);
    observeDemand(db, ledger);

    const found = new Map<string, CallReach[]>();
    const filesOf = new Map<string, string[]>();
    const waiting = [handler];
    for (let body = waiting.pop(); body !== undefined; body = waiting.pop()) {
      if (found.has(body)) {
        continue;
      }
      const asked = body;
      const charge = noDependencies();
      ledger.charging(charge, () =>
        askResolution(db, [asked], REACH_QUESTION, ONE_BODY_AT_A_TIME),
      );
      const reach = readCallReach(db, body);
      found.set(body, reach);
      // A charge has its keys once the group of its questions is closed.
      closeGroup(db);
      filesOf.set(
        body,
        [...new Set([...charge.values].map((one) => ledger.fileOf(one)))]
          .filter((file) => file !== null)
          .sort(),
      );
      waiting.push(...reach.flatMap(functionsBehind));
    }

    const closure = reachOf(PROJECT, handler);
    expect([...closure.keys()].sort()).toEqual(
      [handler, save, audit, write].sort(),
    );
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(closure));
    expect(Object.fromEntries(filesOf)).toEqual({
      [handler]: [ORDERS, STORE],
      [save]: [STORE],
      [audit]: [LOGS, STORE],
      [write]: [LOGS],
    });
  });
});
