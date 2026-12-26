/**
 * Works out what each helper can end the request of its caller with: what
 * it raises itself, and what a helper it calls raises where no handler in
 * between catches it.
 *
 * The rules derive two relations. `raises` has the outcomes that surely
 * leave a helper when they happen, and `mayRaise` adds those that a
 * handler on the way may catch. This package's DESIGN.md has both.
 */

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { Database, evaluate, lit, rule, variable as v } from "@suss/datalog";

import { getsOut, thrownClassOf } from "./caughtOnTheWay.js";

import type {
  BehavioralSummary,
  CallTargets,
  CaughtBy,
  ConfidenceInfo,
  Effect,
  Transition,
} from "@suss/behavioral-ir";
import type { Arrival, ExceptionRead } from "./caughtOnTheWay.js";

export type Invocation = Extract<Effect, { type: "invocation" }>;
type Output = Transition["output"];

/** One way a helper ends the request of the unit that calls it. */
export interface HelperRaise {
  output: Output;
  /** What it raises to do that, or null for a response it sends without raising. */
  exception: ExceptionRead | null;
  arrival: Arrival;
  /** False when a handler on the way may catch it. */
  sure: boolean;
  /** Why a handler around the call may catch it, when the adapter said. */
  whyMaybeCaught?: string;
  /** Why the status sent for it may be another one, when the helper's own transition is in doubt. */
  doubt?: ConfidenceInfo;
}

/**
 * What a helper raises through its calls. `calls` and `callsUnder` are the
 * calls of a helper that throws what it raises, and the other two those of
 * one whose promise rejects with it, whatever way it came in.
 */
const throughCalls = (raises: string, letsOut: string) => [
  rule(
    raises,
    [v("f"), v("e")],
    [lit("calls", v("f"), v("g")), lit(raises, v("g"), v("e"))],
  ),
  rule(
    raises,
    [v("f"), v("r")],
    [
      lit("callsRejecting", v("f"), v("g")),
      lit(raises, v("g"), v("e")),
      lit("rejectedAs", v("e"), v("r")),
    ],
  ),
  rule(
    raises,
    [v("f"), v("e")],
    [
      lit("callsUnder", v("f"), v("g"), v("h")),
      lit(raises, v("g"), v("e")),
      lit("raisedAs", v("e"), v("c")),
      lit(letsOut, v("h"), v("c")),
    ],
  ),
  rule(
    raises,
    [v("f"), v("r")],
    [
      lit("callsRejectingUnder", v("f"), v("g"), v("h")),
      lit(raises, v("g"), v("e")),
      lit("raisedAs", v("e"), v("c")),
      lit(letsOut, v("h"), v("c")),
      lit("rejectedAs", v("e"), v("r")),
    ],
  ),
];

const RAISES_RULES = [
  rule("raises", [v("f"), v("e")], [lit("endsWith", v("f"), v("e"))]),
  ...throughCalls("raises", "letsOut"),
];

const MAY_RAISE_RULES = [
  rule("mayRaise", [v("f"), v("e")], [lit("endsWith", v("f"), v("e"))]),
  rule("mayRaise", [v("f"), v("e")], [lit("mayEndWith", v("f"), v("e"))]),
  ...throughCalls("mayRaise", "mayLetOut"),
];

/** Numbers each different value once, by how it is written as JSON. */
class Numbering<T> {
  readonly values: T[] = [];
  private readonly numberOf = new Map<string, number>();

  of(value: T): number {
    const key = JSON.stringify(value);
    const known = this.numberOf.get(key);
    if (known !== undefined) {
      return known;
    }
    this.numberOf.set(key, this.values.length);
    this.values.push(value);
    return this.values.length - 1;
  }
}

type Raise = Omit<HelperRaise, "sure">;
type Handlers = readonly (readonly CaughtBy[])[];

/**
 * Each helper, with the outcomes it or a helper it calls can end the
 * request with. Two raises that end it the same way are one outcome, so
 * the rules derive a row per helper and outcome rather than per raise.
 */
export function raisedByHelper(
  summaries: readonly BehavioralSummary[],
  targets: CallTargets,
): Map<BehavioralSummary, HelperRaise[]> {
  const helpers = summaries.filter((summary) => summary.kind === "library");
  const numberOf = new Map(helpers.map((helper, at) => [helper, at]));
  const db = new Database();
  const raises = new Numbering<Raise>();
  const handlers = new Numbering<Handlers>();
  helpers.forEach((helper, at) => {
    for (const transition of helper.transitions) {
      const raise = raiseOf(transition, helper);
      if (raise !== null) {
        const maybe = readWrapperMetadata(transition)?.catchUncertain === true;
        db.add(maybe ? "mayEndWith" : "endsWith", [at, raises.of(raise)]);
      }
    }
    for (const effect of invocationsOf(helper)) {
      const callee = targets.reachedBy(effect, helper);
      const calleeAt = callee === null ? undefined : numberOf.get(callee);
      if (calleeAt === undefined) {
        continue;
      }
      const relation = helper.rejects === true ? "callsRejecting" : "calls";
      if (effect.caughtBy === undefined) {
        db.add(relation, [at, calleeAt]);
      } else {
        db.add(`${relation}Under`, [
          at,
          calleeAt,
          handlers.of(effect.caughtBy),
        ]);
      }
    }
  });
  if (raises.values.length === 0) {
    return new Map();
  }

  addRejections(db, raises);
  addWhatGetsOut(db, raises.values, handlers.values);
  evaluate(db, RAISES_RULES);
  // Without a handler that may catch something, the two relations are the same.
  const anyUncertain =
    [...db.facts("mayEndWith")].length > 0 ||
    [...db.facts("mayLetOut")].length > [...db.facts("letsOut")].length;
  if (anyUncertain) {
    evaluate(db, MAY_RAISE_RULES);
  }
  return raisedIn(db, helpers, raises.values, anyUncertain);
}

/**
 * How a helper's transition ends the request of the unit that calls it: a
 * response a helper raised, or a throw. A throw's message stays on the
 * helper. A throw of what a `catch` caught, which the helper's calls
 * already raise, adds nothing. Null for any other transition.
 */
function raiseOf(
  transition: Transition,
  helper: BehavioralSummary,
): Raise | null {
  const { output } = transition;
  const arrival = helper.rejects === true ? "rejected" : "thrown";
  const doubt = doubtOfStatus(transition);
  if (output.type === "response") {
    return { output, exception: transition.raised ?? null, arrival, ...doubt };
  }
  if (output.type !== "throw" || transition.raisedAtCalls === true) {
    return null;
  }
  return {
    output: { ...output, message: null },
    exception: transition.raised ?? thrownClassOf(output),
    arrival,
    ...doubt,
  };
}

/** A transition that a handler may catch is in doubt for that reason, which each caller settles for itself. */
function doubtOfStatus(transition: Transition): Pick<Raise, "doubt"> {
  const { confidence } = transition;
  return confidence?.level !== "low" ||
    readWrapperMetadata(transition)?.catchUncertain === true
    ? {}
    : { doubt: confidence };
}

/** What each raise is once the promise of an async helper rejects with it. */
function addRejections(db: Database, raises: Numbering<Raise>): void {
  for (const raise of [...raises.values]) {
    db.add("rejectedAs", [
      raises.of(raise),
      raises.of({ ...raise, arrival: "rejected" }),
    ]);
  }
}

/** Which exceptions get past each different set of handlers a call is written under. */
function addWhatGetsOut(
  db: Database,
  raises: readonly Raise[],
  handlers: readonly Handlers[],
): void {
  if (handlers.length === 0) {
    return;
  }
  const kinds = new Numbering<Pick<Raise, "exception" | "arrival">>();
  raises.forEach(({ exception, arrival }, at) => {
    db.add("raisedAs", [at, kinds.of({ exception, arrival })]);
  });
  handlers.forEach((around, at) => {
    kinds.values.forEach((kind, kindAt) => {
      const answer = raiseGetsOut(around, kind);
      if (answer !== "no") {
        db.add("mayLetOut", [at, kindAt]);
      }
      if (answer === "yes") {
        db.add("letsOut", [at, kindAt]);
      }
    });
  });
}

/** Whether a raise gets out of a call under these handlers. A response sent without raising isn't caught. */
export function raiseGetsOut(
  around: Handlers | undefined,
  raise: Pick<Raise, "exception" | "arrival">,
): ReturnType<typeof getsOut> {
  return raise.exception === null
    ? "yes"
    : getsOut(around, raise.exception, raise.arrival);
}

function raisedIn(
  db: Database,
  helpers: readonly BehavioralSummary[],
  raises: readonly Raise[],
  anyUncertain: boolean,
): Map<BehavioralSummary, HelperRaise[]> {
  const sure = new Set(
    [...db.facts("raises")].map(([at, raise]) => `${at} ${raise}`),
  );
  const found = new Map<BehavioralSummary, Map<number, HelperRaise>>();
  for (const [at, number] of db.facts(anyUncertain ? "mayRaise" : "raises")) {
    const helper = helpers[Number(at)];
    const raise = raises[Number(number)];
    if (helper === undefined || raise === undefined) {
      continue;
    }
    const own = found.get(helper) ?? new Map<number, HelperRaise>();
    own.set(Number(number), { ...raise, sure: sure.has(`${at} ${number}`) });
    found.set(helper, own);
  }
  return new Map(
    [...found].map(([helper, own]) => [
      helper,
      [...own].sort(([a], [b]) => a - b).map(([, raise]) => raise),
    ]),
  );
}

/**
 * Whether an effect is a call whose callee can end the caller's request.
 * One that starts a task goes on before the task runs, so what the task
 * raises never comes back to it.
 */
export function canEndCaller(effect: Effect): effect is Invocation {
  return effect.type === "invocation" && effect.startsTask !== true;
}

function invocationsOf(summary: BehavioralSummary): Invocation[] {
  return summary.transitions.flatMap((transition) =>
    transition.effects.filter(canEndCaller),
  );
}
