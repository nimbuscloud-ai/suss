/**
 * Every value the rules go through on the way from one asked about,
 * including the objects its members are read off.
 *
 * `resolves` gives the functions a value comes to, and says nothing of a
 * write it couldn't follow. After `if (fast) { load = other.load; }` a
 * caller needs to know that `load` was on the way, so it can check every
 * write `load` has.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import type { Rule, Term } from "@suss/datalog";

/** What a caller asks through to list the values behind another. */
export const PASSED_THROUGH_QUESTION = "wantedPassed";

/** The relation the list comes back in, by the value asked about. */
export const PASSED_THROUGH_ANSWER = "wantedPassedThrough";

/** Takes the value step, since a table built here would read it before its module has loaded. */
export function passedThroughQuestions(valueStep: Term): readonly Rule[] {
  const passed = lit("passedThrough", v("x"), v("y"));
  return [
    rule(
      "passedThrough",
      [v("x"), v("x")],
      [lit(PASSED_THROUGH_QUESTION, v("x"))],
    ),
    rule(
      "passedThrough",
      [v("x"), v("z")],
      [passed, lit("stepsTo", v("y"), v("z"), valueStep)],
    ),
    rule(
      "passedThrough",
      [v("x"), v("o")],
      [passed, lit("readsProperty", v("y"), v("o"), v("n"))],
    ),
    // The rows above go with the question, and these stay to be read.
    rule(PASSED_THROUGH_ANSWER, [v("x"), v("y")], [passed]),
  ];
}
