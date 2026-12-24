import { spanFileOf } from "./nodeKey.js";
import {
  eachWrittenAnswerFor,
  writtenAnswersFor,
  writtenAnswersUnder,
} from "./singleAnswer.js";

import type { Database } from "@suss/datalog";

type Ask = (keys: readonly string[]) => void;

/**
 * Where a plain `wanted` question puts its answers. A caller asking
 * under another demand class, `wantedSubject`, passes that class's
 * relation instead and gets the same policy.
 */
const WRITTEN_AS = "wantedIsWrittenAs";

/**
 * The single expression a value was written as, once the caller has
 * asked the rules about `key`. A call to a project function is asked
 * about as well, through `ask`, so the answer is what that function
 * returns rather than the call itself.
 */
export function writtenValueOf(
  db: Database,
  key: string,
  ask: Ask,
  relation: string = WRITTEN_AS,
  keep: (answer: string) => boolean = () => true,
): string | null {
  const [only, ...others] =
    settledByKey(db, [key], ask, { relation, keep }).get(key) ?? [];
  if (only !== undefined && others.length === 0) {
    return only;
  }
  return relation === WRITTEN_AS ? writtenStepOf(db, key, ask, keep) : null;
}

/**
 * The single expression a value was written as before any call is
 * followed: `wrap(handler)` for `const PUT = wrap(handler)`, which
 * `writtenValueOf` follows to what `wrap` returns. For a call to a
 * function with `return build()`, that is `build()`. This is for a
 * reader that needs the call, to pass its arguments on or to know who
 * made the value.
 */
export function writtenStepOf(
  db: Database,
  key: string,
  ask: Ask,
  keep: (answer: string) => boolean = () => true,
): string | null {
  const answers = writtenAnswersFor(db, WRITTEN_AS, key).filter(keep);
  if (answers.length < 2) {
    return answers[0] ?? null;
  }
  const fallback = fallbackWrittenAs(db, key, ask);
  if (fallback !== null) {
    return keep(fallback) ? fallback : null;
  }
  return callBehindTheRest(db, answers, ask, keep);
}

/**
 * What a value reader evaluates for a value: `writtenStepOf`, so a call
 * is run with the arguments it was given, or the fallback that
 * expression is a branch of when the rules found nothing for the other
 * branch.
 */
export function evaluatedValueOf(
  db: Database,
  key: string,
  ask: Ask,
  keep: (answer: string) => boolean = () => true,
): string | null {
  const step = writtenStepOf(db, key, ask, keep);
  return step === null ? null : (fallbackAroundOne(db, key, ask) ?? step);
}

/**
 * The one call among these answers that the others were read through.
 * For `function made() { return build(); }` the rules list `build()`
 * and what `build` returns, however many more calls it goes through.
 */
function callBehindTheRest(
  db: Database,
  answers: readonly string[],
  ask: Ask,
  keep: (answer: string) => boolean,
): string | null {
  const calls = answers.filter((answer) => isCall(db, answer));
  if (calls.length === 0) {
    return null;
  }
  ask(calls);
  const [only, ...others] = calls.filter((call) => {
    const behind = new Set(
      writtenAnswersFor(db, WRITTEN_AS, call).filter(keep),
    );
    return answers.every((answer) => answer === call || behind.has(answer));
  });
  return only === undefined || others.length > 0 ? null : only;
}

/**
 * Whether an answer can decide a value read at `key`: an answer in test
 * code never decides a value production code reads, so a test calling
 * `authorize(id, "https://test.com")` leaves `authorize`'s parameter as
 * open as it was. The adapter says which files are test code.
 */
export function answersFromTestsLeftOut(
  key: string,
  isTestFile: (file: string) => boolean,
): (answer: string) => boolean {
  const asked = spanFileOf(key);
  if (asked === null || isTestFile(asked)) {
    return () => true;
  }
  return (answer) => {
    const file = spanFileOf(answer);
    return file === null || !isTestFile(file);
  };
}

/** Where a plain `wanted` question puts the fallbacks a value passes. */
const FALLBACK_BEHIND = "wantedFallbackBehind";

/**
 * The fallback, `a or b`, that a value was written as, when the rules
 * found several expressions and every one of them came through that
 * fallback. A value reader then reads the fallback whole, and its own
 * `or` decides: a branch it cannot read makes no claim, and two branches
 * it can read both count. `writtenValuesOf` still lists the branches, for
 * a caller that wants each one.
 *
 * When one fallback is inside another, the outer one is returned. Null
 * when no fallback covers all of them, as for a name that two plain
 * writes leave with two values.
 */
export function fallbackWrittenAs(
  db: Database,
  key: string,
  ask: Ask,
): string | null {
  return coveringFallback(db, key, CONTEXT_FREE, null, ask);
}

/** Where one reader's question puts a value's expressions and the fallbacks it passes. */
export interface FallbackRelations {
  writtenAs: string;
  fallbacks: string;
}

const CONTEXT_FREE: FallbackRelations = {
  writtenAs: WRITTEN_AS,
  fallbacks: FALLBACK_BEHIND,
};

/**
 * `fallbackWrittenAs`, for the relations one reader asks through, with
 * `site` null for a context-free reader and the allocation site for one
 * that reads under it.
 */
export function coveringFallback(
  db: Database,
  key: string,
  relations: FallbackRelations,
  site: string | null,
  ask: Ask,
): string | null {
  const answers = new Set(answersAt(db, relations.writtenAs, key, site));
  return answers.size < 2
    ? null
    : outermostCovering(db, key, answers, relations, site, ask);
}

/**
 * The fallback `a or b` a value's one expression came through, when the
 * fallback's other branch came to nothing the rules could find, as
 * `process.env.API_URL` does in `process.env.API_URL || ""`.
 * `writtenValueOf` gives the branch that resolved, which is what a
 * reader of the written expression wants. A value reader reads the
 * fallback whole, so its own `or` takes the default and marks it as
 * taken over a value that did not read.
 */
export function fallbackAroundOne(
  db: Database,
  key: string,
  ask: Ask,
): string | null {
  return aroundOne(db, key, CONTEXT_FREE, null, ask);
}

/** `fallbackAroundOne`, for the relations one reader asks through, under `site` when it is not null. */
export function aroundOne(
  db: Database,
  key: string,
  relations: FallbackRelations,
  site: string | null,
  ask: Ask,
): string | null {
  const answers = new Set(answersAt(db, relations.writtenAs, key, site));
  return answers.size === 1
    ? outermostCovering(db, key, answers, relations, site, ask)
    : null;
}

/** The outermost fallback the value passes whose expressions are exactly `answers`. */
function outermostCovering(
  db: Database,
  key: string,
  answers: ReadonlySet<string>,
  relations: FallbackRelations,
  site: string | null,
  ask: Ask,
): string | null {
  const fallbacks = answersAt(db, relations.fallbacks, key, site);
  if (fallbacks.length === 0) {
    return null;
  }
  ask(fallbacks);
  const covering = fallbacks.filter((fallback) =>
    sameAnswers(answersAt(db, relations.writtenAs, fallback, site), answers),
  );
  const outermost = covering.filter((fallback) => {
    const inside = new Set(answersAt(db, relations.fallbacks, fallback, site));
    return covering.every((other) => other === fallback || inside.has(other));
  });
  return outermost.length === 1 ? (outermost[0] as string) : null;
}

/**
 * A key's answers in a `[key, answer]` relation, or in a `[key, site,
 * answer]` one under the site given, with a key's match against itself
 * and a placeholder set aside the same way either way.
 */
export function answersAt(
  db: Database,
  relation: string,
  key: string,
  site: string | null,
): string[] {
  return site === null
    ? writtenAnswersFor(db, relation, key)
    : writtenAnswersUnder(db, relation, key, site);
}

function sameAnswers(
  answers: readonly string[],
  expected: ReadonlySet<string>,
): boolean {
  const found = new Set(answers);
  return (
    found.size === expected.size &&
    [...found].every((answer) => expected.has(answer))
  );
}

/**
 * Every expression a value was written as. More than one is a value with
 * more than one possible source, which a caller says something about at
 * the site rather than reading as the same nothing as a chain that went
 * nowhere.
 */
export function writtenValuesOf(
  db: Database,
  key: string,
  ask: Ask,
  relation: string = WRITTEN_AS,
): string[] {
  const settled =
    settledByKey(db, [key], ask, {
      relation,
      answersOf: eachWrittenAnswerFor,
    }).get(key) ?? [];
  return settled.length > 0 ? settled : writesLeft(db, key);
}

/**
 * The one expression each key was written as, for a caller with several
 * keys at once. Keys the rules settled on nothing, or on more than one
 * expression, are left out. One round of asking covers them all, which
 * is what a caller gets here that a loop over `writtenValueOf` would
 * not.
 */
export function writtenValuesByKey(
  db: Database,
  keys: readonly string[],
  ask: Ask,
  relation: string = WRITTEN_AS,
): Map<string, string> {
  const one = new Map<string, string>();
  for (const [key, answers] of settledByKey(db, keys, ask, { relation })) {
    if (answers.length === 1) {
      one.set(key, answers[0] as string);
    }
  }
  return one;
}

/** How a caller of `settledByKey` reads one key's answers, and which of them count. */
interface AnswerReading {
  relation?: string;
  /** A reader that lists each answer passes the one that keeps them all. */
  answersOf?: typeof writtenAnswersFor;
  keep?: (answer: string) => boolean;
}

/**
 * What the rules settled each key on, with a call to a project function
 * followed to what it returns, however many functions return one
 * another's calls on the way.
 */
export function settledByKey(
  db: Database,
  keys: readonly string[],
  ask: Ask,
  {
    relation = WRITTEN_AS,
    answersOf = writtenAnswersFor,
    keep = () => true,
  }: AnswerReading = {},
): Map<string, string[]> {
  const direct = new Map(
    keys.map((key) => [key, answersOf(db, relation, key).filter(keep)]),
  );
  const behind = (call: string): string[] =>
    writtenAnswersFor(db, relation, call).filter(keep);
  askAboutCalls(db, [...direct.values()].flat(), behind, ask);
  return new Map(
    [...direct].map(([key, answers]) => [
      key,
      withCallsFollowed(db, answers, behind, new Map()),
    ]),
  );
}

/** Asks about each call among these answers, and about each call one of those was written as, until no new one comes up. */
function askAboutCalls(
  db: Database,
  answers: readonly string[],
  behind: (call: string) => string[],
  ask: Ask,
): void {
  const asked = new Set<string>();
  let found = answers;
  while (found.length > 0) {
    const calls = [...new Set(found)].filter(
      (answer) => !asked.has(answer) && isCall(db, answer),
    );
    if (calls.length === 0) {
      return;
    }

    ask(calls);
    for (const call of calls) {
      asked.add(call);
    }
    found = calls.flatMap(behind);
  }
}

function isCall(db: Database, key: string): boolean {
  return db.lookup("call", 0, key).length > 0;
}

/**
 * The answers, with each call replaced by the one value it comes down
 * to. A call that comes to nothing or to several stays. `followed` has
 * the calls seen so far, so functions that call one another in a loop
 * end it, and a call reached twice is followed once.
 */
function withCallsFollowed(
  db: Database,
  answers: readonly string[],
  behind: (call: string) => string[],
  followed: Map<string, string>,
): string[] {
  const follow = (answer: string): string => {
    const known = followed.get(answer);
    if (known !== undefined || !isCall(db, answer)) {
      return known ?? answer;
    }
    followed.set(answer, answer);
    const [only, ...others] = withCallsFollowed(
      db,
      behind(answer),
      behind,
      followed,
    );
    const value = only === undefined || others.length > 0 ? answer : only;
    followed.set(answer, value);
    return value;
  };
  return [...new Set(withoutPassedOnCalls(db, answers, behind).map(follow))];
}

/**
 * The answers without a call that a function returned as it was. The
 * rules list `build()` beside what `build` returns for `function made() {
 * return build(); }`, and the two are one value.
 */
function withoutPassedOnCalls(
  db: Database,
  answers: readonly string[],
  behind: (call: string) => string[],
): string[] {
  if (answers.length < 2) {
    return [...answers];
  }
  const all = new Set(answers);
  const passedOn = (answer: string): boolean => {
    if (db.lookup("wantedResultReturn", 0, answer).length === 0) {
      return false;
    }
    const values = behind(answer);
    return values.length > 0 && values.every((value) => all.has(value));
  };
  const kept = answers.filter((answer) => !passedOn(answer));
  return kept.length > 0 ? kept : [...answers];
}

/**
 * What the writes to a name put there, for a name the rules settled on
 * nothing. Fewer than two, or a write that stated no value at all, and
 * `valueLeftByWrites` already declined this name for a reason of its
 * own that reading the writes here would go behind.
 */
function writesLeft(db: Database, key: string): string[] {
  if (db.has("writesUnstated", [key])) {
    return [];
  }
  const candidates = writtenAnswersFor(db, "mayHold", key);
  return candidates.length > 1 ? candidates : [];
}
