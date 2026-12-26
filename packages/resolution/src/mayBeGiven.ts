/**
 * What a value may have been given on its way: each argument passed for a
 * parameter it comes through, each write of a name with several, and
 * which of them the rules can read.
 *
 * `isWrittenAs` lists what the rules can read and says nothing of the
 * rest. With one caller passing `200` and another `request.code`, the
 * 200 would count for both. So a written-as question lists everything
 * given on the way too, and the reader gives no single answer when one
 * of those can't be read. The reader decides, because the demand
 * rewrite refuses the negation a rule would need.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { VALUE_STEP } from "./stepKinds.js";

import type { Rule } from "@suss/datalog";

/** Where a written-as question lists it: the value asked about, the place on the way, what was given there, and one of `KNOWN`. */
export const GIVEN_ANSWER = "wantedGiven";

/** Everything given has a `given` row, and what needs no doubt has a `read` row as well. */
export const KNOWN = { given: "given", read: "read" } as const;

const GIVEN = constant(KNOWN.given);
const READ = constant(KNOWN.read);

const x = v("x");
const y = v("y");
const z = v("z");
const p = v("p");
const q = v("q");
const r = v("r");
const f = v("f");
const ret = v("ret");
const known = v("known");

const ARGUMENT = lit("passesArgument", r, p, y);
const WRITE = [lit("writesAllStated", p), lit("mayHold", p, y)];

export const MAY_BE_GIVEN_RULES: readonly Rule[] = [
  rule("mayBeGiven", [p, y], [ARGUMENT], "an argument"),
  rule("mayBeGiven", [p, y], WRITE, "a write of a name"),

  rule("givenAt", [p, y, GIVEN], [lit("mayBeGiven", p, y)]),
  rule(
    "givenAt",
    [p, y, READ],
    [lit("mayBeGiven", p, y), lit("isWrittenAs", y, z)],
  ),
  // A caller passing on its own parameter makes no claim. That parameter
  // is on the way too, so its callers are checked with the rest.
  rule("givenAt", [p, y, READ], [ARGUMENT, lit("refersToParam", y, q)]),
  // A placeholder is set aside once the name has another answer, so a
  // later write is still the single value.
  rule("givenAt", [p, y, READ], [...WRITE, lit("placeholderValue", y)]),

  // The steps are the ones `isWrittenAs` takes. Both stop at a call the
  // walk reaches, since that call is the answer.
  rule(
    "givenThrough",
    [p, p, y, known],
    [lit("givenAt", p, y, known)],
    "at the value itself",
  ),
  rule(
    "givenThrough",
    [x, p, y, known],
    [lit("reaches", x, p, VALUE_STEP), lit("givenAt", p, y, known)],
    "on the way to its answer",
  ),
  rule(
    "givenThrough",
    [x, p, y, known],
    [
      lit("invokes", x, f),
      lit("returnsValue", f, ret),
      lit("givenThrough", ret, p, y, known),
    ],
    "behind what a call returns",
  ),
];

/** The part of a written-as question that lists what was given. A value without an answer has none to refuse, so it asks nothing. */
export function mayBeGivenQuestion(asking: string): Rule {
  return rule(
    "wantedGiven",
    [x, p, y, known],
    [
      lit(asking, x),
      lit("isWrittenAs", x, z),
      lit("givenThrough", x, p, y, known),
    ],
  );
}
