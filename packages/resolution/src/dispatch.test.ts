// What a call may run when it takes its function from a table, over facts
// written by hand, so what is under test is the rules and not any one
// language's reading of source.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { dispatchOutcomes } from "./dispatch.js";
import { exitCodeFunctions } from "./exitCode.js";
import { stateCallsOutsideTests } from "./handWrittenFacts.js";

import type { DispatchOutcome } from "./dispatch.js";

type Fact = [string, ...string[]];

function load(facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  stateCallsOutsideTests(db);
  return db;
}

function outcomeOf(
  facts: readonly Fact[],
  call: string,
): DispatchOutcome | undefined {
  return dispatchOutcomes(load(facts), [call]).get(call);
}

function sorted(values: Iterable<string> | undefined): string[] {
  return [...(values ?? [])].sort();
}

/** `TABLE = { init: runInit, check: runCheck }`, the table every case reads. */
const TABLE: readonly Fact[] = [
  ["func", "runInit"],
  ["func", "runCheck"],
  ["func", "runAsk"],
  ["objectValue", "table"],
  ["holdsProperty", "table", "init", "runInit"],
  ["holdsProperty", "table", "check", "runCheck"],
  ["holdsProperty", "table", "ask", "runAsk"],
  ["writtenEntryAt", "table", "0", "runInit", "value"],
  ["writtenEntryAt", "table", "1", "runCheck", "value"],
  ["writtenEntryAt", "table", "2", "runAsk", "value"],
  ["binds", "TABLE", "table"],
];

/** `class Registry` with a class method and an instance method, which Ruby states as an object containing both. */
const REGISTRY_CLASS: readonly Fact[] = [
  ["func", "registered"],
  ["func", "resolve"],
  ["objectValue", "registry"],
  ["holdsProperty", "registry", ".registered", "registered"],
  ["holdsProperty", "registry", "resolve", "resolve"],
  ["binds", "Registry", "registry"],
];

describe("dispatchOutcomes", () => {
  it("lists the functions by file and place, whatever order the facts came in", () => {
    const functions = ["b.py:5-9", "a.py:120-130", "a.py:40-60"];
    const facts: Fact[] = [
      ["objectValue", "table"],
      ["binds", "TABLE", "table"],
      ["choosesEntry", "TABLE[k]", "TABLE"],
      ["call", "TABLE[k](args)", "TABLE[k]"],
    ];
    for (const [at, fn] of functions.entries()) {
      facts.push(
        ["func", fn],
        ["holdsProperty", "table", `name${at}`, fn],
        ["writtenEntryAt", "table", `${at}`, fn, "value"],
      );
    }

    const inOrder = ["a.py:40-60", "a.py:120-130", "b.py:5-9"];
    for (const stated of [facts, [...facts].reverse()]) {
      const outcome = outcomeOf(stated, "TABLE[k](args)");
      expect(outcome?.functions).toEqual(inOrder);
    }
  });

  it("says a key nothing narrows may run every function in the table", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["choosesEntry", "TABLE[k]", "TABLE"],
        ["call", "TABLE[k](args)", "TABLE[k]"],
      ],
      "TABLE[k](args)",
    );
    expect(sorted(outcome?.functions)).toEqual([
      "runAsk",
      "runCheck",
      "runInit",
    ]);
    expect(outcome?.certain).toBe(false);
  });

  it("follows a name the read was given before the call", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["choosesEntry", "TABLE[k]", "TABLE"],
        ["binds", "run", "TABLE[k]"],
        ["call", "run(rest)", "run"],
      ],
      "run(rest)",
    );
    expect(outcome?.functions).toHaveLength(3);
  });

  it("keeps a key narrowed to some names to the entries under them", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["choosesNamedEntry", "TABLE[k]", "TABLE", "init"],
        ["choosesNamedEntry", "TABLE[k]", "TABLE", "check"],
        ["call", "TABLE[k]()", "TABLE[k]"],
      ],
      "TABLE[k]()",
    );
    expect(sorted(outcome?.functions)).toEqual(["runCheck", "runInit"]);
    expect(outcome?.certain).toBe(false);
  });

  it("says a key written out runs the one entry under it", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["readsEntry", "TABLE['check']", "TABLE", "check"],
        ["call", "TABLE['check']()", "TABLE['check']"],
      ],
      "TABLE['check']()",
    );
    expect(outcome).toEqual({
      functions: ["runCheck"],
      certain: true,
      unresolved: 0,
      through: new Map(),
      containers: ["TABLE"],
    });
  });

  it("says a Python or Ruby subscript may run every entry a table is written with", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["choosesWrittenEntry", "TABLE[k]", "TABLE"],
        ["call", "TABLE[k].call", "TABLE[k]"],
      ],
      "TABLE[k].call",
    );
    expect(sorted(outcome?.functions)).toEqual([
      "runAsk",
      "runCheck",
      "runInit",
    ]);
    expect(outcome?.certain).toBe(false);
    expect(outcome?.containers).toEqual(["TABLE"]);
  });

  it("never finds a method of a class at a subscript on it, which runs the class's own [] method", () => {
    const outcome = outcomeOf(
      [
        ...REGISTRY_CLASS,
        ["choosesWrittenEntry", "Registry[k]", "Registry"],
        ["call", "Registry[k].call", "Registry[k]"],
      ],
      "Registry[k].call",
    );
    expect(outcome?.functions).toEqual([]);
    expect(outcome?.unresolved).toBe(0);
  });

  it("never finds a method of a class at a subscript on it with the key written out", () => {
    const outcome = outcomeOf(
      [
        ...REGISTRY_CLASS,
        ["readsEntry", "Registry[:resolve]", "Registry", "resolve"],
        ["call", "Registry[:resolve].call", "Registry[:resolve]"],
      ],
      "Registry[:resolve].call",
    );
    expect(outcome?.functions).toEqual([]);
  });

  it("still finds what a subscript wrote into a class under a computed key", () => {
    const outcome = outcomeOf(
      [
        ...REGISTRY_CLASS,
        ["func", "onCreated"],
        ["holdsUnderKey", "Registry", "onCreated"],
        ["choosesWrittenEntry", "Registry[k]", "Registry"],
        ["call", "Registry[k].call", "Registry[k]"],
      ],
      "Registry[k].call",
    );
    expect(outcome?.functions).toEqual(["onCreated"]);
  });

  it("follows a read in a conditional branch, and never counts the call as certain", () => {
    // `const run = ok ? TABLE['check'] : other; run()`, where `other`
    // may be any function, so even a written key leaves the call possible.
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["readsEntry", "TABLE['check']", "TABLE", "check"],
        ["conditionalBranch", "ok ? TABLE['check'] : other", "TABLE['check']"],
        ["conditionalBranch", "ok ? TABLE['check'] : other", "other"],
        ["binds", "run", "ok ? TABLE['check'] : other"],
        ["call", "run()", "run"],
      ],
      "run()",
    );
    expect(outcome?.functions).toEqual(["runCheck"]);
    expect(outcome?.certain).toBe(false);
  });

  it("finds what a registry function stored under a computed key", () => {
    const outcome = outcomeOf(
      [
        ["func", "onCreated"],
        ["func", "register"],
        ["objectValue", "registry"],
        ["binds", "REGISTRY", "registry"],
        ["paramOf", "register", "1", "register#handler"],
        ["holdsUnderKey", "REGISTRY", "register#handler"],
        ["binds", "register@call", "register"],
        ["call", "register('created', onCreated)", "register@call"],
        ["callArg", "register('created', onCreated)", "1", "onCreated"],
        ["choosesNamedEntry", "REGISTRY[k]", "REGISTRY", "created"],
        ["call", "REGISTRY[k]()", "REGISTRY[k]"],
      ],
      "REGISTRY[k]()",
    );
    expect(outcome?.functions).toEqual(["onCreated"]);
    // A computed key could be any name, so even a narrowed read is not sure.
    expect(outcome?.certain).toBe(false);
  });

  it("finds what a collection's method put in it", () => {
    const outcome = outcomeOf(
      [
        ["func", "onCreated"],
        ["collectionValue", "new Map()"],
        ["binds", "byName", "new Map()"],
        ["binds", "byName@set", "byName"],
        ["holdsUnderKey", "byName@set", "onCreated"],
        ["binds", "byName@get", "byName"],
        ["choosesEntry", "byName.get(k)", "byName@get"],
        ["binds", "handler", "byName.get(k)"],
        ["call", "handler()", "handler"],
      ],
      "handler()",
    );
    expect(outcome?.functions).toEqual(["onCreated"]);
  });

  it("reads a call that is its own entry read, as Ruby's send is", () => {
    const outcome = outcomeOf(
      [
        ["func", "created"],
        ["func", "deleted"],
        ["objectValue", "Events"],
        ["holdsProperty", "Events", "created", "created"],
        ["holdsProperty", "Events", "deleted", "deleted"],
        ["instanceOf", "self", "Events"],
        ["choosesEntry", "send(kind)", "self"],
        ["callsChosenEntry", "send(kind)"],
      ],
      "send(kind)",
    );
    expect(sorted(outcome?.functions)).toEqual(["created", "deleted"]);
  });

  it("keeps the members whose name starts and ends with what a partly written key writes", () => {
    const outcome = outcomeOf(
      [
        ["func", "complete_profile"],
        ["func", "complete_billing"],
        ["func", "reset"],
        ["objectValue", "Onboarding"],
        ["holdsProperty", "Onboarding", "complete_profile", "complete_profile"],
        ["holdsProperty", "Onboarding", "complete_billing", "complete_billing"],
        ["holdsProperty", "Onboarding", "reset", "reset"],
        ["instanceOf", "self", "Onboarding"],
        ["choosesEntryLike", "send(step)", "self", "complete_", ""],
        ["callsChosenEntry", "send(step)"],
      ],
      "send(step)",
    );
    expect(sorted(outcome?.functions)).toEqual([
      "complete_billing",
      "complete_profile",
    ]);
    expect(outcome?.certain).toBe(false);
  });

  it("counts an entry that comes to no function", () => {
    const outcome = outcomeOf(
      [
        ...TABLE,
        ["holdsProperty", "table", "lint", "imported"],
        ["imports", "imported", "linter", "lint"],
        ["choosesEntry", "TABLE[k]", "TABLE"],
        ["call", "TABLE[k]()", "TABLE[k]"],
      ],
      "TABLE[k]()",
    );
    expect(outcome?.unresolved).toBe(1);
    expect(outcome?.functions).toHaveLength(3);
  });

  it("lists what an entry written as a lambda calls", () => {
    const outcome = outcomeOf(
      [
        ["func", "lambda"],
        ["func", "onArchived"],
        ["objectValue", "table"],
        ["holdsProperty", "table", "archived", "lambda"],
        ["makesCall", "lambda", "onArchived(p)"],
        ["call", "onArchived(p)", "onArchived@ref"],
        ["binds", "onArchived@ref", "onArchived"],
        ["choosesEntry", "table[k]", "table"],
        ["call", "table[k](p)", "table[k]"],
      ],
      "table[k](p)",
    );
    expect(outcome?.through.get("lambda")).toEqual(["onArchived"]);
  });

  it("leaves out a call that takes no function from a table", () => {
    const db = load([
      ["func", "load"],
      ["binds", "load@ref", "load"],
      ["call", "load()", "load@ref"],
    ]);
    expect(dispatchOutcomes(db, ["load()"]).size).toBe(0);
  });
});

describe("exit codes through a table", () => {
  it("reaches the functions a dispatch table runs, and what they return", () => {
    const db = load([
      ...TABLE,
      ["func", "dispatch"],
      ["func", "askInteractive"],
      ["choosesEntry", "TABLE[k]", "TABLE"],
      ["binds", "run", "TABLE[k]"],
      ["call", "run(rest)", "run"],
      ["returnsValue", "dispatch", "run(rest)"],
      ["returnsValue", "runAsk", "askInteractive()"],
      ["binds", "askInteractive@ref", "askInteractive"],
      ["call", "askInteractive()", "askInteractive@ref"],
      ["binds", "dispatch@ref", "dispatch"],
      ["call", "dispatch(args)", "dispatch@ref"],
    ]);
    expect(sorted(exitCodeFunctions(db, ["dispatch(args)"]))).toEqual([
      "askInteractive",
      "dispatch",
      "runAsk",
      "runCheck",
      "runInit",
    ]);
  });
});
