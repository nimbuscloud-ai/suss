/**
 * Whether a call may run something else than the function found for it.
 *
 *   class Job:
 *       def run(self): raise NotImplementedError
 *
 *   class Import(Job):
 *       def run(self): return load()
 *
 * `self.run()` in a method of `Job` finds `Job.run` and runs `Import.run`
 * for an import. A call also has more than one function when another file
 * puts a new one in a field, as `errors.refuse = log` does.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { calleeChecksAt } from "./calledParameter.js";
import { askResolution, noteLookup } from "./program.js";

import type { Database, OnDemandRules, Rule } from "@suss/datalog";

/** What a caller asks through whether a subclass declares a method again. */
export const OVERRIDDEN_QUESTION = "wantedOverridden";

const OVERRIDDEN_ANSWER = "overriddenBy";

export const OVERRIDDEN_QUESTIONS: readonly Rule[] = [
  rule(
    OVERRIDDEN_ANSWER,
    [v("f"), v("m")],
    [
      lit(OVERRIDDEN_QUESTION, v("f")),
      lit("holdsProperty", v("c"), v("n"), v("f")),
      lit("overriddenIn", v("c"), v("n"), v("m")),
    ],
  ),
];

/**
 * What the rules found for a method that was asked about. One that no
 * class has a row for counts as overridden, since nothing says where a
 * subclass would declare it.
 */
export function readOverridden(db: Database, method: string): boolean {
  return (
    db.lookup("holdsProperty", 2, method).length === 0 ||
    db.lookup(OVERRIDDEN_ANSWER, 0, method).length > 0
  );
}

/** A question about one key, with the start of what it is noted under. */
interface NotedQuestion {
  readonly prefix: string;
  readonly ask: (db: Database, key: string, program: OnDemandRules) => boolean;
}

const OVERRIDDEN: NotedQuestion = {
  prefix: "overridden ",
  ask: (db, method, program) => {
    askResolution(db, [method], OVERRIDDEN_QUESTION, program);
    return readOverridden(db, method);
  },
};

const SEVERAL: NotedQuestion = {
  prefix: "runs several ",
  ask: (db, call, program) =>
    calleeChecksAt(db, [call], program).get(call)?.runsSeveral === true,
};

/**
 * Whether a subclass declares this method again, in a database with the
 * facts of every file. A subclass written since the last run has keys that
 * the last run never saw, so this notes the lookup for the next one to make
 * again.
 */
export const isOverridden = (
  db: Database,
  method: string,
  program: OnDemandRules,
): boolean => askNoted(db, OVERRIDDEN, method, program);

/** Whether the rules find more than one function that this call may run, noted the same way. */
export const runsSeveral = (
  db: Database,
  call: string,
  program: OnDemandRules,
): boolean => askNoted(db, SEVERAL, call, program);

function askNoted(
  db: Database,
  { prefix, ask }: NotedQuestion,
  key: string,
  program: OnDemandRules,
): boolean {
  const found = ask(db, key, program);
  noteLookup(db, `${prefix}${key}`, described(found));
  return found;
}

/** What an earlier run noted through one of the two, looked up in this run. Null for a note of another kind. */
export function runsAnotherAgain(
  db: Database,
  id: string,
  program: OnDemandRules,
): string | null {
  const question = [OVERRIDDEN, SEVERAL].find(({ prefix }) =>
    id.startsWith(prefix),
  );
  return question === undefined
    ? null
    : described(question.ask(db, id.slice(question.prefix.length), program));
}

const described = (found: boolean): string => (found ? "yes" : "no");
