/**
 * The functions a program writes to fields, `app.Action = serve`, and
 * the values that have them afterwards. A helper can do the writing:
 * `setup(app)` gives `app` whatever `setup` writes to its parameter.
 *
 * The reach question needs this for every value a reached call has.
 * Most writes give a field something else, so it costs less to work
 * these few out first and state them as facts than to ask about each
 * value.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { askResolution } from "./program.js";
import { LEADS_TO_FUNCTION } from "./reach.js";

import type { Database, OnDemandRules, Rule } from "@suss/datalog";

/** What a caller asks through, with each value some field of is written. */
const WRITTEN_FUNCTIONS_QUESTION = "wantedWrittenFunctions";

const g = v("g");
const n = v("n");
const o = v("o");
const p = v("p");
const r = v("r");
const x = v("x");

export const WRITTEN_FUNCTION_QUESTIONS: readonly Rule[] = [
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "writesFunction",
      [o, n, x, g],
      [
        lit(WRITTEN_FUNCTIONS_QUESTION, o),
        lit("storesProperty", o, n, x, v("how")),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),
  rule(
    "writesFunction",
    [o, n, x, g],
    [lit("writesFunction", p, n, x, g), lit("passesArgument", r, p, o)],
  ),
  // What the reader takes, since the rows above are cleared with the question.
  rule(
    "wantedWritesFunction",
    [o, n, x, g],
    [lit("writesFunction", o, n, x, g)],
  ),
];

/** States `givenFunction` for each function written to a field of a value. */
export function stateWrittenFunctions(
  db: Database,
  program: OnDemandRules,
): void {
  const owners = db
    .facts("storesProperty")
    .filter(([, , value]) => mayBeFunction(db, String(value)))
    .map(([owner]) => String(owner));
  askResolution(db, new Set(owners), WRITTEN_FUNCTIONS_QUESTION, program);
  for (const row of db.facts("wantedWritesFunction")) {
    db.add("givenFunction", [...row]);
  }
}

/** Whether a value is written as something other than a constant. */
function mayBeFunction(db: Database, value: string): boolean {
  return (
    !db.has("writtenValue", [value]) || db.lookup("call", 0, value).length > 0
  );
}
