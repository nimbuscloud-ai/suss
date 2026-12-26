// The units of what a run reaches, over facts written by hand and a
// language with no syntax, where a key says where its code is written.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { stateImplementations } from "@suss/resolution";

import { reachedUnits } from "./reachedUnits.js";

import type { DeclaredAt } from "@suss/behavioral-ir";
import type { RawCodeStructure, RawCondition, RawEffect } from "../index.js";
import type { ReachedCode, RecognizedEffect } from "./reachedCode.js";
import type { ReachedUnit } from "./reachedUnits.js";

/** A relation and its columns. */
type Fact = [string, ...string[]];

const MAIN = "f:0-100";
const SAVE = "f:200-300";
const LOG = "f:400-500";
const RUN = "f:600-700";

const IS_ADMIN: RawCondition = {
  sourceText: "isAdmin",
  structured: null,
  polarity: "positive",
  source: "explicit",
};

function functions(...keys: readonly string[]): Fact[] {
  return keys.map((key): Fact => ["func", key]);
}

/** `caller` calls `callee` by name, at `call`. */
function calls(caller: string, call: string, callee: string): Fact[] {
  return [
    ["makesCall", caller, call],
    ["call", call, `${call}.callee`],
    ["binds", `${call}.callee`, callee],
  ];
}

/** A call of something that is no name, such as a literal or a parameter. */
function callsDirectly(caller: string, call: string, callee: string): Fact[] {
  return [
    ["makesCall", caller, call],
    ["call", call, callee],
  ];
}

function passes(call: string, value: string, position = 0): Fact[] {
  return [
    ["callArg", call, String(position), value],
    ["callOutsideTests", call],
  ];
}

function placeOf(key: string): DeclaredAt | null {
  const [, file, start, end] = /^(.+):(\d+)-(\d+)$/.exec(key) ?? [];
  return file === undefined
    ? null
    : { file, span: { start: Number(start), end: Number(end) } };
}

/** A unit with one branch for an admin and one for everybody else. */
function unit(name: string): RawCodeStructure {
  const branch = (polarity: RawCondition["polarity"], line: number) => ({
    conditions: [{ ...IS_ADMIN, polarity }],
    terminal: {
      kind: "return" as const,
      statusCode: null,
      body: null,
      exceptionType: null,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: null,
      emitEvent: null,
      location: { start: line, end: line },
    },
    effects: [],
    location: { start: line, end: line },
    isDefault: polarity === "negative",
  });
  return {
    identity: {
      name,
      kind: "library",
      file: "f",
      range: { start: 1, end: 9 },
      exportName: null,
      exportPath: null,
    },
    boundaryBinding: null,
    parameters: [],
    branches: [branch("positive", 9), branch("negative", 9)],
    dependencyCalls: [],
    declaredContract: null,
  };
}

interface CodeOptions {
  /** The calls written where the caller is an admin. */
  readonly forAdmins?: readonly string[];
  /** The calls written as a statement. */
  readonly statements?: readonly string[];
  /** The calls that get no effect. */
  readonly conversions?: readonly string[];
  readonly recognized?: readonly RecognizedEffect[];
}

function codeOf(
  facts: readonly Fact[],
  {
    forAdmins = [],
    statements = [],
    conversions = [],
    recognized = [],
  }: CodeOptions = {},
): ReachedCode {
  const db = new Database();
  for (const [name, ...row] of facts) {
    db.add(name, row);
  }
  stateImplementations(db);
  return {
    db,
    placeOf,
    writtenCall: ({ call }) =>
      conversions.includes(call)
        ? null
        : {
            callee: call,
            args: [],
            location: { start: 5, end: 5 },
            usedAsValue: !statements.includes(call),
          },
    unitOf: (body) => (placeOf(body) === null ? null : unit(body)),
    placesIn: () => ({
      siteOf: (call) => ({
        line: 5,
        preconditions: forAdmins.includes(call) ? [IS_ADMIN] : [],
      }),
      recognized,
    }),
  };
}

function unitsFrom(
  facts: readonly Fact[],
  options: CodeOptions = {},
  ...roots: readonly string[]
): Map<string, ReachedUnit> {
  const units = reachedUnits(
    codeOf(facts, options),
    (roots.length === 0 ? [MAIN] : roots).map((body) => ({ body, units: [] })),
  );
  return new Map(units.map((one) => [one.body, one]));
}

type Invocation = Extract<RawEffect, { type: "invocation" }>;

/** The calls on a unit's branches, the admin's first. */
function callsOn(found: ReachedUnit | undefined): Invocation[][] {
  return (found?.structure.branches ?? []).map(({ effects }) =>
    effects.filter((one) => one.type === "invocation"),
  );
}

/** What the effect of the call at `call` says about the functions behind it. */
function linksAt(
  units: ReadonlyMap<string, ReachedUnit>,
  body: string,
  call: string,
): Invocation["links"] {
  const [branch = []] = callsOn(units.get(body));
  return branch.find(({ callee }) => callee === call)?.links;
}

function reasonsOf(found: ReachedUnit | undefined): string[] {
  return (found?.stops ?? []).map(({ reason }) => reason);
}

/** `main` calls `save`, which calls `log`. */
const CHAIN: readonly Fact[] = [
  ...functions(MAIN, SAVE, LOG),
  ...calls(MAIN, "f:10-20", SAVE),
  ...calls(SAVE, "f:210-220", LOG),
];

describe("reachedUnits", () => {
  it("gives each function a unit, with a call to each one it runs and where that is declared", () => {
    const units = unitsFrom(CHAIN);

    expect([...units.keys()]).toEqual([MAIN, SAVE, LOG]);
    expect(linksAt(units, MAIN, "f:10-20")).toEqual({
      declaredAt: placeOf(SAVE),
    });
    expect(linksAt(units, SAVE, "f:210-220")).toEqual({
      declaredAt: placeOf(LOG),
    });
    expect(callsOn(units.get(LOG))).toEqual([[], []]);
    expect(reasonsOf(units.get(MAIN))).toEqual([]);
  });

  it("puts a call on the branches it runs on, and leaves out one that gets no effect", () => {
    const facts = [...CHAIN, ...calls(MAIN, "f:30-40", LOG)];
    const guarded = unitsFrom(facts, { forAdmins: ["f:30-40"] });
    const [forAdmins, forOthers] = callsOn(guarded.get(MAIN)).map((branch) =>
      branch.map(({ callee }) => callee),
    );
    expect(forAdmins).toEqual(["f:10-20", "f:30-40"]);
    expect(forOthers).toEqual(["f:10-20"]);

    const converted = unitsFrom(facts, { conversions: ["f:30-40"] });
    expect(callsOn(converted.get(MAIN))[0]).toHaveLength(1);
  });

  it("puts the calls on every unit a root came with, and asks ahead for all bodies at once", () => {
    const asked: (readonly string[])[] = [];
    const units = reachedUnits(
      {
        ...codeOf(CHAIN),
        askAhead: (bodies) => {
          asked.push(bodies);
        },
      },
      [
        { body: MAIN, units: [unit("GET /a")] },
        { body: MAIN, units: [unit("GET /b")] },
      ],
    );

    expect(
      units
        .slice(0, 2)
        .map((one) => [one.structure.identity.name, callsOn(one)[0]?.length]),
    ).toEqual([
      ["GET /a", 1],
      ["GET /b", 1],
    ]);
    expect(asked).toEqual([[MAIN, SAVE, LOG]]);
  });

  it("leaves out a body the language has no unit for", () => {
    const units = unitsFrom([...CHAIN, ...calls(MAIN, "f:30-40", "made")]);
    expect([...units.keys()]).not.toContain("made");

    const loaded = unitsFrom(
      [
        ...functions(SAVE),
        ["callAtLoad", "f", "f:110-120"],
        ["call", "f:110-120", SAVE],
      ],
      {},
      "f",
    );
    expect([...loaded.keys()]).toEqual([SAVE]);
  });

  it("adds what a pack recognized, and records no stop for that call", () => {
    const facts: Fact[] = [
      ...functions(MAIN),
      ...callsDirectly(MAIN, "f:10-20", "f:10-18"),
      ["choosesEntry", "f:10-18", "table"],
    ];
    const effect: RecognizedEffect["effect"] = {
      type: "emission",
      event: "sent",
    };
    const recognized = [{ call: "f:10-20", effect, site: { line: 5 } }];

    expect(reasonsOf(unitsFrom(facts).get(MAIN))).toEqual(["unsettledValue"]);
    const units = unitsFrom(facts, { recognized });
    expect(reasonsOf(units.get(MAIN))).toEqual([]);
    expect(units.get(MAIN)?.structure.branches[0]?.extraEffects).toEqual([
      effect,
    ]);
  });
});

describe("a function written inline", () => {
  const LITERAL = "f:30-60";

  /** `main` calls a literal where it is written, and the literal calls `log`. */
  const CALLED: readonly Fact[] = [
    ...functions(MAIN, LITERAL, LOG),
    ["containsFn", MAIN, LITERAL],
    ["inlineFn", LITERAL],
    ...callsDirectly(MAIN, "f:30-62", LITERAL),
    ...calls(LITERAL, "f:40-50", LOG),
  ];

  it("has its calls on the unit around it, and no call or unit of its own", () => {
    const units = unitsFrom(CALLED);
    expect([...units.keys()]).toEqual([MAIN, LOG]);
    expect(callsOn(units.get(MAIN))[0]?.map(({ callee }) => callee)).toEqual([
      "f:40-50",
    ]);
  });

  it("is a callback of its own when the call starts it as a task", () => {
    const units = unitsFrom([...CALLED, ["startsTask", "f:30-62", "f:30-62"]]);
    expect([...units.keys()]).toEqual([MAIN, LITERAL, LOG]);
    expect(units.get(LITERAL)?.structure.identity.kind).toBe(
      "scheduled-callback",
    );
    expect(linksAt(units, MAIN, "f:30-62")).toEqual({
      declaredAt: placeOf(LITERAL),
      startsTask: true,
    });
  });
});

describe("a function a call passes", () => {
  const PASSES = "f:10-20";

  /** `run(work)` calls `work`, and `main` calls `run(save)`. */
  const RUNS_WORK: readonly Fact[] = [
    ...functions(MAIN, RUN, SAVE),
    ["paramOf", RUN, "0", "work"],
    ...callsDirectly(RUN, "f:610-620", "work"),
    ...calls(MAIN, PASSES, RUN),
    ...passes(PASSES, SAVE),
  ];

  it("is linked to its argument when the callee calls that parameter", () => {
    const units = unitsFrom(RUNS_WORK);
    expect(linksAt(units, MAIN, PASSES)).toEqual({
      declaredAt: placeOf(RUN),
      argsDeclaredAt: { "0": placeOf(SAVE) },
    });
    expect(linksAt(units, RUN, "f:610-620")).toEqual({
      declaredAt: placeOf("f:610-620"),
      calleeParameter: 0,
    });
    expect(reasonsOf(units.get(RUN))).toEqual([]);
  });

  it("is one a library may run, and a task when the library starts it", () => {
    const facts = [
      ...functions(MAIN, SAVE),
      ...callsDirectly(MAIN, PASSES, "lib.Do"),
      ...passes(PASSES, SAVE),
    ];
    const links = {
      declaredAt: placeOf(PASSES),
      possibleDeclaredAt: [placeOf(SAVE)],
      argsDeclaredAt: { "0": placeOf(SAVE) },
    };
    expect(linksAt(unitsFrom(facts), MAIN, PASSES)).toEqual(links);

    const started = unitsFrom([...facts, ["startsTask", PASSES, SAVE]]);
    expect(linksAt(started, MAIN, PASSES)).toEqual({
      ...links,
      startsTask: true,
    });
  });

  it("has no single argument when the call passes several there", () => {
    const units = unitsFrom([
      ...functions(MAIN, SAVE, LOG),
      ...callsDirectly(MAIN, PASSES, "lib.Do"),
      ...passes(PASSES, "either"),
      ["binds", "either", SAVE],
      ["binds", "either", LOG],
    ]);
    expect(linksAt(units, MAIN, PASSES)).toEqual({
      declaredAt: placeOf(PASSES),
      possibleDeclaredAt: [placeOf(SAVE), placeOf(LOG)],
    });
  });

  it("stops at a parameter no caller fills, and at one passed on with a default", () => {
    const unfilled = unitsFrom(
      [
        ...functions(RUN),
        ["paramOf", RUN, "0", "work"],
        ...callsDirectly(RUN, "f:610-620", "work"),
      ],
      {},
      RUN,
    );
    expect(unfilled.get(RUN)?.stops).toEqual([
      { callee: "f:610-620", reason: "unboundParameter", usedAsValue: true },
    ]);

    const defaulted = unitsFrom([
      ...functions(MAIN),
      ...callsDirectly(MAIN, PASSES, "lib.Do"),
      ["passesDefault", PASSES, "0"],
    ]);
    expect(reasonsOf(defaulted.get(MAIN))).toEqual(["unsettledArgument"]);
  });

  it("stops at a parameter of the function around it, which the call's own callers can't fill", () => {
    const helper = "f:650-690";
    const units = unitsFrom([
      ...functions(MAIN, RUN, SAVE, helper),
      ["paramOf", RUN, "0", "work"],
      ["containsFn", RUN, helper],
      ...calls(RUN, "f:610-620", helper),
      ...callsDirectly(helper, "f:660-670", "work"),
      ...calls(MAIN, PASSES, RUN),
      ...passes(PASSES, SAVE),
    ]);
    expect(linksAt(units, helper, "f:660-670")).toEqual({
      declaredAt: placeOf("f:660-670"),
    });
    expect(reasonsOf(units.get(helper))).toEqual(["unsettledValue"]);
  });

  it("is one a returned function may run, since that runs after the call that passed it", () => {
    const returned = "f:650-690";
    const units = unitsFrom(
      [
        ...functions(MAIN, RUN, SAVE, returned),
        ["paramOf", RUN, "0", "work"],
        ["containsFn", RUN, returned],
        ["returnsValue", RUN, returned],
        ...callsDirectly(returned, "f:660-670", "work"),
        ...calls(MAIN, PASSES, RUN),
        ...passes(PASSES, SAVE),
      ],
      { statements: ["f:660-670"] },
      MAIN,
      returned,
    );
    expect(linksAt(units, returned, "f:660-670")).toMatchObject({
      possibleDeclaredAt: [placeOf(SAVE)],
    });
    expect(reasonsOf(units.get(returned))).toEqual([]);
  });

  it("says how many functions callers pass when there are more than ten", () => {
    const returned = "f:650-690";
    const callers = Array.from({ length: 11 }, (_, at) => 2000 + at * 100);
    const units = unitsFrom(
      [
        ...functions(MAIN, RUN, returned),
        ["paramOf", RUN, "0", "work"],
        ["containsFn", RUN, returned],
        ["returnsValue", RUN, returned],
        ...callsDirectly(returned, "f:660-670", "work"),
        ...callers.flatMap((start) => {
          const passed = `f:${start}-${start + 50}`;
          const call = `f:${start + 60}-${start + 70}`;
          return [
            ...functions(passed),
            ...calls(MAIN, call, RUN),
            ...passes(call, passed),
          ];
        }),
      ],
      { statements: ["f:660-670"] },
      MAIN,
      returned,
    );
    expect(units.get(returned)?.stops).toEqual([
      {
        callee: "f:660-670",
        reason: "tooManyPassed",
        candidates: 11,
        limit: 10,
      },
    ]);
  });
});

describe("a call that may run one of several functions", () => {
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
    ...callsDirectly(MAIN, CALL, "f:10-18"),
    ["readsProperty", "f:10-18", "repo", "Save"],
  ];

  /** A type whose `Save` is written at `method`. */
  function savingType(key: string, method: string): Fact[] {
    return [
      ["objectValue", key],
      ["holdsProperty", key, "Save", method],
      ["func", method],
      ["paramCount", method, "1"],
      ["methodType", method, "0", "int"],
    ];
  }

  it("lists the methods of every type the value may be", () => {
    const units = unitsFrom([
      ...REPO,
      ...savingType("Pg", SAVE),
      ...savingType("Mem", LOG),
    ]);
    expect(linksAt(units, MAIN, CALL)).toEqual({
      declaredAt: placeOf(CALL),
      possibleDeclaredAt: [placeOf(SAVE), placeOf(LOG)],
      receiverTypes: 2,
    });
    expect(reasonsOf(units.get(MAIN))).toEqual([]);
  });

  it("stops when there are too many types, or one it can't read", () => {
    const many = Array.from({ length: 11 }, (_, at) =>
      savingType(`Drive${at}`, `f:${2000 + at * 10}-${2005 + at * 10}`),
    ).flat();
    expect(unitsFrom([...REPO, ...many]).get(MAIN)?.stops).toMatchObject([
      { reason: "tooManyTypes", candidates: 11, limit: 10 },
    ]);

    const units = unitsFrom([
      ...REPO,
      ...savingType("Pg", SAVE),
      ...savingType("Mem", LOG),
      ["noBody", LOG],
    ]);
    expect(reasonsOf(units.get(MAIN))).toEqual(["unreadType"]);
  });

  it("lists what a table has, and stops when an entry comes to no function", () => {
    const table: readonly Fact[] = [
      ...functions(MAIN, SAVE, LOG),
      ["objectValue", "table"],
      ["holdsProperty", "table", "save", SAVE],
      ["holdsProperty", "table", "log", LOG],
      ...callsDirectly(MAIN, CALL, "f:10-18"),
      ["choosesEntry", "f:10-18", "table"],
    ];
    const read = unitsFrom(table);
    expect(linksAt(read, MAIN, CALL)?.possibleDeclaredAt).toEqual([
      placeOf(SAVE),
      placeOf(LOG),
    ]);
    expect(reasonsOf(read.get(MAIN))).toEqual([]);

    const unread = unitsFrom([
      ...table,
      ["holdsProperty", "table", "lint", "imported"],
      ["imports", "imported", "linter", "lint"],
    ]);
    expect(reasonsOf(unread.get(MAIN))).toEqual(["unsettledValue"]);
  });
});
