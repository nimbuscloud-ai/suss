// Whether a call may run another function than the one found for it, over
// facts written by hand.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  DependencyLedger,
  hashString,
  isOverridden,
  noDependencies,
  observeDemand,
  resolutionProgram,
  runsAnotherAgain,
  runsSeveral,
} from "./index.js";

type Fact = readonly [string, ...string[]];

function load(...facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [relation, ...row] of facts) {
    db.add(relation, row);
  }
  return db;
}

const BASE: readonly Fact[] = [
  ["objectValue", "Job"],
  ["holdsProperty", "Job", "run", "Job.run"],
];

const SUBCLASS: readonly Fact[] = [
  ["objectValue", "Import"],
  ["extends", "Import", "Job"],
  ["holdsProperty", "Import", "run", "Import.run"],
];

const callOf = (...functions: readonly string[]): Fact[] => [
  ["call", "call", "picked"],
  ["callOutsideTests", "call"],
  ...functions.flatMap((name): Fact[] => [
    ["func", name],
    ["binds", "picked", name],
  ]),
];

const program = resolutionProgram();

describe("isOverridden", () => {
  it("says so once a subclass declares the method again", () => {
    expect(isOverridden(load(...BASE), "Job.run", program)).toBe(false);
    expect(isOverridden(load(...BASE, ...SUBCLASS), "Job.run", program)).toBe(
      true,
    );
    expect(
      isOverridden(load(...BASE, ...SUBCLASS), "Import.run", program),
    ).toBe(false);
  });

  it("says so for a method that no class has a fact for", () => {
    expect(isOverridden(load(...BASE), "Other.run", program)).toBe(true);
  });
});

describe("runsSeveral", () => {
  it("says so when a value may be one of two functions", () => {
    expect(runsSeveral(load(...callOf("fail")), "call", program)).toBe(false);
    expect(runsSeveral(load(...callOf("fail", "log")), "call", program)).toBe(
      true,
    );
    expect(runsSeveral(load(), "call", program)).toBe(false);
  });
});

describe("runsAnotherAgain", () => {
  it("looks up what an earlier run noted, over the facts of this one", () => {
    const before = load(...BASE, ...callOf("fail"));
    const ledger = new DependencyLedger(["app"]);
    observeDemand(before, ledger);
    const charge = noDependencies();
    ledger.charging(charge, () => {
      isOverridden(before, "Job.run", program);
      runsSeveral(before, "call", program);
    });

    expect([...charge.checks]).toEqual([
      ["overridden Job.run", hashString("no")],
      ["runs several call", hashString("no")],
    ]);
    const after = load(...BASE, ...SUBCLASS, ...callOf("fail", "log"));
    const again = (db: Database) =>
      [...charge.checks.keys()].map((id) => runsAnotherAgain(db, id, program));
    expect(again(before)).toEqual(["no", "no"]);
    expect(again(after)).toEqual(["yes", "yes"]);
  });

  it("leaves a note that somebody else made alone", () => {
    expect(runsAnotherAgain(load(), "file /app/one.py", program)).toBeNull();
  });
});
