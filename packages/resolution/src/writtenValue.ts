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
    settledByKey(db, [key], ask, { relation, keep, most: 2 }).get(key) ?? [];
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
  const behind = (call: string): string[] =>
    writtenAnswersFor(db, WRITTEN_AS, call).filter(keep);
  return askingAsNeeded(db, ask, behind, (calls) => {
    // Most of these calls lack the same answer. Looking in the rows for the
    // one that was missing last time saves reading all that is behind each.
    let missing: string | undefined;
    const ledToTheRest = (call: string): boolean => {
      const read = calls.read(call);
      if (read === null || !read.isCall) {
        return false;
      }
      if (
        missing !== undefined &&
        missing !== call &&
        !db.has(WRITTEN_AS, [call, missing])
      ) {
        return false;
      }
      const writtenAs = read.writtenAs();
      missing = answers.find(
        (answer) => answer !== call && !writtenAs.has(answer),
      );
      return missing === undefined;
    };

    const [only = null, ...others] = firstFew(answers, 2, ledToTheRest);
    const unread = answers.filter((answer) => calls.read(answer) === null);
    return others.length > 0
      ? { result: null, needs: [] }
      : { result: only, needs: unread.slice(0, 2 * calls.atOnce) };
  });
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
  const settled = settledByKey(db, keys, ask, { relation, most: 2 });
  for (const [key, answers] of settled) {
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
  /** How many values the caller can use. A caller that wants a single value passes 2, enough to see that there are several. */
  most?: number;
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
    most = Number.POSITIVE_INFINITY,
  }: AnswerReading = {},
): Map<string, string[]> {
  const direct = keys.map(
    (key) => [key, answersOf(db, relation, key).filter(keep)] as const,
  );
  const behind = (call: string): string[] =>
    writtenAnswersFor(db, relation, call).filter(keep);
  return askingAsNeeded(db, ask, behind, (calls) => {
    const found = direct.map(
      ([key, answers]) =>
        [key, valuesAmong(answers, calls, most, new Map())] as const,
    );
    return {
      result: new Map(found.map(([key, { result }]) => [key, result])),
      needs: found.flatMap(([, { needs }]) => needs),
    };
  });
}

/** What the rules say about one answer of a question. */
interface AnswerRead {
  readonly isCall: boolean;
  /** Whether it runs a function with a return the rules read. */
  readonly returns: boolean;
  /** What a call was written as, in the order of the source. Read when somebody wants it, since it can be long. */
  readonly writtenAs: () => ReadonlySet<string>;
}

/** The calls of one question that the rules were asked about so far. */
interface CallsRead {
  /** What the rules say about an answer, or null for a call nobody asked about yet. */
  read(answer: string): AnswerRead | null;
  /** How many more calls to ask about for each value a reading still looks for. */
  readonly atOnce: number;
}

/** What a reading came to, and the calls it needs first when that isn't decided yet. */
interface Reading<T> {
  readonly result: T;
  readonly needs: readonly string[];
}

const ASKED_AT_ONCE = 4;

/**
 * Runs a reading, asks about the calls it needs, and runs it again until
 * it needs no more.
 *
 * With a helper that returns its argument and a hundred callers that
 * write `config = f(config)`, each of those calls can give what all the
 * others give. Two different values are enough to know that a call has
 * several, so a reading asks about a few calls first, and about more
 * each time those didn't decide it.
 */
function askingAsNeeded<T>(
  db: Database,
  ask: Ask,
  behind: (call: string) => string[],
  reading: (calls: CallsRead) => Reading<T>,
): T {
  const asked = new Set<string>();
  for (let atOnce = ASKED_AT_ONCE; ; atOnce *= ASKED_AT_ONCE) {
    const read = readingOnce(db, asked, behind);
    const { result, needs } = reading({ read, atOnce });
    if (needs.length === 0) {
      return result;
    }

    const calls = [...new Set(needs)];
    ask(calls);
    for (const call of calls) {
      asked.add(call);
    }
  }
}

/** Reads each answer once. Asking about a call can add to what is behind another one, so each round reads them again. */
function readingOnce(
  db: Database,
  asked: ReadonlySet<string>,
  behind: (call: string) => string[],
): CallsRead["read"] {
  const known = new Map<string, AnswerRead | null>();
  const read = (answer: string): AnswerRead | null => {
    const call = isCall(db, answer);
    if (call && !asked.has(answer)) {
      return null;
    }
    let writtenAs: ReadonlySet<string> | undefined;
    return {
      isCall: call,
      returns: db.lookup("wantedResultReturn", 0, answer).length > 0,
      writtenAs: () => {
        writtenAs ??= new Set(behind(answer));
        return writtenAs;
      },
    };
  };
  return (answer) => {
    let found = known.get(answer);
    if (found === undefined) {
      found = read(answer);
      known.set(answer, found);
    }
    return found;
  };
}

function isCall(db: Database, key: string): boolean {
  return db.lookup("call", 0, key).length > 0;
}

/**
 * The values these answers come to, with each call replaced by the one
 * value behind it. A call that comes to nothing or to several stays.
 * Once there are `most` values, the rest isn't read.
 *
 * `followed` has the calls seen so far, so functions that call one
 * another in a loop end it, and a call reached twice is followed once.
 */
function valuesAmong(
  answers: readonly string[],
  calls: CallsRead,
  most: number,
  followed: Map<string, Reading<string>>,
): Reading<string[]> {
  const written = firstFew(answers, most, (answer) => {
    const read = calls.read(answer);
    return read !== null && !read.isCall && !read.returns;
  });
  if (written.length === most) {
    return { result: written, needs: [] };
  }

  const values = new Set<string>();
  const needs: string[] = [];
  const add = (answer: string): void => {
    const value = valueBehind(answer, calls, followed);
    if (value.needs.length === 0) {
      values.add(value.result);
    }
    needs.push(...value.needs);
  };

  const passedOn = passedOnAmong(answers, calls);
  for (const answer of answers) {
    if (!passedOn(answer)) {
      add(answer);
    }

    if (values.size === most) {
      return { result: [...values], needs: [] };
    }
  }

  // When every answer is a call that passes the others on, each one counts.
  if (values.size === 0 && needs.length === 0) {
    answers.forEach(add);
  }
  return {
    result: [...values].slice(0, most),
    needs: needs.slice(0, most * calls.atOnce),
  };
}

/** The first `most` answers that a test accepts. */
function firstFew(
  answers: readonly string[],
  most: number,
  accepts: (answer: string) => boolean,
): string[] {
  const found: string[] = [];
  for (const answer of answers) {
    if (accepts(answer)) {
      found.push(answer);
    }

    if (found.length === most) {
      break;
    }
  }
  return found;
}

/** The one value behind a call, or the answer itself when it isn't a call, or when nothing or several values are behind it. */
function valueBehind(
  answer: string,
  calls: CallsRead,
  followed: Map<string, Reading<string>>,
): Reading<string> {
  const known = followed.get(answer);
  if (known !== undefined) {
    return known;
  }
  const read = calls.read(answer);
  if (read === null) {
    return { result: answer, needs: [answer] };
  }
  const itself = { result: answer, needs: [] };
  if (!read.isCall) {
    return itself;
  }

  followed.set(answer, itself);
  const behind = valuesAmong([...read.writtenAs()], calls, 2, followed);
  const [only = answer, ...others] = behind.result;
  const value = {
    result: others.length > 0 ? answer : only,
    needs: behind.needs,
  };
  followed.set(answer, value);
  return value;
}

/**
 * Finds the calls that a function returned as they were. The rules list
 * `build()` beside what `build` returns for `function made() { return
 * build(); }`, and the two are one value.
 */
function passedOnAmong(
  answers: readonly string[],
  calls: CallsRead,
): (answer: string) => boolean {
  if (answers.length < 2) {
    return () => false;
  }
  const all = new Set(answers);
  // Calls that lead to each other mostly lack the same answer, so the one
  // that was missing last time is looked for first.
  let missing: string | undefined;
  return (answer) => {
    const read = calls.read(answer);
    if (read === null || !read.returns) {
      return false;
    }
    const writtenAs = read.writtenAs();
    if (missing === undefined || !writtenAs.has(missing)) {
      missing = [...writtenAs].find((value) => !all.has(value));
    }
    return missing === undefined && writtenAs.size > 0;
  };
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
