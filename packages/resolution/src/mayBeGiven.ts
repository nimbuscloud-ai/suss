/**
 * What a value may have been given on its way: each argument passed for a
 * parameter it comes through, each write of a name or a property with
 * several, and which of them the rules can read.
 *
 * `isWrittenAs` lists what the rules can read and says nothing of the
 * rest. With one caller passing `200` and another `request.code`, the
 * 200 would count for both. So a written-as question lists the places on
 * the way too, with everything given there, and the reader gives no
 * single answer when one of those can't be read. The reader decides,
 * because the demand rewrite refuses the negation a rule would need.
 */

import { constant, differs, lit, rule, variable as v } from "@suss/datalog";

import { VALUE_STEP } from "./stepKinds.js";

import type { Rule } from "@suss/datalog";

/** The places on a value's way: the value asked about, the place, and what has to be known of everything given there. */
export const PLACES_ANSWER = "wantedPlaces";

/** What a place was given: the place, the thing given, and one of `KNOWN`. */
export const GIVEN_ANSWER = "wantedGiven";

/** For `opts.url`, whatever `opts` was given has to be an object the rules know. Anything else has to be readable. */
export const KNOWN = {
  given: "given",
  read: "read",
  object: "known object",
} as const;

const GIVEN = constant(KNOWN.given);
const READ = constant(KNOWN.read);
const KNOWN_OBJECT = constant(KNOWN.object);

/**
 * The second column of a place that is a parameter or a name. A property
 * has two columns too, the object and the name the object has it under.
 */
const ITSELF = constant("");

const x = v("x");
const y = v("y");
const z = v("z");
const p = v("p");
const q = v("q");
const r = v("r");
const f = v("f");
const k = v("k");
const n = v("n");
const o = v("o");
const m = v("m");
const at = v("at");
const obj = v("obj");
const other = v("other");
const ret = v("ret");
const name = v("name");
const needs = v("needs");

const ARGUMENT = [lit("passesArgument", r, at, y)];

export const MAY_BE_GIVEN_RULES: readonly Rule[] = [
  rule("placeAt", [p, p, ITSELF, READ], [lit("paramOf", f, k, p)]),
  rule("placeAt", [p, p, ITSELF, READ], [lit("paramNamed", f, n, p)]),
  rule("placeAt", [p, p, ITSELF, READ], [lit("writesAllStated", p)]),
  // A read with one object and one write to it either has the answer of
  // that write or none, so there's nothing to doubt.
  rule(
    "placeAt",
    [p, obj, n, READ],
    [lit("readsFrom", p, obj, n), lit("writtenAgain", obj, n)],
  ),
  rule(
    "placeAt",
    [p, obj, n, READ],
    [
      lit("readsFrom", p, obj, n),
      lit("readsFrom", p, other, n),
      differs(obj, other),
    ],
  ),
  rule(
    "writtenAgain",
    [obj, n],
    [lit("contains", obj, n, y), lit("contains", obj, n, z), differs(y, z)],
  ),
  // A property is read off whatever its object was given.
  rule(
    "placeAt",
    [p, at, name, KNOWN_OBJECT],
    [lit("readsProperty", p, o, n), lit("placeBehind", o, at, name, needs)],
  ),

  // The steps are the ones `isWrittenAs` takes. Both stop at a call the
  // walk reaches, since that call is the answer.
  rule(
    "placeBehind",
    [p, at, name, needs],
    [lit("placeAt", p, at, name, needs)],
    "at the value itself",
  ),
  rule(
    "placeBehind",
    [x, at, name, needs],
    [lit("reaches", x, p, VALUE_STEP), lit("placeAt", p, at, name, needs)],
    "on the way to its answer",
  ),
  rule(
    "placeBehind",
    [x, at, name, needs],
    [
      lit("invokes", x, f),
      lit("returnsValue", f, ret),
      lit("placeBehind", ret, at, name, needs),
    ],
    "behind what a call returns",
  ),

  rule("mayBeGiven", [at, ITSELF, y], ARGUMENT, "an argument"),
  rule(
    "mayBeGiven",
    [at, ITSELF, y],
    [lit("writesAllStated", at), lit("mayHold", at, y)],
    "a write of a name",
  ),
  rule(
    "mayBeGiven",
    [at, name, y],
    [lit("contains", at, name, y)],
    "a write of a property",
  ),

  rule("isKnownAs", [y, READ], [lit("isWrittenAs", y, z)]),
  // A placeholder is set aside once there's another answer, so a later
  // write is still the single value.
  rule("isKnownAs", [y, READ], [lit("placeholderValue", y)]),
  // Where a type declares the field, which writes nothing to it.
  rule("isKnownAs", [y, READ], [lit("noValue", y)]),
  rule("isKnownAs", [y, KNOWN_OBJECT], [lit("objectOf", y, obj)]),
  rule("isKnownAs", [y, KNOWN_OBJECT], [lit("noValue", y)]),
  // A read of a property off one of these fails, so it gives no value.
  rule("isKnownAs", [y, KNOWN_OBJECT], [lit("placeholderValue", y)]),
  rule("isKnownAs", [y, KNOWN_OBJECT], [lit("nullValue", y)]),
];

const PLACE = lit("placeInDoubt", at, name, needs);
const GIVEN_THERE = lit("mayBeGiven", at, name, y);

export const GIVEN_QUESTIONS: readonly Rule[] = [
  rule(GIVEN_ANSWER, [at, name, y, GIVEN], [PLACE, GIVEN_THERE]),
  rule(
    GIVEN_ANSWER,
    [at, name, y, needs],
    [PLACE, GIVEN_THERE, lit("isKnownAs", y, needs)],
  ),
  // A caller passing on its own parameter makes no claim. That parameter
  // is on the way too, so its callers are checked with the rest.
  rule(
    GIVEN_ANSWER,
    [at, name, y, needs],
    [PLACE, ...ARGUMENT, lit("refersToParam", y, q)],
  ),
  // The read gets the member of the nearer class.
  rule(
    GIVEN_ANSWER,
    [at, name, y, READ],
    [PLACE, lit("contains", at, name, m), lit("overrides", m, name, y)],
  ),
];

/** The part of a written-as question that lists the places in doubt. A value without an answer has none to refuse, so it asks nothing. */
export function mayBeGivenQuestions(asking: string): Rule[] {
  const behind = [
    lit(asking, x),
    lit("isWrittenAs", x, z),
    lit("placeBehind", x, at, name, needs),
  ];
  return [
    rule(PLACES_ANSWER, [x, at, name, needs], behind),
    rule("placeInDoubt", [at, name, needs], behind),
  ];
}
