// A rule that waits has to come back, and with everything it missed. Each
// test below lets a relation get its first row in a different way and
// compares with a database that had every fact from the start.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  clearRelations,
  Database,
  deriveOnDemand,
  evaluate,
  lit,
  noteReads,
  notLit,
  type Rule,
  rule,
  type Tuple,
  variable as v,
} from "./index.js";
import { planStratum, type Stratum } from "./stratum.js";
import { startWaiting, type WaitingRules, wakeRules } from "./waitingRules.js";

// Pinned so a run repeats and a counterexample can be reproduced from
// the seed alone. The nightly fuzz job sets SUSS_FUZZ_SEED from its run
// id, which is where these generators draw anything new.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20260730;

type Fact = [string, Tuple];

const fill = (facts: readonly Fact[]): Database => {
  const db = new Database();
  for (const [relation, tuple] of facts) {
    db.add(relation, tuple);
  }
  return db;
};

const rowsOf = (db: Database, relation: string): string[] =>
  db
    .facts(relation)
    .map((tuple) => tuple.join("|"))
    .sort();

const start = ({ needs, readers }: Stratum): WaitingRules =>
  startWaiting(needs, readers);

const wake = (
  db: Database,
  { needs, readers }: Stratum,
  waiting: WaitingRules,
): readonly number[] => wakeRules(db, needs, readers, waiting);

const x = v("x");
const y = v("y");
const z = v("z");

describe("which rules wait", () => {
  const STRATUM = planStratum([
    rule("out", [x], [lit("edge", x, y), lit("word", y)]),
    rule("out", [x], [lit("edge", x, y), lit("out", y)]),
    rule("far", [x], [lit("edge", x, y), notLit("word", y)]),
  ]);

  it("leaves a rule out of the readers while a relation in its body has no row", () => {
    const db = fill([["edge", ["a", "b"]]]);
    const waiting = start(STRATUM);
    wake(db, STRATUM, waiting);

    expect([...waiting.awake]).toEqual([0, 1, 1]);
    expect(waiting.readers.get("edge")).toEqual([1, 2]);

    db.add("word", ["b"]);
    expect(wake(db, STRATUM, waiting)).toEqual([]);
    expect(waiting.readers.get("edge")).toEqual([0, 1, 2]);
  });

  it("does not wait for a relation the stratum derives or a negated literal reads", () => {
    expect(STRATUM.needs.relations).toEqual(["edge", "word"]);
    expect(STRATUM.needs.ways.map((ways) => ways[0]?.needs)).toEqual([
      [0, 1],
      [0],
      [0],
    ]);
  });

  it("wakes a rule when one of its sets is filled in, and has it look at every row once", () => {
    const waits: Rule = {
      ...rule("want", [y], [lit("edge", x, y)]),
      waitsFor: [["first", "second"], ["third"]],
    };
    const stratum = planStratum([waits]);
    const db = fill([
      ["edge", ["a", "b"]],
      ["first", ["w"]],
    ]);
    const waiting = start(stratum);

    expect(wake(db, stratum, waiting)).toEqual([]);
    expect([...waiting.awake]).toEqual([0]);

    db.add("third", ["w"]);
    expect(wake(db, stratum, waiting)).toEqual([0]);
    db.add("second", ["w"]);
    expect(wake(db, stratum, waiting)).toEqual([]);
  });
});

describe("a relation that gets its first row late", () => {
  const JOIN = [
    rule("reach", [x, y], [lit("edge", x, y)]),
    rule("reach", [x, z], [lit("reach", x, y), lit("edge", y, z)]),
    rule("tagged", [x, z], [lit("reach", x, y), lit("tag", y, z)]),
  ];
  const EDGES: Fact[] = [
    ["edge", ["a", "b"]],
    ["edge", ["b", "c"]],
  ];

  it("joins the first row with everything derived before it", () => {
    const db = evaluate(fill(EDGES), JOIN);
    expect(rowsOf(db, "tagged")).toEqual([]);

    db.add("tag", ["c", "red"]);
    evaluate(db, JOIN);
    expect(rowsOf(db, "tagged")).toEqual(["a|red", "b|red"]);
  });

  it("waits again after the relation was emptied, and comes back", () => {
    const db = evaluate(fill([...EDGES, ["tag", ["b", "red"]]]), JOIN);
    db.retract("tag", [["b", "red"]]);
    db.retractAll("tagged");
    evaluate(db, JOIN);
    expect(rowsOf(db, "tagged")).toEqual([]);

    db.add("edge", ["c", "d"]);
    evaluate(db, JOIN);
    db.add("tag", ["d", "blue"]);
    evaluate(db, JOIN);
    expect(rowsOf(db, "tagged")).toEqual(["a|blue", "b|blue", "c|blue"]);
  });

  it("sees a first row that an earlier stratum derives", () => {
    const layered = [
      rule("marked", [x], [lit("mark", x)]),
      rule("plain", [x], [lit("node", x), notLit("marked", x)]),
      rule("found", [x, y], [lit("edge", x, y), lit("plain", y)]),
    ];
    const db = fill([
      ["edge", ["a", "b"]],
      ["mark", ["b"]],
    ]);
    evaluate(db, layered);
    expect(rowsOf(db, "found")).toEqual([]);

    db.add("node", ["b"]);
    evaluate(db, layered);
    expect(rowsOf(db, "found")).toEqual([]);

    db.add("edge", ["a", "c"]);
    db.add("node", ["c"]);
    evaluate(db, layered);
    expect(rowsOf(db, "found")).toEqual(["a|c"]);
  });

  it("changes an answer that was read while the relation was empty", () => {
    const db = evaluate(fill(EDGES), JOIN);
    const skipped = new Set(["reach", "tagged"]);
    clearRelations(db, JOIN, [...skipped]);
    db.add("edge", ["m", "n"]);

    const { reads } = noteReads(db, skipped, () => evaluate(db, JOIN));
    clearRelations(db, JOIN, [...skipped]);
    expect(reads?.unchangedIn(db)).toBe(true);

    db.add("tag", ["elsewhere", "red"]);
    evaluate(db, JOIN);
    clearRelations(db, JOIN, [...skipped]);
    expect(reads?.unchangedIn(db)).toBe(false);
  });
});

describe("a demand rule whose question cannot be answered yet", () => {
  // The demand on `held` comes before `word` is read, so only `waitsFor`
  // keeps it from asking about every call.
  const RULES = [
    rule("held", [x, y], [lit("binds", x, y)]),
    rule("held", [x, z], [lit("binds", x, y), lit("held", y, z)]),
    rule(
      "unwraps",
      [x, z],
      [lit("call", x, y), lit("held", y, z), lit("word", z)],
    ),
    rule("answer", [x, y], [lit("asked", x), lit("unwraps", x, y)]),
  ];
  const { rules, demandDriven } = deriveOnDemand(RULES, ["answer"], ["word"]);
  const FACTS: Fact[] = [
    ["call", ["r", "f"]],
    ["binds", ["f", "g"]],
    ["binds", ["g", "h"]],
    ["asked", ["r"]],
  ];

  it("asks for nothing until the relation has a row", () => {
    const db = evaluate(fill(FACTS), rules);
    expect(rowsOf(db, "wanted:held")).toEqual([]);

    const eager = deriveOnDemand(RULES, ["answer"]).rules;
    expect(rowsOf(evaluate(fill(FACTS), eager), "wanted:held")).toEqual([
      "f",
      "g",
      "h",
    ]);
  });

  it("catches up on a question asked before the first row", () => {
    const db = evaluate(fill(FACTS), rules);
    db.add("word", ["h"]);
    evaluate(db, rules);
    expect(rowsOf(db, "answer")).toEqual(["r|h"]);
  });

  it("answers a question asked after it, once earlier ones were cleared", () => {
    const db = evaluate(fill(FACTS), rules);
    clearRelations(db, rules, [...demandDriven, "asked"]);
    db.add("word", ["h"]);
    evaluate(db, rules);
    expect(rowsOf(db, "answer")).toEqual([]);

    db.add("asked", ["r"]);
    evaluate(db, rules);
    expect(rowsOf(db, "answer")).toEqual(["r|h"]);
  });

  it("notes the empty relation an answer depends on", () => {
    const db = evaluate(fill(FACTS.slice(0, 3)), rules);
    const skipped = new Set([...demandDriven, "asked"]);
    const { reads } = noteReads(db, skipped, () => {
      db.add("asked", ["r"]);
      evaluate(db, rules);
    });
    clearRelations(db, rules, [...skipped]);
    expect(reads?.unchangedIn(db)).toBe(true);

    db.add("word", ["h"]);
    evaluate(db, rules);
    expect(reads?.unchangedIn(db)).toBe(false);
  });

  it("waits for nothing when another rule needs the same demand", () => {
    const shared = [
      ...RULES,
      rule("unwraps", [x, z], [lit("call", x, y), lit("held", y, z)]),
    ];
    const program = deriveOnDemand(shared, ["answer"], ["word"]);
    expect(program.rules.filter((one) => one.waitsFor !== undefined)).toEqual(
      [],
    );
    expect(rowsOf(evaluate(fill(FACTS), program.rules), "answer")).toEqual([
      "r|g",
      "r|h",
    ]);
  });
});

describe("waiting rules under random rule sets", () => {
  const NAMES = ["x", "y", "z"];
  const ATOMS = ["a", "b", "c"];
  const BASE = ["edge", "link", "word"] as const;
  const DERIVED = ["p", "q"] as const;
  const QUESTIONS = [
    rule("answerP", [x, y], [lit("asked", x), lit("p", x, y)]),
    rule("answerQ", [x, y], [lit("asked", x), lit("q", x, y)]),
  ];
  const ANSWERS = ["answerP", "answerQ"];

  const arbLiteral = fc
    .tuple(
      fc.constantFrom(...BASE, ...DERIVED),
      fc.constantFrom(...NAMES),
      fc.constantFrom(...NAMES),
    )
    .map(([relation, one, other]) => lit(relation, v(one), v(other)));

  const arbRule: fc.Arbitrary<Rule> = fc
    .tuple(
      fc.constantFrom(...DERIVED),
      fc.array(arbLiteral, { minLength: 1, maxLength: 3 }),
      fc.nat(),
      fc.nat(),
    )
    .map(([head, body, first, second]) => {
      const bound = body.flatMap((literal) => literal.terms);
      const pick = (at: number) => bound[at % bound.length] ?? x;
      return rule(head, [pick(first), pick(second)], body);
    });

  const arbFact = (relations: readonly string[]): fc.Arbitrary<Fact> =>
    fc
      .tuple(
        fc.constantFrom(...relations),
        fc.constantFrom(...ATOMS),
        fc.constantFrom(...ATOMS),
      )
      .map(([relation, one, other]) => [
        relation,
        relation === "asked" ? [one] : [one, other],
      ]);

  const arbRules = fc.array(arbRule, { minLength: 1, maxLength: 6 });

  const answers = (db: Database): Record<string, string[]> =>
    Object.fromEntries(ANSWERS.map((name) => [name, rowsOf(db, name)]));

  it("answers the same with every choice of relations to wait for", () => {
    fc.assert(
      fc.property(
        arbRules,
        fc.array(arbFact([...BASE, "asked"]), { minLength: 1, maxLength: 14 }),
        fc.subarray([...BASE]),
        (written, facts, statedFirst) => {
          const whole = [...written, ...QUESTIONS];
          const waits = deriveOnDemand(whole, ANSWERS, statedFirst).rules;
          const db = new Database();
          for (const [relation, tuple] of facts) {
            db.add(relation, tuple);
            evaluate(db, waits);
          }

          expect(answers(db)).toEqual(answers(evaluate(fill(facts), whole)));
          expect(answers(db)).toEqual(
            answers(
              evaluate(fill(facts), deriveOnDemand(whole, ANSWERS).rules),
            ),
          );
        },
      ),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
  });

  it("gives what the facts left over give, when relations are emptied on the way", () => {
    const arbStep = fc.oneof(
      { weight: 4, arbitrary: arbFact(BASE) },
      { weight: 1, arbitrary: fc.constantFrom(...BASE) },
    );
    fc.assert(
      fc.property(
        arbRules,
        fc.array(arbStep, { minLength: 1, maxLength: 16 }),
        (rules, steps) => {
          const db = new Database();
          let left: Fact[] = [];
          for (const step of steps) {
            if (typeof step === "string") {
              db.retractAll(step);
              // The engine leaves a conclusion in place when its facts go,
              // so the caller takes those back too.
              DERIVED.forEach((relation) => {
                db.retractAll(relation);
              });
              left = left.filter(([relation]) => relation !== step);
            } else {
              db.add(...step);
              left.push(step);
            }
            evaluate(db, rules);
          }

          const fresh = evaluate(fill(left), rules);
          for (const relation of DERIVED) {
            expect(rowsOf(db, relation)).toEqual(rowsOf(fresh, relation));
          }
        },
      ),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
  });
});
