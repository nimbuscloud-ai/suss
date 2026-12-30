import { describe, expect, it } from "vitest";

import {
  consumer,
  statusEq,
  statusInRange,
  transition,
} from "../__fixtures__/pairs.js";
import { branchesToRead } from "./rejoinedPaths.js";

import type { Predicate, Transition } from "@suss/behavioral-ir";

const errorField: Predicate = {
  type: "truthinessCheck",
  subject: {
    type: "derived",
    from: { type: "dependency", name: "res.json", accessChain: [] },
    derivation: { type: "destructured", field: "error" },
  },
  negated: false,
};
const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

function ending(id: string, conditions: Predicate[]): Transition {
  return transition(id, {
    conditions,
    output: { type: "return", value: null },
    isDefault: conditions.length === 0,
  });
}

function read(transitions: Transition[]): Array<[string, boolean]> {
  return branchesToRead(consumer("client", transitions)).map((t) => [
    t.id,
    t.isDefault,
  ]);
}

describe("branchesToRead", () => {
  it("reads each arm of a closing if/else in place of the path they rejoin into", () => {
    expect(
      read([
        ending("rejoined", []),
        ending("error", [errorField]),
        ending("no-error", [not(errorField)]),
      ]),
    ).toEqual([
      ["error", true],
      ["no-error", true],
    ]);
  });

  it("leaves an arm that tests the status to run on what its test admits", () => {
    expect(
      read([
        ending("rejoined", []),
        ending("ok", [statusEq(200)]),
        ending("other", [not(statusEq(200))]),
      ]),
    ).toEqual([
      ["ok", false],
      ["other", false],
    ]);
  });

  it("keeps the arms of a rejoin under a status guard as they are", () => {
    const ok = statusInRange(200, 299);
    expect(
      read([
        ending("rejoined", [ok]),
        ending("error", [ok, errorField]),
        ending("no-error", [ok, not(errorField)]),
        ending("failed", [not(ok)]),
      ]),
    ).toEqual([
      ["error", false],
      ["no-error", false],
      ["failed", false],
    ]);
  });

  it("reads the path that finishes a try as well as the one through its catch", () => {
    const caught: Predicate = {
      type: "opaque",
      sourceText: "catch",
      reason: "complexExpression",
    };
    expect(read([ending("finished", []), ending("caught", [caught])])).toEqual([
      ["finished", true],
      ["caught", false],
    ]);
  });

  it("keeps a path whose arms end somewhere else or return something else", () => {
    const elsewhere = { ...ending("elsewhere", [errorField]), location: { start: 20, end: 20 } };
    const returnsText = transition("text", {
      conditions: [not(errorField)],
      output: { type: "return", value: { type: "text" } },
    });

    expect(read([ending("end", []), elsewhere, returnsText])).toEqual([
      ["end", true],
      ["elsewhere", false],
      ["text", false],
    ]);
  });
});
