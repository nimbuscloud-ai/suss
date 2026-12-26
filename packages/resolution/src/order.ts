/**
 * What runs before what.
 *
 * Anything whose parts run in a known order is a sequence: the lines of a
 * function, what an app registers, the callbacks of a class. The facts
 * give each part its place, and `before(r, y, sure)` says that `y` runs
 * before the run `r`, and whether that's always, sometimes or not known.
 *
 * These rules use negation, so they can't be part of the program that is
 * asked on demand. A caller evaluates them over the facts of one body in a
 * database of their own, and keeps the rows it asked for. DESIGN.md has
 * the facts, under "What runs before what".
 */

import {
  atMost,
  constant,
  differs,
  less,
  lit,
  notLit,
  rule,
  variable as v,
} from "@suss/datalog";

import type { Rule } from "@suss/datalog";

/**
 * How surely one thing runs before another, from the surest down. What ran
 * in an earlier round of a loop is kept apart from what may have run in
 * this one, because a later line of this round still comes after it.
 */
export const SURENESS = [
  "always",
  "sometimes",
  "earlierRound",
  "notKnown",
] as const;

export type Sureness = (typeof SURENESS)[number];

const ALWAYS = constant("always" satisfies Sureness);
const EARLIER_ROUND = constant("earlierRound" satisfies Sureness);
const NOT_KNOWN = constant("notKnown" satisfies Sureness);

const r = v("r");
const x = v("x");
const y = v("y");
const w = v("w");
const u = v("u");
const s = v("s");
const k = v("k");
const n = v("n");
const a = v("a");
const c = v("c");
const d = v("d");
const e = v("e");

/** The run gets to `x`, the nth part of `s`, and `y` is the kth, which has to do with what the run asks about. */
const besideTheWay = (sure: ReturnType<typeof v>) => [
  lit("asksAbout", r, a),
  lit("onTheWay", r, x, sure),
  lit("part", x, s, n),
  lit("part", y, s, k),
  lit("matters", y, a),
];

/** The rules for order, which don't say what the parts are or what is asked about them. */
export const ORDER_RULES: readonly Rule[] = [
  ...SURENESS.flatMap((one, i) =>
    SURENESS.map((other, j) =>
      rule(
        "weaker",
        [
          constant(one),
          constant(other),
          constant(SURENESS[Math.max(i, j)] ?? "notKnown"),
        ],
        [],
      ),
    ),
  ),

  // A sequence that only one part ever runs, so whoever is in it came
  // through that part.
  rule("onTheWay", [r, r, ALWAYS], [lit("asksAbout", r, a)]),
  rule(
    "onTheWay",
    [r, x, d],
    [
      lit("onTheWay", r, y, c),
      lit("part", y, s, n),
      lit("writtenIn", s, x, e),
      lit("weaker", c, e, d),
    ],
  ),

  rule("matters", [x, a], [lit("affects", x, a)]),
  rule(
    "matters",
    [x, a],
    [lit("opens", x, s, e), lit("part", y, s, n), lit("matters", y, a)],
  ),

  rule(
    "before",
    [r, y, ALWAYS],
    [
      ...besideTheWay(c),
      less(k, n),
      notLit("unordered", s),
      notLit("skips", r, y),
    ],
    "earlier in the same sequence",
  ),
  // The part the run is in counts too, as in `query = query.limit(1)`.
  rule(
    "before",
    [r, y, d],
    [
      ...besideTheWay(c),
      atMost(n, k),
      lit("repeats", s, a),
      lit("weaker", c, EARLIER_ROUND, d),
      notLit("skips", r, y),
    ],
    "in an earlier round",
  ),
  rule(
    "before",
    [r, y, NOT_KNOWN],
    [
      ...besideTheWay(c),
      differs(k, n),
      lit("unordered", s),
      notLit("skips", r, y),
    ],
    "in no known order",
  ),
  rule(
    "before",
    [r, y, NOT_KNOWN],
    [...besideTheWay(NOT_KNOWN), less(n, k), notLit("skips", r, y)],
    "nobody waits for the run",
  ),
  // A function made in one round may run at any point of a later round.
  rule(
    "before",
    [r, y, NOT_KNOWN],
    [...besideTheWay(NOT_KNOWN), lit("repeats", s, a), notLit("skips", r, y)],
    "in a later round",
  ),
  // Whatever else opens the sequence goes on after it, as a cleanup does
  // after the body it cleans up.
  rule(
    "before",
    [r, y, NOT_KNOWN],
    [
      lit("asksAbout", r, a),
      lit("onTheWay", r, x, NOT_KNOWN),
      lit("part", x, w, c),
      lit("opens", u, w, e),
      lit("part", u, s, n),
      lit("part", y, s, k),
      less(n, k),
      lit("matters", y, a),
      notLit("skips", r, y),
    ],
    "nobody waits for the run",
  ),
  rule(
    "before",
    [r, y, d],
    [
      lit("before", r, x, c),
      lit("opens", x, s, e),
      lit("part", y, s, k),
      lit("asksAbout", r, a),
      lit("matters", y, a),
      lit("weaker", c, e, d),
      notLit("skips", r, y),
    ],
    "inside something that runs before",
  ),
];
