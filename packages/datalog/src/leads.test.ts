/**
 * A database that keeps the rows of many questions can still say which
 * rows one of them needed. The properties below ask random questions of
 * random rules, and compare what the notes lead to with everything the
 * same question derives in a database of its own.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  BudgetExhausted,
  clearRelations,
  constant,
  Database,
  derivedUnasked,
  deriveOnDemand,
  evaluate,
  type Lead,
  LeadNotes,
  lit,
  notLit,
  type OnDemandRules,
  planLeads,
  type Rule,
  rowBudget,
  rule,
  settledBefore,
  type Term,
  type Tuple,
  variable as v,
} from "./index.js";
import { joinPlanOf } from "./joinPlan.js";

const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20260730;

const ARITY: Record<string, number> = { edge: 2, flag: 1, p: 2, q: 2, r: 1 };
const BASE = ["edge", "flag"] as const;
const DERIVED = ["p", "q", "r"] as const;
const NAMES = ["x", "y", "z"];
const VALUES = ["a", "b", "c", "d"] as const;

const QUESTIONS = [
  rule(
    "answerP",
    [v("x"), v("y")],
    [lit("asked", v("x")), lit("p", v("x"), v("y"))],
  ),
  rule("answerR", [v("x")], [lit("asked", v("x")), lit("r", v("x"))]),
];

function termPatterns(arity: number): string[][] {
  if (arity === 1) {
    return NAMES.map((n) => [n]);
  }
  return NAMES.flatMap((first) => NAMES.map((second) => [first, second]));
}

const arbTerm = (name: string): fc.Arbitrary<Term> =>
  fc.oneof(
    { weight: 4, arbitrary: fc.constant(v(name)) },
    { weight: 1, arbitrary: fc.constantFrom(...VALUES).map(constant) },
  );

/** A rule for one derived relation, over the facts and the relations up to that one. */
function arbRuleFor(index: number): fc.Arbitrary<Rule> {
  const head = DERIVED[index] as string;
  const arity = ARITY[head] as number;
  const arbLiteral = fc
    .constantFrom(...BASE, ...DERIVED.slice(0, index + 1))
    .chain((relation) =>
      fc
        .constantFrom(...termPatterns(ARITY[relation] as number))
        .chain((names) => fc.tuple(...names.map(arbTerm)))
        .map((terms) => lit(relation, ...terms)),
    );
  return fc
    .array(arbLiteral, { minLength: 1, maxLength: 3 })
    .map((body) => {
      const bound = new Set(
        body.flatMap(({ terms }) =>
          terms.map((term) => (term.type === "variable" ? term.name : "")),
        ),
      );
      return { body, names: NAMES.filter((name) => bound.has(name)) };
    })
    .filter(({ names }) => names.length >= arity)
    .map(({ body, names }) => rule(head, names.slice(0, arity).map(v), body));
}

const arbRules: fc.Arbitrary<Rule[]> = fc.tuple(
  arbRuleFor(0),
  arbRuleFor(1),
  arbRuleFor(2),
  arbRuleFor(0),
  arbRuleFor(1),
);

const arbFact = fc.constantFrom(...BASE).chain((relation) =>
  fc
    .array(fc.constantFrom(...VALUES), {
      minLength: ARITY[relation] as number,
      maxLength: ARITY[relation] as number,
    })
    .map((tuple) => [relation, tuple] as [string, Tuple]),
);

const arbFacts = fc.array(arbFact, { maxLength: 12 });

/** Questions in the order they are asked, each with the facts that arrive before it. */
const arbSteps = fc.array(
  fc.record({ asked: fc.constantFrom(...VALUES), facts: arbFacts }),
  { minLength: 1, maxLength: 4 },
);

const arbProgram: fc.Arbitrary<OnDemandRules> = arbRules.map((rules) =>
  deriveOnDemand([...rules, ...QUESTIONS], ["answerP", "answerR"]),
);

const arbReordered = (one: Rule): fc.Arbitrary<Rule> =>
  fc
    .shuffledSubarray([...one.body], { minLength: one.body.length })
    .map((body) => rule(one.head.relation, [...one.head.terms], body));

/** The rule with the question on one of its variables, anywhere in its body. */
const arbWithQuestion = (one: Rule): fc.Arbitrary<Rule> => {
  const variables = one.body.flatMap(({ terms }) =>
    terms.filter(({ type }) => type === "variable"),
  );
  return fc
    .constantFrom(...variables)
    .chain((term) =>
      arbReordered(
        rule(
          one.head.relation,
          [...one.head.terms],
          [...one.body, lit("asked", term)],
        ),
      ),
    );
};

/** Whether facts alone can fill something demand should restrict, which a caller has to refuse. */
const isAskedForByFacts = ({ rules, demandDriven }: OnDemandRules): boolean => {
  const unasked = derivedUnasked(rules, new Set(["asked"]));
  return demandDriven.some((relation) => unasked.has(relation));
};

/**
 * Rules with the question in any place of a body. `q` keeps what each
 * question derived, so `answerQ` can read a row that another question
 * led to before it gets to its own question.
 */
const arbQuestionAnywhere: fc.Arbitrary<OnDemandRules> = fc
  .tuple(
    arbRuleFor(0),
    arbRuleFor(1).chain(arbWithQuestion),
    arbRuleFor(1).chain(arbWithQuestion),
    arbRuleFor(2),
    ...QUESTIONS.map(arbReordered),
  )
  .map((rules) =>
    deriveOnDemand(
      [
        ...rules,
        rule(
          "answerQ",
          [v("x"), v("y")],
          [
            lit("q", v("y"), v("z")),
            lit("edge", v("z"), v("x")),
            lit("asked", v("x")),
          ],
        ),
      ],
      ["q", "answerP", "answerR", "answerQ"],
    ),
  )
  .filter((program) => !isAskedForByFacts(program));

function databaseFor(
  program: OnDemandRules,
  facts: readonly [string, Tuple][],
): { db: Database; notes: LeadNotes } {
  const db = new Database();
  const notes = new LeadNotes(planLeads(program, new Set(["asked"])));
  db.leadNotes = notes;
  for (const [relation, tuple] of facts) {
    db.add(relation, tuple);
  }
  return { db, notes };
}

function ask(db: Database, program: OnDemandRules, value: string): void {
  db.add("asked", [value]);
  evaluate(db, program.rules);
}

const textOf = (relation: string, tuple: Tuple): string =>
  `${relation} ${tuple.join("|")}`;

/** Every row the notes lead to from one question. */
function rowsLedTo(
  db: Database,
  notes: LeadNotes,
  program: OnDemandRules,
  value: string,
): string[] {
  const fills = new Map(program.demands.map((one) => [one.demand, one.fills]));
  const rows = new Set<string>();
  const start = notes.leadOf(db.ensureRelation("asked"), [value]);
  notes.walk([start], (lead) => {
    const { name } = lead.relation;
    const [own, ...filled] = notes.rowsBehind(db, lead);
    rows.add(textOf(name, own as Tuple));
    for (const row of filled) {
      rows.add(textOf(fills.get(name) as string, row));
    }
  });
  return [...rows].sort();
}

/** Every row in the database that isn't one of the facts. */
function rowsBeyondFacts(db: Database): string[] {
  return db.relations
    .filter(({ name }) => !(BASE as readonly string[]).includes(name))
    .flatMap(({ name, tuples }) => tuples.map((row) => textOf(name, row)))
    .sort();
}

/** Every answer to one question, whichever question's rows it came from. */
function answersTo(db: Database, value: string): string[] {
  return db.relations
    .filter(({ name }) => name.startsWith("answer"))
    .flatMap(({ name, tuples }) =>
      tuples
        .filter(([first]) => first === value)
        .map((row) => textOf(name, row)),
    );
}

/**
 * The rows a question leads to have to be everything it derives in a
 * database of its own. Some random rules derive rows from facts alone,
 * and those are there whether or not anybody asks.
 */
function expectAllRowsOf(
  shared: { db: Database; notes: LeadNotes },
  program: OnDemandRules,
  facts: readonly [string, Tuple][],
  value: string,
): void {
  const { db } = databaseFor(program, facts);
  evaluate(db, program.rules);
  const unasked = rowsBeyondFacts(db);
  ask(db, program, value);
  const led = rowsLedTo(shared.db, shared.notes, program, value);
  expect([...new Set([...led, ...unasked])].sort()).toEqual(
    rowsBeyondFacts(db),
  );
}

describe("which rows a question needed", () => {
  it("are the ones it derives alone, whatever was asked before it and after", () => {
    fc.assert(
      fc.property(arbProgram, arbFacts, arbSteps, (program, facts, steps) => {
        const shared = databaseFor(program, facts);
        for (const { asked } of steps) {
          ask(shared.db, program, asked);
        }
        for (const { asked } of steps) {
          expectAllRowsOf(shared, program, facts, asked);
        }
      }),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
  });

  it("include its answers and the ones it derives alone when a rule reads another row before the question", () => {
    // A row of another question can give this one an answer it doesn't
    // find alone, so there may be more rows than alone, never fewer.
    let readLate = 0;
    fc.assert(
      fc.property(
        arbQuestionAnywhere,
        arbFacts,
        arbSteps,
        (program, facts, steps) => {
          const shared = databaseFor(program, facts);
          for (const { asked } of steps) {
            ask(shared.db, program, asked);
          }
          const { db: unasked } = databaseFor(program, facts);
          evaluate(unasked, program.rules);
          const fromFacts = new Set(rowsBeyondFacts(unasked));
          for (const { asked } of steps) {
            const { db: alone } = databaseFor(program, facts);
            ask(alone, program, asked);
            const led = rowsLedTo(shared.db, shared.notes, program, asked);
            const needed = rowsBeyondFacts(alone).filter(
              (row) => !fromFacts.has(row),
            );
            readLate += needed.filter((row) =>
              row.startsWith("answerQ"),
            ).length;
            const answers = answersTo(shared.db, asked);
            expect(led).toEqual(
              expect.arrayContaining([...needed, ...answers]),
            );
          }
        },
      ),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
    expect(readLate).toBeGreaterThan(50);
  });

  it("include the ones that facts arriving later lead to", () => {
    fc.assert(
      fc.property(arbProgram, arbSteps, (program, steps) => {
        const shared = databaseFor(program, []);
        for (const { asked, facts } of steps) {
          for (const [relation, tuple] of facts) {
            shared.db.add(relation, tuple);
          }
          ask(shared.db, program, asked);
        }
        const everyFact = steps.flatMap(({ facts }) => facts);
        for (const { asked } of steps) {
          expectAllRowsOf(shared, program, everyFact, asked);
        }
      }),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
  });

  it("are found after a question ran out of budget in between", () => {
    let gaveUp = 0;
    fc.assert(
      fc.property(
        arbProgram,
        arbFacts,
        fc.uniqueArray(fc.constantFrom(...VALUES), {
          minLength: 3,
          maxLength: 3,
        }),
        fc.integer({ min: 0, max: 20 }),
        (program, facts, [first, second, third], limit) => {
          const shared = databaseFor(program, facts);
          const { db } = shared;
          ask(db, program, first as string);
          const before = rowsBeyondFacts(db);

          const resume = settledBefore(db);
          db.add("asked", [second as string]);
          try {
            evaluate(db, program.rules, undefined, rowBudget(limit));
            return;
          } catch (error) {
            expect(error).toBeInstanceOf(BudgetExhausted);
          }
          gaveUp += 1;
          db.retract("asked", [[second as string]]);
          resume();
          expect(rowsBeyondFacts(db)).toEqual(before);

          ask(db, program, third as string);
          for (const asked of [first as string, third as string]) {
            expectAllRowsOf(shared, program, facts, asked);
          }
        },
      ),
      { numRuns: 600, seed: PROPERTY_SEED },
    );
    expect(gaveUp).toBeGreaterThan(50);
  });
});

describe("LeadNotes", () => {
  const reach = [
    rule("reach", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
    rule(
      "reach",
      [v("x"), v("z")],
      [lit("edge", v("x"), v("y")), lit("reach", v("y"), v("z"))],
    ),
    rule(
      "answer",
      [v("x"), v("y")],
      [lit("asked", v("x")), lit("reach", v("x"), v("y"))],
    ),
  ];
  const program = deriveOnDemand(reach, ["answer"]);

  it("lets go of the rows behind an answer when it forgets", () => {
    const { db, notes } = databaseFor(program, [["edge", ["a", "b"]]]);
    ask(db, program, "a");
    const answer = db.relationOf("answer");
    const noted = () => answer?.index.key(["a", "b"]).lead;

    expect(noted()).toBeDefined();
    notes.forget();
    expect(noted()).toBeUndefined();
  });

  it("gives the walk after a clear the new question's rows only", () => {
    const { db, notes } = databaseFor(program, [
      ["edge", ["a", "b"]],
      ["edge", ["c", "d"]],
    ]);
    ask(db, program, "a");
    clearRelations(db, program.rules, [...program.demandDriven, "asked"]);
    notes.forget();
    const next = new LeadNotes(planLeads(program, new Set(["asked"])));
    db.leadNotes = next;
    ask(db, program, "c");

    expect(rowsLedTo(db, next, program, "c")).toEqual(
      rowsBeyondFacts(db).filter((row) => row !== "answer a|b"),
    );
  });

  it("follows a row to every row it led to, or stops when there are more than asked for", () => {
    for (const count of [1, 2, 8, 9, 30]) {
      const facts = Array.from({ length: count }, (_, at): [string, Tuple] => [
        "edge",
        ["a", `b${at}`],
      ]);
      const { db, notes } = databaseFor(program, facts);
      ask(db, program, "a");
      // The cycle derives the same rows again, and none may be visited twice.
      db.add("edge", ["b0", "a"]);
      evaluate(db, program.rules);

      const rows = rowsLedTo(db, notes, program, "a");
      expect(rows.filter((row) => row.startsWith("answer"))).toHaveLength(
        count + 1,
      );

      const start = notes.leadOf(db.ensureRelation("asked"), ["a"]);
      const visited: Lead[] = [];
      expect(notes.walk([start], (lead) => visited.push(lead))).toBe(true);
      expect(new Set(visited).size).toBe(visited.length);
      const ignore = () => undefined;
      expect(notes.walk([start], ignore, visited.length)).toBe(true);
      expect(notes.walk([start], ignore, visited.length - 1)).toBe(false);
    }
  });

  it("starts a note at the question, also when the rule has it last", () => {
    const passedOn = [
      rule("seen", [v("x")], [lit("asked", v("x"))]),
      rule(
        "seen",
        [v("y")],
        [lit("seen", v("x")), lit("edge", v("x"), v("y"))],
      ),
      rule(
        "answer",
        [v("x"), v("y")],
        [
          lit("seen", v("y")),
          lit("leadsTo", v("y"), v("x")),
          lit("asked", v("x")),
        ],
      ),
    ];
    const questionLast = deriveOnDemand(passedOn, ["answer"]);
    const { db, notes } = databaseFor(questionLast, [
      ["edge", ["a", "shared"]],
      ["edge", ["b", "shared"]],
      ["leadsTo", ["shared", "a"]],
    ]);
    ask(db, questionLast, "b");
    ask(db, questionLast, "a");

    const answer = "answer a|shared";
    expect(rowsLedTo(db, notes, questionLast, "a")).toContain(answer);
    expect(rowsLedTo(db, notes, questionLast, "b")).not.toContain(answer);
  });

  it("starts no notes from a negated literal", () => {
    const unlessB = rule(
      "answer",
      [v("x"), v("x")],
      [notLit("asked", constant("b")), lit("asked", v("x"))],
    );
    const withNegation = { ...program, rules: [...program.rules, unlessB] };
    const { db, notes } = databaseFor(withNegation, []);
    ask(db, withNegation, "a");

    expect(rowsLedTo(db, notes, withNegation, "a")).toContain("answer a|a");
  });

  it("notes nothing for the rules of another program", () => {
    const { db } = databaseFor(program, [["edge", ["a", "b"]]]);
    evaluate(db, [rule("back", [v("y")], [lit("edge", v("x"), v("y"))])]);

    const back = db.relationOf("back");
    expect(back?.tuples).toEqual([["b"]]);
    expect(back?.index.key(["b"]).lead).toBeUndefined();
  });

  it("refuses to start from a row that isn't in the database", () => {
    const { db, notes } = databaseFor(program, []);
    const passing = program.rules.find(
      ({ body }) => body[0]?.relation === "asked",
    ) as Rule;
    const head = db.ensureRelation(passing.head.relation);

    expect(() =>
      notes.note(
        joinPlanOf(passing),
        passing.body.map(({ relation }) => db.ensureRelation(relation)),
        passing.body.flatMap(({ terms }) => terms.map(() => "a")),
        head,
        head.index.key(["a"]),
      ),
    ).toThrow("a row that asked doesn't have");
  });
});
