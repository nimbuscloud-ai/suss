/**
 * Which function a call runs, and what the call puts in its parameters.
 *
 * `runs(c, f)` is asked from the call, because following the callee finds
 * calls that the function's side misses, such as one through a name taken
 * off an object. Asked about a function, `mayRun` first picks the calls by
 * the names that the function has, and then `runs` is asked from each one.
 *
 * `arrives(c, p, x)` goes one call up, and x is the argument as written
 * there. When x is a parameter too, the reader asks about that one next.
 * DESIGN.md, under "What a call passes", lists the facts.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { answerRows, answersIn } from "./answerRows.js";
import {
  CALLEE_CHECK_QUESTIONS,
  calledParameterRules,
} from "./calledParameter.js";
import { matchesWrittenPart } from "./dispatch.js";
import { mayRunRules } from "./mayRun.js";
import {
  askResolution,
  isObserved,
  noteLookup,
  resolutionProgram,
} from "./program.js";
import { SELF_AS_CLASS, SELF_AS_INSTANCE } from "./receiverSelf.js";
import { outsideTestsOrBothInside } from "./testCalls.js";
import { calledByNameRules, mayHaveUnreadCallers } from "./unreadCallers.js";
import { VALUE_ENTRY } from "./valuePositions.js";

import type { Database, OnDemandRules, Rule, Term } from "@suss/datalog";

/** What a caller asks through to learn which functions each of these calls runs, and with what. */
export const ARRIVALS_QUESTION = "wantedArrivals";

/** What a caller asks through to learn which calls run each of these functions. */
export const CALLERS_QUESTION = "wantedCallers";

const c = v("c");
const e = v("e");
const f = v("f");
const k = v("k");
const n = v("n");
const o = v("o");
const p = v("p");
const r = v("r");
const s = v("s");
const x = v("x");
const y = v("y");

const FIRST_POSITION = constant("0");

/** The facts that give a name or an expression one value among several. */
const CHOICES = ["mayHold", "fallbackBranch", "conditionalBranch"];

/** Every way a call c is made on an object o. */
const CALLED_ON = [
  [lit("call", c, e), lit("readsProperty", e, o, n)],
  [lit("subscript", c, o, k)],
];

function arrivalRules(): Rule[] {
  const arrival = (value: Term, body: Rule["body"], label: string): Rule =>
    rule("arrives", [c, p, value], [lit("runs", c, f), ...body], label);
  return [
    arrival(
      x,
      [lit("paramOf", f, k, p), lit("callArg", c, k, x)],
      "an argument",
    ),
    arrival(
      x,
      [lit("paramNamed", f, n, p), lit("callKeywordArg", c, n, x)],
      "a keyword argument",
    ),
    arrival(
      x,
      [
        lit("callSpreadNamed", c, o),
        lit("paramNamed", f, n, p),
        lit("objectOf", o, v("obj")),
        lit("contains", v("obj"), n, x),
      ],
      "an entry of a spread dictionary",
    ),
    ...CALLED_ON.map((calledOn) =>
      arrival(
        o,
        [lit("selfReceiver", f, p, v("form")), ...calledOn],
        "the receiver",
      ),
    ),
    arrival(
      k,
      [lit("subscript", c, o, k), lit("paramOf", f, FIRST_POSITION, p)],
      "the key of a subscript",
    ),
  ];
}

export function arrivesRules(
  valueStep: Term,
  otherSteps: readonly Term[],
): readonly Rule[] {
  return [
    rule(
      "runs",
      [c, f],
      [lit("call", c, e), lit("comesTo", e, f), lit("func", f)],
      "the callee",
    ),
    rule(
      "runs",
      [c, f],
      [lit("call", c, e), lit("givesBack", e, f), lit("func", f)],
      "what a call gives back",
    ),
    rule(
      "runs",
      [c, f],
      [
        lit("calleeBranch", c, x),
        lit("conditionalBranch", x, y),
        lit("comesTo", y, f),
        lit("func", f),
      ],
      "a branch of a condition",
    ),
    rule("calleeBranch", [c, e], [lit("call", c, e)]),
    rule(
      "calleeBranch",
      [c, x],
      [lit("call", c, e), lit("reaches", e, x, valueStep)],
    ),
    rule(
      "runs",
      [c, f],
      [lit("call", c, e), lit("overridingMember", e, f)],
      "a subclass's method",
    ),
    rule(
      "runs",
      [c, f],
      [lit("allocates", c, v("cls")), lit("runsConstructor", v("cls"), f)],
      "the constructor",
    ),
    // `new Box(load).fn(key)`, where the constructor puts its parameter in
    // the field. Only what this one construction passes counts.
    rule(
      "runs",
      [c, f],
      [
        lit("call", c, e),
        lit("readsProperty", e, o, n),
        lit("objectOf", o, s),
        lit("allocates", s, v("cls")),
        lit("contains", s, n, y),
        lit("refersToParam", y, p),
        lit("arrives", s, p, x),
        lit("comesTo", x, f),
        lit("func", f),
      ],
      "a field that the constructor fills",
    ),
    // `config["PORT"]`, where the project's `Config` says what that does.
    // An instance is one more step from the class than a name for it is.
    rule(
      "runs",
      [c, f],
      [
        lit("subscript", c, o, k),
        lit("runsForSubscript", n, SELF_AS_CLASS),
        lit("reaches", o, s, valueStep),
        lit("objectValue", s),
        lit("contains", s, n, f),
        lit("func", f),
      ],
      "a method that a subscript on a class runs",
    ),
    ...otherSteps.map((step) =>
      rule(
        "runs",
        [c, f],
        [
          lit("subscript", c, o, k),
          lit("runsForSubscript", n, SELF_AS_INSTANCE),
          lit("reaches", o, s, step),
          lit("contains", s, n, f),
          lit("func", f),
        ],
        "a method that a subscript on an instance runs",
      ),
    ),
    rule("runs", [c, f], [lit("dispatchesTo", c, f)], "an entry of a table"),
    rule(
      "runs",
      [c, f],
      [
        lit("calleeThrough", c, x),
        lit("elementOf", x, y),
        lit("objectOf", y, o),
        lit("writtenEntryAt", o, k, s, constant(VALUE_ENTRY)),
        lit("comesTo", s, f),
        lit("func", f),
      ],
      "an element of the list it loops over",
    ),
    // `setup.call(null, app)`. An object may have a method of that name
    // too, so what it is read off has to be a function.
    rule(
      "runs",
      [c, f],
      [
        lit("call", c, e),
        lit("readsProperty", e, y, n),
        lit("runsReceiver", n),
        lit("comesTo", y, f),
        lit("func", f),
      ],
      "the function a method of it runs",
    ),
    // The key is written out in part, `handlers["on" + kind]`, and only
    // the reader can compare that with the name an entry is under.
    rule(
      "mayRunEntry",
      [c, f, x, n],
      [
        lit("callsEntryAt", c, x),
        lit("likeEntryAt", x, n, y),
        lit("comesTo", y, f),
        lit("func", f),
      ],
    ),

    ...mayRunRules(CALLERS_QUESTION, valueStep),
    ...calledByNameRules(CALLERS_QUESTION),
    ...arrivalRules(),
    ...calledParameterRules({
      kinds: [valueStep, ...otherSteps],
      choices: CHOICES,
    }),

    // Everything between the callee and the function, with each object that
    // a member on the way is read off.
    rule("calleeThrough", [c, e], [lit("call", c, e)]),
    rule(
      "calleeThrough",
      [c, x],
      [lit("calleeThrough", c, y), lit("stepsTo", y, x, valueStep)],
    ),
    rule(
      "calleeThrough",
      [c, o],
      [lit("calleeThrough", c, y), lit("readsProperty", y, o, n)],
    ),
    ...CHOICES.map((choice) =>
      rule(
        "choosesCallee",
        [c, y],
        [lit("calleeThrough", c, y), lit(choice, y, x)],
      ),
    ),
    rule("choosesCallee", [c, x], [lit("callsEntryAt", c, x)]),
    rule(
      "choosesCallee",
      [c, x],
      [lit("calleeThrough", c, x), lit("elementOf", x, y)],
    ),
    // The rules can't say that the call leaves p out. A reader drops the
    // default when the same call has an `arrives` or unread row for p.
    rule(
      "arrivesByDefault",
      [c, p, x],
      [lit("runs", c, f), lit("paramOf", f, k, p), lit("paramDefault", p, x)],
    ),
    rule(
      "arrivesByDefault",
      [c, p, x],
      [
        lit("runs", c, f),
        lit("paramNamed", f, n, p),
        lit("paramDefault", p, x),
      ],
    ),

    rule(
      "arrivesUnread",
      [c, k],
      [lit("callSpreadAt", c, k, o)],
      "after a spread",
    ),
    rule(
      "arrivesUnread",
      [c, FIRST_POSITION],
      [lit("argumentsMoved", c)],
      "bound before the call",
    ),
    // A bound function gets its first arguments where it is bound, so
    // nothing the call passes is where the parameters say.
    rule(
      "argumentsMoved",
      [c],
      [
        lit("call", c, e),
        lit("reaches", e, r, valueStep),
        lit("call", r, y),
        lit("readsProperty", y, o, n),
        lit("bindsArgumentsFrom", n, k),
        lit("callArg", r, k, x),
      ],
    ),
    // The first argument of `setup.call(null, app)` is the receiver.
    rule(
      "argumentsMoved",
      [c],
      [
        lit("call", c, e),
        lit("readsProperty", e, y, n),
        lit("runsReceiver", n),
        lit("comesTo", y, f),
        lit("func", f),
      ],
    ),
    // The first argument of `orders.send(:load, id)` is the method. A
    // project's own method called `send` runs without going through here.
    rule(
      "argumentsMoved",
      [c],
      [lit("callsChosenEntry", c), lit("dispatchesTo", c, f)],
    ),
    rule(
      "argumentsMoved",
      [c],
      [lit("callsChosenEntry", c), lit("mayRunEntry", c, f, x, n)],
    ),
  ];
}

/**
 * Each way to find where the receiver o was made. A method's own receiver
 * may be any instance of its class or of a subclass that inherits it.
 */
const RECEIVER_MADE_AT = [
  [lit("objectOf", o, s), lit("allocates", s, x)],
  [
    lit("instanceOf", o, x),
    lit("constructsNamed", s, x),
    lit("allocates", s, x),
  ],
  [
    lit("instanceOf", o, x),
    lit("subclassNamed", y, x),
    lit("constructsNamed", s, y),
    lit("allocates", s, y),
  ],
];

/** What each of the two questions derives. */
export const ARRIVES_QUESTIONS: readonly Rule[] = [
  rule("wantedRuns", [c, f], [lit(ARRIVALS_QUESTION, c), lit("runs", c, f)]),
  rule(
    "wantedRunsByPart",
    [c, f, x, n],
    [lit(ARRIVALS_QUESTION, c), lit("mayRunEntry", c, f, x, n)],
  ),
  rule(
    "wantedArrives",
    [c, p, x],
    [lit(ARRIVALS_QUESTION, c), lit("arrives", c, p, x)],
  ),
  rule(
    "wantedArrivesByDefault",
    [c, p, x],
    [lit(ARRIVALS_QUESTION, c), lit("arrivesByDefault", c, p, x)],
  ),
  rule(
    "wantedArrivesUnread",
    [c, k],
    [lit(ARRIVALS_QUESTION, c), lit("arrivesUnread", c, k)],
  ),
  rule(
    "wantedCalleeChoice",
    [c, y],
    [lit(ARRIVALS_QUESTION, c), lit("choosesCallee", c, y)],
  ),
  rule(
    "wantedSpreadRead",
    [c, o],
    [
      lit(ARRIVALS_QUESTION, c),
      lit("callSpreadNamed", c, o),
      lit("objectOf", o, x),
    ],
  ),
  ...outsideTestsOrBothInside(c, f).map((condition) =>
    rule(
      "wantedCallerOf",
      [f, c],
      [
        lit("worthAsking", c),
        lit("runs", c, f),
        lit(CALLERS_QUESTION, f),
        condition,
      ],
    ),
  ),
  ...outsideTestsOrBothInside(c, f).flatMap((condition) => [
    rule(
      "wantedCallerByPart",
      [f, c, x, n],
      [
        lit("worthAsking", c),
        lit("mayRunEntry", c, f, x, n),
        lit(CALLERS_QUESTION, f),
        condition,
      ],
    ),
    rule(
      "wantedHandedOver",
      [f, c, y],
      [
        lit("handsOver", c, y, x),
        lit("comesTo", x, f),
        lit(CALLERS_QUESTION, f),
        condition,
      ],
    ),
    rule(
      "wantedHandedOver",
      [f, c, y],
      [
        lit("handsOver", c, y, x),
        lit("comesTo", x, o),
        lit("runsConstructor", o, f),
        lit(CALLERS_QUESTION, f),
        condition,
      ],
      "a class it constructs",
    ),
  ]),
  // The rules follow it into the parameter p of a function they can read.
  rule(
    "wantedHandedInto",
    [c, y, p],
    [lit("handsOver", c, y, x), lit("arrives", c, p, y)],
  ),
  // The call gives it back, and the rules follow the result.
  rule(
    "wantedHandedBack",
    [c, y],
    [lit("handsOver", c, y, x), lit("comesTo", y, o), lit("comesTo", c, o)],
  ),
  // Joining `wantedCallerOf` would have its rows cleared with the
  // question, before anybody reads them.
  ...[lit("runs", c, f), lit("mayRunEntry", c, f, x, n)].map((runs) =>
    rule(
      "wantedCallerMoved",
      [c],
      [
        lit("worthAsking", c),
        runs,
        lit(CALLERS_QUESTION, f),
        lit("argumentsMoved", c),
      ],
    ),
  ),
  ...CALLED_ON.flatMap((calledOn) =>
    RECEIVER_MADE_AT.map((madeAt) =>
      rule(
        "wantedCallerReceiver",
        [c, s],
        [
          lit("worthAsking", c),
          lit("runs", c, f),
          lit(CALLERS_QUESTION, f),
          ...calledOn,
          ...madeAt,
        ],
      ),
    ),
  ),
  ...CALLEE_CHECK_QUESTIONS,
];

/** What one call puts in the parameters of the functions it runs. */
export interface CallArrivals {
  /** Every function the call may run. More than one when a branch picks between them. */
  functions: string[];
  /** Whether the callee is one of several, as in `custom || setup`. The others may be code that nothing here found. */
  chosen: boolean;
  /** The arguments written at the call, by the parameter each arrives at. */
  given: Map<string, string[]>;
  /** The defaults of the parameters the call leaves out. */
  byDefault: Map<string, string[]>;
  /** The first position from which nothing says what the call passes, or null when every argument is read. */
  unreadFrom: number | null;
  /** Whether the call may pass more under names that nothing read, as `f(**options)` does. */
  unreadNames: boolean;
}

/** What each of these calls runs and passes, asked as one question. */
export function arrivalsAt(
  db: Database,
  calls: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, CallArrivals> {
  if (calls.length > 0) {
    askResolution(db, calls, ARRIVALS_QUESTION, program);
  }
  return new Map(calls.map((call) => [call, readArrivals(db, call)]));
}

/** What a call already asked about through `ARRIVALS_QUESTION` runs and passes. */
export function readArrivals(db: Database, call: string): CallArrivals {
  const unreadFrom = firstUnread(db, call);
  const outOfPlace = argumentsFrom(db, call, unreadFrom);
  const given = byParameter(
    answerRows(db, "wantedArrives", call).filter(
      ([, , value = ""]) => !outOfPlace.has(value),
    ),
  );
  const unreadNames = spreadsUnreadNames(db, call);
  const leftOut = answerRows(db, "wantedArrivesByDefault", call).filter(
    ([, parameter = ""]) =>
      !given.has(parameter) &&
      !mayBeUnread(db, parameter, unreadFrom) &&
      !(unreadNames && db.lookup("paramNamed", 2, parameter).length > 0),
  );
  const byPart = answerRows(db, "wantedRunsByPart", call)
    .filter(([, , site = "", name = ""]) => matchesWrittenPart(db, site, name))
    .map(([, fn = ""]) => fn);
  return {
    functions: [...new Set([...answersIn(db, "wantedRuns", call), ...byPart])],
    chosen: db.lookup("wantedCalleeChoice", 0, call).length > 0,
    given,
    byDefault: byParameter(leftOut),
    unreadFrom,
    unreadNames,
  };
}

/**
 * The parameters that surely get one of these arguments. None when the
 * call may run something else, or when nothing says where part of what it
 * passes goes, as after a `bind`.
 */
export function parametersSurelyGiven(
  { functions, chosen, unreadFrom, given }: CallArrivals,
  passed: ReadonlySet<string>,
): string[] {
  if (functions.length !== 1 || chosen || unreadFrom !== null) {
    return [];
  }
  return [...given]
    .filter(([, values]) => values.some((value) => passed.has(value)))
    .map(([parameter]) => parameter);
}

/** The arguments written from the first unread position on. The spread itself is one of them. */
function argumentsFrom(
  db: Database,
  call: string,
  unreadFrom: number | null,
): ReadonlySet<string> {
  if (unreadFrom === null) {
    return new Set();
  }
  const rows = db.lookup("callArg", 0, call);
  return new Set(
    rows
      .filter((row) => Number(row[1]) >= unreadFrom)
      .map((row) => String(row[2])),
  );
}

/** Whether the call spreads a dictionary that no object was found for. */
function spreadsUnreadNames(db: Database, call: string): boolean {
  const read = new Set(answersIn(db, "wantedSpreadRead", call));
  return db
    .lookup("callSpreadNamed", 0, call)
    .some((row) => !read.has(String(row[1])));
}

function firstUnread(db: Database, call: string): number | null {
  const unread = db
    .lookup("wantedArrivesUnread", 0, call)
    .map((row) => Number(row[1]));
  return unread.length === 0 ? null : Math.min(...unread);
}

function byParameter(rows: readonly string[][]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [, parameter = "", value = ""] of rows) {
    found.set(parameter, [...(found.get(parameter) ?? []), value]);
  }
  return found;
}

/** Whether an argument nothing read may have gone to this parameter. */
function mayBeUnread(
  db: Database,
  parameter: string,
  unreadFrom: number | null,
): boolean {
  if (unreadFrom === null) {
    return false;
  }
  return db
    .lookup("paramOf", 2, parameter)
    .some((row) => Number(row[1]) >= unreadFrom);
}

/** What the facts say about where the arguments of a call end up in the function it runs. */
export type ArgumentsPassed =
  /** Each one is where the parameters say. */
  | "inPlace"
  /** The call spreads a list or a dictionary, and only its value says what is in it. */
  | "spread"
  /** The function was bound to other arguments first, so the ones in the call are not where the parameters say. */
  | "moved"
  /** The call passes the function to code that no file here has, which decides what to call it with. */
  | "handedOver";

/** One call that runs a function somebody asked about, or that passes it to code that may. */
export interface Caller {
  readonly call: string;
  readonly fn: string;
  readonly passes: ArgumentsPassed;
  /** The constructions that may have made the object whose method the call runs, in order. */
  readonly receivers: readonly string[];
}

/**
 * The calls outside test code that run each of these functions, asked as
 * one question. The rules find a call by the names a function has, and a
 * cache only keeps the keys behind an answer. A call written in a later
 * run would go unnoticed, so the answer is noted as a lookup.
 */
export function callersOf(
  db: Database,
  functions: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, Caller[]> {
  if (functions.length > 0) {
    askResolution(db, functions, CALLERS_QUESTION, program);
  }
  const found = new Map(functions.map((fn) => [fn, readCallersOf(db, fn)]));
  if (isObserved(db)) {
    for (const [fn, callers] of found) {
      noteLookup(db, `${CALLERS_LOOKUP}${fn}`, describe(db, fn, callers));
    }
  }
  return found;
}

/** Every caller of a function as text, and whether it may have more. */
function describe(
  db: Database,
  fn: string,
  callers: readonly Caller[],
): string {
  const found = callers.map((one) => JSON.stringify(one)).sort();
  return [...found, mayHaveUnreadCallers(db, fn)].join("\n");
}

const CALLERS_LOOKUP = "callers ";

/** What an earlier run noted through `callersOf`, looked up in this run. Null for a note of another kind. */
export function callersAgain(
  db: Database,
  id: string,
  program: OnDemandRules = resolutionProgram(),
): string | null {
  if (!id.startsWith(CALLERS_LOOKUP)) {
    return null;
  }
  const fn = id.slice(CALLERS_LOOKUP.length);
  return describe(db, fn, callersOf(db, [fn], program).get(fn) ?? []);
}

/** The callers of a function already asked about through `CALLERS_QUESTION`. */
export function readCallersOf(db: Database, fn: string): Caller[] {
  const byPart = answerRows(db, "wantedCallerByPart", fn)
    .filter(([, , site = "", name = ""]) => matchesWrittenPart(db, site, name))
    .map(([, call = ""]) => call);
  const calls = [
    ...new Set([...answersIn(db, "wantedCallerOf", fn), ...byPart]),
  ];
  const handedOver = answerRows(db, "wantedHandedOver", fn)
    .filter(([, call = "", passed = ""]) => !isFollowed(db, call, passed))
    .map(([, call = ""]) => call);
  return [
    ...calls.map((call) => ({
      call,
      fn,
      passes: argumentsAt(db, call),
      receivers: answersIn(db, "wantedCallerReceiver", call),
    })),
    ...[...new Set(handedOver)]
      .filter((call) => !calls.includes(call))
      .map((call) => ({
        call,
        fn,
        passes: "handedOver" as const,
        receivers: [],
      })),
  ];
}

/** Whether the rules go on from this argument, into a parameter or into what the call gives back. */
function isFollowed(db: Database, call: string, passed: string): boolean {
  const isPassed = (row: readonly unknown[]) => String(row[1]) === passed;
  return (
    db.lookup("wantedHandedBack", 0, call).some(isPassed) ||
    db
      .lookup("wantedHandedInto", 0, call)
      .some((row) => isPassed(row) && !isOfSignature(db, String(row[2])))
  );
}

/** Whether this is a parameter of a function whose body isn't in the run. */
function isOfSignature(db: Database, parameter: string): boolean {
  return db
    .lookup("paramOf", 2, parameter)
    .some((row) => db.lookup("signatureOnly", 0, String(row[0])).length > 0);
}

function argumentsAt(db: Database, call: string): ArgumentsPassed {
  if (db.lookup("wantedCallerMoved", 0, call).length > 0) {
    return "moved";
  }
  const spreads = ["callSpreadAt", "callSpreadNamed"].some(
    (relation) => db.lookup(relation, 0, call).length > 0,
  );
  return spreads ? "spread" : "inPlace";
}
