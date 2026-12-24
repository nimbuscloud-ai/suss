// The correctness bar for deriving these rules on demand.
//
// A caller that reads `wantedResolves` out of a demand-restricted run
// has to see exactly what it would have seen from a run that derived
// everything. There is no partial credit here: an answer that goes
// missing is a boundary suss stops finding, and a corpus is far too big
// to notice it by eye.
//
// So the fact bases are generated rather than written, over a small
// enough universe of values that the graphs come out dense and tangled,
// and both evaluators answer over the same facts. Facts are also fed in
// waves, because the store evaluates after each wave rather than once at
// the end, and a rewrite that is right from cold and wrong on resume
// would pass every other test in this repo.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  clearRelations,
  Database,
  deriveOnDemand,
  evaluate,
  type Tuple,
} from "@suss/datalog";

import {
  ANSWER_RELATIONS,
  NAMESPACE_IMPORT_NAME,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
} from "./index.js";
import { PACK_WORD_RELATIONS } from "./packWords.js";
import { ASKING_RELATIONS, queryFacts } from "./program.js";

// Pinned so a run repeats and a counterexample can be reproduced from
// the seed alone. The nightly fuzz job sets SUSS_FUZZ_SEED from its run
// id, which is where these generators draw anything new.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20260730;

const COMPLETE = [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS];
const PROGRAM = deriveOnDemand(COMPLETE, ANSWER_RELATIONS, PACK_WORD_RELATIONS);
const ON_DEMAND = PROGRAM.rules;

/** What the store takes back once it has read a query's answer. */
const QUERY_FACTS = queryFacts(PROGRAM);

const ASKING: ReadonlySet<string> = new Set(ASKING_RELATIONS);

/** The questions whose answers `readableFor` reads back. */
const READ_BACK = new Set(["wanted", "wantedOrigin", "wantedCallOrigin"]);

/**
 * How wide each base relation is. Every relation an adapter supplies
 * appears, so a generated fact base can exercise any rule.
 */
const ARITY: Record<string, number> = {
  func: 1,
  objectValue: 1,
  writtenValue: 1,
  binds: 2,
  endsHolding: 2,
  readsProperty: 3,
  holdsProperty: 3,
  declaresDefault: 3,
  extends: 2,
  paramOf: 3,
  returnsValue: 2,
  bodyCalls: 2,
  makesCall: 2,
  containsFn: 2,
  call: 2,
  callArg: 3,
  imports: 3,
  exportsAs: 3,
  reExports: 4,
  reExportsAll: 2,
  unwrapsByName: 3,
  returnsReceiver: 1,
  paramNamed: 3,
  callKeywordArg: 3,
  callArgCount: 2,
  instanceOf: 2,
  wanted: 1,
  wantedOrigin: 1,
  wantedCallOrigin: 1,
  wantedType: 1,
};

// Few enough values that generated facts join with each other rather
// than describing a forest of disconnected pairs.
const VALUES = ["a", "b", "c", "d", "e", "f"];
const NAMES = ["n", "m"];
const IMPORTED_NAMES = [...NAMES, NAMESPACE_IMPORT_NAME];
const MODULES = ["lib", "app"];
const POSITIONS = ["0", "1"];

/**
 * Which universe each column draws from, so a generated `paramOf` puts a
 * position where a position goes. A relation not named here draws values
 * in every column.
 */
const COLUMNS: Record<string, string[][]> = {
  readsProperty: [VALUES, VALUES, NAMES],
  holdsProperty: [VALUES, NAMES, VALUES],
  declaresDefault: [VALUES, NAMES, VALUES],
  callArgCount: [VALUES, POSITIONS],
  paramOf: [VALUES, POSITIONS, VALUES],
  callArg: [VALUES, POSITIONS, VALUES],
  paramNamed: [VALUES, NAMES, VALUES],
  callKeywordArg: [VALUES, NAMES, VALUES],
  imports: [VALUES, MODULES, IMPORTED_NAMES],
  exportsAs: [MODULES, NAMES, VALUES],
  reExports: [MODULES, NAMES, MODULES, NAMES],
  reExportsAll: [MODULES, MODULES],
  unwrapsByName: [MODULES, NAMES, POSITIONS],
  returnsReceiver: [NAMES],
};

const universeFor = (relation: string, column: number): string[] =>
  COLUMNS[relation]?.[column] ?? VALUES;

const arbFact = fc
  .constantFrom(...Object.keys(ARITY))
  .chain((relation) =>
    fc
      .tuple(
        ...Array.from({ length: ARITY[relation] as number }, (_, column) =>
          fc.constantFrom(...universeFor(relation, column)),
        ),
      )
      .map((tuple) => [relation, tuple] as [string, Tuple]),
  );

const arbFacts = fc.array(arbFact, { minLength: 5, maxLength: 60 });

const answersFrom = (db: Database): Record<string, string[]> =>
  Object.fromEntries(
    ANSWER_RELATIONS.map((relation) => [
      relation,
      db
        .facts(relation)
        .map((tuple) => tuple.join("|"))
        .sort(),
    ]),
  );

function fill(facts: Array<[string, Tuple]>): Database {
  const db = new Database();
  for (const [relation, tuple] of facts) {
    db.add(relation, tuple);
  }
  return db;
}

/**
 * Every row derived for a relation, under each name the rewrite gave
 * it. A relation asked for two ways is split into one relation per
 * adornment, and which ways it is asked depends on the whole rule set.
 */
function derivedFor(db: Database, relation: string): string[] {
  const names = ON_DEMAND.map((one) => one.head.relation).filter(
    (name) => name === relation || name.startsWith(`${relation}:`),
  );
  const rows = new Set(
    names.flatMap((name) => db.facts(name).map((tuple) => tuple.join("|"))),
  );
  return [...rows].sort();
}

/**
 * What a caller reads back after asking one of the three questions
 * about `value`. `wanted` asks what the value is and reads the three
 * answer relations keyed by it; `wantedCallOrigin` asks which import a
 * callee comes from; `wantedOrigin` asks where the name came from and
 * reads the imports behind it plus the calls made by whatever it comes
 * to.
 */
function readableFor(
  db: Database,
  question: string,
  value: string,
): Record<string, string[]> {
  const keyed = (relation: string): string[] =>
    db
      .facts(relation)
      .filter((tuple) => tuple[0] === value)
      .map((tuple) => tuple.join("|"))
      .sort();

  if (question === "wanted") {
    return {
      wantedResolves: keyed("wantedResolves"),
      wantedComesTo: keyed("wantedComesTo"),
      wantedIsWrittenAs: keyed("wantedIsWrittenAs"),
    };
  }

  if (question === "wantedCallOrigin") {
    return {
      wantedCallOriginPair: keyed("wantedCallOriginPair"),
      wantedCallOriginMember: keyed("wantedCallOriginMember"),
    };
  }

  const targets = new Set(
    db
      .facts("wantedComesTo")
      .filter((tuple) => tuple[0] === value)
      .map((tuple) => tuple[1]),
  );
  return {
    wantedComesFrom: keyed("wantedComesFrom"),
    wantedCallsInto: db
      .facts("wantedCallsInto")
      .filter((tuple) => targets.has(tuple[0]))
      .map((tuple) => tuple.join("|"))
      .sort(),
  };
}

/** Facts in, rules to fixpoint, answers out. */
function answers(
  facts: Array<[string, Tuple]>,
  rules: typeof COMPLETE,
): Record<string, string[]> {
  const db = fill(facts);
  evaluate(db, rules);
  return answersFrom(db);
}

describe("deriving the resolution rules on demand", () => {
  it("answers every question the way deriving everything does", () => {
    fc.assert(
      fc.property(arbFacts, (facts) => {
        expect(answers(facts, ON_DEMAND)).toEqual(answers(facts, COMPLETE));
      }),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
  });

  it("answers the same when the facts arrive in waves", () => {
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const resumed = new Database();
        for (const [relation, tuple] of facts) {
          resumed.add(relation, tuple);
          evaluate(resumed, ON_DEMAND);
        }
        expect(answersFrom(resumed)).toEqual(answers(facts, COMPLETE));
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });

  it("answers the same when the questions arrive after the facts", () => {
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const asking = facts.filter(([relation]) => ASKING.has(relation));
        const rest = facts.filter(([relation]) => !ASKING.has(relation));

        const late = fill(rest);
        evaluate(late, ON_DEMAND);
        for (const [relation, tuple] of asking) {
          late.add(relation, tuple);
        }
        evaluate(late, ON_DEMAND);

        expect(answersFrom(late)).toEqual(answers(facts, COMPLETE));
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });

  it("answers a question the same whether or not earlier ones were cleared", () => {
    // The store reads an answer and then takes the question back, so
    // what it reads has to match what a database keeping every question
    // ever asked would have told it at that moment.
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const scoped = new Database();
        const keeping = new Database();
        for (const [relation, tuple] of facts) {
          scoped.add(relation, tuple);
          keeping.add(relation, tuple);
          if (!READ_BACK.has(relation)) {
            continue;
          }
          evaluate(scoped, ON_DEMAND);
          evaluate(keeping, ON_DEMAND);
          const asked = String(tuple[0]);
          expect(readableFor(scoped, relation, asked)).toEqual(
            readableFor(keeping, relation, asked),
          );
          clearRelations(scoped, ON_DEMAND, QUERY_FACTS);
        }
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
  });

  it("follows a chain kept from an earlier ask into facts read since", () => {
    // The nightly run's counterexample, shrunk. The first ask finds the
    // chain's start and nothing past it; the second has a hop to take.
    const scoped = new Database();
    scoped.add("wantedCallOrigin", ["callee"]);
    evaluate(scoped, ON_DEMAND);
    clearRelations(scoped, ON_DEMAND, QUERY_FACTS);

    scoped.add("imports", ["local", "lib", "run"]);
    scoped.add("endsHolding", ["callee", "local"]);
    scoped.add("wantedCallOrigin", ["callee"]);
    evaluate(scoped, ON_DEMAND);

    expect(readableFor(scoped, "wantedCallOrigin", "callee")).toEqual({
      wantedCallOriginPair: ["callee|lib|run"],
      wantedCallOriginMember: [],
    });
  });

  it("derives nothing a question takes back until a question is asked", () => {
    // A cleared row derived from the facts alone would come back only
    // while those facts are new, so a later question would go without it.
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const db = fill(facts.filter(([relation]) => !ASKING.has(relation)));
        evaluate(db, ON_DEMAND);
        for (const relation of QUERY_FACTS) {
          expect(db.size(relation), relation).toBe(0);
        }
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });

  it("holds nothing about a chain once the question is taken back", () => {
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const db = fill(facts);
        evaluate(db, ON_DEMAND);
        clearRelations(db, ON_DEMAND, QUERY_FACTS);
        for (const relation of QUERY_FACTS) {
          expect(db.size(relation)).toBe(0);
        }
        // Nothing is owed: the rules have seen every fact the database
        // holds and no question is left to derive for.
        evaluate(db, ON_DEMAND);
        for (const relation of QUERY_FACTS) {
          expect(db.size(relation)).toBe(0);
        }
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
  });

  it("leaves the chains nobody asked about alone", () => {
    // Two independent alias chains, one of them asked about.
    const facts: Array<[string, Tuple]> = [
      ["func", ["target"]],
      ["binds", ["asked", "target"]],
      ["func", ["other"]],
      ["binds", ["ignored", "other"]],
      ["wanted", ["asked"]],
    ];
    const db = fill(facts);
    evaluate(db, ON_DEMAND);
    expect(db.facts("wantedResolves").map((t) => t.join("|"))).toEqual([
      "asked|target",
    ]);
    // The target's own `comesTo` is not among them either. Demand
    // follows the steps out of the value asked about, and nobody asked
    // what the far end of the chain comes to.
    expect(derivedFor(db, "comesTo")).toEqual(["asked|target"]);
  });
});
