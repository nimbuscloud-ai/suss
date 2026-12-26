/**
 * What a value owes to whoever calls the function it is read in.
 *
 * ```go
 * func run(o Opts) { o.before() }
 * func one()       { run(Opts{before: check}) }
 * func two()       { run(Opts{}) }
 * ```
 *
 * `o.before` comes to `check`, and only when `one` is the caller. The
 * rules that follow a value go on through every caller's argument, so a
 * reader asks here whether an answer came that way. DESIGN.md, under
 * "What depends on the caller", has the relations.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import type { Literal, Rule } from "@suss/datalog";

const x = v("x");
const y = v("y");
const z = v("z");
const o = v("o");
const n = v("n");
const t = v("t");
const kind = v("kind");
const obj = v("obj");
const held = v("held");

export const CALLER_RULES: readonly Rule[] = [
  // Some step from the value goes through a parameter that callers fill.
  rule(
    "callerDecides",
    [v("p")],
    [lit("passesArgument", v("r"), v("p"), v("a"))],
  ),
  rule(
    "callerDecides",
    [x],
    [lit("stepsTo", x, y, kind), lit("callerDecides", y)],
  ),
  rule(
    "callerDecides",
    [x],
    [lit("readsProperty", x, o, n), lit("callerDecides", o)],
  ),

  // The same steps `reaches` takes, without the one from a parameter to
  // an argument.
  rule("stepsWithin", [x, y], [lit("hop", x, y, kind)]),
  rule(
    "stepsWithin",
    [x, held],
    [
      lit("readsProperty", x, o, n),
      lit("objectWithin", o, obj),
      lit("contains", obj, n, held),
    ],
  ),
  rule(
    "stepsWithin",
    [x, held],
    [
      lit("readsProperty", x, o, n),
      lit("objectWithin", o, obj),
      lit("soleImplementation", obj, n, t),
      lit("contains", t, n, held),
    ],
  ),
  rule("reachesWithin", [x, y], [lit("stepsWithin", x, y)]),
  rule(
    "reachesWithin",
    [x, z],
    [lit("reachesWithin", x, y), lit("stepsWithin", y, z)],
  ),
  rule("objectWithin", [o, o], [lit("objectValue", o)]),
  rule("objectWithin", [o, o], [lit("allocates", o, t)]),
  rule(
    "objectWithin",
    [o, z],
    [lit("reachesWithin", o, z), lit("objectValue", z)],
  ),
  rule(
    "objectWithin",
    [o, z],
    [lit("reachesWithin", o, z), lit("allocates", z, t)],
  ),
];

/**
 * What to state about the expression `x` that a question found some
 * function through: whether a caller decides, and if so which functions
 * it comes to for every caller. The second asks for all of them, since
 * asking whether `x` comes to one function has the engine work through
 * every pair of values on the way.
 */
export function callerQuestions(found: Literal): Rule[] {
  return [
    rule("wantedCallerDecides", [x], [found, lit("callerDecides", x)]),
    rule(
      "wantedKnownHere",
      [x, y],
      [
        found,
        lit("callerDecides", x),
        lit("reachesWithin", x, y),
        lit("func", y),
      ],
    ),
  ];
}
