import { describe, expect, it } from "vitest";

import { Database, evaluate, lit, rule, variable as v } from "@suss/datalog";

import { ORDER_RULES } from "./order.js";

import type { Atom } from "@suss/datalog";

type Fact = readonly [relation: string, ...values: Atom[]];

/** The parts of a sequence, in order. */
const inOrder = (sequence: string, ...parts: string[]): Fact[] =>
  parts.map((part, at) => ["part", part, sequence, at]);

/** What an `if`, a loop or a call runs, which nothing else runs. */
const opened = (by: string, sequence: string, sure: string): Fact[] => [
  ["opens", by, sequence, sure],
  ["writtenIn", sequence, by, sure === "notKnown" ? "notKnown" : "always"],
];

/** Reads and writes of the name `x`, `r` for a read and `w` for a write. */
const touching = (...lines: string[]): Fact[] =>
  lines.map((line) => [line.startsWith("r") ? "reads" : "writes", line, "x"]);

/** Which writes run before each read. */
function writesBefore(...facts: Fact[]): Record<string, string[]> {
  const db = new Database();
  for (const [relation, ...values] of facts) {
    db.add(relation, values);
  }
  evaluate(db, [
    ...ORDER_RULES,
    rule("asksAbout", [v("r"), v("a")], [lit("reads", v("r"), v("a"))]),
    rule("affects", [v("w"), v("a")], [lit("writes", v("w"), v("a"))]),
  ]);
  return Object.fromEntries(
    db.facts("reads").map(([read]) => [
      read,
      db
        .lookup("before", 0, read as Atom)
        .filter(([, y]) => db.lookup("writes", 0, y as Atom).length > 0)
        .map(([, write, sure]) => `${write} ${sure}`)
        .sort(),
    ]),
  );
}

describe("which writes run before a read", () => {
  it("lists every earlier one in a straight line", () => {
    expect(
      writesBefore(
        ...inOrder("body", "w1", "r1", "w2", "r2"),
        ...touching("w1", "r1", "w2", "r2"),
      ),
    ).toEqual({ r1: ["w1 always"], r2: ["w1 always", "w2 always"] });
  });

  it("leaves out a write to another name", () => {
    expect(
      writesBefore(
        ...inOrder("body", "w1", "w2", "r1"),
        ...touching("w1", "r1"),
        ["writes", "w2", "y"],
      ),
    ).toEqual({ r1: ["w1 always"] });
  });

  it("isn't sure of one in an arm that may run", () => {
    expect(
      writesBefore(
        ...inOrder("body", "w1", "if", "r1"),
        ...inOrder("arm", "w2", "r2"),
        ...opened("if", "arm", "sometimes"),
        ...touching("w1", "w2", "r1", "r2"),
      ),
    ).toEqual({
      r1: ["w1 always", "w2 sometimes"],
      r2: ["w1 always", "w2 always"],
    });
  });

  it("leaves out a write in the other arm", () => {
    expect(
      writesBefore(
        ...inOrder("body", "if"),
        ...inOrder("then", "w1"),
        ...inOrder("else", "r1"),
        ...opened("if", "then", "sometimes"),
        ...opened("if", "else", "sometimes"),
        ...touching("w1", "r1"),
      ),
    ).toEqual({ r1: [] });
  });

  it("leaves out a write in an arm that returns", () => {
    expect(
      writesBefore(
        ...inOrder("body", "w1", "if", "r1"),
        ...inOrder("arm", "w2"),
        ["writtenIn", "arm", "if", "always"],
        ...touching("w1", "w2", "r1"),
      ),
    ).toEqual({ r1: ["w1 always"] });
  });

  it("isn't sure of a write in a block that a path leaves early", () => {
    expect(
      writesBefore(
        ...inOrder("body", "block", "r1"),
        ...opened("block", "steps", "sometimes"),
        ...inOrder("steps", "may leave", "w1", "r2"),
        ...touching("w1", "r1", "r2"),
      ),
    ).toEqual({ r1: ["w1 sometimes"], r2: ["w1 always"] });
  });

  it("can't tell between writes that run in no known order", () => {
    expect(
      writesBefore(
        ...inOrder("hooks", "w1", "r1", "w2"),
        ["unordered", "hooks"],
        ...touching("w1", "w2", "r1"),
      ),
    ).toEqual({ r1: ["w1 notKnown", "w2 notKnown"] });
  });

  describe("in a loop", () => {
    const loop = [
      ...inOrder("body", "w1", "loop", "r3"),
      ...opened("loop", "round", "sometimes"),
      ["repeats", "round", "x"],
    ] as const satisfies readonly Fact[];

    it("counts a later write of the round before", () => {
      expect(
        writesBefore(
          ...loop,
          ...inOrder("round", "r1", "w2", "r2"),
          ...touching("w1", "w2", "r1", "r2", "r3"),
        ),
      ).toEqual({
        r1: ["w1 always", "w2 earlierRound"],
        r2: ["w1 always", "w2 always"],
        r3: ["w1 always", "w2 sometimes"],
      });
    });

    it("counts the statement the read is in, as a query narrowed each round does", () => {
      expect(
        writesBefore(
          ...loop,
          ...inOrder("round", "narrowing"),
          ...opened("narrowing", "value then write", "always"),
          ...inOrder("value then write", "r1", "w2"),
          ...touching("w1", "w2", "r1"),
        ).r1,
      ).toEqual(["w1 always", "w2 earlierRound"]);
    });

    it("is sure of a cleanup's write, though a write of the round before came after it", () => {
      expect(
        writesBefore(
          ...loop,
          ...inOrder("round", "try", "r1"),
          ...opened("try", "tried", "always"),
          ...inOrder("tried", "w2"),
          ...opened("try", "cleanup", "always"),
          ...inOrder("cleanup", "tried so far", "w3"),
          ["opens", "tried so far", "tried", "sometimes"],
          ...touching("w1", "w2", "w3", "r1"),
        ).r1,
      ).toContain("w3 always");
    });

    it("starts with a new one of a name the round declares", () => {
      expect(
        writesBefore(
          ...inOrder("body", "loop"),
          ...opened("loop", "round", "sometimes"),
          ...inOrder("round", "r1", "w1", "r2"),
          ...touching("w1", "r1", "r2"),
        ),
      ).toEqual({ r1: [], r2: ["w1 always"] });
    });
  });

  describe("in a function the body makes", () => {
    const facts = [
      ...inOrder("body", "w1", "makes", "w2", "r1"),
      ...opened("makes", "inside", "notKnown"),
    ] as const satisfies readonly Fact[];

    it("can't rule out a write that comes after the function was made", () => {
      expect(
        writesBefore(
          ...facts,
          ...inOrder("inside", "r2"),
          ...touching("w1", "w2", "r2"),
        ),
      ).toEqual({ r2: ["w1 always", "w2 notKnown"] });
    });

    it("can't rule out any write of a loop that makes one each round", () => {
      expect(
        writesBefore(
          ...inOrder("body", "loop"),
          ...opened("loop", "round", "sometimes"),
          ["repeats", "round", "x"],
          ...inOrder("round", "w1", "makes", "w2"),
          ...opened("makes", "inside", "notKnown"),
          ...inOrder("inside", "r1"),
          ...touching("w1", "w2", "r1"),
        ),
      ).toEqual({ r1: ["w1 always", "w1 notKnown", "w2 notKnown"] });
    });

    it("can't rule out a write in an arm that never ends", () => {
      expect(
        writesBefore(
          ...inOrder("body", "makes", "if"),
          ...opened("makes", "inside", "notKnown"),
          ...inOrder("inside", "r1"),
          ...opened("if", "serves for ever", "sometimes"),
          ...inOrder("serves for ever", "w1"),
          ...touching("w1", "r1"),
        ),
      ).toEqual({ r1: ["w1 notKnown"] });
    });

    it("can't rule out a cleanup's write when the body it cleans up made it", () => {
      expect(
        writesBefore(
          ...inOrder("body", "try"),
          ...opened("try", "tried", "always"),
          ...inOrder("tried", "w1", "makes"),
          ...opened("makes", "inside", "notKnown"),
          ...inOrder("inside", "r1"),
          ...opened("try", "cleanup", "always"),
          ...inOrder("cleanup", "tried so far", "w2"),
          ["opens", "tried so far", "tried", "sometimes"],
          ...touching("w1", "w2", "r1"),
        ),
      ).toEqual({ r1: ["w1 always", "w2 notKnown"] });
    });

    it("may write before a later line", () => {
      expect(
        writesBefore(
          ...facts,
          ...inOrder("inside", "w3"),
          ...touching("w1", "w2", "w3", "r1"),
        ),
      ).toEqual({ r1: ["w1 always", "w2 always", "w3 notKnown"] });
    });
  });
});

describe("what runs before a route", () => {
  /** The same `before`, asked about guards instead of about a name. */
  const refusedBy = (...facts: Fact[]): string[] => {
    const db = new Database();
    for (const [relation, ...values] of facts) {
      db.add(relation, values);
    }
    evaluate(db, [
      ...ORDER_RULES,
      rule("asksAbout", [v("r"), v("a")], [lit("servedBy", v("r"), v("a"))]),
      rule("affects", [v("g"), v("a")], [lit("refuses", v("g"), v("a"))]),
      rule(
        "refusedBy",
        [v("r"), v("g"), v("c")],
        [lit("before", v("r"), v("g"), v("c")), lit("refuses", v("g"), v("a"))],
      ),
    ]);
    return db
      .facts("refusedBy")
      .map((row) => row.join(" "))
      .sort();
  };

  it("counts a guard on the app before the mount, and one the router has before the route", () => {
    expect(
      refusedBy(
        ...inOrder("app", "cors", "requireToken", "mount", "lateGuard"),
        ...opened("mount", "router", "always"),
        ...inOrder("router", "open", "requireRole", "protected"),
        ["servedBy", "open", "requests"],
        ["servedBy", "protected", "requests"],
        ["refuses", "requireToken", "requests"],
        ["refuses", "requireRole", "requests"],
        ["refuses", "lateGuard", "requests"],
      ),
    ).toEqual([
      "open requireToken always",
      "protected requireRole always",
      "protected requireToken always",
    ]);
  });

  it("skips a guard on another path", () => {
    expect(
      refusedBy(
        ...inOrder("app", "adminOnly", "route"),
        ["servedBy", "route", "requests"],
        ["refuses", "adminOnly", "requests"],
        ["skips", "route", "adminOnly"],
      ),
    ).toEqual([]);
  });
});
