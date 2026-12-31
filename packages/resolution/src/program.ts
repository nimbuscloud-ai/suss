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
  derivedUnasked,
  deriveOnDemand,
  liveRules,
  rowBudget,
  settledBefore,
  tupleKey,
} from "@suss/datalog";

import {
  ANSWER_RELATIONS,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
} from "./index.js";
import { once } from "./once.js";
import { closeIfFull, openGroup, type Question } from "./questionGroup.js";

import type { Database, FactColumn, OnDemandRules, Rule } from "@suss/datalog";
import type { DependencyLedger } from "./dependencyLedger.js";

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
  "wantedReach",
  "wantedWrittenFunctions",
  "wantedClassBody",
  "wantedElementsRun",
  "wantedMethodSet",
  "wantedFieldInterfaces",
  "wantedPassed",
  "wantedArrivals",
  "wantedCallers",
  "wantedCalleeCheck",
  "wantedPassedCallee",
  "wantedOverridden",
];

/**
 * Where a fact has the name of a member or the position of an argument.
 * The rules join every other name and position to one of these. A ledger
 * only keeps keys, so a question doesn't write down a name it looked for.
 */
export const NAME_COLUMNS: readonly FactColumn[] = [
  ["readsProperty", 2],
  ["holdsProperty", 1],
  ["exportsAs", 1],
  ["callArg", 1],
  ["callKeywordArg", 1],
];

/**
 * Relations the rules derive in full whose rows go with the questions
 * that led to them. A rule joins the forwards a question derives against
 * every row in here, and the rows of every chain ever asked about would
 * add nothing to that but reading.
 */
export const QUESTION_SCOPED_RELATIONS: readonly string[] = [
  "callOriginImportAsked",
];

const NO_LANGUAGE_RULES: readonly Rule[] = [];

const NOTHING_LATE: readonly string[] = [];

/** The program built for each language, by the relations it has stated late. */
const programs = new WeakMap<readonly Rule[], Map<string, OnDemandRules>>();

/**
 * A relation that is cleared with a group of questions has to come from
 * a question. A resumed evaluation derives only from facts added since,
 * so a row the rules derive from facts read from source alone comes back
 * only while those facts are new. The group that first read a file would
 * see it, and every later group would go without. DESIGN.md's section on
 * changing a rule shows the rule body that does this.
 */
function refuseClearedRowsFromSource(program: OnDemandRules): void {
  const unasked = derivedUnasked(program.rules, new Set(ASKING_RELATIONS));
  const derived = queryFacts(program).filter((one) => unasked.has(one));
  if (derived.length === 0) {
    return;
  }
  throw new Error(
    `These relations are cleared with every group of questions but derived from facts read from source alone, so a group after the first would not see them: ${derived.join(", ")}. ` +
      "Put the literal a question fills first in the rule that passes the demand on.",
  );
}

/**
 * The shared rules, whatever the language states of its own, and the
 * questions, rewritten so a relation is derived only where a question
 * reaches it. Built once per language and kept, because the rewrite
 * does not depend on the facts. Nothing is built until somebody reads
 * the rules, so a run that asks no question doesn't pay for them.
 *
 * The questions under an allocation site are in it too, although few
 * callers ask one. A second program for those would derive the same rows
 * again, and each program would lose its place whenever the other ran.
 * `statedLate` is for a database with `stateLate`.
 */
export function resolutionProgram(
  languageRules: readonly Rule[] = NO_LANGUAGE_RULES,
  statedLate: readonly string[] = NOTHING_LATE,
): OnDemandRules {
  const ofLanguage = programs.get(languageRules) ?? new Map();
  programs.set(languageRules, ofLanguage);
  const late = tupleKey(statedLate);
  const built = ofLanguage.get(late);
  if (built !== undefined) {
    return built;
  }
  const rules = [
    ...RESOLUTION_RULES,
    ...languageRules,
    ...RESOLUTION_QUESTIONS,
  ];
  const program = builtWhenRead(() => rewritten(rules, statedLate));
  writtenAs.set(program, { rules, statedLate });
  ofLanguage.set(late, program);
  return program;
}

function builtWhenRead(build: () => OnDemandRules): OnDemandRules {
  const built = once(build);
  return {
    get rules() {
      return built().rules;
    },
    get demandDriven() {
      return built().demandDriven;
    },
    get demands() {
      return built().demands;
    },
  };
}

function rewritten(
  rules: Rule[],
  statedLate: readonly string[],
): OnDemandRules {
  const heads = new Set(rules.map(({ head }) => head.relation));
  const program = deriveOnDemand(
    rules,
    ANSWER_RELATIONS.filter((one) => heads.has(one)),
    statedLate,
  );
  refuseClearedRowsFromSource(program);
  return program;
}

/** What each program was rewritten from. */
const writtenAs = new WeakMap<
  OnDemandRules,
  { rules: Rule[]; statedLate: readonly string[] }
>();

/** A program without the rules that need a relation that has no rows. */
export interface FittedProgram {
  readonly program: OnDemandRules;
  /** The relations it takes to be empty. */
  readonly empty: readonly string[];
}

/** The last one built from each program. */
const fitted = new WeakMap<OnDemandRules, FittedProgram>();

/**
 * From how many rows on a database gets a program of its own. Building one
 * takes about 20 ms. On generated facts, the rules it leaves out would have
 * cost more than that somewhere between 10,000 and 20,000 rows.
 */
export const ROWS_WORTH_A_PROGRAM = 10_000;

function rowsIn(db: Database): number {
  return db.relations.reduce((total, { tuples }) => total + tuples.length, 0);
}

/**
 * The relations that can get their first row once questions are asked: the
 * questions, and what this package states from an answer. The rules that
 * read them always stay in, so one program lasts the whole run.
 */
const FILLED_LATER: ReadonlySet<string> = new Set([
  ...ASKING_RELATIONS,
  "followedImplementation",
  "followsEveryImplementation",
  "givenFunction",
  "handedIn",
  "hiddenMember",
  "promotesFrom",
  "soleImplementation",
]);

/**
 * The program for the facts `db` has now. No language states every
 * relation the shared rules read. Go has no keyword arguments, for
 * example, and a rule that ends in one would still have every call of a
 * function looked up first.
 *
 * Building one takes longer than all the questions about a small database,
 * so small ones share a program. That one leaves out only what is empty in
 * each of them, which is less every time, so a large one gets its own.
 */
export function fittedTo(db: Database, program: OnDemandRules): FittedProgram {
  const source = writtenAs.get(program);
  if (source === undefined) {
    return { program, empty: [] };
  }
  const last = fitted.get(program);
  const shares = last !== undefined && rowsIn(db) < ROWS_WORTH_A_PROGRAM;
  if (shares && last.empty.every((relation) => isEmpty(db, relation))) {
    return last;
  }
  const leftOut = shares ? new Set(last.empty) : null;
  const { live, empty } = liveRules(
    source.rules,
    (relation) =>
      FILLED_LATER.has(relation) ||
      leftOut?.has(relation) === false ||
      !isEmpty(db, relation),
  );
  if (last !== undefined && tupleKey(last.empty) === tupleKey(empty)) {
    return last;
  }
  const built = {
    program: rewritten([...live], source.statedLate),
    empty,
  };
  fitted.set(program, built);
  return built;
}

/** Whether a relation has no rows, and isn't one whose rows are stated once somebody looks for them. */
export function isEmpty(db: Database, relation: string): boolean {
  return (
    db.facts(relation).length === 0 && db.late?.relations.has(relation) !== true
  );
}

/**
 * The relations whose rows go when a group of questions closes: the
 * questions, and every relation derived under one.
 */
export function queryFacts(program: OnDemandRules): readonly string[] {
  const known = queryFactsByRules.get(program.rules);
  if (known !== undefined) {
    return known;
  }
  const cleared = [
    ...program.demandDriven,
    ...ASKING_RELATIONS,
    ...QUESTION_SCOPED_RELATIONS,
  ];
  const all = [...new Set([...cleared, ...filledAndRead(program, cleared)])];
  queryFactsByRules.set(program.rules, all);
  return all;
}

const queryFactsByRules = new WeakMap<Rule[], readonly string[]>();

/**
 * The relations a question fills that another rule reads, so they have to
 * be cleared too, and only what no rule reads stays. Asked again, the
 * question derives a kept row a second time, which is no change, so
 * nothing it led to is derived or noted again. A chain kept from the
 * first ask would leave the demand at its end cleared for good, the
 * answer would miss every fact read since, and the work that asked again
 * would not be charged for the rest of the chain.
 */
function filledAndRead(
  program: OnDemandRules,
  cleared: readonly string[],
): string[] {
  const fromQuestion = relationsDerivedFrom(program.rules, cleared);
  return program.rules
    .flatMap(({ body }) => body.map(({ relation }) => relation))
    .filter((relation) => fromQuestion.has(relation));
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

/** Whoever observes `db`, for work whose charges somebody else takes on later. */
export function observerOf(db: Database): DependencyLedger | undefined {
  return observersByDb.get(db);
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

/** Mark these as asked, and split off the ones that already were. */
function splitByAsked(
  db: Database,
  asking: string,
  questions: readonly Question[],
): { fresh: Question[]; again: Question[] } {
  const asked = askedOf(db, asking);
  const fresh = questions.filter(({ key }) => !asked.has(key));
  const again = questions.filter(({ key }) => asked.has(key));
  for (const { key } of fresh) {
    asked.add(key);
  }
  return { fresh, again };
}

/**
 * Ask about these values, and derive their answers.
 *
 * Asking about everything in a project costs seconds on a large one and
 * settles questions nobody has, so a caller lists the keys it needs. The
 * answers stay in the database. The rows that led to them stay for the
 * next questions, until there are too many. What has already been asked
 * is remembered, so asking twice costs nothing. That wants every fact in
 * the database before the first question, which is how each adapter reads
 * a project.
 */
export function askResolution(
  db: Database,
  keys: Iterable<string>,
  asking = "wanted",
  program: OnDemandRules = resolutionProgram(),
): void {
  askAbout(
    db,
    [...keys].map((key) => ({ key, row: [key] })),
    asking,
    program,
  );
}

/** `askResolution` for a question that takes more than one column to ask. */
export function askResolutionRows(
  db: Database,
  rows: readonly (readonly string[])[],
  asking: string,
  program: OnDemandRules = resolutionProgram(),
): void {
  askAbout(
    db,
    rows.map((row) => ({ key: tupleKey(row), row })),
    asking,
    program,
  );
}

function askAbout(
  db: Database,
  questions: readonly Question[],
  asking: string,
  program: OnDemandRules,
): void {
  const observer = observersByDb.get(db);
  const { fresh, again } = splitByAsked(db, asking, questions);
  const needed = [...fresh, ...(observer?.askedAgain(asking, again) ?? [])];
  if (needed.length === 0) {
    return;
  }
  openGroup(db, program, observer).ask(asking, needed);
  closeIfFull(db);
}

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
  program: OnDemandRules = resolutionProgram(),
  questionBudget: number = UNDER_QUESTION_ROW_BUDGET,
  runBudget: number = UNDER_RUN_ROW_BUDGET,
): UnderOutcome {
  const asking = "wantedUnder";
  const observer = observersByDb.get(db);
  const { fresh, again } = splitByAsked(
    db,
    asking,
    [...pairs].map(([node, site]) => ({
      key: tupleKey([node, site]),
      row: [node, site],
    })),
  );
  // These were answered within the budget before, and a run that has no
  // ledger never asks them again, so what they read isn't counted.
  const uncharged = observer?.askedAgain(asking, again) ?? [];
  if (uncharged.length > 0) {
    openGroup(db, program, observer).ask(asking, uncharged);
  }
  const outcome =
    fresh.length === 0
      ? "answered"
      : askWithinBudget(db, asking, fresh, program, questionBudget, runBudget);
  closeIfFull(db);
  return outcome;
}

function askWithinBudget(
  db: Database,
  asking: string,
  fresh: readonly Question[],
  program: OnDemandRules,
  questionBudget: number,
  runBudget: number,
): UnderOutcome {
  const observer = observersByDb.get(db);
  const spend = spendOf(db);
  spend.asked += 1;
  // Nothing is added to the database when the run is out, so there is
  // nothing to take back and the question costs a comparison.
  if (spend.rows >= runBudget) {
    spend.skipped += 1;
    chargeQuestion("skipped");
    observer?.gaveUp(asking, fresh);
    return "abandoned";
  }
  const group = openGroup(db, program, observer);
  const resumeFromBefore = settledBefore(db);
  const budget = rowBudget(questionBudget);
  try {
    group.ask(asking, fresh, budget);
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) {
      throw error;
    }
    spend.rows += error.examined;
    spend.abandoned += 1;
    chargeQuestion("abandoned");
    db.retract(
      asking,
      fresh.map(({ row }) => row),
    );
    resumeFromBefore();
    observer?.gaveUp(asking, fresh);
    chargeAbandoned(
      fresh.map(({ row }) => row.join(" under ")).join(", "),
      error.examined,
    );
    return "abandoned";
  }
  spend.rows += budget.examined;
  chargeQuestion();
  return "answered";
}
