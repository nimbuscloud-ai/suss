import { describe, expect, it } from "vitest";

import { readsThatCannotRun } from "./unsetConditions.js";

import type {
  BehavioralSummary,
  Predicate,
  ValueRef,
} from "@suss/behavioral-ir";

const summaryIn = (file: string): BehavioralSummary => ({
  kind: "handler",
  location: { file, range: { start: 1, end: 9 }, exportName: null },
  identity: { name: "load", exportPath: null, boundaryBinding: null },
  inputs: [],
  transitions: [],
  gaps: [],
  confidence: { source: "inferred_static", level: "high" },
});

const entry = (object: string, property: string): ValueRef => ({
  type: "derived",
  from: { type: "unresolved", sourceText: object },
  derivation: { type: "propertyAccess", property },
});

const isSet = (subject: ValueRef): Predicate => ({
  type: "truthinessCheck",
  subject,
  negated: false,
});
const not = (operand: Predicate): Predicate => ({ type: "negation", operand });
const equals = (left: ValueRef, value: string): Predicate => ({
  type: "comparison",
  left,
  op: "eq",
  right: { type: "literal", value },
});
const unknown: Predicate = {
  type: "opaque",
  sourceText: "isReady()",
  reason: "complexExpression",
};

const KIND = entry("process.env", "DB_KIND");

/** Whether DB_HOST can't be read in a file that also reads DB_KIND, when only `set` is set. */
function cannotRun(
  conditions: Predicate[],
  {
    file = "main.ts",
    spelling = "process.env.DB_KIND",
    set = [] as string[],
    name = "DB_HOST",
  } = {},
): boolean {
  const summary = summaryIn(file);
  const reads = [
    { name: "DB_KIND", summary, spelling },
    { name: "NODE_ENV", summary, spelling: "process.env.NODE_ENV" },
    { name, summary, spelling: `process.env.${name}`, conditions },
  ];
  const [, , read] = reads;
  return (
    read !== undefined &&
    readsThatCannotRun(reads)(read, (one) => set.includes(one))
  );
}

describe("a read under a condition that needs an unset variable", () => {
  it("can't run when the condition is false for sure", () => {
    expect(cannotRun([isSet(KIND)])).toBe(true);
    expect(cannotRun([equals(KIND, "s3")])).toBe(true);
    expect(cannotRun([unknown, isSet(KIND)])).toBe(true);
    expect(cannotRun([not(not(isSet(KIND)))])).toBe(true);
    expect(
      cannotRun([
        { type: "compound", op: "and", operands: [unknown, isSet(KIND)] },
      ]),
    ).toBe(true);
  });

  it("can run when the condition is true, or up to something else", () => {
    expect(cannotRun([])).toBe(false);
    expect(cannotRun([unknown])).toBe(false);
    expect(cannotRun([not(isSet(KIND))])).toBe(false);
    expect(cannotRun([not(equals(KIND, "s3"))])).toBe(false);
    expect(
      cannotRun([
        { type: "compound", op: "or", operands: [unknown, isSet(KIND)] },
      ]),
    ).toBe(false);
  });

  it("can run when the deployment sets the variable", () => {
    expect(cannotRun([isSet(KIND)], { set: ["DB_KIND"] })).toBe(false);
  });

  it("knows the value that each language gives for an unset variable", () => {
    const isUndefined: Predicate = {
      type: "nullCheck",
      subject: KIND,
      negated: false,
      strictly: "undefined",
    };
    expect(cannotRun([isUndefined])).toBe(false);
    expect(cannotRun([not(isUndefined)])).toBe(true);

    const inGo = { file: "main.go", spelling: 'os.Getenv("DB_KIND")' };
    const goKind = entry("os.Getenv", "DB_KIND");
    expect(cannotRun([equals(goKind, "")], inGo)).toBe(false);
    expect(cannotRun([not(equals(goKind, ""))], inGo)).toBe(true);

    const inPython = { file: "main.py", spelling: 'os.environ["DB_KIND"]' };
    const isNone: Predicate = {
      type: "nullCheck",
      subject: entry("os.environ", "DB_KIND"),
      negated: false,
    };
    expect(cannotRun([isNone], inPython)).toBe(false);
    expect(cannotRun([not(isNone)], inPython)).toBe(true);
  });

  it("doesn't take a field of another object for the variable", () => {
    expect(cannotRun([isSet(entry("options", "DB_KIND"))])).toBe(false);
    expect(cannotRun([isSet(entry("process", "DB_KIND"))])).toBe(false);
    expect(cannotRun([isSet({ type: "input", inputRef: "a", path: [] })])).toBe(
      false,
    );
  });

  it("still counts as run when the test is of its own variable", () => {
    expect(cannotRun([isSet(entry("process.env", "DB_HOST"))])).toBe(false);
  });

  it("doesn't rely on a variable that a framework sets itself", () => {
    const isProduction = equals(entry("process.env", "NODE_ENV"), "production");
    expect(cannotRun([isProduction])).toBe(false);
  });
});
