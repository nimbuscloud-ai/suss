import { describe, expect, it } from "vitest";

import {
  BudgetExhausted,
  clearRelations,
  constant,
  Database,
  evaluate,
  less,
  lit,
  notLit,
  profileEvaluation,
  proofOf,
  type Rule,
  rowBudget,
  rule,
  rulesDeriving,
  stratify,
  type TagAlgebra,
  tupleKey,
  tupleKeyParts,
  variable,
  witnesses,
} from "./index.js";

const V = variable;

const sorted = (tuples: readonly (readonly (string | number)[])[]): string[] =>
  tuples.map((t) => t.join(",")).sort();

describe("Database", () => {
  it("deduplicates facts and distinguishes value types", () => {
    const db = new Database();
    expect(db.add("r", ["a", 1])).toBe("added");
    expect(db.add("r", ["a", 1])).toBe("unchanged");
    expect(db.add("r", ["a", "1"])).toBe("added");
    expect(db.size("r")).toBe(2);
    expect(db.has("r", ["a", 1])).toBe(true);
    expect(db.has("missing", ["a"])).toBe(false);
  });

  it("keeps tuples apart when a value looks like the key encoding", () => {
    const db = new Database();
    const pairs: [string | number, string][] = [
      ["a\u0000sb", "c"],
      ["a", "b\u0000sc"],
      ["a:b", "c"],
      ["a", "b:c"],
      ["3:a:b", "c"],
      ["ab", "c"],
      ["a", "bc"],
      [1, "x"],
      ["1", "x"],
    ];
    for (const pair of pairs) {
      expect(db.add("r", pair)).toBe("added");
    }

    expect(db.size("r")).toBe(pairs.length);
  });

  it("has no tag for a relation nothing was ever added to", () => {
    const db = new Database();
    db.add("r", ["a"], "tagged");

    expect(db.tagOf("r", ["a"])).toBe("tagged");
    expect(db.tagOf("r", ["b"])).toBeUndefined();
    expect(db.tagOf("missing", ["a"])).toBeUndefined();
  });
});

describe("evaluate: positive rules", () => {
  it("computes transitive closure over a chain", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    db.add("edge", ["c", "d"]);

    evaluate(db, [
      rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
      rule(
        "path",
        [V("x"), V("z")],
        [lit("path", V("x"), V("y")), lit("edge", V("y"), V("z"))],
      ),
    ]);

    expect(sorted(db.facts("path"))).toEqual([
      "a,b",
      "a,c",
      "a,d",
      "b,c",
      "b,d",
      "c,d",
    ]);
  });

  it("joins a literal wider than 31 columns on a column past the 31st", () => {
    const db = new Database();
    const filler = Array.from({ length: 31 }, (_, i) => `f${i}`);
    db.add("wide", ["a", ...filler, "k1"]);
    db.add("wide", ["a", ...filler, "k2"]);
    db.add("wide", ["b", ...filler, "k2"]);
    db.add("want", ["a", "k2"]);

    const columns = [V("x"), ...filler.map((name) => V(name)), V("k")];
    evaluate(db, [
      rule(
        "found",
        [V("x"), V("k")],
        [lit("want", V("x"), V("k")), lit("wide", ...columns)],
      ),
    ]);

    expect(sorted(db.facts("found"))).toEqual(["a,k2"]);
  });

  it("terminates on cyclic graphs", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "a"]);

    evaluate(db, [
      rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
      rule(
        "path",
        [V("x"), V("z")],
        [lit("path", V("x"), V("y")), lit("path", V("y"), V("z"))],
      ),
    ]);

    expect(sorted(db.facts("path"))).toEqual(["a,a", "a,b", "b,a", "b,b"]);
  });

  it("computes reachability from marked entry points", () => {
    const db = new Database();
    db.add("entry", ["main"]);
    db.add("calls", ["main", "helper"]);
    db.add("calls", ["helper", "util"]);
    db.add("calls", ["orphan", "util"]);

    evaluate(db, [
      rule("reachable", [V("f")], [lit("entry", V("f"))]),
      rule(
        "reachable",
        [V("g")],
        [lit("reachable", V("f")), lit("calls", V("f"), V("g"))],
      ),
    ]);

    expect(sorted(db.facts("reachable"))).toEqual(["helper", "main", "util"]);
  });

  it("matches constants in body literals and emits constants in heads", () => {
    const db = new Database();
    db.add("status", ["t1", 200]);
    db.add("status", ["t2", 404]);

    evaluate(db, [
      rule(
        "isSuccess",
        [V("t"), constant("yes")],
        [lit("status", V("t"), constant(200))],
      ),
    ]);

    expect(sorted(db.facts("isSuccess"))).toEqual(["t1,yes"]);
  });

  it("handles mutual recursion within one stratum", () => {
    const db = new Database();
    db.add("succ", [0, 1]);
    db.add("succ", [1, 2]);
    db.add("succ", [2, 3]);
    db.add("succ", [3, 4]);

    evaluate(db, [
      rule("even", [constant(0)], [lit("succ", constant(0), V("_"))]),
      rule("odd", [V("m")], [lit("even", V("n")), lit("succ", V("n"), V("m"))]),
      rule("even", [V("m")], [lit("odd", V("n")), lit("succ", V("n"), V("m"))]),
    ]);

    expect(sorted(db.facts("even"))).toEqual(["0", "2", "4"]);
    expect(sorted(db.facts("odd"))).toEqual(["1", "3"]);
  });
});

describe("evaluate: stratified negation", () => {
  it("derives complements once the positive stratum is complete", () => {
    const db = new Database();
    db.add("node", ["a"]);
    db.add("node", ["b"]);
    db.add("node", ["c"]);
    db.add("entry", ["a"]);
    db.add("edge", ["a", "b"]);

    evaluate(db, [
      rule("reachable", [V("n")], [lit("entry", V("n"))]),
      rule(
        "reachable",
        [V("m")],
        [lit("reachable", V("n")), lit("edge", V("n"), V("m"))],
      ),
      rule(
        "unreachable",
        [V("n")],
        [lit("node", V("n")), notLit("reachable", V("n"))],
      ),
    ]);

    expect(sorted(db.facts("unreachable"))).toEqual(["c"]);
  });

  it("stops throw propagation at a caller that handles the callee it calls", () => {
    const db = new Database();
    db.add("calls", ["a", "b"]);
    db.add("calls", ["b", "c"]);
    db.add("handles", ["a", "b"]);

    evaluate(db, [
      rule("mayThrow", [constant("c")], [lit("calls", V("_"), constant("c"))]),
      rule(
        "mayThrow",
        [V("caller")],
        [
          lit("calls", V("caller"), V("callee")),
          lit("mayThrow", V("callee")),
          notLit("handles", V("caller"), V("callee")),
        ],
      ),
    ]);

    expect(sorted(db.facts("mayThrow"))).toEqual(["b", "c"]);
  });

  it("rejects negation cycles as unstratifiable", () => {
    const db = new Database();
    db.add("thing", ["x"]);
    expect(() =>
      evaluate(db, [
        rule("p", [V("x")], [lit("thing", V("x")), notLit("q", V("x"))]),
        rule("q", [V("x")], [lit("thing", V("x")), notLit("p", V("x"))]),
      ]),
    ).toThrow(/not stratifiable/);
  });

  it("rejects unbound variables in negated literals", () => {
    const db = new Database();
    db.add("thing", ["x"]);
    expect(() =>
      evaluate(db, [
        rule("p", [V("x")], [lit("thing", V("x")), notLit("q", V("y"))]),
      ]),
    ).toThrow(/unbound variable "y"/);
  });

  it("rejects a head variable that only a negated literal has", () => {
    const db = new Database();
    db.add("thing", ["x"]);
    expect(() =>
      evaluate(db, [
        rule("p", [V("y")], [lit("thing", V("x")), notLit("q", V("x"))]),
      ]),
    ).toThrow('unbound variable "y" in head of "p"');
  });
});

describe("stratify", () => {
  it("orders negative dependencies into later strata", () => {
    const rules = [
      rule("reach", [V("n")], [lit("edge", V("s"), V("n"))]),
      rule("dead", [V("n")], [lit("node", V("n")), notLit("reach", V("n"))]),
      rule("report", [V("n")], [lit("dead", V("n"))]),
    ];
    const strata = stratify(rules);
    expect(strata).toHaveLength(2);
    expect(strata[0].map((r) => r.head.relation)).toEqual(["reach"]);
    expect(strata[1].map((r) => r.head.relation).sort()).toEqual([
      "dead",
      "report",
    ]);
  });
});

describe("rulesDeriving", () => {
  const rules = [
    rule("reach", [V("n")], [lit("edge", V("s"), V("n"))]),
    rule("dead", [V("n")], [lit("node", V("n")), notLit("reach", V("n"))]),
    rule("report", [V("n")], [lit("dead", V("n"))]),
    rule("pairs", [V("a"), V("b")], [lit("node", V("a")), lit("node", V("b"))]),
  ];
  const heads = (relations: string[]): string[] =>
    rulesDeriving(rules, relations).map((r) => r.head.relation);

  it("keeps the rules behind a relation, through a negated literal", () => {
    expect(heads(["report"])).toEqual(["reach", "dead", "report"]);
  });

  it("leaves out a relation nothing asked about reads", () => {
    expect(heads(["reach"])).toEqual(["reach"]);
  });

  it("derives the same tuples as the whole rule set", () => {
    const facts = (): Database => {
      const db = new Database();
      db.add("edge", ["a", "b"]);
      db.add("node", ["a"]);
      db.add("node", ["b"]);
      return db;
    };
    const whole = facts();
    evaluate(whole, rules);
    const sliced = facts();
    evaluate(sliced, rulesDeriving(rules, ["report"]));
    expect(sorted(sliced.facts("report"))).toEqual(
      sorted(whole.facts("report")),
    );
    expect(sliced.size("pairs")).toBe(0);
  });
});

describe("evaluate: scale sanity", () => {
  it("closes a 500-node chain promptly", () => {
    const db = new Database();
    for (let i = 0; i < 500; i++) {
      db.add("edge", [i, i + 1]);
    }
    db.add("entry", [0]);
    const start = performance.now();
    evaluate(db, [
      rule("reachable", [V("n")], [lit("entry", V("n"))]),
      rule(
        "reachable",
        [V("m")],
        [lit("reachable", V("n")), lit("edge", V("n"), V("m"))],
      ),
    ]);
    const elapsed = performance.now() - start;
    expect(db.size("reachable")).toBe(501);
    expect(elapsed).toBeLessThan(2_000);
  });
});

describe("Database.lookup", () => {
  it("returns the facts holding a value at a column", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["a", "c"]);
    db.add("edge", ["b", "c"]);

    expect(sorted(db.lookup("edge", 0, "a"))).toEqual(["a,b", "a,c"]);
    expect(sorted(db.lookup("edge", 1, "c"))).toEqual(["a,c", "b,c"]);
    expect(db.lookup("edge", 0, "z")).toEqual([]);
    expect(db.lookup("absent", 0, "a")).toEqual([]);
  });

  it("keeps an index current as facts arrive after it is built", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    expect(sorted(db.lookup("edge", 0, "a"))).toEqual(["a,b"]);

    db.add("edge", ["a", "c"]);
    expect(sorted(db.lookup("edge", 0, "a"))).toEqual(["a,b", "a,c"]);
  });

  it("does not confuse a number with the string that spells it", () => {
    const db = new Database();
    db.add("r", [1, "one"]);
    db.add("r", ["1", "text"]);

    expect(sorted(db.lookup("r", 0, 1))).toEqual(["1,one"]);
    expect(sorted(db.lookup("r", 0, "1"))).toEqual(["1,text"]);
  });
});

describe("evaluate: resuming a previous fixpoint", () => {
  const CLOSURE = [
    rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
    rule(
      "path",
      [V("x"), V("z")],
      [lit("path", V("x"), V("y")), lit("edge", V("y"), V("z"))],
    ),
  ];

  const freshClosureOver = (edges: Array<[string, string]>): string[] => {
    const db = new Database();
    for (const [from, to] of edges) {
      db.add("edge", [from, to]);
    }
    evaluate(db, CLOSURE);
    return sorted(db.facts("path"));
  };

  it("reaches the same answer as evaluating everything at once", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    evaluate(db, CLOSURE);

    db.add("edge", ["c", "d"]);
    db.add("edge", ["x", "a"]);
    evaluate(db, CLOSURE);

    expect(sorted(db.facts("path"))).toEqual(
      freshClosureOver([
        ["a", "b"],
        ["b", "c"],
        ["c", "d"],
        ["x", "a"],
      ]),
    );
  });

  it("derives nothing further when no facts were added", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    evaluate(db, CLOSURE);
    const afterFirst = sorted(db.facts("path"));

    evaluate(db, CLOSURE);

    expect(sorted(db.facts("path"))).toEqual(afterFirst);
  });

  it("starts over when the rules change", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    evaluate(db, CLOSURE);

    evaluate(db, [
      rule("backward", [V("y"), V("x")], [lit("edge", V("x"), V("y"))]),
    ]);

    expect(sorted(db.facts("backward"))).toEqual(["b,a", "c,b"]);
  });

  const SINKS = [
    rule("node", [V("x")], [lit("edge", V("x"), V("y"))]),
    rule("node", [V("y")], [lit("edge", V("x"), V("y"))]),
    rule("hasOut", [V("x")], [lit("edge", V("x"), V("y"))]),
    rule("sink", [V("x")], [lit("node", V("x")), notLit("hasOut", V("x"))]),
  ];

  it("takes back a conclusion a new fact invalidates", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    evaluate(db, SINKS);
    expect(sorted(db.facts("sink"))).toEqual(["b"]);

    db.add("edge", ["b", "c"]);
    evaluate(db, SINKS);

    expect(sorted(db.facts("node"))).toEqual(["a", "b", "c"]);
    expect(sorted(db.facts("sink"))).toEqual(["c"]);
  });

  it("matches a fresh database on the same facts", () => {
    const incremental = new Database();
    incremental.add("edge", ["a", "b"]);
    evaluate(incremental, SINKS);
    incremental.add("edge", ["b", "c"]);
    incremental.add("edge", ["c", "a"]);
    evaluate(incremental, SINKS);

    const fresh = new Database();
    for (const edge of [
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
    ]) {
      fresh.add("edge", edge);
    }
    evaluate(fresh, SINKS);

    expect(sorted(incremental.facts("sink"))).toEqual(
      sorted(fresh.facts("sink")),
    );
    expect(sorted(incremental.facts("node"))).toEqual(
      sorted(fresh.facts("node")),
    );
  });

  it("leaves the caller's own facts alone when it takes conclusions back", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    evaluate(db, SINKS);

    db.add("edge", ["b", "c"]);
    evaluate(db, SINKS);

    expect(sorted(db.facts("edge"))).toEqual(["a,b", "b,c"]);
  });
});

describe("Database.retract", () => {
  it("removes facts and reports how many were there", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);

    expect(
      db.retract("edge", [
        ["a", "b"],
        ["x", "y"],
      ]),
    ).toBe(1);
    expect(sorted(db.facts("edge"))).toEqual(["b,c"]);
    expect(db.has("edge", ["a", "b"])).toBe(false);
    expect(db.retract("absent", [["a"]])).toBe(0);
    expect(db.retract("edge", [])).toBe(0);
  });

  it("keeps lookups correct afterwards", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["a", "c"]);
    expect(sorted(db.lookup("edge", 0, "a"))).toEqual(["a,b", "a,c"]);

    db.retract("edge", [["a", "b"]]);

    expect(sorted(db.lookup("edge", 0, "a"))).toEqual(["a,c"]);
  });

  it("takes a retracted fact back when it is added again", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["a", "c"]);

    db.retract("edge", [["a", "b"]]);
    expect(db.has("edge", ["a", "b"])).toBe(false);
    expect(db.add("edge", ["a", "b"])).toBe("added");

    expect(db.has("edge", ["a", "b"])).toBe(true);
    expect(db.size("edge")).toBe(2);
    expect(sorted(db.facts("edge"))).toEqual(["a,b", "a,c"]);
  });

  it("removes two facts that share a path in one call", () => {
    const db = new Database();
    db.add("r", ["a", "b"]);
    db.add("r", ["a", "b", "c"]);
    db.add("r", ["z"]);

    expect(
      db.retract("r", [
        ["a", "b", "c"],
        ["a", "b"],
      ]),
    ).toBe(2);

    expect(db.has("r", ["a", "b"])).toBe(false);
    expect(db.has("r", ["a", "b", "c"])).toBe(false);
    expect(db.has("r", ["z"])).toBe(true);
    expect(sorted(db.facts("r"))).toEqual(["z"]);
  });

  it("keeps a tuple that another tuple starts with", () => {
    const db = new Database();
    db.add("r", ["a"]);
    db.add("r", ["a", "b"]);
    expect(db.size("r")).toBe(2);

    db.retract("r", [["a", "b"]]);

    expect(db.has("r", ["a"])).toBe(true);
    expect(db.has("r", ["a", "b"])).toBe(false);
  });

  it("makes the next evaluate start over", () => {
    const rules = [
      rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
    ];
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    evaluate(db, rules);

    db.retract("path", [["a", "b"]]);
    evaluate(db, rules);

    expect(sorted(db.facts("path"))).toEqual(["a,b", "b,c"]);
  });
});

describe("Database.retractAll", () => {
  const CLOSURE = [
    rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
    rule(
      "path",
      [V("x"), V("z")],
      [lit("path", V("x"), V("y")), lit("edge", V("y"), V("z"))],
    ),
  ];
  const BLOCKABLE = [
    rule("q", [V("x")], [lit("p", V("x")), notLit("blocked", V("x"))]),
  ];

  // Two rule sets over one database, so each keeps a ledger and marks.
  const evaluatedTwice = (): Database => {
    const db = new Database();
    db.add("gone", ["x"]);
    db.retract("gone", [["x"]]);
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    db.add("p", ["1"]);
    db.add("p", ["2"]);
    evaluate(db, CLOSURE);
    evaluate(db, BLOCKABLE);
    return db;
  };

  const rowsToSettle = (db: Database, rules: Rule[]): number => {
    const budget = rowBudget(Number.POSITIVE_INFINITY);
    evaluate(db, rules, undefined, budget);
    return budget.examined;
  };

  it("empties a relation and reports how many facts it had", () => {
    const db = evaluatedTwice();
    expect(sorted(db.lookup("path", 0, "a"))).toEqual(["a,b", "a,c"]);

    expect(db.retractAll("path")).toBe(3);

    expect(db.size("path")).toBe(0);
    expect(db.has("path", ["a", "b"])).toBe(false);
    expect(db.lookup("path", 0, "a")).toEqual([]);
    expect(db.retractAll("path")).toBe(0);
    expect(db.retractAll("absent")).toBe(0);
  });

  it("empties a relation in a database nothing has evaluated", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);

    expect(db.retractAll("edge")).toBe(1);

    expect(db.add("edge", ["a", "b"])).toBe("added");
  });

  it("leaves the database as retracting every fact does", () => {
    const byEach = evaluatedTwice();
    const whole = evaluatedTwice();
    for (const db of [byEach, whole]) {
      db.lookup("q", 0, "1");
    }

    expect(whole.retractAll("q")).toBe(
      byEach.retract("q", [...byEach.facts("q")]),
    );

    for (const db of [byEach, whole]) {
      expect(db.add("q", ["2"])).toBe("added");
      db.add("blocked", ["2"]);
      db.add("edge", ["c", "d"]);
    }
    expect(whole.lookup("q", 0, "2")).toEqual([["2"]]);
    expect(whole.lookup("q", 0, "1")).toEqual([]);
    // Both start over from the base facts rather than resuming.
    expect(rowsToSettle(whole, CLOSURE)).toBe(rowsToSettle(byEach, CLOSURE));
    expect(sorted(whole.facts("path"))).toEqual(sorted(byEach.facts("path")));
    // q(2) is the caller's now, so taking back old conclusions leaves it.
    evaluate(byEach, BLOCKABLE);
    evaluate(whole, BLOCKABLE);
    expect(sorted(whole.facts("q"))).toEqual(["1", "2"]);
    expect(sorted(byEach.facts("q"))).toEqual(["1", "2"]);
  });

  it("lets the next evaluation resume after emptying a relation that had nothing", () => {
    const db = evaluatedTwice();

    expect(db.retractAll("gone")).toBe(0);

    expect(rowsToSettle(db, CLOSURE)).toBe(0);
  });
});

describe("evaluate: taking conclusions back", () => {
  const BLOCKABLE = [
    rule("q", [V("x")], [lit("p", V("x")), notLit("blocked", V("x"))]),
  ];

  it("drops a conclusion whose support the caller retracted", () => {
    const db = new Database();
    db.add("p", ["1"]);
    db.add("p", ["2"]);
    evaluate(db, BLOCKABLE);
    expect(sorted(db.facts("q"))).toEqual(["1", "2"]);

    db.retract("p", [["1"]]);
    evaluate(db, BLOCKABLE);

    expect(sorted(db.facts("q"))).toEqual(["2"]);
  });

  it("leaves alone a fact the caller asserted after it was derived", () => {
    const db = new Database();
    db.add("p", ["1"]);
    evaluate(db, BLOCKABLE);
    expect(sorted(db.facts("q"))).toEqual(["1"]);

    db.add("q", ["1"]);
    db.add("blocked", ["1"]);
    evaluate(db, BLOCKABLE);

    expect(sorted(db.facts("q"))).toEqual(["1"]);
  });

  it("still owns a fact two of its own rules derived, so it can take it back", () => {
    const rules = [
      rule("q", [V("x")], [lit("p", V("x")), notLit("blocked", V("x"))]),
      rule("q", [V("x")], [lit("s", V("x")), notLit("blocked", V("x"))]),
    ];
    const db = new Database();
    db.add("p", ["1"]);
    db.add("s", ["1"]);
    evaluate(db, rules);
    expect(sorted(db.facts("q"))).toEqual(["1"]);

    db.add("blocked", ["1"]);
    evaluate(db, rules);

    expect(sorted(db.facts("q"))).toEqual([]);
  });

  it("still owns a fact a recursive rule reached twice", () => {
    const rules = [
      rule(
        "reach",
        [V("x"), V("y")],
        [lit("edge", V("x"), V("y")), notLit("off", V("x"), V("y"))],
      ),
      rule(
        "reach",
        [V("x"), V("z")],
        [lit("reach", V("x"), V("y")), lit("edge", V("y"), V("z"))],
      ),
    ];
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "a"]);
    evaluate(db, rules);

    db.add("off", ["a", "b"]);
    evaluate(db, rules);

    const fresh = new Database();
    fresh.add("edge", ["a", "b"]);
    fresh.add("edge", ["b", "a"]);
    fresh.add("off", ["a", "b"]);
    evaluate(fresh, rules);

    expect(sorted(db.facts("reach"))).toEqual(sorted(fresh.facts("reach")));
  });

  it("takes back only what its own rules concluded", () => {
    const positive = [rule("r", [V("x")], [lit("p", V("x"))])];
    const db = new Database();
    db.add("p", ["1"]);
    evaluate(db, positive);
    expect(sorted(db.facts("r"))).toEqual(["1"]);

    evaluate(db, BLOCKABLE);

    expect(sorted(db.facts("r"))).toEqual(["1"]);
    expect(sorted(db.facts("q"))).toEqual(["1"]);
  });
});

describe("tupleKey", () => {
  it("gives two different tuples two different keys", () => {
    expect(tupleKey(["a", "b|c"])).not.toBe(tupleKey(["a|b", "c"]));
  });

  it("keeps values apart when one of them holds the unit separator", () => {
    expect(tupleKey(["a\u001fb", "c"])).not.toBe(tupleKey(["a", "b\u001fc"]));
  });

  it("hands back the values it was given", () => {
    expect(tupleKeyParts(tupleKey(["/src/mod.ts", "handler"]))).toEqual([
      "/src/mod.ts",
      "handler",
    ]);
  });

  it("hands back a value that is empty, and one that holds a colon", () => {
    expect(tupleKeyParts(tupleKey(["", "s3:", "n1:"]))).toEqual([
      "",
      "s3:",
      "n1:",
    ]);
  });

  it("keeps a number apart from the text of that number", () => {
    expect(tupleKey([7])).not.toBe(tupleKey(["7"]));
    expect(tupleKeyParts(tupleKey([7, "x"]))).toEqual(["7", "x"]);
  });

  it("refuses a string it did not write", () => {
    expect(() => tupleKeyParts("s3:ab")).toThrow("not a tuple key");
    expect(() => tupleKeyParts("nope")).toThrow("not a tuple key");
    expect(() => tupleKeyParts("x1:a")).toThrow("not a tuple key");
    expect(() => tupleKeyParts("s-1:a")).toThrow("not a tuple key");
  });
});

describe("evaluate: the order a round walks a rule body in", () => {
  type Facts = Array<[string, readonly string[]]>;
  type Rules = Parameters<typeof evaluate>[1];

  const factsInto = (db: Database, facts: Facts): void => {
    for (const [name, tuple] of facts) {
      db.add(name, tuple);
    }
  };

  // A resumed round draws its delta from the facts added since the last
  // call, which is how the delta lands on a literal other than the first
  // and the join reorders.
  const inTwoPasses = (
    rules: Rules,
    first: Facts,
    second: Facts,
    relation: string,
  ): string[] => {
    const db = new Database();
    factsInto(db, first);
    evaluate(db, rules);
    factsInto(db, second);
    evaluate(db, rules);
    return sorted(db.facts(relation));
  };

  const atOnce = (rules: Rules, facts: Facts, relation: string): string[] => {
    const db = new Database();
    factsInto(db, facts);
    evaluate(db, rules);
    return sorted(db.facts(relation));
  };

  const CHAIN = [
    rule("chain", [V("x"), V("x")], [lit("wanted", V("x"))]),
    rule(
      "chain",
      [V("x"), V("z")],
      [lit("chain", V("x"), V("y")), lit("binds", V("y"), V("z"))],
    ),
  ];

  it("derives the same chain when the new facts are the second literal", () => {
    const facts: Facts = [
      ["wanted", ["a"]],
      ["binds", ["a", "b"]],
      ["binds", ["b", "c"]],
      ["binds", ["c", "d"]],
    ];
    expect(
      inTwoPasses(CHAIN, facts.slice(0, 2), facts.slice(2), "chain"),
    ).toEqual(atOnce(CHAIN, facts, "chain"));
  });

  const CROSS = [
    rule(
      "pair",
      [V("x"), V("y")],
      [lit("left", V("x")), lit("right", V("y")), lit("seen", V("x"))],
    ),
  ];

  it("derives the same pairs when a literal shares no bound variable", () => {
    const facts: Facts = [
      ["left", ["a"]],
      ["seen", ["a"]],
      ["right", ["p"]],
      ["left", ["b"]],
      ["seen", ["b"]],
      ["right", ["q"]],
    ];
    expect(
      inTwoPasses(CROSS, facts.slice(0, 3), facts.slice(3), "pair"),
    ).toEqual(atOnce(CROSS, facts, "pair"));
  });

  const FILTERED = [
    rule(
      "reachable",
      [V("x"), V("y")],
      [lit("edge", V("x"), V("y")), notLit("blocked", V("y"))],
    ),
  ];

  it("still drops what a negated literal blocks", () => {
    const facts: Facts = [
      ["edge", ["a", "b"]],
      ["blocked", ["c"]],
      ["edge", ["a", "c"]],
    ];
    expect(
      inTwoPasses(FILTERED, facts.slice(0, 2), facts.slice(2), "reachable"),
    ).toEqual(["a,b"]);
  });

  // `wide` has a hundred rows for the asked value and `narrow` has one,
  // and the second literal in written order is the wide one.
  const NARROW_FIRST = [
    rule(
      "out",
      [V("x"), V("y")],
      [
        lit("asked", V("x")),
        lit("wide", V("x"), V("y")),
        lit("narrow", V("x"), V("y")),
      ],
    ),
  ];
  const wideAndNarrow = (): Database => {
    const db = new Database();
    for (let i = 0; i < 100; i++) {
      db.add("wide", ["a", `w${i}`]);
    }
    db.add("wide", ["a", "n"]);
    db.add("narrow", ["a", "n"]);
    db.add("asked", ["a"]);
    return db;
  };

  it("takes the literal with the fewest facts under its bindings next", () => {
    const db = wideAndNarrow();
    const budget = rowBudget(Number.POSITIVE_INFINITY);
    evaluate(db, NARROW_FIRST, undefined, budget);
    expect(sorted(db.facts("out"))).toEqual(["a,n"]);
    // One asked row, one narrow row, and the one wide row that matches
    // both x and y.
    expect(budget.examined).toBe(3);
  });

  it("stops a branch as soon as one literal has nothing under its bindings", () => {
    const db = wideAndNarrow();
    db.add("asked", ["b"]);
    for (let i = 0; i < 100; i++) {
      db.add("wide", ["b", `w${i}`]);
    }
    const budget = rowBudget(Number.POSITIVE_INFINITY);
    evaluate(db, NARROW_FIRST, undefined, budget);
    expect(sorted(db.facts("out"))).toEqual(["a,n"]);
    // Nothing narrow is under b, so none of b's wide rows are read: the
    // three rows a costs, and the asked row for b.
    expect(budget.examined).toBe(4);
  });

  it("joins a tagged evaluation in the same order", () => {
    const db = wideAndNarrow();
    const { profile } = profileEvaluation(() =>
      evaluate(db, NARROW_FIRST, witnesses),
    );
    expect(sorted(db.facts("out"))).toEqual(["a,n"]);
    expect(profile.examined).toBe(3);
  });

  it("keeps a tagged derivation's body in written order when the join reorders it", () => {
    const db = wideAndNarrow();
    evaluate(db, NARROW_FIRST, witnesses);
    const proof = proofOf(db, "out", ["a", "n"]);
    expect(
      proof.kind === "derived" && proof.premises.map((p) => p.relation),
    ).toEqual(["asked", "wide", "narrow"]);
  });

  it("checks a constant against the new facts a round reads first", () => {
    const db = new Database();
    factsInto(db, [
      ["raw", ["a", "on"]],
      ["raw", ["b", "off"]],
    ]);
    evaluate(
      db,
      [
        rule("flag", [V("x"), V("s")], [lit("raw", V("x"), V("s"))]),
        rule("on", [V("x")], [lit("flag", V("x"), constant("on"))]),
      ],
      witnesses,
    );
    expect(sorted(db.facts("on"))).toEqual(["a"]);
  });

  it("reads the new facts first in a tagged round too", () => {
    const facts: Facts = [["wanted", ["a"]]];
    for (let i = 0; i < 50; i++) {
      facts.push(["binds", [`n${i}`, `n${i + 1}`]]);
    }
    facts.push(["binds", ["a", "n0"]]);
    const cost = (algebra?: typeof witnesses): number => {
      const db = new Database();
      factsInto(db, facts);
      return profileEvaluation(() => evaluate(db, CHAIN, algebra)).profile
        .examined;
    };
    expect(cost(witnesses)).toBe(cost());
  });

  it("reports a negated literal whose variable nothing binds", () => {
    const db = new Database();
    factsInto(db, [
      ["edge", ["a", "b"]],
      ["other", ["a"]],
    ]);
    expect(() =>
      evaluate(db, [
        rule(
          "bad",
          [V("x")],
          [
            lit("edge", V("x"), V("y")),
            notLit("blocked", V("z")),
            lit("other", V("x")),
          ],
        ),
      ]),
    ).toThrow('unbound variable "z"');
  });

  // `other` is empty when the seed round reaches the malformed rule, so
  // that rule first runs in a later round, drawing its delta from
  // `other` and reordering the body around it.
  it("reports it too when the round starts from a later literal", () => {
    const db = new Database();
    factsInto(db, [["edge", ["a", "b"]]]);
    expect(() =>
      evaluate(db, [
        rule(
          "bad",
          [V("x")],
          [
            lit("edge", V("x"), V("y")),
            notLit("blocked", V("z")),
            lit("other", V("x")),
          ],
        ),
        rule("other", [V("x")], [lit("edge", V("x"), V("y"))]),
      ]),
    ).toThrow('unbound variable "z"');
  });
});

describe("evaluate: the rows a join reads", () => {
  // What the second of two evaluations reads, so the rules meet the
  // facts added in between as new facts rather than in a seed round.
  const readSecondTime = (
    rules: Rule[],
    first: Array<[string, readonly string[]]>,
    second: Array<[string, readonly string[]]>,
  ): { db: Database; examined: number } => {
    const db = new Database();
    for (const [name, tuple] of first) {
      db.add(name, tuple);
    }
    evaluate(db, rules);
    for (const [name, tuple] of second) {
      db.add(name, tuple);
    }
    const budget = rowBudget(Number.POSITIVE_INFINITY);
    evaluate(db, rules, undefined, budget);
    return { db, examined: budget.examined };
  };

  it("reads only the new facts that agree with a constant", () => {
    const rules = [
      rule("step", [V("x"), V("k")], [lit("raw", V("x"), V("k"))]),
      rule("value", [V("x")], [lit("step", V("x"), constant("value"))]),
      rule("inst", [V("x")], [lit("step", V("x"), constant("instance"))]),
      rule("result", [V("x")], [lit("step", V("x"), constant("result"))]),
    ];
    const raw: Array<[string, readonly string[]]> = [];
    for (let i = 0; i < 10; i++) {
      raw.push(["raw", [`v${i}`, "value"]]);
    }
    raw.push(["raw", ["i", "instance"]], ["raw", ["r", "result"]]);

    const { db, examined } = readSecondTime(rules, [], raw);

    expect(sorted(db.facts("inst"))).toEqual(["i"]);
    expect(db.facts("value")).toHaveLength(10);
    // Twelve raw rows for `step`, twelve to sort its new facts by kind
    // once, then the ten, one and one each kind's rule matches.
    expect(examined).toBe(36);
  });

  it("skips a rule whose constant none of the new facts have", () => {
    const rules = [
      rule("step", [V("x"), V("k")], [lit("raw", V("x"), V("k"))]),
      rule("value", [V("x")], [lit("step", V("x"), constant("value"))]),
      rule("never", [V("x")], [lit("step", V("x"), constant("missing"))]),
    ];
    const db = new Database();
    evaluate(db, rules);
    db.add("raw", ["a", "value"]);
    db.add("raw", ["b", "value"]);
    const { profile } = profileEvaluation(() => evaluate(db, rules));

    expect(sorted(db.facts("value"))).toEqual(["a", "b"]);
    expect(profile.rules.map((r) => r.head).sort()).toEqual(["step", "value"]);
  });

  it("skips a rule whose constant a single new fact does not have", () => {
    const rules = [
      rule("step", [V("x"), V("k")], [lit("raw", V("x"), V("k"))]),
      rule("value", [V("x")], [lit("step", V("x"), constant("value"))]),
      rule("never", [V("x")], [lit("step", V("x"), constant("missing"))]),
    ];
    const db = new Database();
    evaluate(db, rules);
    db.add("raw", ["a", "value"]);
    const { profile } = profileEvaluation(() => evaluate(db, rules));

    expect(sorted(db.facts("value"))).toEqual(["a"]);
    expect(profile.rules.map((r) => r.head).sort()).toEqual(["step", "value"]);
  });

  it("reads only the rows that agree with every fixed column", () => {
    const rules = [
      rule(
        "out",
        [V("x"), V("z")],
        [lit("asked", V("x")), lit("hop", V("x"), V("z"), constant("value"))],
      ),
    ];
    const hops: Array<[string, readonly string[]]> = [];
    for (let i = 0; i < 50; i++) {
      hops.push(["hop", ["a", `n${i}`, "instance"]]);
      hops.push(["hop", [`b${i}`, "w", "value"]]);
    }
    hops.push(["hop", ["a", "v", "value"]]);

    const { db, examined } = readSecondTime(rules, hops, [["asked", ["a"]]]);

    expect(sorted(db.facts("out"))).toEqual(["a,v"]);
    // The asked row, and the one hop row under both `a` and the kind,
    // where either column alone has fifty-one.
    expect(examined).toBe(2);
  });

  it("leaves a shorter tuple out of the rows under several fixed columns", () => {
    const db = new Database();
    const rules = [
      rule(
        "out",
        [V("x"), V("z")],
        [lit("asked", V("x")), lit("hop", V("x"), V("z"), constant("value"))],
      ),
    ];
    db.add("hop", ["a", "v1", "value"]);
    db.add("hop", ["a"]);
    db.add("hop", ["a", "v2", "value"]);
    for (let i = 0; i < 20; i++) {
      db.add("hop", [`b${i}`, "w", "instance"]);
    }
    evaluate(db, rules);
    db.add("asked", ["a"]);
    evaluate(db, rules);
    const single = [
      rule("bare", [V("x")], [lit("asked", V("x")), lit("hop", V("x"))]),
    ];
    evaluate(db, single);
    db.retract("hop", [["a"]]);

    expect(sorted(db.facts("out"))).toEqual(["a,v1", "a,v2"]);
    expect(sorted(db.facts("bare"))).toEqual(["a"]);
    expect(sorted(db.lookup("hop", 0, "a"))).toEqual([
      "a,v1,value",
      "a,v2,value",
    ]);
  });

  it("retracts a few facts from a relation nothing has indexed yet", () => {
    const db = new Database();
    for (let i = 0; i < 40; i++) {
      db.add("hop", [`n${i}`, "value"]);
    }
    db.retract("hop", [["n3", "value"]]);

    expect(db.size("hop")).toBe(39);
    expect(db.lookup("hop", 0, "n3")).toEqual([]);
    expect(db.lookup("hop", 0, "n4")).toEqual([["n4", "value"]]);
  });

  it("keeps a relation's rows under every fixed column current as facts arrive", () => {
    const db = new Database();
    const rules = [
      rule(
        "out",
        [V("x"), V("z")],
        [lit("asked", V("x")), lit("hop", V("x"), V("z"), constant("value"))],
      ),
    ];
    db.add("hop", ["a", "v1", "value"]);
    db.add("hop", ["a", "i1", "instance"]);
    db.add("asked", ["a"]);
    evaluate(db, rules);
    db.add("hop", ["a", "v2", "value"]);
    db.add("hop", ["a", "i2", "instance"]);
    evaluate(db, rules);
    db.retract("hop", [["a", "v1", "value"]]);
    db.add("asked", ["b"]);
    db.add("hop", ["b", "v3", "value"]);
    evaluate(db, rules);

    expect(sorted(db.facts("out"))).toEqual(["a,v1", "a,v2", "b,v3"]);
  });
});

describe("evaluate: a row budget", () => {
  const CLOSURE = [
    rule("path", [V("x"), V("y")], [lit("edge", V("x"), V("y"))]),
    rule(
      "path",
      [V("x"), V("z")],
      [lit("path", V("x"), V("y")), lit("edge", V("y"), V("z"))],
    ),
  ];

  const chainOf = (nodes: number): Database => {
    const db = new Database();
    for (let i = 0; i < nodes; i++) {
      db.add("edge", [i, i + 1]);
    }
    return db;
  };

  it("gives up once the joins have read more rows than the budget", () => {
    const db = chainOf(200);
    expect(() => evaluate(db, CLOSURE, undefined, rowBudget(500))).toThrow(
      BudgetExhausted,
    );
  });

  it("says how much it read and what it was deriving", () => {
    const db = chainOf(200);
    try {
      evaluate(db, CLOSURE, undefined, rowBudget(500));
      expect.unreachable("the budget should have run out");
    } catch (error) {
      expect(error).toBeInstanceOf(BudgetExhausted);
      const gaveUp = error as BudgetExhausted;
      expect(gaveUp.ruleSet).toBe("path");
      expect(gaveUp.examined).toBeGreaterThan(500);
    }
  });

  it("leaves the caller its own facts and none of its conclusions", () => {
    const db = chainOf(200);
    expect(() => evaluate(db, CLOSURE, undefined, rowBudget(500))).toThrow(
      BudgetExhausted,
    );

    expect(db.size("path")).toBe(0);
    expect(db.size("edge")).toBe(200);
  });

  it("starts over rather than resuming a run it gave up on", () => {
    const db = chainOf(200);
    expect(() => evaluate(db, CLOSURE, undefined, rowBudget(500))).toThrow(
      BudgetExhausted,
    );
    evaluate(db, CLOSURE);

    const complete = chainOf(200);
    evaluate(complete, CLOSURE);
    expect(db.size("path")).toBe(complete.size("path"));
  });

  it("derives what it would have without a budget when it fits", () => {
    const db = chainOf(30);
    evaluate(db, CLOSURE, undefined, rowBudget(1_000_000));

    const unbudgeted = chainOf(30);
    evaluate(unbudgeted, CLOSURE);
    expect(sorted(db.facts("path"))).toEqual(sorted(unbudgeted.facts("path")));
  });

  it("says what an answered evaluation cost", () => {
    const budget = rowBudget(1_000_000);
    evaluate(chainOf(30), CLOSURE, undefined, budget);

    expect(budget.examined).toBeGreaterThan(0);
    expect(budget.examined).toBeLessThan(1_000_000);
  });

  it("refuses a budget together with a tag algebra", () => {
    const shortest: TagAlgebra<number> = {
      asserted: 0,
      absent: 0,
      combine: (tags) => tags.reduce((sum, tag) => sum + tag, 1),
      merge: (stored, incoming) => Math.min(stored, incoming),
    };
    expect(() =>
      evaluate(chainOf(3), CLOSURE, shortest, rowBudget(1_000)),
    ).toThrow("tag algebra and a row budget");
  });
});

describe("evaluate: the rules a round runs", () => {
  type Facts = Array<[string, readonly string[]]>;

  // `cut` negates `reach` and `report` negates `cutEdge`, so this is
  // three strata. `idle` reads `quiet`, which the first wave leaves empty.
  const LAYERED = [
    rule("reach", [V("x")], [lit("start", V("x"))]),
    rule(
      "reach",
      [V("y")],
      [lit("reach", V("x")), lit("edge", V("x"), V("y"))],
    ),
    rule("node", [V("x")], [lit("edge", V("x"), V("y"))]),
    rule("node", [V("y")], [lit("edge", V("x"), V("y"))]),
    rule("idle", [V("x")], [lit("quiet", V("x")), lit("node", V("x"))]),
    rule("cut", [V("x")], [lit("node", V("x")), notLit("reach", V("x"))]),
    rule(
      "cutEdge",
      [V("x"), V("y")],
      [lit("cut", V("x")), lit("edge", V("x"), V("y"))],
    ),
    rule(
      "cutEdge",
      [V("x"), V("z")],
      [lit("cutEdge", V("x"), V("y")), lit("cutEdge", V("y"), V("z"))],
    ),
    rule("loose", [V("x")], [lit("cut", V("x")), notLit("mark", V("x"))]),
    rule(
      "report",
      [V("x")],
      [lit("loose", V("x")), notLit("cutEdge", V("x"), V("x"))],
    ),
  ];

  const POSITIVE = [
    rule("reach", [V("x")], [lit("start", V("x"))]),
    rule(
      "reach",
      [V("y")],
      [lit("reach", V("x")), lit("edge", V("x"), V("y"))],
    ),
    rule("node", [V("y")], [lit("edge", V("x"), V("y"))]),
    rule("idle", [V("x")], [lit("quiet", V("x")), lit("node", V("x"))]),
    rule(
      "pair",
      [V("x"), V("y")],
      [lit("reach", V("x")), lit("reach", V("y")), lit("edge", V("x"), V("y"))],
    ),
  ];

  const inWaves = (rules: Rule[], waves: Facts[]) => {
    const db = new Database();
    const { profile } = profileEvaluation(() => {
      for (const wave of waves) {
        for (const [relation, tuple] of wave) {
          db.add(relation, tuple);
        }
        evaluate(db, rules);
      }
    });
    const cost = profile.rules
      .map(
        (r) =>
          `${r.head} <- ${r.body.join(", ")}: ${r.attempts} attempts, ${r.examined} rows, ${r.derived} derived`,
      )
      .sort();
    return { db, cost, rounds: profile.rounds };
  };

  // These are the counts a round gets when it checks every rule of the
  // stratum. Skipping the rules with nothing new must leave them alone.
  it("reads the same rows through negation and three strata", () => {
    const { db, cost, rounds } = inWaves(LAYERED, [
      [
        ["edge", ["a", "b"]],
        ["edge", ["b", "c"]],
        ["edge", ["x", "y"]],
        ["edge", ["y", "x"]],
        ["edge", ["y", "z"]],
        ["start", ["a"]],
        ["mark", ["z"]],
      ],
      [
        ["edge", ["q", "r"]],
        ["edge", ["r", "q"]],
        ["edge", ["c", "d"]],
        ["edge", ["m", "n"]],
        ["mark", ["q"]],
        ["quiet", ["c"]],
      ],
    ]);

    expect(cost).toEqual([
      "cut <- node, !reach: 2 attempts, 17 rows, 10 derived",
      "cutEdge <- cut, edge: 4 attempts, 38 rows, 9 derived",
      "cutEdge <- cutEdge, cutEdge: 6 attempts, 115 rows, 8 derived",
      // One `quiet` row is read before the new `node` facts, which costs
      // indexing them, a row more than reading them first would.
      "idle <- quiet, node: 2 attempts, 15 rows, 1 derived",
      "loose <- cut, !mark: 4 attempts, 20 rows, 7 derived",
      "node <- edge: 4 attempts, 28 rows, 17 derived",
      "reach <- reach, edge: 7 attempts, 16 rows, 5 derived",
      "reach <- start: 2 attempts, 2 rows, 2 derived",
      "report <- loose, !cutEdge: 2 attempts, 7 rows, 2 derived",
    ]);
    expect(rounds).toBe(14);
    expect(sorted(db.facts("report"))).toEqual(["m", "n"]);
    expect(sorted(db.facts("idle"))).toEqual(["c"]);
  });

  it("reads the same rows when a positive rule set resumes from new facts", () => {
    const { db, cost, rounds } = inWaves(POSITIVE, [
      [
        ["edge", ["a", "b"]],
        ["edge", ["b", "c"]],
        ["start", ["a"]],
      ],
      [
        ["edge", ["c", "d"]],
        ["edge", ["d", "a"]],
        ["quiet", ["b"]],
      ],
      [["start", ["x"]]],
    ]);

    expect(cost).toEqual([
      "idle <- quiet, node: 2 attempts, 4 rows, 1 derived",
      "node <- edge: 2 attempts, 4 rows, 4 derived",
      "pair <- reach, reach, edge: 10 attempts, 33 rows, 4 derived",
      "reach <- reach, edge: 6 attempts, 13 rows, 3 derived",
      "reach <- start: 2 attempts, 2 rows, 2 derived",
    ]);
    expect(rounds).toBe(7);
    expect(sorted(db.facts("pair"))).toEqual(["a,b", "b,c", "c,d", "d,a"]);
  });

  // Three rules read the same forty new `seen` facts, and each has a
  // literal with one row. The first indexes the new facts, and all three
  // read their one row and look up the fact it matches.
  const SHARED = ["one", "two", "three"].map((small) =>
    rule(`${small}Seen`, [V("x")], [lit("seen", V("x")), lit(small, V("x"))]),
  );
  const FORTY = Array.from(
    { length: 40 },
    (_, at) => ["seen", [`n${at}`]] as [string, readonly string[]],
  );

  it("reads a literal much smaller than a round's new facts before them", () => {
    const { db, cost } = inWaves(SHARED, [
      [
        ["one", ["n1"]],
        ["two", ["n2"]],
        ["three", ["n3"]],
      ],
      FORTY,
    ]);

    expect(cost).toEqual([
      "oneSeen <- seen, one: 1 attempts, 42 rows, 1 derived",
      "threeSeen <- seen, three: 1 attempts, 2 rows, 1 derived",
      "twoSeen <- seen, two: 1 attempts, 2 rows, 1 derived",
    ]);
    expect(db.facts("twoSeen")).toEqual([["n2"]]);
  });

  it("reads the new facts first when no literal has half as many rows", () => {
    const halfAsMany = FORTY.slice(0, 20).map(
      ([, tuple]) => ["one", tuple] as [string, readonly string[]],
    );
    const { cost } = inWaves(SHARED.slice(0, 1), [halfAsMany, FORTY]);

    expect(cost).toEqual([
      "oneSeen <- seen, one: 1 attempts, 60 rows, 20 derived",
    ]);
  });

  it("tracks dirty marks across clearRelations, shared rule sets, and new relations", () => {
    const rulesA = [
      rule("ansA", [V("x")], [lit("asked", V("x")), lit("base", V("x"))]),
    ];
    const rulesACopy = [
      rule("ansA", [V("x")], [lit("asked", V("x")), lit("base", V("x"))]),
    ];
    const rulesB = [
      rule("ansB", [V("x")], [lit("asked", V("x")), lit("other", V("x"))]),
    ];
    const db = new Database();
    db.add("base", ["a"]);
    db.add("asked", ["a"]);
    evaluate(db, rulesA);
    evaluate(db, rulesB);
    expect(sorted(db.facts("ansA"))).toEqual(["a"]);

    // Add a fact to a relation that did not exist at the last fixpoint,
    // then clear only rulesA's demand relation.
    db.add("other", ["a"]);
    clearRelations(db, rulesA, ["asked"]);
    expect(db.size("asked")).toBe(0);

    // Clearing empty relations keeps marks aligned too.
    clearRelations(db, rulesA, ["asked"]);

    // Identical rule arrays share state and resume from marks.
    db.add("asked", ["b"]);
    db.add("base", ["b"]);
    evaluate(db, rulesACopy);
    expect(sorted(db.facts("ansA"))).toEqual(["a", "b"]);

    // rulesB was invalidated when `asked` was retracted and recomputes.
    db.add("asked", ["a"]);
    evaluate(db, rulesB);
    expect(sorted(db.facts("ansB"))).toEqual(["a"]);
  });

  it("re-evaluates a negated rule set from base facts after clearRelations", () => {
    const rules = [
      rule(
        "allowed",
        [V("x")],
        [lit("item", V("x")), notLit("blocked", V("x"))],
      ),
    ];
    const db = new Database();
    db.add("item", ["a"]);
    db.add("item", ["b"]);
    evaluate(db, rules);
    expect(sorted(db.facts("allowed"))).toEqual(["a", "b"]);

    clearRelations(db, rules, ["allowed"]);
    db.add("blocked", ["b"]);
    evaluate(db, rules);
    expect(sorted(db.facts("allowed"))).toEqual(["a"]);
  });

  it("runs a rule once a relation that nothing had stated gets its first fact", () => {
    const rules = [
      rule("ans", [V("x")], [lit("asked", V("x")), lit("late", V("x"))]),
    ];
    const db = new Database();
    db.add("asked", ["a"]);
    evaluate(db, rules);
    expect(db.facts("ans")).toEqual([]);

    db.add("late", ["a"]);
    evaluate(db, rules);
    expect(db.facts("ans")).toEqual([["a"]]);
  });

  it("lists relation names and resets positive marks when clearRelations follows a retraction", () => {
    const rules = [
      rule("ans", [V("x")], [lit("asked", V("x")), lit("base", V("x"))]),
    ];
    const db = new Database();
    db.add("base", ["a"]);
    db.add("base", ["b"]);
    db.add("asked", ["a"]);
    expect(db.relationNames()).toEqual(["base", "asked"]);

    evaluate(db, rules);
    expect(db.relationNames()).toEqual(["base", "asked", "ans"]);

    // Retracting outside clearRelations invalidates marks before clearRelations runs.
    db.retract("base", [["b"]]);
    clearRelations(db, rules, ["asked", "ans"]);

    db.add("asked", ["a"]);
    evaluate(db, rules);
    expect(sorted(db.facts("ans"))).toEqual(["a"]);
  });

  it("stops with BudgetExhausted inside a smaller-start join scan", () => {
    const rules = [
      rule("out", [V("x")], [lit("wide", V("x")), lit("narrow", V("x"))]),
    ];
    const db = new Database();
    db.add("narrow", ["a"]);
    evaluate(db, rules);

    db.add("wide", ["a"]);
    db.add("wide", ["b"]);
    db.add("wide", ["c"]);
    expect(() => evaluate(db, rules, undefined, rowBudget(3))).toThrow(
      BudgetExhausted,
    );
  });

  it("keeps row order and examined count across compiled filters and lone multi-column lookups", () => {
    const rules = [
      rule(
        "kept",
        [V("x"), V("z")],
        [
          lit("seed", V("x"), V("y")),
          less(V("x"), V("y")),
          notLit("blocked", V("x")),
          lit("pair", V("x"), V("y"), V("z")),
        ],
      ),
    ];
    const db = new Database();
    db.add("seed", [1, 3]);
    db.add("seed", [2, 4]);
    db.add("seed", [3, 5]);
    db.add("seed", [4, 6]);
    db.add("blocked", [2]);
    // x=1 has a lone tuple in `pair` whose second column agrees (y=3).
    db.add("pair", [1, 3, "hit"]);
    // x=3 has a lone tuple whose second column disagrees, while y=5 exists elsewhere.
    db.add("pair", [3, 9, "missPresent"]);
    db.add("pair", [99, 5, "other"]);
    // x=4 has a lone tuple whose second column disagrees, and y=6 is absent everywhere.
    db.add("pair", [4, 9, "missAbsent"]);

    const budget = rowBudget(100);
    evaluate(db, rules, undefined, budget);
    expect(db.facts("kept")).toEqual([[1, "hit"]]);
    // 4 seed rows + 1 row for x=1 + 1 row for x=3 (y=5 present) + 0 rows for x=4 (y=6 absent).
    expect(budget.examined).toBe(6);
  });
});
