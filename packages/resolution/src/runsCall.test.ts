// The calls a body runs, over facts written by hand, so what is under test
// is the rule and the order it is read in, not any one language's facts.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { RESOLUTION_QUESTIONS, RESOLUTION_RULES } from "./index.js";
import { askResolution } from "./program.js";
import {
  CALLS_LEADING_TO_QUESTION,
  callsRun,
  readCallsLeadingTo,
} from "./runsCall.js";

type Fact = [string, ...string[]];

function load(facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  return db;
}

/**
 * `function load() { fetch(); items.map(x => save(x)); function helper() { log(); } }`,
 * with each node keyed by its span in a file `f`.
 */
const LOAD: readonly Fact[] = [
  ["func", "f:0-100"],
  ["makesCall", "f:0-100", "f:10-17"],
  ["makesCall", "f:0-100", "f:20-50"],
  ["containsFn", "f:0-100", "f:30-49"],
  ["inlineFn", "f:30-49"],
  ["makesCall", "f:30-49", "f:36-43"],
  ["containsFn", "f:0-100", "f:55-95"],
  ["makesCall", "f:55-95", "f:80-85"],
];

describe("callsRun", () => {
  it("lists a function's own calls and those of the functions written inline in it", () => {
    const calls = callsRun(load(LOAD), ["f:0-100"]);
    expect(calls.get("f:0-100")).toEqual(["f:10-17", "f:20-50", "f:36-43"]);
  });

  it("leaves out the calls of a nested function that is not inline", () => {
    const calls = callsRun(load(LOAD), ["f:0-100"]);
    expect(calls.get("f:0-100")).not.toContain("f:80-85");
  });

  it("follows inline functions written inside inline functions", () => {
    const calls = callsRun(
      load([
        ...LOAD,
        ["containsFn", "f:30-49", "f:38-42"],
        ["inlineFn", "f:38-42"],
        ["makesCall", "f:38-42", "f:39-41"],
      ]),
      ["f:0-100"],
    );
    expect(calls.get("f:0-100")).toEqual([
      "f:10-17",
      "f:20-50",
      "f:36-43",
      "f:39-41",
    ]);
  });

  it("puts a call before the calls written inside it that start where it does", () => {
    const calls = callsRun(
      load([
        ["makesCall", "g", "f:5-9"],
        ["makesCall", "g", "f:5-30"],
        ["makesCall", "g", "f:2-4"],
      ]),
      ["g"],
    );
    expect(calls.get("g")).toEqual(["f:2-4", "f:5-30", "f:5-9"]);
  });

  it("answers each function asked about in one batch", () => {
    const calls = callsRun(load(LOAD), ["f:0-100", "f:55-95", "f:30-49"]);
    expect(calls.get("f:55-95")).toEqual(["f:80-85"]);
    expect(calls.get("f:30-49")).toEqual(["f:36-43"]);
  });

  it("lists the calls a file runs as it loads under the file", () => {
    const calls = callsRun(
      load([
        ...LOAD,
        ["callAtLoad", "f", "f:120-130"],
        ["callAtLoad", "f", "f:105-110"],
      ]),
      ["f", "f:0-100"],
    );
    expect(calls.get("f")).toEqual(["f:105-110", "f:120-130"]);
    expect(calls.get("f:0-100")).not.toContain("f:105-110");
  });

  it("gives an empty list for a function that makes no calls", () => {
    const calls = callsRun(load([["func", "h"]]), ["h"]);
    expect(calls.get("h")).toEqual([]);
  });

  it("puts a call keyed by something other than a span after the ones that are", () => {
    const calls = callsRun(
      load([
        ["makesCall", "g", "decorated"],
        ["makesCall", "g", "f:5-9"],
        ["makesCall", "g", "applied"],
      ]),
      ["g"],
    );
    expect(calls.get("g")).toEqual(["f:5-9", "applied", "decorated"]);
  });

  it("asks nothing when no function is given", () => {
    expect(callsRun(load(LOAD), []).size).toBe(0);
  });
});

/**
 * `function routes() { app.get(); }`, `function setup() { routes(); }`, and
 * `setup(); app.use();` at the top of the file, where nothing encloses them.
 */
const SETUP: readonly Fact[] = [
  ["makesCall", "routes", "f:20-30"],
  ["makesCall", "setup", "f:50-58"],
  ["call", "f:50-58", "f:50-56"],
  ["binds", "f:50-56", "routes"],
  ["call", "f:70-77", "f:70-75"],
  ["binds", "f:70-75", "setup"],
];

describe("leadsToCall", () => {
  function leadingTo(facts: readonly Fact[], call: string): string[] {
    const db = load(facts);
    askResolution(db, [call], CALLS_LEADING_TO_QUESTION);
    return readCallsLeadingTo(db, call);
  }

  it("lists the call, then each call of the function it is in, out to where nothing calls", () => {
    expect(leadingTo(SETUP, "f:20-30")).toEqual([
      "f:20-30",
      "f:50-58",
      "f:70-77",
    ]);
  });

  it("follows every caller of a function called from two places", () => {
    const calls = leadingTo(
      [...SETUP, ["call", "f:90-97", "f:90-95"], ["binds", "f:90-95", "setup"]],
      "f:20-30",
    );
    expect(calls).toEqual(["f:20-30", "f:50-58", "f:70-77", "f:90-97"]);
  });

  it("gives the call alone where nothing calls the function it is in", () => {
    expect(leadingTo(SETUP, "f:50-58")).toEqual(["f:50-58", "f:70-77"]);
    expect(leadingTo([["makesCall", "lonely", "f:5-9"]], "f:5-9")).toEqual([
      "f:5-9",
    ]);
  });

  it("stops at a function that calls itself", () => {
    const calls = leadingTo(
      [
        ["makesCall", "walk", "f:10-16"],
        ["call", "f:10-16", "f:10-14"],
        ["binds", "f:10-14", "walk"],
      ],
      "f:10-16",
    );
    expect(calls).toEqual(["f:10-16"]);
  });
});

describe("callBlock", () => {
  // DESIGN.md says which rule reads it. Another rule that starts to read
  // it changes that line.
  it("is read only by the rule that lists a class body's calls", () => {
    const readers = [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS]
      .filter((rule) =>
        rule.body.some((literal) => literal.relation === "callBlock"),
      )
      .map((rule) => rule.head.relation);
    expect(readers).toEqual(["classBodyCall"]);
  });
});
