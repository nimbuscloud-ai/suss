/**
 * The rules that find which functions a run reaches from the bodies it
 * starts at, and what each call on the way may run. One question covers
 * the whole closure.
 *
 * They follow every function a call may run or passes on, a method
 * another one overrides among them, since a rule can't subtract. The
 * reader takes those out. Why a call was not followed comes from
 * `calleeOutcomes`. DESIGN.md, under "The functions a run reaches", has
 * the facts.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { callerQuestions } from "./callerDecides.js";
import { asksWhatElse, OTHER_VALUE_QUESTIONS } from "./otherValues.js";
import { RESULT_STEP, VALUE_STEP } from "./stepKinds.js";
import { VALUE_ENTRY } from "./valuePositions.js";

import type { Rule } from "@suss/datalog";
import type { OverrideRelations } from "./singleAnswer.js";

/** What a caller asks through to learn what the bodies it starts at reach. */
export const REACH_QUESTION = "wantedReach";

const f = v("f");
const g = v("g");
const h = v("h");
const r = v("r");
const k = v("k");
const x = v("x");
const o = v("o");
const n = v("n");
const p = v("p");
const t = v("t");
const iface = v("iface");
const site = v("site");
const list = v("list");
const held = v("held");

export const REACH_OVERRIDES: OverrideRelations = {
  overridden: "wantedReachOverridden",
  found: "wantedReachMemberOn",
};

/** How an expression leads to a function: it is one, or it is a call that returns one. */
export const LEADS_TO_FUNCTION = ["comesTo", "givesBack"];

/** What the question below reads off a value, asked only about the values its calls have. */
export const REACH_RULES: readonly Rule[] = [
  // `x` is written as an entry of the list or map `list` comes to, or put
  // in it later.
  ...LEADS_TO_FUNCTION.flatMap((leads) =>
    [
      [lit("writtenEntryAt", o, n, x, constant(VALUE_ENTRY))],
      [lit("refersToObject", h, o), lit("holdsUnderKey", h, x)],
    ].map((given) =>
      rule(
        "listsEntry",
        [list, x],
        [lit(leads, list, o), lit("objectValue", o), ...given],
      ),
    ),
  ),
  // Some caller passes the function `g`, or a list with it, to the parameter `p`.
  ...LEADS_TO_FUNCTION.flatMap((leads) => [
    rule(
      "callerPasses",
      [p, g],
      [lit("passesArgument", r, p, x), lit(leads, x, g), lit("func", g)],
    ),
    rule(
      "callerPasses",
      [p, g],
      [
        lit("passesArgument", r, p, list),
        lit("listsEntry", list, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ]),
  // `x` is what a caller passed to `p`, wrapped or not, under any name:
  // `wrapped` after `wrapped := keyFunc(fn)`.
  rule("madeFromParam", [x, p], [lit("flowsToParam", x, p)]),
  rule(
    "madeFromParam",
    [x, p],
    [lit("nameHop", x, h), lit("madeFromParam", h, p)],
  ),
];

export const REACH_QUESTIONS: readonly Rule[] = [
  // Where the closure starts and how it grows. A body joins at most one of
  // the relations derived here. A second one, joined on what the first
  // bound, has the engine work backwards from every function.
  rule("reachedBody", [f], [lit(REACH_QUESTION, f)]),
  rule("reachedBody", [g], [lit("callRuns", r, x, g)]),
  rule("reachedBody", [g], [lit("callHands", r, k, x, g)]),
  rule("reachedBody", [g], [lit("callGives", r, o, n, x, g)]),

  // What the calls in each body run and pass on, each with the expression
  // the function was read from, since an override is settled per read.
  rule("reachedCall", [f, r], [lit("reachedBody", f), lit("runsCall", f, r)]),
  rule(
    "callRuns",
    [r, x, g],
    [
      lit("reachedCall", f, r),
      lit("call", r, x),
      lit("invokes", r, g),
      lit("func", g),
    ],
  ),
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "callRuns",
      [r, x, g],
      [
        lit("reachedCall", f, r),
        lit("callsEntryAt", r, site),
        lit("entryAt", site, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),
  // `o.before()` after `o.before = check` was written to a value this
  // function was passed, or by one it passes `o` to.
  rule(
    "callRunsWritten",
    [r, x, g],
    [
      lit("reachedCall", f, r),
      lit("call", r, h),
      lit("readsProperty", h, o, n),
      lit("givenFunction", o, n, x, g),
    ],
  ),
  rule("callRuns", [r, x, g], [lit("callRunsWritten", r, x, g)]),
  rule("wantedCallRunsWritten", [r, x], [lit("callRunsWritten", r, x, g)]),
  // Go's `for range walk` calls `walk`.
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "callRuns",
      [r, x, g],
      [
        lit("reachedCall", f, r),
        lit("loopsOver", r, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),
  // A method called on a value that is one of a few types, as Go's
  // `s.repo.Find(id)` is when two types implement `Repo`.
  rule(
    "callPicks",
    [r, x, iface, n, o],
    [
      lit("reachedCall", f, r),
      lit("call", r, x),
      lit("readsFrom", x, iface, n),
      lit("followedImplementation", iface, n, o),
    ],
  ),
  rule(
    "callRuns",
    [r, x, g],
    [
      lit("callPicks", r, x, iface, n, o),
      lit("contains", o, n, g),
      lit("func", g),
    ],
  ),
  // `router.Get("/orders", listOrders(db))` passes on what a call returns.
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "callHands",
      [r, k, x, g],
      [
        lit("reachedCall", f, r),
        lit("callArg", r, k, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),
  // `runAll([]func(){load, save})` passes on each function in the list.
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "callHands",
      [r, k, x, g],
      [
        lit("reachedCall", f, r),
        lit("callArg", r, k, list),
        lit("listsEntry", list, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),

  // The functions kept in the fields of a value a call makes or is given:
  // `&cobra.Command{Run: serve}`, or `app.Run()` after `app.Action = serve`.
  // The reader keeps those of a library's type, which the library calls.
  ...LEADS_TO_FUNCTION.map((leads) =>
    rule(
      "callGives",
      [r, r, n, x, g],
      [
        lit("reachedCall", f, r),
        lit("holdsProperty", r, n, x),
        lit(leads, x, g),
        lit("func", g),
      ],
    ),
  ),
  ...[
    [lit("call", r, h), lit("readsProperty", h, o, v("method"))],
    [lit("callArg", r, k, o)],
  ].flatMap((has) => [
    rule(
      "callGives",
      [r, o, n, x, g],
      [lit("reachedCall", f, r), ...has, lit("givenFunction", o, n, x, g)],
    ),
    ...[VALUE_STEP, RESULT_STEP].map((step) =>
      rule(
        "callGives",
        [r, o, n, x, g],
        [
          lit("reachedCall", f, r),
          ...has,
          lit("reaches", o, site, step),
          lit("givenFunction", site, n, x, g),
        ],
      ),
    ),
  ]),

  // Where a function some caller passes is used: the calls of the
  // parameter it fills, and the calls that pass the parameter on.
  ...["call", "loopsOver"].map((runs) =>
    rule(
      "callOfParam",
      [r, p],
      [lit("reachedCall", f, r), lit(runs, r, x), lit("madeFromParam", x, p)],
    ),
  ),
  // The parameter can also be a list of them, `for _, fn := range fns`.
  rule(
    "callOfParamEntry",
    [r, p],
    [
      lit("reachedCall", f, r),
      lit("callsEntryAt", r, site),
      lit("entryRead", site, x),
      lit("refersToParam", x, p),
    ],
  ),
  rule("callOfParam", [r, p], [lit("callOfParamEntry", r, p)]),
  rule("wantedCallOfParamEntry", [r, p], [lit("callOfParamEntry", r, p)]),
  rule("wantedCallOfParam", [r, p], [lit("callOfParam", r, p)]),
  rule(
    "wantedPassesParam",
    [r, k, p],
    [
      lit("reachedCall", f, r),
      lit("callArg", r, k, x),
      lit("refersToParam", x, p),
    ],
  ),
  rule(
    "wantedCallersPass",
    [r, g],
    [lit("callOfParam", r, p), lit("callerPasses", p, g)],
  ),
  // What callers pass to a parameter that this call passes on, by itself,
  // in a list, wrapped as `keyFunc(fn)`, or in a field of a library's
  // struct, `&http.Server{Handler: fn}`.
  rule(
    "wantedCallersPassOn",
    [r, k, p, g],
    [
      lit("callHands", r, k, x, h),
      lit("madeFromParam", x, p),
      lit("callerPasses", p, g),
    ],
  ),
  rule(
    "wantedCallersPassOn",
    [r, n, p, g],
    [
      lit("callGives", r, o, n, x, h),
      lit("madeFromParam", x, p),
      lit("callerPasses", p, g),
    ],
  ),

  // Which of the functions found depend on the caller, for the expression
  // each was read from and for the list or the struct it was in.
  ...callerQuestions(lit("callRuns", r, x, g)),
  ...callerQuestions(lit("callHands", r, k, x, g)),
  ...callerQuestions(lit("callGives", r, o, n, x, g)),
  // What else each of those expressions can be, along with the list or map
  // a call picks from and every other entry in it.
  asksWhatElse(lit("callRuns", r, x, g)),
  asksWhatElse(lit("callHands", r, k, x, g)),
  asksWhatElse(lit("callGives", r, o, n, x, g)),
  asksWhatElse(lit("callPicksFrom", r, x)),
  ...OTHER_VALUE_QUESTIONS,
  rule(
    "callPicksFrom",
    [r, x],
    [
      lit("reachedCall", f, r),
      lit("callsEntryAt", r, site),
      lit("entryRead", site, x),
    ],
  ),
  rule(
    "callPicksFrom",
    [r, x],
    [
      lit("reachedCall", f, r),
      lit("callsEntryAt", r, site),
      lit("entryAt", site, x),
    ],
  ),
  rule("wantedCallPicksFrom", [r, x], [lit("callPicksFrom", r, x)]),
  // A call that passes on a parameter the function gives a default of its
  // own, `if step == nil { step = load }`, or puts it in a struct.
  ...LEADS_TO_FUNCTION.flatMap((leads) => {
    const hasDefault = [
      lit("refersToParam", x, p),
      lit("mayHold", p, held),
      lit(leads, held, g),
      lit("func", g),
    ];
    return [
      rule(
        "passesDefault",
        [r, k],
        [lit("reachedCall", f, r), lit("callArg", r, k, x), ...hasDefault],
      ),
      rule(
        "givesDefault",
        [r, n],
        [
          lit("reachedCall", f, r),
          lit("holdsProperty", r, n, x),
          ...hasDefault,
        ],
      ),
    ];
  }),
  rule(
    "wantedPicksFromCaller",
    [r],
    [
      lit("callRuns", r, x, g),
      lit("callsEntryAt", r, site),
      lit("entryRead", site, o),
      lit("callerDecides", o),
    ],
  ),
  rule(
    "wantedCallerDecides",
    [o],
    [lit("callGives", r, o, n, x, g), lit("callerDecides", o)],
  ),
  rule(
    "wantedCallerDecides",
    [list],
    [
      lit("callHands", r, k, x, g),
      lit("callArg", r, k, list),
      lit("callerDecides", list),
    ],
  ),

  // The rows a caller reads. The relations above pass demand on, so they
  // are cleared with the question.
  rule("wantedReachedCall", [f, r], [lit("reachedCall", f, r)]),
  rule("wantedCallRuns", [r, x, g], [lit("callRuns", r, x, g)]),
  rule("wantedCallHands", [r, k, x, g], [lit("callHands", r, k, x, g)]),
  rule("wantedCallGives", [r, o, n, x, g], [lit("callGives", r, o, n, x, g)]),
  rule("wantedPassesDefault", [r, k], [lit("passesDefault", r, k)]),
  rule("wantedGivesDefault", [r, n], [lit("givesDefault", r, n)]),
  ...[lit("callGives", r, o, n, x, g), lit("givesDefault", o, n)].map((found) =>
    rule(
      "wantedGivenType",
      [o, t],
      [found, lit("objectOf", o, t), lit("objectValue", t)],
    ),
  ),
  ...[
    lit("callRuns", r, x, g),
    lit("callHands", r, k, x, g),
    lit("callGives", r, v("given"), n, x, g),
  ].flatMap((found) => [
    rule(
      REACH_OVERRIDES.overridden,
      [x, o, h],
      [found, lit("readsOverridden", x, o, h)],
    ),
    rule(
      REACH_OVERRIDES.found,
      [x, o, h],
      [found, lit("readsMemberOn", x, o, h)],
    ),
  ]),
  // A type's own method hides one it would promote, and hides a Rust
  // trait's default body, which still runs for a type that has none.
  ...[o, iface].map((on) =>
    rule(
      REACH_OVERRIDES.overridden,
      [x, on, h],
      [
        lit("callPicks", r, x, iface, n, o),
        lit("contains", o, n, g),
        lit("overrides", g, n, h),
      ],
    ),
  ),
  rule(
    REACH_OVERRIDES.overridden,
    [x, o, h],
    [lit("callPicks", r, x, iface, n, o), lit("hiddenMember", o, n, h)],
  ),
  rule(
    REACH_OVERRIDES.found,
    [x, o, h],
    [lit("callPicks", r, x, iface, n, o), lit("contains", o, n, h)],
  ),
  rule(
    "wantedCallReadsOff",
    [r, iface, n],
    [
      lit("reachedCall", f, r),
      lit("call", r, x),
      lit("readsFrom", x, iface, n),
      lit("interfaceType", iface),
    ],
  ),
  // Where a call takes a function from when it is kept in an entry of a
  // list or a map, or in a field.
  rule(
    "wantedCallsKept",
    [r, site],
    [lit("reachedCall", f, r), lit("callsEntryAt", r, site)],
  ),
  rule(
    "wantedCallsKept",
    [r, held],
    [
      lit("reachedCall", f, r),
      lit("call", r, x),
      lit("readsProperty", x, o, n),
      lit("objectOf", o, t),
      lit("contains", t, n, held),
    ],
  ),
];
