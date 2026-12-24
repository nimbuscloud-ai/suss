import { describe, expect, it } from "vitest";

import {
  atMost,
  constant,
  Database,
  deriveOnDemand,
  differs,
  evaluate,
  less,
  lit,
  notLit,
  proofOf,
  rule,
  type Term,
  variable as v,
  witnesses,
} from "./index.js";

import type { Literal } from "./index.js";

const placed = (places: Record<string, number>): Database => {
  const db = new Database();
  for (const [thing, place] of Object.entries(places)) {
    db.add("at", [thing, place]);
  }
  return db;
};

/** Every two things whose places compare this way. */
const pairs = (compare: (left: Term, right: Term) => Literal) =>
  rule(
    "pair",
    [v("x"), v("y")],
    [
      lit("at", v("x"), v("i")),
      lit("at", v("y"), v("j")),
      compare(v("i"), v("j")),
    ],
  );

const found = (db: Database, relation: string): string[] =>
  db
    .facts(relation)
    .map((row) => row.join(" "))
    .sort();

describe("comparisons", () => {
  const places = { a: 1, b: 2, c: 2 };

  it("keeps the pairs whose left value is less than the right one", () => {
    const db = placed(places);
    evaluate(db, [pairs(less)]);
    expect(found(db, "pair")).toEqual(["a b", "a c"]);
  });

  it("keeps equal values too for at most", () => {
    const db = placed(places);
    evaluate(db, [pairs(atMost)]);
    expect(found(db, "pair")).toEqual([
      "a a",
      "a b",
      "a c",
      "b b",
      "b c",
      "c b",
      "c c",
    ]);
  });

  it("keeps the pairs that differ, in both directions", () => {
    const db = placed(places);
    evaluate(db, [pairs(differs)]);
    expect(found(db, "pair")).toEqual(["a b", "a c", "b a", "c a"]);
  });

  it("compares numbers as numbers and not as text", () => {
    const db = placed({ second: 2, tenth: 10 });
    evaluate(db, [pairs(less)]);
    expect(found(db, "pair")).toEqual(["second tenth"]);
  });

  it("compares with a constant", () => {
    const db = placed(places);
    evaluate(db, [
      rule(
        "late",
        [v("x")],
        [lit("at", v("x"), v("i")), less(constant(1), v("i"))],
      ),
    ]);
    expect(found(db, "late")).toEqual(["b", "c"]);
  });

  it("waits for its variables, wherever it is written in the body", () => {
    const db = placed(places);
    evaluate(db, [
      rule(
        "pair",
        [v("x"), v("y")],
        [
          less(v("i"), v("j")),
          lit("at", v("x"), v("i")),
          lit("at", v("y"), v("j")),
        ],
      ),
    ]);
    expect(found(db, "pair")).toEqual(["a b", "a c"]);
  });

  it("refuses a variable that no other literal gives a value", () => {
    expect(() =>
      evaluate(placed(places), [
        rule(
          "p",
          [v("x")],
          [lit("at", v("x"), v("i")), less(v("i"), v("limit"))],
        ),
      ]),
    ).toThrow('unbound variable "limit" in comparison "<"');
  });

  it("goes on from an earlier fixpoint when facts are added", () => {
    const db = placed({ a: 1 });
    const rules = [pairs(less)];
    evaluate(db, rules);
    db.add("at", ["b", 2]);
    db.add("at", ["early", 0]);
    evaluate(db, rules);
    expect(found(db, "pair")).toEqual(["a b", "early a", "early b"]);
  });

  it("works beside a negated literal", () => {
    const db = placed(places);
    db.add("closed", ["b"]);
    evaluate(db, [
      rule(
        "next",
        [v("x"), v("y")],
        [
          lit("at", v("x"), v("i")),
          lit("at", v("y"), v("j")),
          less(v("i"), v("j")),
          notLit("closed", v("y")),
        ],
      ),
    ]);
    expect(found(db, "next")).toEqual(["a c"]);
  });

  it("is a step of its own in a proof", () => {
    const db = placed(places);
    evaluate(db, [pairs(less)], witnesses);
    const proof = proofOf(db, "pair", ["a", "b"]);
    expect(proof.kind === "derived" ? proof.premises : null).toEqual([
      { kind: "fact", relation: "at", tuple: ["a", 1] },
      { kind: "fact", relation: "at", tuple: ["b", 2] },
      { kind: "comparison", relation: "<", tuple: [1, 2] },
    ]);
  });

  it("gives the same answers when only what somebody asks for is derived", () => {
    const rules = [
      pairs(less),
      rule(
        "answer",
        [v("x"), v("y")],
        [lit("asked", v("x")), lit("pair", v("x"), v("y"))],
      ),
    ];
    const db = placed(places);
    db.add("asked", ["a"]);
    evaluate(db, deriveOnDemand(rules, ["answer"]).rules);
    expect(found(db, "answer")).toEqual(["a b", "a c"]);
  });
});
