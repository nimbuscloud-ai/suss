import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import {
  DependencyLedger,
  hashString,
  noDependencies,
  observeDemand,
  resolutionProgram,
} from "@suss/resolution";

import { type CallsOfLanguage, CallsThatThrow } from "./callsThatThrow.js";

import type { StructuredStatement } from "./structuredStatement.js";

type S = StructuredStatement<string>;

const raises: S = { kind: "exit", exit: "throw", exitKind: "throw" };
const goesOn: S = { kind: "opaque", exitKind: null };

/** A function of one line, which is a call or a `raise`. A call is written as its file and what it calls. */
interface Fn {
  readonly calls?: string;
  readonly isMember?: boolean;
}

interface Program {
  readonly files: Readonly<Record<string, string>>;
  readonly functions: Readonly<Record<string, Fn>>;
  readonly facts?: readonly (readonly [string, ...string[]])[];
  readonly language?: Partial<CallsOfLanguage<string>>;
}

const nameOf = (call: string): string => call.slice(call.indexOf("/") + 1);

function callsIn({ files, functions, facts = [], language }: Program) {
  const db = new Database();
  for (const [relation, ...row] of facts) {
    db.add(relation, row);
  }
  const asked: string[] = [];
  const calls = new CallsThatThrow<string>(
    db,
    {
      mayThrow: () =>
        Object.entries(functions).map(([name, { calls }]) => ({
          name,
          ifThrows: calls === undefined ? [] : [nameOf(calls)],
        })),
      textOf: (file) => files[file] ?? null,
      fileOf: (call) => call.slice(0, call.indexOf("/")),
      keyOf: (call) => call,
      nameOf,
      calleeOf: (call) => {
        asked.push(call);
        const fn = functions[nameOf(call)];
        return fn === undefined
          ? null
          : { key: nameOf(call), node: nameOf(call), isMember: !!fn.isMember };
      },
      runsToItsEnd: () => true,
      isSwallowed: () => false,
      statementsOf: (name, ends) => {
        const { calls } = functions[name] ?? {};
        return [calls === undefined || ends(calls) ? raises : goesOn];
      },
      ...language,
    },
    resolutionProgram(),
  );
  return { db, calls, asked };
}

const HELPERS: Program = {
  files: {
    app: "refuse(1); deny(2); log(3)",
    views: "log(3); refused = 1",
    helpers: "def refuse; def deny: refuse()",
  },
  functions: { refuse: {}, deny: { calls: "helpers/refuse" } },
};

describe("CallsThatThrow", () => {
  it("ends a path at a call of a function that always throws, itself or through another one", () => {
    const { calls } = callsIn(HELPERS);

    expect(calls.ends("app/refuse")).toBe(true);
    expect(calls.ends("app/deny")).toBe(true);
    expect(calls.ends("app/log")).toBe(false);
  });

  it("ends a path at a method that no subclass declares again", () => {
    const { calls } = callsIn({
      ...HELPERS,
      functions: { refuse: { isMember: true } },
      facts: [["holdsProperty", "Base", "refuse", "refuse"]],
    });

    expect(calls.ends("app/refuse")).toBe(true);
  });

  it("only looks for the function behind a call that has one of the names", () => {
    const { calls, asked } = callsIn(HELPERS);

    calls.ends("app/log");
    calls.ends("views/log");
    expect(asked).toEqual([]);
    expect(calls.mayEndIn("app")).toBe(true);
    // `refused` is another name.
    expect(calls.mayEndIn("views")).toBe(false);
    expect(calls.mayEndIn("not a file of the run")).toBe(false);
  });

  it("finds a name with a sign at its end, and no name in a project without such functions", () => {
    const { calls } = callsIn({
      files: { app: "refuse!(1)", views: "refuse(1)" },
      functions: { "refuse!": {} },
    });
    expect(calls.mayEndIn("app")).toBe(true);
    expect(calls.mayEndIn("views")).toBe(false);

    const none = callsIn({ files: HELPERS.files, functions: {} });
    expect(none.calls.mayEndIn("app")).toBe(false);
  });

  it.each<[string, Partial<Program>]>([
    ["a call nobody can follow", { language: { calleeOf: () => null } }],
    [
      "a call that doesn't get to the end of the function",
      { language: { runsToItsEnd: () => false } },
    ],
    [
      "a call whose error something around it keeps",
      { language: { isSwallowed: () => true } },
    ],
    [
      "a method that a subclass declares again",
      {
        functions: { refuse: { isMember: true } },
        facts: [
          ["holdsProperty", "Base", "refuse", "refuse"],
          ["holdsProperty", "Sub", "refuse", "refuseOfSub"],
          ["extends", "Sub", "Base"],
          ["objectValue", "Base"],
          ["objectValue", "Sub"],
        ],
      },
    ],
    [
      "a call that may run one of two functions",
      {
        facts: [
          ["func", "refuse"],
          ["func", "log"],
          ["binds", "picked", "refuse"],
          ["binds", "picked", "log"],
          ["call", "app/refuse", "picked"],
          ["callOutsideTests", "app/refuse"],
        ],
      },
    ],
  ])("goes on after %s", (_what, changed) => {
    expect(callsIn(HELPERS).calls.ends("app/refuse")).toBe(true);
    const { calls } = callsIn({ ...HELPERS, ...changed });
    expect(calls.ends("app/refuse")).toBe(false);
  });

  it("notes the names in a file, so that a later run sees a new one", () => {
    const { db, calls } = callsIn(HELPERS);
    const ledger = new DependencyLedger(Object.keys(HELPERS.files));
    observeDemand(db, ledger);
    const [inApp, inViews] = [noDependencies(), noDependencies()];
    ledger.charging(inApp, () => calls.ends("app/deny"));
    ledger.charging(inViews, () => calls.ends("views/log"));

    // `deny` throws because of a call in the file of the helpers.
    expect([...inApp.checks.keys()]).toEqual(
      expect.arrayContaining([
        "names that throw app",
        "names that throw helpers",
      ]),
    );
    expect([...inViews.checks]).toEqual([
      ["names that throw views", hashString("")],
    ]);
    const later = callsIn({
      ...HELPERS,
      functions: { ...HELPERS.functions, log: {} },
    });
    expect(calls.lookAgain("names that throw views")).toBe("");
    expect(later.calls.lookAgain("names that throw views")).toBe("log");
    expect(calls.lookAgain("a note of somebody else")).toBeNull();
  });
});
