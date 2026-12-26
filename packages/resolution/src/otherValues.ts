/**
 * Whether an expression that comes to a function can be something else.
 *
 * After `step := load` and `if verbose { step = lib.Trace }`, the rules
 * find `load` behind `step`, and nothing in the project for `lib.Trace`.
 * A reader that looks at the answers alone takes `step()` for a certain
 * call. So a value counts as settled only when every way it can be set
 * ends at a function, an object the run makes or nil. Anything else,
 * known to these rules or not, leaves it unsettled. DESIGN.md, under
 * "What else a value may be", has the relations.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { writtenSourcesOf } from "./callee.js";
import { RESULT_STEP, VALUE_STEP } from "./stepKinds.js";
import { VALUE_ENTRY } from "./valuePositions.js";

import type { Database, Literal, Rule } from "@suss/datalog";

const x = v("x");
const y = v("y");
const z = v("z");
const f = v("f");
const k = v("k");
const p = v("p");
const o = v("o");
const m = v("m");
const n = v("n");
const t = v("t");
const r = v("r");
const a = v("a");
const d = v("d");
const obj = v("obj");

/**
 * The ways a value steps to the next one. Two steps that other questions
 * take are left out: from a parameter to what a caller passes, and from
 * `auth(list)` to the `list` it wraps, since the call gives back a
 * function of its own.
 */
const NEXT_VALUES: readonly (readonly Literal[])[] = [
  [lit("nameHop", y, z)],
  [lit("imports", y, m, n), lit("hop", y, z, VALUE_STEP)],
  [lit("readsProperty", y, o, n), lit("hop", y, z, VALUE_STEP)],
  [lit("hop", y, z, RESULT_STEP)],
  [
    lit("readsProperty", y, o, n),
    lit("objectWithin", o, obj),
    lit("contains", obj, n, z),
  ],
  [
    lit("readsProperty", y, o, n),
    lit("objectWithin", o, obj),
    lit("soleImplementation", obj, n, t),
    lit("contains", t, n, z),
  ],
];

/** Has the question list what else the expression `x` can be, for each `x` that `found` has. */
export function asksWhatElse(found: Literal): Rule {
  return rule("asksWhatElse", [x], [found]);
}

export const OTHER_VALUE_QUESTIONS: readonly Rule[] = [
  rule("behindValue", [x, x], [lit("asksWhatElse", x)]),
  ...NEXT_VALUES.flatMap((next) => [
    rule("behindValue", [x, z], [lit("behindValue", x, y), ...next]),
    rule("wantedNextValue", [y, z], [lit("behindValue", x, y), ...next]),
  ]),
  // A call that gives back one of its arguments, `either(a, b)`.
  rule(
    "behindValue",
    [x, a],
    [
      lit("behindValue", x, y),
      lit("hop", y, z, RESULT_STEP),
      lit("refersToParam", z, p),
      lit("paramOf", f, k, p),
      lit("callArg", y, k, a),
    ],
  ),
  // What a field has depends on the object it is read from. A method is
  // the same for every value of the type.
  rule(
    "behindValue",
    [x, o],
    [
      lit("behindValue", x, y),
      lit("readsProperty", y, o, n),
      lit("objectWithin", o, obj),
      lit("contains", obj, n, d),
      lit("noValue", d),
    ],
  ),
  rule("wantedBehindValue", [x, y], [lit("behindValue", x, y)]),
  rule(
    "wantedMadeInRun",
    [y],
    [lit("behindValue", x, y), lit("allocates", y, t)],
  ),
  rule(
    "wantedFilledByCaller",
    [y],
    [lit("behindValue", x, y), lit("passesArgument", r, y, a)],
  ),
  // `o.before`, where a caller passed an `o` that has a function there, or
  // a list of them.
  ...[
    lit("func", z),
    lit("writtenEntryAt", z, k, a, constant(VALUE_ENTRY)),
  ].map((found) =>
    rule(
      "wantedFilledByCaller",
      [y],
      [
        lit("behindValue", x, y),
        lit("readsProperty", y, o, n),
        lit("comesTo", y, z),
        found,
        lit("callerDecides", o),
      ],
    ),
  ),
];

/** What an expression can be besides the functions found behind it. */
export interface OtherValue {
  /** Some way it is set ends at something that isn't known to be a function, an object or nil. */
  readonly isUnsettled: boolean;
  /** Some way it is set goes through a parameter, where a caller can pass something else. */
  readonly isFromCaller: boolean;
}

export function otherValueOf(db: Database, expression: string): OtherValue {
  const behind = db
    .lookup("wantedBehindValue", 0, expression)
    .map((row) => String(row[1]));
  return {
    isUnsettled: behind.some((value) => !isSettled(db, value)),
    isFromCaller: behind.some(
      (value) => value !== expression && isParameter(db, value),
    ),
  };
}

/** Whether an expression reads a declared field, rather than a method or a member of a package. */
export function readsField(db: Database, expression: string): boolean {
  return nextValuesOf(db, expression).some((one) => db.has("noValue", [one]));
}

function nextValuesOf(db: Database, value: string): string[] {
  return db.lookup("wantedNextValue", 0, value).map((row) => String(row[1]));
}

const ENDS_THERE = [
  "placeholderValue",
  "noValue",
  "objectValue",
  "collectionValue",
  "wantedMadeInRun",
];

/** Whether a value behind an expression is one of the known ends, or was followed everywhere it leads. */
function isSettled(db: Database, value: string): boolean {
  if (ENDS_THERE.some((relation) => db.has(relation, [value]))) {
    return true;
  }
  if (db.has("noBody", [value])) {
    return isDeclaredMember(db, value);
  }
  if (db.has("func", [value])) {
    return true;
  }

  const next = nextValuesOf(db, value);
  const isFollowed =
    db.has("wantedFilledByCaller", [value]) ||
    next.some((one) => !db.has("noValue", [one]) && !db.has("noBody", [one]));
  return (
    isFollowed &&
    writtenSourcesOf(db, value).every(
      (source) => next.includes(source) || db.has("placeholderValue", [source]),
    )
  );
}

function isParameter(db: Database, value: string): boolean {
  return db.lookup("paramOf", 2, value).length > 0;
}

/** Whether a function with no body was only read off a type that declares it. Under its own name it is code the run doesn't have. */
function isDeclaredMember(db: Database, fn: string): boolean {
  const from = db.lookup("wantedNextValue", 1, fn);
  return (
    from.length > 0 &&
    from.every(
      ([value]) => db.lookup("readsProperty", 0, value ?? "").length > 0,
    )
  );
}
