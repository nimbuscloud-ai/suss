/**
 * The rules an adapter evaluates, and how a question is put to them.
 *
 * A demand-rewritten rule set is named by its shape, so two adapters
 * that build the same array share one evaluation state and clearing
 * under one of them resets the other. Every adapter builds its program
 * here instead, and a language that states rules of its own gets one
 * program of its own to pass around.
 */

import {
  BudgetExhausted,
  chargeAbandoned,
  chargeQuestion,
  clearRelations,
  deriveOnDemand,
  evaluate,
  rowBudget,
  tupleKey,
} from "@suss/datalog";

import {
  ANSWER_RELATIONS,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
  UNDER_ANSWER_RELATIONS,
} from "./index.js";
import { namesLookedUp, recordingJoins } from "./joinedValues.js";

import type { Database, OnDemandRules, Rule, Tuple } from "@suss/datalog";
import type { DependencyLedger } from "./dependencyLedger.js";
import type { RecordingProgram } from "./joinedValues.js";

/**
 * The facts that say somebody is asking. Each seeds one family of
 * questions, and none of them is derived, so these are what a caller
 * adds and what it takes back once it has read the answer.
 */
export const ASKING_RELATIONS: readonly string[] = [
  "wanted",
  "wantedWritten",
  "wantedUnder",
  "wantedSites",
  "wantedParameters",
  "wantedEnvObject",
  "wantedStreamObject",
  "wantedHandedObject",
  "wantedExitSink",
  "wantedDispatch",
  "wantedOrigin",
  "wantedNameOrigin",
  "wantedCallOrigin",
  "wantedExportsOf",
  "wantedSubject",
  "wantedAnchor",
  "wantedAncestry",
  "wantedType",
  "wantedUses",
  "wantedHolders",
  "wantedSource",
  "wantedInputRead",
  "wantedMembers",
  "wantedCallsRun",
  "wantedCallsLeadingTo",
  "wantedClassBody",
  "wantedElementsRun",
  "wantedPassed",
];

/**
 * Relations the rules derive that keep one question's rows only. Each
 * is taken back with the question, so a rule joining one reads what
 * this question found instead of what every earlier question left.
 * The forwards a question derives are new to it each time, and joined
 * against every chain ever asked they reread rows that add nothing.
 */
export const QUESTION_SCOPED_RELATIONS: readonly string[] = [
  "callOriginImportAsked",
];

const NO_LANGUAGE_RULES: readonly Rule[] = [];

const programs = new WeakMap<readonly Rule[], OnDemandRules>();
const underPrograms = new WeakMap<readonly Rule[], OnDemandRules>();

// Read when a program is built rather than when this module loads,
// since the module it comes from re-exports this one.
const contextFreeAnswers = (): readonly string[] =>
  ANSWER_RELATIONS.filter(
    (relation) => !UNDER_ANSWER_RELATIONS.includes(relation),
  );

function builtProgram(
  languageRules: readonly Rule[],
  cache: WeakMap<readonly Rule[], OnDemandRules>,
  complete: readonly string[],
): OnDemandRules {
  const built = cache.get(languageRules);
  if (built !== undefined) {
    return built;
  }
  const rules = [
    ...RESOLUTION_RULES,
    ...languageRules,
    ...RESOLUTION_QUESTIONS,
  ];
  const program =
    process.env.SUSS_RESOLUTION_ON_DEMAND === "0"
      ? { rules, demandDriven: [], demands: [] }
      : deriveOnDemand(rules, complete);
  refuseClearedRowsFromSource(program);
  cache.set(languageRules, program);
  return program;
}

/**
 * A relation a question takes back has to come from the question.
 * Clearing drops its rows after every question, and a resumed
 * evaluation derives only from facts added since, so a row the rules
 * derive from facts read from source alone comes back only while those
 * facts are new. The question that first read a file would see it, and
 * every later question would go without. DESIGN.md's section on
 * changing a rule shows the rule body that does this.
 */
function refuseClearedRowsFromSource(program: OnDemandRules): void {
  const derived = clearedRelationsFromSource(program);
  if (derived.length === 0) {
    return;
  }
  throw new Error(
    `These relations are cleared after every question but derived from facts read from source alone, so a question after the first would not see them: ${derived.join(", ")}. ` +
      "Put the literal a question fills first in the rule that passes the demand on.",
  );
}

/** The relations a question takes back that the rules can derive with no question asked. */
function clearedRelationsFromSource(program: OnDemandRules): string[] {
  const asking = new Set(ASKING_RELATIONS);
  const derived = new Set(program.rules.map((one) => one.head.relation));
  const fromSource = new Set<string>();
  const readFromSource = (relation: string): boolean =>
    fromSource.has(relation) ||
    (!derived.has(relation) && !asking.has(relation));
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of program.rules) {
      if (
        !fromSource.has(one.head.relation) &&
        one.body.every((literal) => readFromSource(literal.relation))
      ) {
        fromSource.add(one.head.relation);
        grew = true;
      }
    }
  }
  return queryFacts(program).filter((relation) => fromSource.has(relation));
}

/**
 * The shared rules, whatever the language states of its own, and the
 * questions, rewritten so a relation is derived only where a question
 * reaches it. Built once per language and kept, because the rewrite
 * does not depend on the facts.
 *
 * The questions asked under an allocation site are left out, which
 * drops every rule behind them, so a caller that never mentions a
 * context pays nothing for the second closure.
 *
 * `SUSS_RESOLUTION_ON_DEMAND=0` runs the same rules unrestricted. Both
 * settings give the same answers; they differ in how much never gets
 * derived at all.
 */
export function resolutionProgram(
  languageRules: readonly Rule[] = NO_LANGUAGE_RULES,
): OnDemandRules {
  return builtProgram(languageRules, programs, contextFreeAnswers());
}

/**
 * The same rules with the three questions under an allocation site
 * added, which is what `askResolutionUnder` evaluates.
 *
 * Running both programs over one database costs the context-free one
 * its resume state, so a caller with many context-free questions and a
 * few under a site is better off asking the context-free ones first.
 */
export function resolutionUnderProgram(
  languageRules: readonly Rule[] = NO_LANGUAGE_RULES,
): OnDemandRules {
  return builtProgram(languageRules, underPrograms, ANSWER_RELATIONS);
}

/**
 * What a caller takes back once it has read an answer: the question and
 * every relation derived under it. Empty when nothing is demand-driven,
 * since then the answers themselves are what clearing would remove.
 */
export function queryFacts(program: OnDemandRules): readonly string[] {
  if (program.demandDriven.length === 0) {
    return [];
  }
  const known = queryFactsByProgram.get(program);
  if (known !== undefined) {
    return known;
  }
  const cleared = [
    ...program.demandDriven,
    ...ASKING_RELATIONS,
    ...QUESTION_SCOPED_RELATIONS,
  ];
  const all = [...cleared, ...keptRowsFeedingCleared(program, cleared)];
  queryFactsByProgram.set(program, all);
  return all;
}

const queryFactsByProgram = new WeakMap<OnDemandRules, readonly string[]>();

/**
 * The relations a question fills that a relation cleared with it reads,
 * so they have to be cleared too. Asked again, the question derives a
 * kept row a second time, which is no change, so nothing it led to
 * before the clear is derived again. A chain kept from the first ask
 * would leave the demand at its end cleared for good, and the answer
 * would miss every fact read since.
 */
function keptRowsFeedingCleared(
  program: OnDemandRules,
  cleared: readonly string[],
): string[] {
  const fromQuestion = relationsDerivedFrom(program.rules, cleared);
  const scoped = new Set(cleared);
  const added: string[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of program.rules) {
      if (!scoped.has(one.head.relation)) {
        continue;
      }
      for (const literal of one.body) {
        if (
          fromQuestion.has(literal.relation) &&
          !scoped.has(literal.relation)
        ) {
          scoped.add(literal.relation);
          added.push(literal.relation);
          grew = true;
        }
      }
    }
  }
  return added;
}

/** Every relation the rules derive, at any distance, from one of `seeds`. */
function relationsDerivedFrom(
  rules: readonly Rule[],
  seeds: readonly string[],
): Set<string> {
  const reached = new Set(seeds);
  const derived = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of rules) {
      if (
        !derived.has(one.head.relation) &&
        one.body.some((literal) => reached.has(literal.relation))
      ) {
        reached.add(one.head.relation);
        derived.add(one.head.relation);
        grew = true;
      }
    }
  }
  return derived;
}

// A cache's ledger, which keeps an answer until something behind it
// changes, is the one observer. Typing it as the class lets a reader
// follow each call into the ledger.
const observersByDb = new WeakMap<Database, DependencyLedger>();

/** Tell whoever observes `db` that work read what `key` refers to around the rules. */
export function noteKeyRead(db: Database, key: string): void {
  observersByDb.get(db)?.readKey(key);
}

/** Tell whoever observes `db` that work read the facts stated for `key` without asking a question about it. */
export function noteFactsRead(db: Database, key: string): void {
  observersByDb.get(db)?.touchKey(key);
}

/** Tell whoever observes `db` about a lookup in an index built over every file. */
export function noteLookup(db: Database, id: string, found: string): void {
  observersByDb.get(db)?.looked(id, found);
}

/** Lookups of a path among the run's files start with this. */
export const FILE_LOOKUP = "file ";

/**
 * Tell whoever observes `db` that work looked a path up among the run's
 * files and found nothing there, so a later run looks again once a file
 * at that path joins. A file it found is charged when the work reads it.
 */
export function noteFileMissing(db: Database, file: string): void {
  noteLookup(db, `${FILE_LOOKUP}${file}`, "");
}

/** Whether anybody observes `db`, for a lookup whose description costs something to build. */
export function isObserved(db: Database): boolean {
  return observersByDb.has(db);
}

/**
 * Tell `observer` about every question put to `db` until the returned
 * function is called. One observer per database; a second replaces the
 * first.
 */
export function observeDemand(
  db: Database,
  observer: DependencyLedger,
): () => void {
  observersByDb.set(db, observer);
  return () => {
    if (observersByDb.get(db) === observer) {
      observersByDb.delete(db);
    }
  };
}

const completeByProgram = new WeakMap<OnDemandRules, readonly string[]>();

/**
 * The relations a program derives in full. They keep their rows between
 * questions, so what one question added is read from the rows past the
 * count taken before it.
 */
function completeRelations(program: OnDemandRules): readonly string[] {
  const known = completeByProgram.get(program);
  if (known !== undefined) {
    return known;
  }
  const driven = new Set(program.demandDriven);
  const complete = [
    ...new Set(program.rules.map((one) => one.head.relation)),
  ].filter((relation) => !driven.has(relation));
  completeByProgram.set(program, complete);
  return complete;
}

/** How many rows each complete relation has, before a question adds to them. */
function rowCounts(
  db: Database,
  relations: readonly string[],
): readonly number[] {
  return relations.map((relation) => db.size(relation));
}

function addStrings(into: Set<string>, rows: readonly Tuple[]): void {
  for (const row of rows) {
    for (const atom of row) {
      if (typeof atom === "string") {
        into.add(atom);
      }
    }
  }
}

/**
 * Every value one evaluation touched: the rows of each relation the
 * question derived only for itself, read before they are cleared, and the
 * rows it added to the relations whose rows stay between questions.
 */
function valuesTouched(
  db: Database,
  program: OnDemandRules,
  countsBefore: readonly number[],
): Set<string> {
  const values = new Set<string>();
  for (const relation of queryFacts(program)) {
    addStrings(values, db.facts(relation));
  }
  if (program.demandDriven.length === 0) {
    for (const relation of ASKING_RELATIONS) {
      addStrings(values, db.facts(relation));
    }
  }
  completeRelations(program).forEach((relation, at) => {
    addStrings(values, db.facts(relation).slice(countsBefore[at] ?? 0));
  });
  return values;
}

/** The program to evaluate for this caller, which also derives what it joined on when somebody observes the database. */
function observedProgram(
  program: OnDemandRules,
  observer: DependencyLedger | undefined,
): RecordingProgram {
  return observer === undefined
    ? { program, added: NOTHING_ADDED, lookups: [] }
    : recordingJoins(program, ASKING_RELATIONS);
}

const NOTHING_ADDED: ReadonlySet<string> = new Set();

/** Which keys have been asked about under which relation, per database. */
const askedByDb = new WeakMap<Database, Map<string, Set<string>>>();

function askedOf(db: Database, asking: string): Set<string> {
  let byRelation = askedByDb.get(db);
  if (byRelation === undefined) {
    byRelation = new Map();
    askedByDb.set(db, byRelation);
  }
  let asked = byRelation.get(asking);
  if (asked === undefined) {
    asked = new Set();
    byRelation.set(asking, asked);
  }
  return asked;
}

/**
 * Ask about these values, derive, and take the question back.
 *
 * Asking about everything in a project costs seconds on a large one and
 * settles questions nobody has, so a caller lists the keys it needs. The
 * answers stay in the database; the question and the chain that settled
 * it go, so the next question does not derive over every question asked
 * before it. What has already been asked is remembered, so asking twice
 * costs nothing. That wants every fact in the database before the first
 * question, which is how each adapter reads a project.
 */
export function askResolution(
  db: Database,
  keys: Iterable<string>,
  asking = "wanted",
  given: OnDemandRules = resolutionProgram(),
): void {
  const asked = askedOf(db, asking);
  const all = [...keys];
  const fresh = all.filter((key) => !asked.has(key));
  const observer = observersByDb.get(db);
  const { program, lookups } = observedProgram(given, observer);
  if (observer !== undefined && fresh.length < all.length) {
    observer.reasked(
      asking,
      all.filter((key) => asked.has(key)),
    );
  }
  if (fresh.length === 0) {
    return;
  }
  for (const key of fresh) {
    asked.add(key);
    db.add(asking, [key]);
  }
  const complete = observer === undefined ? [] : completeRelations(program);
  const countsBefore = rowCounts(db, complete);
  evaluate(db, program.rules);
  observer?.evaluated(
    asking,
    fresh,
    valuesTouched(db, program, countsBefore),
    namesLookedUp(db, lookups),
  );
  const forget = queryFacts(program);
  if (forget.length > 0) {
    clearRelations(db, program.rules, forget);
  }
}

/** Which value-and-site pairs have been asked about, per database. */
const askedUnderByDb = new WeakMap<Database, Set<string>>();

/**
 * How many rows the joins may read for one question under a site.
 *
 * The biggest question a project could answer read 200k rows on the
 * largest public corpus target and 600k on the regression fixtures. A
 * question that cannot be answered walks every node under every context
 * and reads that much per rule, round after round, without settling.
 * The gap is wide enough for thirty times the biggest healthy question,
 * which is a few seconds before the walk is given up on.
 */
export const UNDER_QUESTION_ROW_BUDGET = 20_000_000;

/**
 * How many rows the joins may read for every under-question a run asks,
 * together.
 *
 * The per-question budget stops one question walking forever. It says
 * nothing about how many questions a project asks, and a value read
 * under every site of a class built in seventy places is seventy
 * questions, each a fixpoint of its own. Twenty of those at the
 * per-question limit is seven minutes, which is a hang however well
 * each behaved on its own.
 *
 * This is two runaway questions' worth, or sixty-six of the biggest
 * one measured. Past it a run keeps the context-free answer.
 */
export const UNDER_RUN_ROW_BUDGET = 40_000_000;

/** Whether a question was worked through, or given up on a budget. */
export type UnderOutcome = "answered" | "abandoned";

/** What the under-questions of one run have cost it so far. */
interface UnderSpend {
  rows: number;
  asked: number;
  abandoned: number;
  skipped: number;
}

const spentUnderByDb = new WeakMap<Database, UnderSpend>();

function spendOf(db: Database): UnderSpend {
  let spend = spentUnderByDb.get(db);
  if (spend === undefined) {
    spend = { rows: 0, asked: 0, abandoned: 0, skipped: 0 };
    spentUnderByDb.set(db, spend);
  }
  return spend;
}

/**
 * What the under-questions of this database have cost, for a caller
 * reporting on a run.
 */
export function underQuestionSpend(db: Database): Readonly<UnderSpend> {
  return { ...spendOf(db) };
}

/**
 * `askResolution` for a value read under one allocation site. Each pair
 * is a question of its own, so asking about a value under two sites is
 * two rows, and asking the same pair twice costs nothing.
 *
 * A question that runs past `questionBudget`, or one asked after the
 * run has spent `runBudget` on questions before it, is abandoned: the
 * rows it added come back out, the answer relations stay as empty as
 * they were, and the caller is told so it can keep the context-free
 * answer instead. The pair stays marked as asked either way, so nobody
 * pays for it twice.
 */
export function askResolutionUnder(
  db: Database,
  pairs: Iterable<readonly [string, string]>,
  given: OnDemandRules = resolutionUnderProgram(),
  questionBudget: number = UNDER_QUESTION_ROW_BUDGET,
  runBudget: number = UNDER_RUN_ROW_BUDGET,
): UnderOutcome {
  let asked = askedUnderByDb.get(db);
  if (asked === undefined) {
    asked = new Set();
    askedUnderByDb.set(db, asked);
  }
  const all = [...pairs].map((pair) => ({ pair, key: tupleKey([...pair]) }));
  const fresh = all.filter(({ key }) => !asked.has(key));
  const observer = observersByDb.get(db);
  const { program, added, lookups } = observedProgram(given, observer);
  if (observer !== undefined && fresh.length < all.length) {
    observer.reasked(
      "wantedUnder",
      all.filter(({ key }) => asked.has(key)).map(({ key }) => key),
    );
  }
  if (fresh.length === 0) {
    return "answered";
  }
  const spend = spendOf(db);
  for (const { key } of fresh) {
    asked.add(key);
  }
  spend.asked += 1;
  // Nothing is added to the database when the run is out, so there is
  // nothing to take back and the question costs a comparison.
  if (spend.rows >= runBudget) {
    spend.skipped += 1;
    chargeQuestion("skipped");
    observer?.evaluated(
      "wantedUnder",
      fresh.map(({ key }) => key),
      new Set(),
    );
    return "abandoned";
  }
  for (const { pair } of fresh) {
    db.add("wantedUnder", [pair[0], pair[1]]);
  }
  const forget = queryFacts(program);
  const complete = observer === undefined ? [] : completeRelations(program);
  const countsBefore = rowCounts(db, complete);
  const clearDerived = (): void => {
    observer?.evaluated(
      "wantedUnder",
      fresh.map(({ key }) => key),
      valuesTouched(db, program, countsBefore),
      namesLookedUp(db, lookups),
    );
    if (forget.length > 0) {
      clearRelations(db, program.rules, forget);
    }
  };

  // A cached run and an uncached one have to run out at the same row.
  const budget = rowBudget(questionBudget, added);
  try {
    evaluate(db, program.rules, undefined, budget);
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) {
      throw error;
    }
    spend.rows += error.examined;
    spend.abandoned += 1;
    chargeQuestion("abandoned");
    // Clearing covers these when the rules are demand-driven, and this
    // covers them when they are not.
    db.retract(
      "wantedUnder",
      fresh.map(({ pair }) => [pair[0], pair[1]]),
    );
    clearDerived();
    chargeAbandoned(
      fresh.map(({ pair }) => `${pair[0]} under ${pair[1]}`).join(", "),
      error.examined,
    );
    return "abandoned";
  }
  spend.rows += budget.examined;
  chargeQuestion();
  clearDerived();
  return "answered";
}
