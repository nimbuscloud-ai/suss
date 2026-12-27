/**
 * The one reader for an answer the rules derived, such as `wantedResolves`
 * or `wantedIsWrittenAs`. Adapters and the readers in this package read
 * every answer through it, so a policy is applied in one place and a new
 * policy is one edit.
 *
 * A placeholder write, `client = None` before a guard fills it in, is set
 * aside when the key has another answer. A member a subclass overrides is
 * set aside when the key reads it through that subclass; the demand
 * rewrite refuses negation, so that happens here rather than in a rule.
 * Of several writes that build the same thing, the last one counts.
 * A written-as question also sets aside a key's match against itself,
 * since a call is written as itself. A function does come to itself, so
 * the other questions keep that row. A call is written as nothing when
 * one of its function's returns settles on nothing, and so is a value
 * that comes through a parameter some caller passes such a thing, or
 * through a name or a property written with one. DESIGN.md has the detail.
 */

import { answersIn, answersUnderSite } from "./answerRows.js";
import { GIVEN_ANSWER, KNOWN, PLACES_ANSWER } from "./mayBeGiven.js";

import type { Database } from "@suss/datalog";

/** Where the rules list, for a read asked about, the members a nearer declaration overrides. */
export interface OverrideRelations {
  /** `[read, object, member]`: the object contains a member overriding this one. */
  readonly overridden: string;
  /** `[read, object, member]`: every member the read finds on each object. */
  readonly found: string;
}

/** The relations a plain `wanted` question fills. */
export const WANTED_OVERRIDES: OverrideRelations = {
  overridden: "wantedReadsOverridden",
  found: "wantedReadsMemberOn",
};

/**
 * Every answer `key` has in a `[key, answer]` relation, one file after
 * another, with placeholders and overridden members set aside. The
 * read goes through the relation's index on the key, so a caller asking
 * about one key pays for that key's rows and nothing else.
 */
export function answersFor(
  db: Database,
  relation: string,
  key: string,
  overrides: OverrideRelations = WANTED_OVERRIDES,
): string[] {
  return settle(db, key, answersIn(db, relation, key), overrides);
}

/**
 * Where the written-value question puts its answers. Only that question
 * lists the arguments a value comes through, and a subject reader asking
 * which object a receiver is takes every construction a caller passes,
 * the way `writtenValuesOf` does.
 */
const WRITTEN_VALUES = "wantedIsWrittenAs";

/**
 * `answersFor`, for a written-as question, with the key's match against
 * itself set aside. A call has no answer when the function it runs has a
 * return the rules read as nothing. A written value has none when a
 * parameter it comes through is passed something the rules read as
 * nothing, or when a name or a property it comes through is written with
 * such a thing.
 */
export function writtenAnswersFor(
  db: Database,
  relation: string,
  key: string,
): string[] {
  if (relation === WRITTEN_VALUES && mayBeGivenUnread(db, key)) {
    return [];
  }
  return eachWrittenAnswerFor(db, relation, key);
}

/**
 * `writtenAnswersFor` with every caller's argument that settled kept,
 * even when another caller's did not, for a reader that wants each
 * expression a value can be and decides for itself what a missing one
 * means.
 */
export function eachWrittenAnswerFor(
  db: Database,
  relation: string,
  key: string,
): string[] {
  if (hasUnsettledReturn(db, key)) {
    return [];
  }
  const answers = answersIn(db, relation, key).filter(
    (answer) => answer !== key,
  );
  return settle(db, key, answers, WANTED_OVERRIDES);
}

/**
 * `writtenAnswersFor` over a `[key, site, answer]` relation, for the
 * rows under one allocation site. Nothing lists overrides under a site,
 * so only the placeholder policy applies.
 */
export function writtenAnswersUnder(
  db: Database,
  relation: string,
  key: string,
  site: string,
): string[] {
  const answers = answersUnderSite(db, relation, key, site).filter(
    (answer) => answer !== key,
  );
  return settle(db, key, answers, null);
}

/**
 * Every function that calling this value runs: what the value resolves
 * to, and what a factory returned when the value was assigned from a
 * call. The two are settled together, so an override found through one
 * sets aside the member the other found.
 */
export function resolvedFunctions(db: Database, key: string): string[] {
  return settle(
    db,
    key,
    [
      ...answersIn(db, "wantedResolves", key),
      ...answersIn(db, "wantedGivesBack", key),
    ],
    WANTED_OVERRIDES,
  );
}

/** The one function calling this value runs, or null when it settles on none or on several. */
export function settledFunction(db: Database, key: string): string | null {
  const functions = resolvedFunctions(db, key);
  return functions.length === 1 ? (functions[0] as string) : null;
}

/**
 * The one function a value gives back when it is a call into a factory,
 * or a name written as one. A factory that returns a wrapper's call gives
 * back the wrapper's own closure and the function it unwraps, and the
 * one it unwraps is the answer.
 */
export function givenBackFunction(db: Database, key: string): string | null {
  return (
    onlyFunction(db, answersFor(db, "wantedGivesBackUnwrapped", key)) ??
    onlyFunction(db, answersFor(db, "wantedGivesBack", key))
  );
}

function onlyFunction(db: Database, answers: readonly string[]): string | null {
  const functions = answers.filter((answer) => db.has("func", [answer]));
  return functions.length === 1 ? (functions[0] as string) : null;
}

/**
 * Whether a call runs a function with a return no answer reaches. The
 * returns that do settle would otherwise stand for the whole result, and
 * `except: return 0` would become the value of a call whose other
 * return the rules cannot read.
 */
function hasUnsettledReturn(db: Database, key: string): boolean {
  const returns = db.lookup("wantedResultReturn", 0, key);
  if (returns.length === 0) {
    return false;
  }
  const settled = new Set(
    db.lookup("wantedSettledReturn", 0, key).map((row) => String(row[1])),
  );
  return returns.some((row) => !settled.has(String(row[1])));
}

/**
 * Whether the value may have been given something on the way that the
 * rules read as nothing. What did settle would otherwise count for every
 * run: `pick(200)` would decide `pick`'s parameter for a caller passing a
 * request field, and `path = "/orders"` would be the value after
 * `if given: path = request.path`.
 */
function mayBeGivenUnread(db: Database, key: string): boolean {
  return db.lookup(PLACES_ANSWER, 0, key).some(([, at, name, needs]) => {
    const there = db
      .lookup(GIVEN_ANSWER, 0, String(at))
      .filter((row) => row[1] === name);
    const settled = new Set(
      there.filter((row) => row[3] === needs).map((row) => row[2]),
    );
    return there.some(
      ([, , given, known]) => known === KNOWN.given && !settled.has(given),
    );
  });
}

/**
 * Whether what a value is written as came through a parameter, so that it
 * is what some call passed. For a reader that fills parameters from the
 * calls itself, one call at a time.
 */
export function isTakenFromCaller(db: Database, key: string): boolean {
  return db
    .lookup(PLACES_ANSWER, 0, key)
    .some(
      ([, at, , needs]) =>
        needs === KNOWN.read &&
        isParameter(db, String(at)) &&
        db.lookup(GIVEN_ANSWER, 0, String(at)).length > 0,
    );
}

function isParameter(db: Database, key: string): boolean {
  return ["paramOf", "paramNamed"].some(
    (relation) => db.lookup(relation, 2, key).length > 0,
  );
}

/** Every answer policy, applied to one key's answers. */
function settle(
  db: Database,
  key: string,
  answers: readonly string[],
  overrides: OverrideRelations | null,
): string[] {
  const distinct = withoutPlaceholders(db, [...new Set(answers)]);
  const kept = distinct.filter((answer) => !isBuiltAgain(db, answer, distinct));
  return overrides === null
    ? kept
    : withoutOverridden(db, key, kept, overrides);
}

/** Whether a later one of these answers is a write of the same name that builds what this one builds. */
function isBuiltAgain(
  db: Database,
  answer: string,
  answers: readonly string[],
): boolean {
  return (
    answers.length > 1 &&
    db
      .lookup("builtAgain", 0, answer)
      .some((row) => answers.includes(String(row[1])))
  );
}

/**
 * What a written-value question that was asked about `key` set aside,
 * because a later write of the name builds the same thing. Each is an
 * object of its own, which matters to a reader that collects what is
 * done to one, such as the routes added to a router.
 */
export function earlierBuildsOf(db: Database, key: string): string[] {
  const answers = answersIn(db, WRITTEN_VALUES, key);
  return answers.filter((answer) => isBuiltAgain(db, answer, answers));
}

function withoutPlaceholders(
  db: Database,
  answers: readonly string[],
): string[] {
  if (answers.length < 2) {
    return [...answers];
  }
  const kept = answers.filter(
    (answer) => !db.has("placeholderValue", [answer]),
  );
  return kept.length > 0 ? kept : [...answers];
}

/**
 * The answers left once a member a nearer class overrides is set aside.
 * `admin.save` finds Admin's own `save` and the one Admin inherits from
 * User, and User's is set aside. A read whose object can also be a plain
 * User finds User's `save` on an object with no override, so it keeps
 * both. When nothing would be left, every answer stays.
 */
export function withoutOverridden(
  db: Database,
  key: string,
  answers: readonly string[],
  relations: OverrideRelations = WANTED_OVERRIDES,
): string[] {
  if (answers.length < 2) {
    return [...answers];
  }
  const overridden = objectsByMember(db, relations.overridden, key);
  if (overridden.size === 0) {
    return [...answers];
  }
  const found = objectsByMember(db, relations.found, key);
  const kept = answers.filter((answer) => {
    const overriddenOn = overridden.get(answer);
    if (overriddenOn === undefined) {
      return true;
    }
    return [...(found.get(answer) ?? [])].some(
      (object) => !overriddenOn.has(object),
    );
  });
  return kept.length > 0 ? kept : [...answers];
}

/** The objects each member is listed on, for one read. */
function objectsByMember(
  db: Database,
  relation: string,
  key: string,
): Map<string, Set<string>> {
  const byMember = new Map<string, Set<string>>();
  for (const row of db.lookup(relation, 0, key)) {
    const member = String(row[2]);
    const objects = byMember.get(member) ?? new Set<string>();
    objects.add(String(row[1]));
    byMember.set(member, objects);
  }
  return byMember;
}
