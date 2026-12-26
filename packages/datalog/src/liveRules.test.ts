import { describe, expect, it } from "vitest";

import {
  differs,
  lit,
  liveRules,
  notStated,
  rule,
  variable as v,
} from "./index.js";

const x = v("x");
const y = v("y");
const z = v("z");

const calls = rule("calls", [x, y], [lit("call", x, z), lit("func", z, y)]);
const callsByName = rule(
  "calls",
  [x, y],
  [lit("keyword", x, z), lit("func", z, y)],
);
const passes = rule("passes", [x, y], [lit("keyword", x, y)]);
const reads = rule("reads", [x, y], [lit("passes", x, z), lit("func", z, y)]);

/** The heads and bodies of the rules that stay, and what the others were left out for. */
function split(rules: Parameters<typeof liveRules>[0], filled: string[]) {
  const { live, empty } = liveRules(rules, (one) => filled.includes(one));
  return { live, empty };
}

describe("the rules that can derive something", () => {
  it("leaves out a rule that reads an empty relation, and every rule that needs what it derives", () => {
    expect(
      split([reads, calls, callsByName, passes], ["call", "func"]),
    ).toEqual({ live: [calls], empty: ["keyword", "passes"] });
  });

  it("keeps a rule when another one derives what it reads, whatever order they come in", () => {
    expect(
      split([reads, calls, callsByName, passes], ["func", "keyword"]),
    ).toEqual({ live: [reads, callsByName, passes], empty: ["call"] });
  });

  it("leaves out rules that only need each other", () => {
    const there = rule("a", [x], [lit("b", x)]);
    const back = rule("b", [x], [lit("a", x)]);
    expect(split([there, back], [])).toEqual({ live: [], empty: ["a", "b"] });
  });

  it("doesn't need a row for a comparison or for a fact that must not be stated", () => {
    const other = rule(
      "other",
      [x, y],
      [lit("func", x, y), differs(x, y), notStated("hidden", x)],
    );
    expect(split([other], ["func"])).toEqual({ live: [other], empty: [] });
  });
});
