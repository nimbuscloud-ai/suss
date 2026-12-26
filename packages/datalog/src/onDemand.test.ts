// What the rewrite has to preserve, over rule sets nobody hand-picked.
//
// Deriving less is only worth something if the answers are the same, so
// the main property here is a differential one: the same facts through
// the plain rules and through the rewritten rules give the same complete
// relations, tuple for tuple. The rest are the cases a reader would want
// spelled out.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  clearRelations,
  constant,
  Database,
  type Demand,
  derivedUnasked,
  deriveOnDemand,
  evaluate,
  lit,
  notLit,
  notStated,
  type OnDemandRules,
  type Rule,
  rule,
  type Tuple,
  variable as v,
} from "./index.js";

// Pinned so a run repeats and a counterexample can be reproduced from
// the seed alone. The nightly fuzz job sets SUSS_FUZZ_SEED from its run
// id, which is where these generators draw anything new.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20260730;

// There are two base relations the rules read, three derived ones they
// write, and one more that says which values somebody is asking about.
const ARITY: Record<string, number> = {
  edge: 2,
  flag: 1,
  asked: 1,
  p: 2,
  q: 2,
  r: 1,
};

const BASE = ["edge", "flag"] as const;
const DERIVED = ["p", "q", "r"] as const;
const NAMES = ["x", "y", "z"];

/** The questions asked of every generated rule set. */
const QUESTIONS = [
  rule(
    "answerP",
    [v("x"), v("y")],
    [lit("asked", v("x")), lit("p", v("x"), v("y"))],
  ),
  rule("answerR", [v("x")], [lit("asked", v("x")), lit("r", v("x"))]),
];

const ANSWERS = ["answerP", "answerR"];

function termPatterns(arity: number): string[][] {
  if (arity === 1) {
    return NAMES.map((n) => [n]);
  }
  return NAMES.flatMap((first) => NAMES.map((second) => [first, second]));
}

const litFor = (relation: string, names: string[]) =>
  lit(relation, ...names.map((n) => v(n)));

/**
 * One rule for a derived relation, positive throughout. A body literal
 * may refer to a base relation, an earlier derived relation, or this one, so
 * generated rule sets recurse the way the resolution rules do.
 */
function arbRuleFor(index: number): fc.Arbitrary<Rule> {
  const head = DERIVED[index] as string;
  const sources = [...BASE, ...DERIVED.slice(0, index + 1)];
  const arbLiteral = fc
    .constantFrom(...sources)
    .chain((relation) =>
      fc
        .constantFrom(...termPatterns(ARITY[relation] as number))
        .map((names) => litFor(relation, names)),
    );

  return fc
    .array(arbLiteral, { minLength: 1, maxLength: 3 })
    .map((body) => {
      const bound = new Set(
        body.flatMap((l) =>
          l.terms.map((t) => (t.type === "variable" ? t.name : "")),
        ),
      );
      const headNames = NAMES.filter((n) => bound.has(n));
      return { body, headNames };
    })
    .filter(({ headNames }) => headNames.length >= (ARITY[head] as number))
    .map(({ body, headNames }) =>
      rule(
        head,
        headNames.slice(0, ARITY[head] as number).map((n) => v(n)),
        body,
      ),
    );
}

const arbRules = fc
  .tuple(arbRuleFor(0), arbRuleFor(1), arbRuleFor(2), arbRuleFor(0))
  .map((rules) => rules as Rule[]);

const arbFacts = fc.array(
  fc.constantFrom("edge", "flag", "asked").chain((relation) =>
    fc
      .array(fc.constantFrom("a", "b", "c", "d"), {
        minLength: ARITY[relation] as number,
        maxLength: ARITY[relation] as number,
      })
      .map((tuple) => [relation, tuple] as [string, Tuple]),
  ),
  { minLength: 1, maxLength: 30 },
);

function fill(facts: Array<[string, Tuple]>): Database {
  const db = new Database();
  for (const [relation, tuple] of facts) {
    db.add(relation, tuple);
  }
  return db;
}

/** The answer rows for one value, which is all a caller reads back. */
const answersAbout = (db: Database, value: string): Record<string, string[]> =>
  Object.fromEntries(
    ANSWERS.map((relation) => [
      relation,
      db
        .facts(relation)
        .filter((tuple) => tuple[0] === value)
        .map((t) => t.join("|"))
        .sort(),
    ]),
  );

const answersFrom = (db: Database): Record<string, string[]> =>
  Object.fromEntries(
    ANSWERS.map((relation) => [
      relation,
      db
        .facts(relation)
        .map((t) => t.join("|"))
        .sort(),
    ]),
  );

/** The rewritten rules with `edge` stated late, or null for rules that look for every edge. */
function withLateEdges(rules: Rule[]): OnDemandRules | null {
  try {
    return deriveOnDemand(rules, ANSWERS, ["edge"]);
  } catch {
    return null;
  }
}

/** Leaves these edges out of `db` until something looks for them, and lists what was looked for. */
function stateEdgesLate(db: Database, edges: readonly Tuple[]): Set<string> {
  const lookedFor = new Set<string>();
  db.stateLate({
    relations: new Set(["edge"]),
    state: (relation, column, value) => {
      lookedFor.add(`${column} ${value}`);
      return edges
        .filter((edge) => edge[column] === value)
        .map((edge) => db.add(relation, edge))
        .includes("added");
    },
  });
  return lookedFor;
}

describe("answering the same questions from less", () => {
  it("gives the complete relations the plain rules give", () => {
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const plain = evaluate(fill(facts), whole);
        const onDemand = evaluate(
          fill(facts),
          deriveOnDemand(whole, ANSWERS).rules,
        );
        expect(answersFrom(onDemand)).toEqual(answersFrom(plain));
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
  });

  it("gives the same answers when the facts arrive in waves", () => {
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const rewritten = deriveOnDemand(whole, ANSWERS).rules;

        const inOneGo = evaluate(fill(facts), rewritten);
        const resumed = new Database();
        for (const [relation, tuple] of facts) {
          resumed.add(relation, tuple);
          evaluate(resumed, rewritten);
        }
        expect(answersFrom(resumed)).toEqual(answersFrom(inOneGo));
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });

  it("answers a question the same whether or not earlier ones were cleared", () => {
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const program = deriveOnDemand(whole, ANSWERS);
        // A cleared row that facts alone gave comes back only with new facts.
        const unasked = derivedUnasked(program.rules, new Set(["asked"]));
        fc.pre(!program.demandDriven.some((one) => unasked.has(one)));
        const scope = [...program.demandDriven, "asked"];

        const scoped = new Database();
        const keeping = new Database();
        for (const [relation, tuple] of facts) {
          scoped.add(relation, tuple);
          keeping.add(relation, tuple);
          if (relation !== "asked") {
            continue;
          }
          evaluate(scoped, program.rules);
          evaluate(keeping, whole);
          const asked = String(tuple[0]);
          expect(answersAbout(scoped, asked)).toEqual(
            answersAbout(keeping, asked),
          );
          clearRelations(scoped, program.rules, scope);
        }
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
  });

  it("gives the same answers when a relation is stated only as the rules look for it", () => {
    let leftOut = 0;
    let answered = 0;
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const program = withLateEdges(whole);
        fc.pre(program !== null);

        const edges = facts.flatMap(([relation, tuple]) =>
          relation === "edge" ? [tuple] : [],
        );
        const late = fill(facts.filter(([relation]) => relation !== "edge"));
        stateEdgesLate(late, edges);
        evaluate(late, (program as OnDemandRules).rules);

        const plain = answersFrom(evaluate(fill(facts), whole));
        expect(answersFrom(late)).toEqual(plain);
        leftOut += late.size("edge") < fill(facts).size("edge") ? 1 : 0;
        answered += ANSWERS.some((one) => plain[one]?.length) ? 1 : 0;
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
    expect(leftOut).toBeGreaterThan(30);
    expect(answered).toBeGreaterThan(30);
  });

  it("gives the same answers when a row stated late turns up after it was looked for", () => {
    let cameLate = 0;
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const program = withLateEdges(whole);
        fc.pre(program !== null);

        const late = new Database();
        const edges: Tuple[] = [];
        const lookedFor = stateEdgesLate(late, edges);
        for (const [relation, tuple] of facts) {
          if (relation !== "edge") {
            late.add(relation, tuple);
          } else if (tuple.some((one, at) => lookedFor.has(`${at} ${one}`))) {
            cameLate += 1;
            late.add(relation, tuple);
          } else {
            edges.push(tuple);
          }
          evaluate(late, (program as OnDemandRules).rules);
        }

        const plain = answersFrom(evaluate(fill(facts), whole));
        expect(answersFrom(late)).toEqual(plain);
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
    expect(cameLate).toBeGreaterThan(30);
  });

  it("derives no more of a complete relation than it has to", () => {
    fc.assert(
      fc.property(arbRules, arbFacts, (rules, facts) => {
        const whole = [...rules, ...QUESTIONS];
        const plain = evaluate(fill(facts), whole);
        const onDemand = evaluate(
          fill(facts),
          deriveOnDemand(whole, ANSWERS).rules,
        );
        for (const relation of DERIVED) {
          expect(onDemand.size(relation)).toBeLessThanOrEqual(
            plain.size(relation),
          );
        }
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });
});

/** Each way a relation is asked for, with `b` where a demand fixes the column. */
const ways = (demands: readonly Demand[]): string[] =>
  demands.map(
    ({ relation, bound }) =>
      `${relation} ${bound.map((one) => (one ? "b" : "f")).join("")}`,
  );

describe("the rewrite itself", () => {
  const chain = [
    rule("reaches", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
    rule(
      "reaches",
      [v("x"), v("z")],
      [lit("edge", v("x"), v("y")), lit("reaches", v("y"), v("z"))],
    ),
    rule(
      "answer",
      [v("x"), v("y")],
      [lit("asked", v("x")), lit("reaches", v("x"), v("y"))],
    ),
  ];

  const reached = (db: Database, relation: string): string[] =>
    db
      .facts(relation)
      .map((t) => t.join("|"))
      .sort();

  it("follows a chain from the value somebody asked about", () => {
    const db = new Database();
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["m", "n"],
      ["n", "o"],
    ]) {
      db.add("edge", [from, to]);
    }
    db.add("asked", ["a"]);

    evaluate(db, deriveOnDemand(chain, ["answer"]).rules);
    expect(reached(db, "answer")).toEqual(["a|b", "a|c"]);
    // The chain nobody asked about is not walked at all.
    expect(reached(db, "reaches")).toEqual(["a|b", "a|c", "b|c"]);
  });

  it("has the rows of a relation stated late as the rules look for them", () => {
    const program = deriveOnDemand(chain, ["answer"], ["edge"]);
    // The demand on `reaches` says it, so no rule is added for `edge`.
    expect(program.rules).toEqual(deriveOnDemand(chain, ["answer"]).rules);
    expect(program.demandDriven).not.toContain("edge");

    const db = new Database();
    const lookedFor = stateEdgesLate(db, [
      ["a", "b"],
      ["b", "c"],
      ["m", "n"],
    ]);
    db.add("asked", ["a"]);
    evaluate(db, program.rules);
    expect(reached(db, "answer")).toEqual(["a|b", "a|c"]);
    expect(reached(db, "edge")).toEqual(["a|b", "b|c"]);
    expect([...lookedFor]).toEqual(["0 a", "0 b", "0 c"]);
  });

  describe("asks for a row stated late", () => {
    const program = deriveOnDemand(chain, ["answer"], ["edge"]);

    /** Lists the values asked for by each evaluation, after the first edge was found for `a`. */
    function askedBy(decided: (value: unknown) => boolean) {
      const db = new Database();
      const asked: unknown[] = [];
      db.stateLate({
        relations: new Set(["edge"]),
        state: (relation, _, value) => {
          asked.push(value);
          if (!decided(value)) {
            return null;
          }
          return value === "a" && db.add(relation, ["a", "b"]) === "added";
        },
      });
      return (value: string): unknown[] => {
        db.add("asked", [value]);
        evaluate(db, program.rules);
        return asked.splice(0);
      };
    }

    it("once, however often the rules run", () => {
      const ask = askedBy(() => true);
      expect(ask("a")).toEqual(["a", "b"]);
      expect(ask("m")).toEqual(["m"]);
    });

    it("again while the caller can't tell", () => {
      let known = false;
      const ask = askedBy((value) => value !== "m" || known);
      expect(ask("m")).toEqual(["m"]);
      expect(ask("n")).toEqual(["m", "n"]);
      known = true;
      expect(ask("o")).toEqual(["m", "o"]);
      expect(ask("p")).toEqual(["p"]);
    });

    it("again once the rows that looked for it were cleared", () => {
      const db = new Database();
      const lookedFor = stateEdgesLate(db, [["a", "b"]]);
      const scope = [...program.demandDriven, "asked"];
      for (let question = 0; question < 2; question++) {
        db.add("asked", ["a"]);
        evaluate(db, program.rules);
        expect([...lookedFor]).toEqual(["0 a", "0 b"]);
        lookedFor.clear();
        clearRelations(db, program.rules, scope);
      }
    });
  });

  it("states a row late before a lookup from outside the rules", () => {
    const db = new Database();
    stateEdgesLate(db, [
      ["a", "b"],
      ["m", "n"],
    ]);
    expect(db.lookup("edge", 1, "b")).toEqual([["a", "b"]]);
    expect(reached(db, "edge")).toEqual(["a|b"]);
  });

  it("refuses rules that weren't built to have a relation stated late", () => {
    const db = new Database();
    stateEdgesLate(db, [["a", "b"]]);
    db.add("asked", ["a"]);
    const refusal = 'these rules read "edge", whose rows are stated late';
    expect(() => evaluate(db, chain)).toThrow(refusal);
    expect(() => evaluate(db, deriveOnDemand(chain, ["answer"]).rules)).toThrow(
      refusal,
    );
    expect(() =>
      evaluate(db, [rule("kind", [v("x")], [lit("asked", v("x"))])]),
    ).not.toThrow();
  });

  it("writes down what a rule looks for when it takes a join to know it", () => {
    const twoSteps = rule(
      "answer",
      [v("x"), v("z")],
      [
        lit("asked", v("x")),
        lit("flag", v("x"), v("y")),
        lit("edge", v("z"), v("y")),
      ],
    );
    const program = deriveOnDemand([twoSteps], ["answer"], ["edge"]);
    expect(program.demandDriven).toContain("wanted:edge:fb");

    const db = new Database();
    const lookedFor = stateEdgesLate(db, [
      ["c", "b"],
      ["d", "n"],
    ]);
    db.add("asked", ["a"]);
    db.add("flag", ["a", "b"]);
    db.add("flag", ["m", "n"]);
    evaluate(db, program.rules);
    expect([...lookedFor]).toEqual(["1 b"]);
    expect(reached(db, "answer")).toEqual(["a|c"]);
  });

  it("refuses to state a relation late when a rule looks for every row of it", () => {
    const everyEdge = rule("answer", [v("x")], [lit("edge", v("x"), v("y"))]);
    const everyLeaf = rule(
      "answer",
      [v("x")],
      [lit("edge", v("x"), constant("leaf"))],
    );

    for (const one of [everyEdge, everyLeaf]) {
      expect(() => deriveOnDemand([one], ["answer"], ["edge"])).toThrow(
        'a rule for "answer" looks for every row of it',
      );
    }
    expect(() => deriveOnDemand(chain, ["answer"], ["reaches"])).toThrow(
      'a rule derives "reaches"',
    );
  });

  it("walks a chain that a later question reaches into", () => {
    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["b", "c"]);
    evaluate(db, deriveOnDemand(chain, ["answer"]).rules);
    expect(reached(db, "answer")).toEqual([]);

    db.add("asked", ["a"]);
    evaluate(db, deriveOnDemand(chain, ["answer"]).rules);
    expect(reached(db, "answer")).toEqual(["a|b", "a|c"]);
  });

  it("costs a second question nothing for the first one's chain", () => {
    const program = deriveOnDemand(chain, ["answer"]);
    const scope = [...program.demandDriven, "asked"];
    const db = new Database();
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["m", "n"],
      ["n", "o"],
    ]) {
      db.add("edge", [from, to]);
    }

    db.add("asked", ["a"]);
    evaluate(db, program.rules);
    expect(reached(db, "answer")).toEqual(["a|b", "a|c"]);
    clearRelations(db, program.rules, scope);

    db.add("asked", ["m"]);
    evaluate(db, program.rules);
    // Only the chain the second question walks, and the answers the
    // first question already gave.
    expect(reached(db, "reaches")).toEqual(["m|n", "m|o", "n|o"]);
    expect(reached(db, "answer")).toEqual(["a|b", "a|c", "m|n", "m|o"]);
  });

  it("keeps a constant in a rule head as a constant to match", () => {
    const rules = [
      rule("kind", [v("x"), constant("leaf")], [lit("flag", v("x"))]),
      rule(
        "answer",
        [v("x"), v("k")],
        [lit("asked", v("x")), lit("kind", v("x"), v("k"))],
      ),
    ];
    const db = new Database();
    db.add("flag", ["a"]);
    db.add("flag", ["b"]);
    db.add("asked", ["a"]);
    evaluate(db, deriveOnDemand(rules, ["answer"]).rules);
    expect(reached(db, "answer")).toEqual(["a|leaf"]);
  });

  describe("comparing where a walk arrives with a value the rule knows", () => {
    /** Follows an edge at a time, and compares `x` with every `y` it's paired with. */
    const LEADS_TO = [
      rule("leadsTo", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
      rule(
        "leadsTo",
        [v("x"), v("z")],
        [lit("leadsTo", v("x"), v("y")), lit("edge", v("y"), v("z"))],
      ),
    ];

    const comparing = (relation: string): Rule =>
      rule(
        "answer",
        [v("x"), v("y")],
        [lit("compared", v("x"), v("y")), lit(relation, v("x"), v("y"))],
      );

    /** The ways one relation is asked for. */
    const waysAskedFor = (rules: Rule[], relation: string): string[] =>
      ways(deriveOnDemand(rules, ["answer"]).demands)
        .filter((one) => one.startsWith(`${relation} `))
        .map((one) => one.slice(relation.length + 1));

    it("follows each value once, however many it's compared with", () => {
      const db = new Database();
      for (const at of [1, 2, 3, 4]) {
        db.add("edge", [`name${at}`, `alias${at}`]);
        db.add("edge", [`alias${at}`, `object${at}`]);
        for (const other of [1, 2, 3, 4]) {
          db.add("compared", [`name${at}`, `object${other}`]);
        }
      }
      const { rules } = deriveOnDemand(
        [...LEADS_TO, comparing("leadsTo")],
        ["answer"],
      );
      evaluate(db, rules);
      expect(reached(db, "answer")).toEqual(
        [1, 2, 3, 4].map((at) => `name${at}|object${at}`),
      );
      expect(db.size("wanted:leadsTo")).toBe(4);
    });

    it("does the same for a relation that filters what a walk reaches", () => {
      const rules = [
        ...LEADS_TO,
        rule(
          "comesTo",
          [v("x"), v("z")],
          [lit("leadsTo", v("x"), v("z")), lit("flag", v("z"))],
        ),
        comparing("comesTo"),
      ];
      expect(waysAskedFor(rules, "comesTo")).toEqual(["bf"]);
      expect(waysAskedFor(rules, "leadsTo")).toEqual(["bf"]);
    });

    it("does the same for the step a walk takes", () => {
      const rules = [
        rule("step", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
        rule("leadsTo", [v("x"), v("y")], [lit("step", v("x"), v("y"))]),
        rule(
          "leadsTo",
          [v("x"), v("z")],
          [lit("leadsTo", v("x"), v("y")), lit("step", v("y"), v("z"))],
        ),
        comparing("leadsTo"),
        comparing("step"),
      ];
      expect(waysAskedFor(rules, "step")).toEqual(["bf"]);
    });

    it("keeps how a value was followed in the question", () => {
      const kind = v("kind");
      const rules = [
        ...["value", "result"].map((way) =>
          rule(
            "step",
            [v("x"), v("y"), constant(way)],
            [lit("edge", v("x"), v("y"), constant(way))],
          ),
        ),
        rule(
          "leadsTo",
          [v("x"), v("y"), kind],
          [lit("step", v("x"), v("y"), kind)],
        ),
        rule(
          "leadsTo",
          [v("x"), v("z"), kind],
          [
            lit("leadsTo", v("x"), v("y"), constant("value")),
            lit("step", v("y"), v("z"), kind),
          ],
        ),
        rule(
          "answer",
          [v("x"), v("y")],
          [
            lit("compared", v("x"), v("y")),
            lit("leadsTo", v("x"), v("y"), constant("result")),
          ],
        ),
      ];
      expect(waysAskedFor(rules, "leadsTo")).toEqual(["bfb"]);
    });

    it("asks from the other end when only that one is known", () => {
      const rules = [
        ...LEADS_TO,
        rule(
          "answer",
          [v("x"), v("y")],
          [lit("asked", v("y")), lit("leadsTo", v("x"), v("y"))],
        ),
      ];
      expect(waysAskedFor(rules, "leadsTo")).toEqual(["fb"]);
    });

    it("still passes both on where the rules read back from the end", () => {
      const rules = [
        rule("leadsTo", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
        rule(
          "leadsTo",
          [v("x"), v("z")],
          [lit("edge", v("y"), v("z")), lit("leadsTo", v("x"), v("y"))],
        ),
        comparing("leadsTo"),
      ];
      expect(waysAskedFor(rules, "leadsTo")).toEqual(["bb"]);
    });
  });

  it("tells apart two relations asked for different ways", () => {
    const rules = [
      rule("pair", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
      rule(
        "leftOf",
        [v("x"), v("y")],
        [lit("asked", v("x")), lit("pair", v("x"), v("y"))],
      ),
      rule(
        "rightOf",
        [v("x"), v("y")],
        [lit("flag", v("y")), lit("pair", v("x"), v("y"))],
      ),
    ];
    const rewritten = deriveOnDemand(rules, ["leftOf", "rightOf"]).rules;
    const heads = new Set(rewritten.map((r) => r.head.relation));
    expect(heads.has("pair:bf")).toBe(true);
    expect(heads.has("pair:fb")).toBe(true);

    const db = new Database();
    db.add("edge", ["a", "b"]);
    db.add("edge", ["c", "d"]);
    db.add("asked", ["a"]);
    db.add("flag", ["d"]);
    evaluate(db, rewritten);
    expect(reached(db, "leftOf")).toEqual(["a|b"]);
    expect(reached(db, "rightOf")).toEqual(["c|d"]);
  });

  it("reads the rows of a relation some rule asks for in full, and doesn't ask for part of it again", () => {
    // `near` is asked for in full by `answer`, and with y bound by itself.
    const rules = [
      rule("near", [v("x")], [lit("asked", v("x"))]),
      rule(
        "near",
        [v("x")],
        [lit("flag", v("x")), lit("step", v("x"), v("y")), lit("near", v("y"))],
      ),
      rule("step", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
      rule("answer", [v("x")], [lit("near", v("x"))]),
    ];
    const { rules: rewritten, demandDriven } = deriveOnDemand(rules, [
      "answer",
    ]);
    expect(demandDriven).toEqual(["step", "wanted:step"]);

    const db = new Database();
    for (const [x, y] of [
      ["b", "a"],
      ["c", "b"],
      ["d", "a"],
      ["e", "f"],
    ]) {
      db.add("edge", [x, y]);
    }
    for (const x of ["b", "c", "e"]) {
      db.add("flag", [x]);
    }
    db.add("asked", ["a"]);
    evaluate(db, rewritten);
    expect(reached(db, "answer")).toEqual(["a", "b", "c"]);
  });

  it("sends demand through the literal the head already binds", () => {
    // Asked with the value bound, written order would bind the module
    // and name off every re-export first and then want the recursive
    // literal with all three columns bound.
    const rules = [
      rule(
        "moduleExport",
        [v("m"), v("n"), v("value")],
        [lit("exportsAs", v("m"), v("n"), v("value"))],
      ),
      rule(
        "moduleExport",
        [v("m"), v("n"), v("value")],
        [
          lit("reExports", v("m"), v("n"), v("m2"), v("n2")),
          lit("moduleExport", v("m2"), v("n2"), v("value")),
        ],
      ),
      rule(
        "exporters",
        [v("m"), v("value")],
        [
          lit("asked", v("value")),
          lit("moduleExport", v("m"), v("n"), v("value")),
        ],
      ),
    ];
    const { rules: rewritten, demandDriven } = deriveOnDemand(rules, [
      "exporters",
    ]);
    expect(demandDriven).not.toContain("wanted:moduleExport:bbb");
    const recursive = rewritten.find(
      (r) => r.head.relation === "moduleExport" && r.body.length === 3,
    );
    expect(recursive?.body.map((l) => l.relation)).toEqual([
      "wanted:moduleExport",
      "moduleExport",
      "reExports",
    ]);
    // A rule saying the value is wanted because it is wanted is left out.
    expect(
      rewritten.filter((r) => r.head.relation === "wanted:moduleExport"),
    ).toHaveLength(1);

    const db = new Database();
    db.add("exportsAs", ["lib", "impl", "fn"]);
    db.add("reExports", ["barrel", "fn", "lib", "impl"]);
    db.add("reExports", ["other", "x", "lib", "x"]);
    db.add("asked", ["fn"]);
    evaluate(db, rewritten);
    expect(reached(db, "exporters")).toEqual(["barrel|fn", "lib|fn"]);
  });

  it("does not count a label column as bound when ordering the body", () => {
    // The head fixes three of entersUnder's columns, but two are contexts,
    // and asking for every call under a context asks for every call.
    const rules = [
      rule(
        "reachesUnder",
        [v("x"), constant("none"), v("y"), constant("none"), v("kind")],
        [lit("hop", v("x"), v("y"), v("kind"))],
      ),
      rule(
        "reachesUnder",
        [v("x"), v("c"), v("a"), v("c3"), v("kind")],
        [
          lit("reachesUnder", v("x"), v("c"), v("p"), v("c2"), v("kind")),
          lit("paramOf", v("f"), v("i"), v("p")),
          lit("entersUnder", v("r"), v("f"), v("c2"), v("c3")),
          lit("callArg", v("r"), v("i"), v("a")),
        ],
      ),
      rule(
        "entersUnder",
        [v("r"), v("f"), constant("none"), constant("none")],
        [lit("calls", v("r"), v("f"))],
      ),
      rule(
        "answer",
        [v("x"), v("a")],
        [
          lit("asked", v("x")),
          lit(
            "reachesUnder",
            v("x"),
            constant("none"),
            v("a"),
            constant("none"),
            constant("value"),
          ),
        ],
      ),
    ];
    const { rules: rewritten, demands } = deriveOnDemand(rules, ["answer"]);
    const argument = rewritten.find(
      (r) => r.head.relation.startsWith("reachesUnder") && r.body.length === 5,
    );
    expect(argument?.body.map((l) => l.relation.replace(/:.*/, ""))).toEqual([
      "wanted",
      "reachesUnder",
      "paramOf",
      "entersUnder",
      "callArg",
    ]);
    // Each one binds the key column: the value reached from, or the
    // function entered.
    expect(ways(demands)).toEqual(["reachesUnder bbffb", "entersUnder fbbf"]);

    const db = new Database();
    db.add("hop", ["x", "p", "value"]);
    db.add("paramOf", ["f", "0", "p"]);
    db.add("calls", ["r", "f"]);
    db.add("callArg", ["r", "0", "a"]);
    db.add("calls", ["other", "g"]);
    db.add("asked", ["x"]);
    evaluate(db, rewritten);
    expect(reached(db, "answer")).toEqual(["x|a", "x|p"]);
    expect(db.facts("wanted:entersUnder")).toEqual([["f", "none"]]);
  });

  it("still counts a base relation's column that another rule matches with a constant", () => {
    // `readsProperty(c, o, "new")` in one rule does not make the name
    // column a label: a name bound off the head still narrows the reads.
    const rules = [
      rule(
        "constructs",
        [v("r"), v("cls")],
        [
          lit("readsProperty", v("c"), v("cls"), constant("new")),
          lit("call", v("r"), v("c")),
        ],
      ),
      rule(
        "reads",
        [v("site"), v("name"), v("o")],
        [
          lit("call", v("site"), v("c")),
          lit("readsProperty", v("c"), v("o"), v("name")),
        ],
      ),
      rule(
        "answer",
        [v("name"), v("o")],
        [lit("asked", v("name")), lit("reads", v("site"), v("name"), v("o"))],
      ),
    ];
    const { rules: rewritten } = deriveOnDemand(rules, ["answer"]);
    const reads = rewritten.find((r) => r.head.relation.startsWith("reads"));
    expect(reads?.body.map((l) => l.relation)).toEqual([
      "wanted:reads",
      "readsProperty",
      "call",
    ]);
  });

  it("does not count a constant as binding a column when ordering the body", () => {
    // `stores(f, n, v, "receiver")` has the name and a kind fixed, and the
    // kind has a handful of values. `initializes(cls, f)` has the key.
    const rules = [
      rule(
        "holds",
        [v("cls"), v("n"), v("v")],
        [
          lit("initializes", v("cls"), v("f")),
          lit("stores", v("f"), v("n"), v("v"), constant("receiver")),
        ],
      ),
      rule(
        "answer",
        [v("cls"), v("n"), v("v")],
        [
          lit("asked", v("cls"), v("n")),
          lit("holds", v("cls"), v("n"), v("v")),
        ],
      ),
    ];
    const { rules: rewritten } = deriveOnDemand(rules, ["answer"]);
    const holds = rewritten.find((r) => r.head.relation.startsWith("holds"));
    expect(holds?.body.map((l) => l.relation)).toEqual([
      "wanted:holds",
      "initializes",
      "stores",
    ]);
  });

  it("says which columns each demand relation binds, so a caller can read what is wanted", () => {
    const rules = [
      rule(
        "moduleExport",
        [v("m"), v("n"), v("value")],
        [lit("exportsAs", v("m"), v("n"), v("value"))],
      ),
      rule(
        "moduleExport",
        [v("m"), v("n"), v("value")],
        [
          lit("reExports", v("m"), v("n"), v("m2"), v("n2")),
          lit("moduleExport", v("m2"), v("n2"), v("value")),
        ],
      ),
      rule(
        "resolves",
        [v("x"), v("value")],
        [
          lit("asked", v("x")),
          lit("imports", v("x"), v("m"), v("n")),
          lit("moduleExport", v("m"), v("n"), v("value")),
        ],
      ),
    ];
    const { rules: rewritten, demands } = deriveOnDemand(rules, ["resolves"]);
    expect(demands).toEqual([
      {
        relation: "moduleExport",
        bound: [true, true, false],
        demand: "wanted:moduleExport",
        fills: "moduleExport",
      },
    ]);

    const db = new Database();
    db.add("imports", ["app", "barrel", "fn"]);
    db.add("reExports", ["barrel", "fn", "lib", "impl"]);
    db.add("asked", ["app"]);
    evaluate(db, rewritten);
    // The demand rows name the modules the rules are waiting on, the
    // one behind the re-export included, before any export fact exists.
    expect(reached(db, "wanted:moduleExport")).toEqual([
      "barrel|fn",
      "lib|impl",
    ]);
  });

  it("refuses a rule set that uses negation", () => {
    const rules = [
      rule(
        "answer",
        [v("x")],
        [lit("flag", v("x")), notLit("edge", v("x"), v("x"))],
      ),
    ];
    expect(() => deriveOnDemand(rules, ["answer"])).toThrow(/negation/);
  });

  describe("a check on a fact the caller states", () => {
    const FORWARDS = [
      rule(
        "export",
        [v("m"), v("n"), v("x")],
        [lit("own", v("m"), v("n"), v("x"))],
      ),
      rule(
        "export",
        [v("m"), v("n"), v("x")],
        [
          notStated("keeps", v("m"), v("n"), v("m2")),
          lit("forwards", v("m"), v("m2")),
          lit("export", v("m2"), v("n"), v("x")),
        ],
      ),
      rule(
        "answer",
        [v("m"), v("n"), v("x")],
        [lit("asked", v("m"), v("n")), lit("export", v("m"), v("n"), v("x"))],
      ),
    ];
    const stated = (): Database => {
      const db = new Database();
      db.add("own", ["inner", "run", "inner run"]);
      db.add("own", ["inner", "stop", "inner stop"]);
      db.add("own", ["barrel", "run", "own run"]);
      db.add("keeps", ["barrel", "run", "inner"]);
      db.add("forwards", ["barrel", "inner"]);
      return db;
    };

    it("turns the row away, asks for nothing past it, and gives the plain rules' answer", () => {
      const { rules, demands } = deriveOnDemand(FORWARDS, ["answer"]);
      const db = stated();
      db.add("asked", ["barrel", "run"]);
      evaluate(db, rules);
      const demand = demands.find(({ relation }) => relation === "export");
      expect(db.facts("answer")).toEqual([["barrel", "run", "own run"]]);
      expect(db.facts(demand?.demand ?? "")).toEqual([["barrel", "run"]]);

      const plain = stated();
      plain.add("asked", ["barrel", "run"]);
      evaluate(plain, FORWARDS);
      expect(plain.facts("answer")).toEqual(db.facts("answer"));
    });

    it("keeps what it concluded, and resumes, when another module arrives", () => {
      const { rules } = deriveOnDemand(FORWARDS, ["answer"]);
      const db = stated();
      db.add("asked", ["barrel", "stop"]);
      evaluate(db, rules);
      db.add("own", ["later", "stop", "later stop"]);
      db.add("forwards", ["barrel", "later"]);
      evaluate(db, rules);
      expect(db.facts("answer")).toEqual([
        ["barrel", "stop", "inner stop"],
        ["barrel", "stop", "later stop"],
      ]);
    });

    it("refuses a relation a rule derives", () => {
      const rules = [
        ...FORWARDS,
        rule("keeps", [v("m"), v("n"), v("m")], [lit("asked", v("m"), v("n"))]),
      ];
      expect(() => evaluate(stated(), rules)).toThrow(/no rule derives/);
    });

    it("refuses a relation the caller states late", () => {
      expect(() => deriveOnDemand(FORWARDS, ["answer"], ["keeps"])).toThrow(
        /cannot derive "export" on demand/,
      );
    });
  });

  it("refuses to answer a relation no rule derives", () => {
    expect(() => deriveOnDemand(chain, ["edge"])).toThrow(/no rule derives/);
  });
});
