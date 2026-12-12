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
  const settled = settledByKey(db, [key], ask, relation).get(key) ?? [];
  const answers = settled.filter(keep);
  if (answers.length === 1) {
    return answers[0] as string;
  }
  // Every answer it had was one the caller set aside, so nothing is left
  // for a fallback to choose between.
  if (answers.length === 0 && settled.length > 0) {
    return null;
  }
  const fallback =
    relation === WRITTEN_AS ? fallbackWrittenAs(db, key, ask) : null;
  return fallback !== null && keep(fallback) ? fallback : null;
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
    settledByKey(db, [key], ask, relation, eachWrittenAnswerFor).get(key) ?? [];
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
  for (const [key, answers] of settledByKey(db, keys, ask, relation)) {
    if (answers.length === 1) {
      one.set(key, answers[0] as string);
    }
  }
  return one;
}

/**
 * What the rules settled each key on, with a call to a project function
 * followed to what it returns. `answers` reads one key's answers, and a
 * reader that lists each one passes the reader that keeps them all.
 */
function settledByKey(
  db: Database,
  keys: readonly string[],
  ask: Ask,
  relation: string,
  answers: typeof writtenAnswersFor = writtenAnswersFor,
): Map<string, string[]> {
  const direct = new Map(keys.map((key) => [key, answers(db, relation, key)]));

  const throughCalls = [...direct.values()]
    .flat()
    .filter((answer) => isCall(db, answer));
  if (throughCalls.length === 0) {
    return direct;
  }

  ask(throughCalls);
  return new Map(
    [...direct].map(([key, answers]) => [
      key,
      collapseCalls(db, relation, answers),
    ]),
  );
}

function isCall(db: Database, key: string): boolean {
  return db.lookup("call", 0, key).length > 0;
}

/** A step off a call that keeps its value, `list.freeze`, leaves the call and what it comes down to as two answers that are the same one. */
function collapseCalls(
  db: Database,
  relation: string,
  direct: readonly string[],
): string[] {
  return [
    ...new Set(
      direct.map((answer) =>
        isCall(db, answer) ? behindCall(db, relation, answer) : answer,
      ),
    ),
  ];
}

/** What an asked-about call comes down to, or the call itself when the rules settled on nothing or on several. */
function behindCall(db: Database, relation: string, call: string): string {
  const answers = writtenAnswersFor(db, relation, call);
  return answers.length === 1 ? (answers[0] as string) : call;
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
