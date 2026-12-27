/**
 * Whether a chain of calls runs what it seems to, when one of its calls
 * runs whatever a caller further out passes.
 *
 * `relay(load, "PORT")` runs `load("PORT")`, and another caller of
 * `relay` passes `store`. The chain from `store` through the `fn(key)`
 * in `relay` to the first caller is one that never runs. The rules don't
 * know which caller comes next, so the walk checks it at each step out.
 */

import type {
  CalleeCheck,
  CalleeParameter,
  Caller,
  PassedCallee,
  PassedQuestion,
} from "@suss/resolution";

/** A call in a chain that may run something else than the chain says. */
export interface UndecidedCallee {
  /** The function that the chain says the call runs. */
  readonly fn: string;
  /** The parameters that the callee may come from. Empty when no caller further out says which one it is. */
  readonly from: readonly CalleeParameter[];
  /** Whether another function was found that the call may run. */
  readonly runsOthers: boolean;
}

/** What one more call out says about the callees that were undecided. */
export type AfterCall =
  /** The call passes something else, so the chain never runs. */
  | { readonly kind: "runsAnother" }
  /** The call decides one of them, and nothing says how. */
  | { readonly kind: "unread" }
  | { readonly kind: "runs"; readonly undecided: readonly UndecidedCallee[] };

/** What the rules say about the calls of one round. */
export interface CalleeAnswers {
  checkOf(call: string): CalleeCheck | undefined;
  passedFor(question: PassedQuestion): PassedCallee | undefined;
}

/** What a call that nobody was asked about counts as: one that runs the function. */
const UNASKED: CalleeCheck = { runsSeveral: false, certain: [], from: [] };

/** Whether one of these functions has the parameter that the callee comes from. */
export function isDecidedIn(
  { from }: UndecidedCallee,
  functions: readonly string[],
): boolean {
  return from.some(({ of }) => of.some((fn) => functions.includes(fn)));
}

/** What `afterCall` needs to know about the parameters that this call passes something to. */
export function questionsAbout(
  undecided: readonly UndecidedCallee[],
  caller: Caller,
): readonly PassedQuestion[] {
  return undecided.flatMap((one) =>
    isDecidedIn(one, [caller.fn]) ? questionsFor(one, caller) : [],
  );
}

/** Empty when no single parameter decides it, or when the arguments may be somewhere else. */
function questionsFor(
  { from }: UndecidedCallee,
  { call, passes }: Caller,
): readonly PassedQuestion[] {
  const [callee] = from;
  return from.length !== 1 || callee === undefined || passes !== "inPlace"
    ? []
    : callee.methods.map((method) => ({
        call,
        parameter: callee.parameter,
        method,
      }));
}

/** What is undecided in a chain once this call is its last. */
export function afterCall(
  undecided: readonly UndecidedCallee[],
  caller: Caller,
  answers: CalleeAnswers,
): AfterCall {
  const steps = undecided.map((one) =>
    isDecidedIn(one, [caller.fn]) ? stepOut(one, caller, answers) : one,
  );
  if (steps.includes("runsAnother")) {
    return { kind: "runsAnother" };
  }

  if (steps.includes("unread")) {
    return { kind: "unread" };
  }

  const left = steps.flatMap((step) => (typeof step === "string" ? [] : step));
  const check = answers.checkOf(caller.call) ?? UNASKED;
  return { kind: "runs", undecided: [...left, ...undecidedAt(caller, check)] };
}

type Step = "runsAnother" | "unread" | "decided" | UndecidedCallee;

function stepOut(
  one: UndecidedCallee,
  caller: Caller,
  answers: CalleeAnswers,
): Step {
  const [callee] = one.from;
  const passed = questionsFor(one, caller).flatMap(
    (question) => answers.passedFor(question) ?? [],
  );
  if (callee === undefined || passed.length === 0) {
    return "unread";
  }

  const passedOn = passed.find((each) => each.passedOn !== null)?.passedOn;
  if (passedOn) {
    return { ...one, from: [{ ...callee, ...passedOn }] };
  }

  const functions = passed.flatMap((each) => each.functions);
  if (functions.includes(one.fn)) {
    return "decided";
  }

  const isKnown =
    functions.length > 0 && passed.every(({ isComplete }) => isComplete);
  return isKnown && !callee.optional ? "runsAnother" : "unread";
}

/** The callee of this call, unless the call runs the function whoever its caller is. */
function undecidedAt(
  { fn }: Caller,
  { runsSeveral, certain, from }: CalleeCheck,
): readonly UndecidedCallee[] {
  // A method that only one class has is that method.
  const open = from.filter(
    ({ methods }) => methods.includes(null) || runsSeveral,
  );
  // `(ready ? fn : load)(key)` may run `load`, whatever its caller passes.
  const isDecided = certain.includes(fn)
    ? open.every(({ optional }) => optional)
    : open.length === 0 && !runsSeveral;
  return isDecided ? [] : [{ fn, from: open, runsOthers: runsSeveral }];
}
