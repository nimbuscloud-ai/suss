// The values between one asked about and what it comes to, over facts
// written by hand, so the rules are tested apart from any one language.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  answersFor,
  askResolution,
  PASSED_THROUGH_ANSWER,
  PASSED_THROUGH_QUESTION,
} from "./index.js";

type Fact = [string, ...string[]];

function passedFrom(value: string, facts: readonly Fact[]): string[] {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  askResolution(db, [value], PASSED_THROUGH_QUESTION);
  return answersFor(db, PASSED_THROUGH_ANSWER, value).sort();
}

describe("the values behind another", () => {
  it("include a name whose other write leads nowhere", () => {
    expect(
      passedFrom("call", [
        ["binds", "call", "load"],
        ["mayHold", "load", "fast"],
        ["mayHold", "load", "package"],
        ["writesAllStated", "load"],
        ["func", "fast"],
      ]),
    ).toEqual(["call", "fast", "load", "package"]);
  });

  it("include the object a member is read off, and what that is", () => {
    expect(
      passedFrom("m.load", [
        ["readsProperty", "m.load", "m", "load"],
        ["binds", "m", "module"],
        ["objectValue", "module"],
        ["holdsProperty", "module", "load", "fast"],
        ["func", "fast"],
      ]),
    ).toEqual(["fast", "m", "m.load", "module"]);
  });

  it("leave out a value nothing on the way leads to", () => {
    expect(
      passedFrom("call", [
        ["binds", "call", "load"],
        ["binds", "other", "elsewhere"],
      ]),
    ).toEqual(["call", "load"]);
  });
});
