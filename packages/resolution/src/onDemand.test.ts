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
  type Atom,
  clearRelations,
  columnsJoinedTo,
  Database,
  deriveOnDemand,
  evaluate,
  lit,
  notLit,
  type OnDemandRules,
  profileEvaluation,
  rule,
  type Tuple,
  variable,
} from "@suss/datalog";

import {
  DependencyLedger,
  FactLog,
  noDependencies,
  stillValid,
} from "./dependencyLedger.js";
import {
  ANSWER_RELATIONS,
  CALLERS_QUESTION,
  NAMESPACE_IMPORT_NAME,
  PASSED_CALLEE_QUESTION,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
} from "./index.js";
import {
  ASKING_RELATIONS,
  askResolutionRows,
  askResolutionUnder,
  NAME_COLUMNS,
  observeDemand,
  queryFacts,
  resolutionProgram,
} from "./program.js";
import {
  closeGroup,
  closeIfFull,
  keepNotes,
  openGroup,
} from "./questionGroup.js";

// Pinned so a run repeats and a counterexample can be reproduced from
// the seed alone. The nightly fuzz job sets SUSS_FUZZ_SEED from its run
// id, which is where these generators draw anything new.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20260730;

const COMPLETE = [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS];
const PROGRAM = deriveOnDemand(COMPLETE, ANSWER_RELATIONS);
const ON_DEMAND = PROGRAM.rules;

/** What the store takes back once it has read a query's answer. */
const QUERY_FACTS = queryFacts(PROGRAM);

const ASKING: ReadonlySet<string> = new Set(ASKING_RELATIONS);

type Facts = Array<[string, Tuple]>;

const NOT_FROM_SOURCE = new Set([
  ...ASKING_RELATIONS,
  ...[...COMPLETE, ...ON_DEMAND].map((one) => one.head.relation),
]);

/** The relations a type checker gives an adapter, which it can leave until a rule looks for them. */
const STATED_LATE: readonly string[] = ["binds", "imports"];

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
  inlineFn: 1,
  callAtLoad: 2,
  call: 2,
  callArg: 3,
  imports: 3,
  exportsAs: 3,
  reExports: 4,
  exportsOver: 3,
  reExportsAll: 2,
  unwrapsByName: 3,
  unwrapsWhenCalled: 3,
  paramNamed: 3,
  callKeywordArg: 3,
  callArgCount: 2,
  instanceOf: 2,
  wanted: 1,
  wantedOrigin: 1,
  wantedCallOrigin: 1,
  wantedType: 1,
  wantedReach: 1,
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
  exportsOver: [MODULES, NAMES, MODULES],
  reExportsAll: [MODULES, MODULES],
  unwrapsByName: [MODULES, NAMES, POSITIONS],
  unwrapsWhenCalled: [MODULES, NAMES, POSITIONS],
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

/**
 * `exportsOver` comes first, as a fact source promises: a row that arrived
 * after its `reExportsAll` couldn't take back what was already concluded.
 */
const arbFacts = fc
  .array(arbFact, { minLength: 5, maxLength: 60 })
  .map((facts) => [
    ...facts.filter(([relation]) => relation === "exportsOver"),
    ...facts.filter(([relation]) => relation !== "exportsOver"),
  ]);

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

/** The columns of every relation the rules read from source, with the constants they compare each one to. */
const SOURCE_COLUMNS = new Map<string, Set<Atom>[]>();
for (const { body } of COMPLETE) {
  for (const { relation, terms } of body) {
    if (NOT_FROM_SOURCE.has(relation)) {
      continue;
    }
    const columns = SOURCE_COLUMNS.get(relation) ?? terms.map(() => new Set());
    SOURCE_COLUMNS.set(relation, columns);
    terms.forEach((term, at) => {
      if (term.type === "constant") {
        columns[at]?.add(term.value);
      }
    });
  }
}

/** Facts for any rule there is, over fewer values than `arbFacts` since most relations get none. */
const arbAnyFact = (
  valuesOf: (relation: string, column: number) => readonly string[],
) =>
  fc
    .constantFrom(...SOURCE_COLUMNS)
    .chain(([relation, columns]) =>
      fc
        .tuple(
          ...columns.map((constants, column) =>
            fc.constantFrom<Atom>(...valuesOf(relation, column), ...constants),
          ),
        )
        .map((row) => [relation, row] as [string, Tuple]),
    );

const arbAnyFacts = fc.array(
  arbAnyFact(() => ["a", "b", "c", "0"]),
  { minLength: 100, maxLength: 300 },
);

const isNameColumn = columnsJoinedTo(COMPLETE, NAME_COLUMNS);

/** Few enough facts that one more often changes an answer. Every value is a key, except where a fact has a name. */
const arbFewFacts = fc.array(
  arbAnyFact((relation, column) =>
    isNameColumn(relation, column) ? NAMES : VALUES.slice(0, 4),
  ),
  { minLength: 10, maxLength: 60 },
);

/** The questions that take more than a key to ask. */
const COLUMNS_ASKED: Partial<Record<string, number>> = {
  wantedUnder: 2,
  [PASSED_CALLEE_QUESTION]: 3,
};

/** A question of any kind. An empty third column asks about the parameter itself, not a method of it. */
const arbQuestions = fc.array(
  fc
    .tuple(
      fc.constantFrom(...ASKING_RELATIONS),
      fc.constantFrom("a", "b", "c"),
      fc.constantFrom("a", "b", "c"),
      fc.constantFrom("a", "b", ""),
    )
    .map(([asking, ...columns]): [string, string[]] => [
      asking,
      columns.slice(0, COLUMNS_ASKED[asking] ?? 1),
    ]),
  { minLength: 1, maxLength: 5 },
);

function ask(
  db: Database,
  asking: string,
  row: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): void {
  const [key, site] = row as [string, string];
  if (asking === "wantedUnder") {
    askResolutionUnder(db, [[key, site]], program);
  } else {
    askResolutionRows(db, [row], asking, program);
  }
}

/** Every row the notes lead to from one question of the open group. */
function rowsBehind(db: Database, asking: string, question: Tuple): string[] {
  const group = openGroup(db, resolutionProgram());
  const rows = new Set<string>();
  group.walk(group.leadsOf(asking, [question]), (lead) => {
    for (const row of group.rowsBehind(lead)) {
      rows.add(row.join("|"));
    }
  });
  return [...rows].sort();
}

/** Every row in a database that didn't come from source: its questions, and what the rules derived for them. */
function rowsDerivedIn(db: Database): string[] {
  const rows = new Set(
    [...NOT_FROM_SOURCE].flatMap((relation) =>
      db.facts(relation).map((row) => row.join("|")),
    ),
  );
  return [...rows].sort();
}

/**
 * What a group may give for these questions, where `needed` is what it has
 * to. The rows that look for a function's callers don't say which function
 * they are for, so two of those questions together may find more.
 */
const rowsAllowed = (needed: string[], asked: readonly string[]): string[] =>
  asked.includes(CALLERS_QUESTION) ? expect.arrayContaining(needed) : needed;

/** Expects a question of the open group to lead to every row it derives alone. */
function expectAllRowsBehind(
  shared: Database,
  asking: string,
  question: Tuple,
  alone: Database,
): void {
  expect(rowsBehind(shared, asking, question)).toEqual(
    rowsAllowed(rowsDerivedIn(alone), [asking]),
  );
}

/**
 * Every answer a caller can read when it asks these questions in turn and
 * the group closes once it has `limit` rows. An answer that another rule
 * reads goes with the group, so each question's are read before that.
 */
function answersSeen(facts: Facts, questions: Facts, limit: number): string[] {
  const db = fill(facts);
  const seen = new Set<string>();
  for (const [asking, row] of questions) {
    const key = row.join(" ");
    openGroup(db, resolutionProgram()).ask(asking, [{ key, row }]);
    for (const [relation, rows] of Object.entries(answersFrom(db))) {
      for (const one of rows) {
        seen.add(`${relation}(${one})`);
      }
    }
    closeIfFull(db, limit);
  }
  return [...seen].sort();
}

/**
 * One run over these facts, in which every question is a piece of work of
 * its own: its answers, what it depended on, and the facts as a cache
 * stores them. Each value counts as a file, so each is a key. With
 * `closing`, the rows of one question are gone when the next is asked.
 */
function runOver(
  facts: Array<[string, Tuple]>,
  questions: Array<[string, Tuple]>,
  closing: boolean,
) {
  const files = [...VALUES, ...MODULES];
  const ledger = new DependencyLedger(files);
  const db = new Database();
  observeDemand(db, ledger);
  const log = new FactLog(db, ledger);
  log.startJoined();
  for (const [relation, tuple] of facts) {
    db.add(relation, tuple);
  }
  log.endJoined();
  const work = questions.map(([asking, row]) => {
    const alone = fill(facts);
    ask(alone, asking, row.map(String));
    const charge = noDependencies();
    ledger.charging(charge, () => ask(db, asking, row.map(String)));
    if (closing) {
      closeGroup(db);
    }
    return { answers: JSON.stringify(answersFrom(alone)), charge };
  });
  return {
    log,
    stored: log.stored(files, new Map(), new Set()),
    work: work.map(({ answers: found, charge }) => ({
      answers: found,
      dependencies: ledger.store(charge),
    })),
  };
}

/**
 * Run these questions, each asked twice, without `added` and then with
 * it. Work whose answer changed must not be reused. Gives back how much
 * of the work that was.
 */
function askedAgainOnceAdded(
  without: Facts,
  added: Facts[number],
  asked: Facts,
  closing: boolean,
): number {
  const questions = [...asked, ...asked];
  const before = runOver(without, questions, closing);
  const after = runOver([...without, added], questions, closing);
  const changes = {
    files: new Set<number>(),
    values: after.log.changedValues(new Set(), before.stored),
    lookAgain: () => null,
  };
  const changed = before.work.filter(
    ({ answers: found }, at) => found !== after.work[at]?.answers,
  );
  for (const { dependencies } of changed) {
    expect(stillValid(dependencies, changes)).toBe(false);
  }
  return changed.length;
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

  it("answers the same when references and imports are stated as the rules look for them", () => {
    const program = resolutionProgram(undefined, STATED_LATE);
    let leftOut = 0;
    fc.assert(
      fc.property(arbFacts, (facts) => {
        const isLate = ([relation]: [string, Tuple]) =>
          STATED_LATE.includes(relation);
        const late = facts.filter(isLate);
        const db = fill(facts.filter((fact) => !isLate(fact)));
        db.stateLate({
          relations: new Set(STATED_LATE),
          state: (relation, column, value) =>
            late
              .filter(
                ([of, tuple]) => of === relation && tuple[column] === value,
              )
              .map(([, tuple]) => db.add(relation, tuple))
              .includes("added"),
        });
        evaluate(db, program.rules);

        expect(answersFrom(db)).toEqual(answers(facts, COMPLETE));
        const whole = fill(facts);
        leftOut += STATED_LATE.some((one) => db.size(one) < whole.size(one))
          ? 1
          : 0;
      }),
      { numRuns: 200, seed: PROPERTY_SEED },
    );
    expect(leftOut).toBeGreaterThan(20);
  });

  it("takes back the same relations with rows stated late", () => {
    const usual = resolutionProgram();
    const late = resolutionProgram(undefined, STATED_LATE);

    // Rows looked for are derived from the rules' own demand, and a group
    // that left them behind would leave more for the next one.
    const added = queryFacts(late).filter(
      (relation) => !queryFacts(usual).includes(relation),
    );
    expect(added.filter((relation) => !relation.startsWith("wanted:"))).toEqual(
      [],
    );
    expect(resolutionProgram(undefined, STATED_LATE)).toBe(late);
    expect(resolutionProgram()).toBe(usual);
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

  it("asks where a value leads without saying where it might", () => {
    // Saying so asked once for each pair of a value and an end, which was
    // most of the rows a large question derived. A rule written so that the
    // rewrite doesn't see the walk any more would bring those back.
    const arrivesIn: Readonly<Record<string, readonly number[]>> = {
      stepsTo: [1],
      hop: [1],
      nameHop: [1],
      reaches: [1],
      comesTo: [1],
      givesBack: [1],
      objectOf: [1],
      reachesUnder: [2, 3],
      comesToUnder: [2],
      objectOfUnder: [2],
    };
    const askedFromBothEnds = PROGRAM.demands.filter(
      ({ relation, bound }) =>
        bound[0] && arrivesIn[relation]?.some((column) => bound[column]),
    );
    expect(askedFromBothEnds).toEqual([]);
    const asked = new Set(PROGRAM.demands.map(({ relation }) => relation));
    for (const relation of Object.keys(arrivesIn)) {
      expect(asked, relation).toContain(relation);
    }
  });

  it("builds a language's program when somebody first reads its rules", () => {
    // The rewrite refuses this rule, so it says when the rewrite runs.
    const refused = rule(
      "stepsTo",
      [variable("x"), variable("y")],
      [
        lit("aliases", variable("x"), variable("y")),
        notLit("func", variable("x")),
      ],
    );

    const program = resolutionProgram([refused]);

    expect(() => program.rules).toThrow("its rule uses negation");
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

  it("doesn't let one question change what another finds", () => {
    // An answer stays after its question, so two questions can share one
    // only when both fill it by the same rules.
    const filledBy = new Map<string, Map<string, string[]>>();
    for (const { head, body } of COMPLETE) {
      const asked = body.filter(({ relation }) => ASKING.has(relation));
      expect(asked.length, head.relation).toBeLessThan(2);
      for (const question of asked) {
        const byQuestion =
          filledBy.get(head.relation) ?? new Map<string, string[]>();
        filledBy.set(head.relation, byQuestion);
        const rest = body.filter((literal) => literal !== question);
        byQuestion.set(question.relation, [
          ...(byQuestion.get(question.relation) ?? []),
          JSON.stringify([head.terms, question.terms, rest]),
        ]);
      }
    }
    for (const [answer, byQuestion] of filledBy) {
      const ways = [...byQuestion.values()].map((one) => one.sort().join());
      expect(new Set(ways).size, answer).toBe(1);
    }
  });

  it("gives a question in a group everything it derives alone, whatever it asks", () => {
    // What work depended on is read from the rows behind its questions, so
    // a row missing here is an edit that a later run doesn't notice.
    fc.assert(
      fc.property(arbAnyFacts, arbQuestions, (facts, questions) => {
        const shared = fill(facts);
        keepNotes(shared);
        for (const [asking, row] of questions) {
          ask(shared, asking, row);
        }
        for (const [asking, row] of questions) {
          const alone = fill(facts);
          keepNotes(alone);
          ask(alone, asking, row);
          expectAllRowsBehind(shared, asking, row, alone);
        }
      }),
      { numRuns: 150, seed: PROPERTY_SEED },
    );
  });

  it("gives a question asked again in a later group everything it derives alone", () => {
    // The answers are still there from the first time, and the rows behind
    // them have to be found all the same.
    fc.assert(
      fc.property(arbAnyFacts, arbQuestions, (facts, questions) => {
        const shared = fill(facts);
        keepNotes(shared);
        const askAll = () => {
          for (const [asking, row] of questions) {
            const group = openGroup(shared, resolutionProgram());
            group.ask(asking, [{ key: row.join(" "), row }]);
          }
        };
        askAll();
        closeGroup(shared);
        askAll();
        for (const [asking, row] of questions) {
          const alone = fill(facts);
          keepNotes(alone);
          ask(alone, asking, row);
          expectAllRowsBehind(shared, asking, row, alone);
        }
      }),
      { numRuns: 150, seed: PROPERTY_SEED },
    );
  });

  it("gives the same answers whether a group closes after every question, after some, or never", () => {
    let answered = 0;
    const closings = new Set<number>();
    fc.assert(
      fc.property(
        arbAnyFacts,
        arbQuestions,
        fc.integer({ min: 2, max: 200 }),
        (facts, questions, some) => {
          const [never = [], sometimes = [], everyTime = []] = [
            Number.POSITIVE_INFINITY,
            some,
            1,
          ].map((limit) => {
            const run = profileEvaluation(() =>
              answersSeen(facts, [...questions, ...questions], limit),
            );
            closings.add(run.profile.groups.closings);
            return run.result;
          });
          const asked = questions.map(([asking]) => asking);
          expect(sometimes).toEqual(rowsAllowed(everyTime, asked));
          expect(never).toEqual(rowsAllowed(sometimes, asked));
          answered += never.length;
        },
      ),
      { numRuns: 100, seed: PROPERTY_SEED },
    );
    expect(answered).toBeGreaterThan(100);
    expect(closings.size).toBeGreaterThan(3);
  });

  it("gives the same answers without the rules that need an empty relation, also when its first row comes between two questions", () => {
    let answered = 0;
    fc.assert(
      fc.property(
        arbAnyFacts,
        arbAnyFacts,
        arbQuestions,
        (early, late, questions) => {
          const fitted = fill(early);
          const whole = fill(early);
          // A database whose notes are kept runs every rule.
          keepNotes(whole);
          // The rounds would share a program, and it would soon leave nothing out.
          const ofThisRound = resolutionProgram([]);
          for (const [db, program] of [
            [fitted, ofThisRound],
            [whole, resolutionProgram()],
          ] as const) {
            const [last, ...before] = questions;
            for (const [asking, row] of before) {
              ask(db, asking, row, program);
            }
            for (const [relation, row] of late) {
              db.add(relation, row);
            }
            if (last !== undefined) {
              ask(db, ...last, program);
            }
          }
          expect(answersFrom(fitted)).toEqual(answersFrom(whole));
          answered += Object.values(answersFrom(whole)).flat().length;
        },
      ),
      // Each round builds two programs, which is most of its time.
      { numRuns: 60, seed: PROPERTY_SEED },
    );
    expect(answered).toBeGreaterThan(100);
  });

  it("tells a later run to ask again when a relation's first row changes the answer", () => {
    // A rule doesn't run while a relation it reads is empty, so the rows
    // behind the question have to lead to the keys that a first row mentions.
    let changed = 0;
    fc.assert(
      fc.property(arbFacts, fc.nat(), fc.boolean(), (facts, pick, closing) => {
        const asked = facts.filter(([relation]) => ASKING.has(relation));
        const stated = facts.filter(([relation]) => !ASKING.has(relation));
        const first = stated[pick % stated.length];
        if (first === undefined) {
          return;
        }
        const without = stated.filter(([relation]) => relation !== first[0]);
        changed += askedAgainOnceAdded(without, first, asked, closing);
      }),
      { numRuns: 1000, seed: PROPERTY_SEED },
    );
    expect(changed).toBeGreaterThan(10);
  });

  it("counts a column as names only where no fact has a key", () => {
    // A key that counted as a name would no longer be written down.
    const withNames = [...SOURCE_COLUMNS].flatMap(([relation, columns]) => {
      const kinds = columns.map((_, column) =>
        isNameColumn(relation, column) ? "name" : "key",
      );
      return kinds.includes("name") ? [`${relation}(${kinds.join(", ")})`] : [];
    });
    expect(withNames.sort()).toMatchInlineSnapshot(`
      [
        "associationConstructor(key, name)",
        "bindsArgumentsFrom(name, name)",
        "callArg(key, name, key)",
        "callKeywordArg(key, name, key)",
        "choosesNamedEntry(key, key, name)",
        "classCallback(key, key, name, key, key)",
        "classGivesBackOne(key, name)",
        "classSpelling(name, name)",
        "declaresAssociation(key, name, key)",
        "declaresDefault(key, name, key)",
        "declaresName(key, name)",
        "dispatchedName(name)",
        "entersAsSelf(key, name)",
        "exportsAs(key, name, key)",
        "exportsOver(key, name, key)",
        "extendsNamed(key, name)",
        "fieldCall(key, name, key, key)",
        "followedImplementation(key, name, key)",
        "givenFunction(key, name, key, key)",
        "givesBackOne(name, name)",
        "givesBackOneOfArgument(name, name, name)",
        "givesBackOneOfImport(key, name, name)",
        "hiddenMember(key, name, key)",
        "holdsProperty(key, name, key)",
        "imports(key, key, name)",
        "makesWhenCalled(key, name, key, name)",
        "paramNamed(key, name, key)",
        "paramOf(key, name, key)",
        "promotesFrom(key, name, key)",
        "reExports(key, name, key, name)",
        "readsEntry(key, key, name)",
        "readsProperty(key, key, name)",
        "returnsReceiver(name)",
        "runsForSubscript(name, key)",
        "runsReceiver(name)",
        "soleImplementation(key, name, key)",
        "storesProperty(key, name, key, key)",
        "suppliesParameter(key, name)",
        "unwrapsByName(key, name, name)",
        "unwrapsWhenCalled(key, name, name)",
      ]
    `);
  });

  it("tells a later run to ask again when any new row changes the answer", () => {
    let changed = 0;
    fc.assert(
      fc.property(
        arbFewFacts,
        // A function's calls are found by name, so `callersOf` notes a
        // lookup, and the rows behind the question don't have to say enough.
        arbQuestions.map((questions) =>
          questions.filter(([asking]) => asking !== CALLERS_QUESTION),
        ),
        fc.nat(),
        fc.boolean(),
        (facts, questions, pick, closing) => {
          // A row of names alone comes from a pack, and a run with other
          // packs doesn't read this cache.
          const withKeys = facts.filter(([relation, row]) =>
            row.some((_, column) => !isNameColumn(relation, column)),
          );
          const added = withKeys[pick % withKeys.length];
          if (added === undefined) {
            return;
          }
          const without = facts.filter(
            (one) => JSON.stringify(one) !== JSON.stringify(added),
          );
          changed += askedAgainOnceAdded(without, added, questions, closing);
        },
      ),
      { numRuns: 1000, seed: PROPERTY_SEED },
    );
    expect(changed).toBeGreaterThan(10);
  });

  // The value in the middle is in no row the question derives while the
  // second fact about it is missing.
  it.each<[string, Facts, Facts[number], Facts[number]]>([
    [
      "an import of the object a member is read off",
      [["readsProperty", ["d", "b", "n"]]],
      ["imports", ["b", "lib", "*"]],
      ["wantedCallOrigin", ["d"]],
    ],
    [
      "that a nested function runs inline",
      [
        ["containsFn", ["d", "a"]],
        ["makesCall", ["a", "a"]],
      ],
      ["inlineFn", ["a"]],
      ["wantedReach", ["d"]],
    ],
    [
      "that a nested function whose call has another key runs inline",
      [
        ["containsFn", ["d", "f"]],
        ["makesCall", ["f", "a"]],
      ],
      ["inlineFn", ["f"]],
      ["wantedReach", ["d"]],
    ],
  ])("asks again once a file states %s", (_, facts, added, question) => {
    const beside: Facts = [
      ["imports", ["c", "app", "n"]],
      ["inlineFn", ["c"]],
    ];
    expect(askedAgainOnceAdded(facts, added, [question], false)).toBe(2);
    expect(
      askedAgainOnceAdded([...facts, ...beside], added, [question], true),
    ).toBe(2);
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
