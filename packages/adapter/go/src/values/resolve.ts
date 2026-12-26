/**
 * The questions the Go evaluator asks the shared resolution rules: what
 * a value was written as, with or without an allocation site, and which
 * function a callee runs.
 */

import {
  askResolution,
  askResolutionUnder,
  evaluatedValueOf,
  settledFunction,
  writtenValueOf,
  writtenValuesByKey,
  writtenValuesOf,
  writtenValueUnder,
} from "@suss/resolution";

import type { Database } from "@suss/datalog";

function writtenAsker(db: Database): (keys: readonly string[]) => void {
  return (keys) => askResolution(db, keys, "wantedWritten");
}

/** The one expression a value was written as, among the answers `keep` lets through. */
export function writtenAs(
  db: Database,
  key: string,
  keep: (answer: string) => boolean,
): string | null {
  const ask = writtenAsker(db);
  ask([key]);
  return writtenValueOf(db, key, ask, undefined, keep);
}

/** The expression the evaluator reads for a value, which is a call when the value is set to one. */
export function evaluatedAs(
  db: Database,
  key: string,
  keep: (answer: string) => boolean,
): string | null {
  const ask = writtenAsker(db);
  ask([key]);
  return evaluatedValueOf(db, key, ask, keep);
}

/** Every expression a value was written as. */
export function everyWrittenAs(db: Database, key: string): string[] {
  const ask = writtenAsker(db);
  ask([key]);
  return writtenValuesOf(db, key, ask);
}

/** The parameters a value passes on its way to what it was written as, by their keys. */
export function parametersBehind(db: Database, key: string): string[] {
  askResolution(db, [key], "wantedParameters");
  return db
    .lookup("wantedParameterBehind", 0, key)
    .map((row) => String(row[1]));
}

/** The one expression a value was written as when its receiver was built at `site`. A question over its budget is null. */
export function writtenAsUnder(
  db: Database,
  key: string,
  site: string,
): string | null {
  const ask = (pairs: readonly (readonly [string, string])[]) =>
    askResolutionUnder(db, pairs);
  if (ask([[key, site]]) === "abandoned") {
    return null;
  }
  return writtenValueUnder(db, key, site, ask);
}

const WRITTEN_AS = "wantedIsWrittenAs";

// Deeper than this, a chain of calls is taken to give nil somewhere.
const NIL_DEPTH = 4;

/**
 * Whether a call can give back nil: its function returns `nil`, or
 * returns a call that can. The single answer sets `nil` aside as a
 * placeholder a later write fills in, which is right for a variable and
 * wrong for a function whose last line is `return nil`.
 */
export function mayGiveNil(db: Database, call: string, depth = 0): boolean {
  if (depth >= NIL_DEPTH) {
    return true;
  }
  writtenAsker(db)([call]);
  return db.lookup(WRITTEN_AS, 0, call).some((row) => {
    const answer = String(row[1]);
    if (answer === call) {
      return false;
    }
    if (db.has("placeholderValue", [answer])) {
      return true;
    }
    return (
      db.lookup("call", 0, answer).length > 0 &&
      mayGiveNil(db, answer, depth + 1)
    );
  });
}

/** The one function a callee runs, or null when the rules settle on none or on several. */
export function calledFunctionKey(db: Database, key: string): string | null {
  askResolution(db, [key]);
  return settledFunction(db, key);
}

/**
 * Asks what each of these callees runs and what each of these values was
 * written as, so reading any of them later costs no round of the rules.
 * A value that comes from a call is followed through what the call
 * returns, as deep as `mayGiveNil` goes.
 */
export function askTogether(
  db: Database,
  {
    callees,
    values,
  }: { readonly callees: Iterable<string>; readonly values: Iterable<string> },
): void {
  askResolution(db, callees);
  const ask = writtenAsker(db);
  const all = [...values];
  ask(all);
  writtenValuesByKey(db, all, ask);
  let calls = new Set(all);
  for (let depth = 1; depth < NIL_DEPTH && calls.size > 0; depth += 1) {
    calls = callsBehind(db, calls);
    ask([...calls]);
  }
}

/** The calls these values were written as, other than themselves. */
function callsBehind(db: Database, keys: ReadonlySet<string>): Set<string> {
  return new Set(
    [...keys]
      .flatMap((key) =>
        db.lookup(WRITTEN_AS, 0, key).map((row) => String(row[1])),
      )
      .filter(
        (answer) =>
          !keys.has(answer) && db.lookup("call", 0, answer).length > 0,
      ),
  );
}
