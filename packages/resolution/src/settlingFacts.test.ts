// Facts written by hand, so each case is one spelling of a value and
// whether the rules have a step that starts at it.

import { describe, expect, it } from "vitest";

import { Database, lit, rule, variable as v } from "@suss/datalog";

import { calleeOutcomeOf } from "./callee.js";
import { alsoSteps, VALUE_STEP } from "./index.js";
import { couldBeSettled, settlingFacts } from "./settlingFacts.js";

type Facts = Array<[string, ...string[]]>;

const SHARED = settlingFacts();

function stating(facts: Facts): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  return db;
}

describe("couldBeSettled", () => {
  it.each<[string, Facts]>([
    ["a function", [["func", "x"]]],
    ["an object", [["objectValue", "x"]]],
    ["a name something wrote to", [["binds", "x", "load"]]],
    ["a name with one of several values", [["mayHold", "x", "load"]]],
    ["a read off another value", [["readsProperty", "x", "config", "host"]]],
    ["what a call gives back", [["call", "x", "build"]]],
    ["one value or another", [["fallbackBranch", "x", "load"]]],
    ["an import", [["imports", "x", "./jobs", "load"]]],
    ["the receiver of a method", [["instanceOf", "x", "Service"]]],
  ])("says yes to %s", (_, facts) => {
    expect(couldBeSettled(stating(facts), "x", SHARED)).toBe(true);
  });

  it("says no to a key the source states nothing about", () => {
    const db = stating([["binds", "other", "load"]]);
    expect(couldBeSettled(db, "x", SHARED)).toBe(false);
    expect(calleeOutcomeOf(db, "x").kind).toBe("undeclared");
  });

  it("says no to a parameter, which whoever makes the call decides", () => {
    const db = stating([["paramOf", "run", "0", "x"]]);
    expect(couldBeSettled(db, "x", SHARED)).toBe(false);
  });

  it("says yes to what only a language's own rule steps from", () => {
    const db = stating([["unwrapsTo", "x", "load"]]);
    const ofLanguage = settlingFacts(
      alsoSteps([
        rule(
          "hop",
          [v("x"), v("y"), VALUE_STEP],
          [lit("unwrapsTo", v("x"), v("y"))],
        ),
      ]),
    );
    expect(couldBeSettled(db, "x", SHARED)).toBe(false);
    expect(couldBeSettled(db, "x", ofLanguage)).toBe(true);
  });
});
