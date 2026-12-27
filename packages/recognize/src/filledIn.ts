/**
 * What an expression is worth for each caller, when the function it is
 * written in leaves part of it to its callers.
 *
 * `process.env[name]` in a helper reads whatever the helper's callers
 * pass, and the walk goes out one call at a time until nothing in the
 * expression depends on a caller. The rules say which calls run a
 * function, and the shared evaluator says what the expression is worth
 * through the calls so far, so every language and every kind of boundary
 * takes this one walk. DESIGN.md, under "A value the callers fill in",
 * says where it stops.
 */

import { spanOfKey } from "@suss/resolution";
import {
  isUndefined,
  joinAll,
  literalsOf,
  takenOverUnread,
} from "@suss/values";

import { afterCall, isDecidedIn, questionsAbout } from "./undecidedCallee.js";

import type { UnreadReason } from "@suss/behavioral-ir";
import type { ReadFilledIn } from "@suss/extractor";
import type { Caller, CallerQuestions, PassedQuestion } from "@suss/resolution";
import type { CallInto, Evaluator, Value } from "@suss/values";
import type { CalleeAnswers, UndecidedCallee } from "./undecidedCallee.js";

/** An expression whose value a function may leave to its callers. */
export interface Blank<N> {
  /** The key of what the expression belongs to, such as the read whose name it is. */
  readonly site: string;
  readonly expression: N;
}

/** Why the walk went no further out. */
export type ChainEnd =
  /** Nothing in the value depends on a caller any more. */
  | "settled"
  /** The value still depends on a function that no call was found for. */
  | "notCalled"
  /** The function goes to code that isn't in the run, which decides what to call it with. */
  | "handedOver"
  /** The function it depends on is in the chain already. */
  | "again"
  /** The expression has as many chains as the walk follows. */
  | "tooMany";

/** What an expression is worth when it runs from one chain of calls. */
export interface FilledIn {
  readonly site: string;
  readonly value: Value;
  /** The calls, innermost first. The last one is where the value gets its last part. */
  readonly calls: readonly Caller[];
  readonly end: ChainEnd;
}

/** What the walk asks of an adapter. */
export interface CallerSource<N extends object> extends CallerQuestions {
  evaluatorFor(node: N): Evaluator<N>;
  nodeOf(key: string): N | null;
  /** The key the facts give a function, or null when they state none. */
  keyOf(fn: N): string | null;
}

/** How many chains one expression may have before the walk stops going further out. */
export const CHAINS_FOLLOWED = 500;

/** With more options than this at one call, the value counts as unread. */
const OPTIONS_AT_ONE_CALL = 16;

interface Chain<N> {
  readonly blank: Blank<N>;
  readonly calls: readonly Caller[];
  readonly value: Value;
  /** The function whose callers the value still needs, or null when it needs none. */
  readonly needs: string | null;
  /** The calls in it that may run something else than the chain says. */
  readonly undecided: readonly UndecidedCallee[];
}

/** Every text a value can be, or null when part of it is unread. */
function textsOf(value: Value): readonly string[] | null {
  return takenOverUnread(value) ? null : literalsOf(value, OPTIONS_AT_ONE_CALL);
}

/** What the walk finds, for each expression that needs a caller. */
export interface FoundByCallers<Entry> {
  /** By the last call of each chain that leads to an expression. */
  readonly byCall: ReadonlyMap<string, readonly Entry[]>;
  /** Why an expression may have more callers than these, by its site. None when nothing says that it has. */
  readonly unreadCallers: ReadonlyMap<string, UnreadReason>;
}

/** What each way for a chain to end says about the callers beyond it. */
const CALLERS_BEYOND: Record<ChainEnd, UnreadReason | null> = {
  settled: null,
  notCalled: "noCaller",
  handedOver: "handedOver",
  again: null,
  tooMany: "tooManyCallers",
};

/** The reason an expression gets when it has several, first the one that says the most about where to look. */
const REASONS_IN_ORDER: readonly UnreadReason[] = [
  "tooManyCallers",
  "handedOver",
  "unreadCaller",
  "noCaller",
];

/**
 * Each expression's value for every chain of calls that leads to it. The
 * rules run at most three times in a round: for the callers, for their
 * callees, and for what they pass to a callee's parameter.
 */
export function filledInByCallers<N extends object>(
  blanks: readonly Blank<N>[],
  source: CallerSource<N>,
  chainsFollowed: number = CHAINS_FOLLOWED,
): FoundByCallers<FilledIn> {
  const found = new Map<string, FilledIn[]>();
  const reasons = new Map<string, Set<UnreadReason>>();
  const mayMiss = (site: string, reason: UnreadReason): void => {
    reasons.set(site, (reasons.get(site) ?? new Set()).add(reason));
  };
  const end = ({ blank, value, calls }: Chain<N>, why: ChainEnd): void => {
    const beyond = CALLERS_BEYOND[why];
    if (beyond !== null) {
      mayMiss(blank.site, beyond);
    }

    const last = calls.at(-1);
    if (last === undefined) {
      return;
    }
    const entries = found.get(last.call) ?? [];
    entries.push({ site: blank.site, value, calls, end: why });
    found.set(last.call, entries);
  };

  const followed = new Map<Blank<N>, number>();
  let open = blanks
    .map((blank) => throughCalls(blank, [], [], source))
    .filter((chain) => chain.needs !== null);
  while (open.length > 0) {
    const needed = [...new Set(open.flatMap(({ needs }) => needs ?? []))];
    const callers = source.callersOf(needed);
    const unread = new Set(
      needed.filter((fn) => source.mayHaveUnreadCallers(fn)),
    );
    const steps: StepOut<N>[] = [];
    for (const chain of open) {
      const { blank } = chain;
      const needs = chain.needs ?? "";
      const calls = callers.get(needs) ?? [];
      if (unread.has(needs)) {
        mayMiss(blank.site, "unreadCaller");
      }
      const sofar = followed.get(blank) ?? 0;
      const stop = stopsAt(chain, calls, sofar >= chainsFollowed);
      if (stop !== null) {
        end(chain, stop);
        continue;
      }
      followed.set(blank, sofar + calls.length);
      steps.push(...calls.map((caller) => ({ chain, caller })));
    }

    const answers = calleeAnswers(steps, source);
    open = [];
    for (const step of steps) {
      const longer = chainAfter(step, answers, source);
      if (longer === null) {
        continue;
      }

      if (longer.needs !== null) {
        open.push(longer);
        continue;
      }

      const { passes } = step.caller;
      end(longer, passes === "handedOver" ? passes : "settled");
    }
  }
  return { byCall: found, unreadCallers: firstReasons(reasons) };
}

function firstReasons(
  reasons: ReadonlyMap<string, ReadonlySet<UnreadReason>>,
): ReadonlyMap<string, UnreadReason> {
  const first = new Map<string, UnreadReason>();
  for (const [site, given] of reasons) {
    const reason = REASONS_IN_ORDER.find((one) => given.has(one));
    if (reason !== undefined) {
      first.set(site, reason);
    }
  }
  return first;
}

/** A chain, and one of the calls that run the function it needs the callers of. */
interface StepOut<N> {
  readonly chain: Chain<N>;
  readonly caller: Caller;
}

/** The chain with this call at its end, or null when a chain through this call never runs. */
function chainAfter<N extends object>(
  { chain: { blank, calls, undecided }, caller }: StepOut<N>,
  answers: CalleeAnswers,
  source: CallerSource<N>,
): Chain<N> | null {
  const through = [...calls, caller];
  if (caller.passes === "handedOver") {
    return unreadThrough(blank, through);
  }

  const after = afterCall(undecided, caller, answers);
  if (after.kind === "runsAnother") {
    return null;
  }

  return after.kind === "unread"
    ? unreadThrough(blank, through)
    : throughCalls(blank, through, after.undecided, source);
}

/** Asks what these steps have to know about callees, each thing once. */
function calleeAnswers<N extends object>(
  allSteps: readonly StepOut<N>[],
  source: CallerSource<N>,
): CalleeAnswers {
  const steps = allSteps.filter(({ caller }) => caller.passes !== "handedOver");
  const calls = new Set(steps.map(({ caller }) => caller.call));
  const checks = source.calleeChecksAt([...calls]);
  const questions = new Map(
    steps
      .flatMap(({ chain, caller }) => questionsAbout(chain.undecided, caller))
      .map((question) => [textOf(question), question]),
  );
  const passed = source.calleesPassedAt([...questions.values()]);
  const answered = new Map(
    [...questions.keys()].map((question, at) => [question, passed[at]]),
  );
  return {
    checkOf: (call) => checks.get(call),
    passedFor: (question) => answered.get(textOf(question)),
  };
}

const textOf = ({ call, parameter, method }: PassedQuestion): string =>
  JSON.stringify([call, parameter, method]);

/** Why the walk doesn't go past this chain, or null when it does. */
function stopsAt<N>(
  { calls, needs }: Chain<N>,
  callers: readonly Caller[],
  followedEnough: boolean,
): ChainEnd | null {
  if (calls.some(({ fn }) => fn === needs)) {
    return "again";
  }
  if (callers.length === 0) {
    return "notCalled";
  }
  // The function's own callers are always read, however many there are.
  return calls.length > 0 && followedEnough ? "tooMany" : null;
}

/** The expression's value through these calls, and the function whose callers it still needs. */
function throughCalls<N extends object>(
  blank: Blank<N>,
  calls: readonly Caller[],
  undecided: readonly UndecidedCallee[],
  source: CallerSource<N>,
): Chain<N> {
  const { expression } = blank;
  const chain = chainNodes(calls, source);
  if (chain === null) {
    return unreadThrough(blank, calls);
  }
  const evaluator = source.evaluatorFor(expression);
  const outermost = chain.at(-1)?.call ?? expression;
  const functions = evaluator.functionsAround(outermost);
  const settled = (value: Value): Chain<N> =>
    mayRunAnother(undecided, functions, source)
      ? unreadThrough(blank, calls)
      : { blank, calls, value, needs: null, undecided };
  for (const [at, fn] of functions.entries()) {
    const { value, readsOpen } = evaluator.valueThrough(expression, chain, {
      open: fn,
      around: functions.slice(at + 1),
    });
    if (textsOf(value) !== null) {
      return settled(value);
    }
    const needs = readsOpen ? source.keyOf(fn) : null;
    if (needs !== null) {
      return { blank, calls, value, needs, undecided };
    }
  }
  const { value } = evaluator.valueThrough(expression, chain);
  if (textsOf(value) !== null) {
    return settled(value);
  }
  const byReceiver = chainsByReceiver(chain, calls).map(
    (one) => evaluator.valueThrough(expression, one).value,
  );
  return settled(byReceiver.length === 0 ? value : joinAll(byReceiver));
}

/**
 * Whether a call in the chain may run something else each time that the
 * last one runs. A parameter of the function around the last call isn't
 * one of these, since that function does run whatever it is passed.
 */
function mayRunAnother<N extends object>(
  undecided: readonly UndecidedCallee[],
  functions: readonly N[],
  source: CallerSource<N>,
): boolean {
  const open = undecided.filter(({ runsOthers }) => runsOthers);
  if (open.length === 0) {
    return false;
  }
  const around = functions.flatMap((fn) => source.keyOf(fn) ?? []);
  return open.some((one) => !isDecidedIn(one, around));
}

const UNREAD: Value = { kind: "hole", name: "value" };

function unreadThrough<N>(blank: Blank<N>, calls: readonly Caller[]): Chain<N> {
  return { blank, calls, value: UNREAD, needs: null, undecided: [] };
}

/**
 * The chain once for each instance that its calls may have for a receiver.
 * Empty when no receiver was found, or when there are too many to list.
 */
function chainsByReceiver<N>(
  chain: readonly CallInto<N>[],
  calls: readonly Caller[],
): readonly (readonly CallInto<N>[])[] {
  if (calls.every(({ receivers }) => receivers.length === 0)) {
    return [];
  }
  let chains: readonly (readonly CallInto<N>[])[] = [[]];
  for (const [at, one] of chain.entries()) {
    const receivers = calls[at]?.receivers ?? [];
    const made =
      receivers.length === 0
        ? [one]
        : receivers.map((site) => ({ ...one, site }));
    if (chains.length * made.length > OPTIONS_AT_ONE_CALL) {
      return [];
    }
    chains = chains.flatMap((inner) => made.map((last) => [...inner, last]));
  }
  return chains;
}

/** The nodes of a chain, or null when the adapter has none for one of its keys. */
function chainNodes<N extends object>(
  calls: readonly Caller[],
  source: CallerSource<N>,
): readonly CallInto<N>[] | null {
  const chain: CallInto<N>[] = [];
  for (const { call, fn, passes } of calls) {
    const callNode = source.nodeOf(call);
    const runs = source.nodeOf(fn);
    if (callNode === null || runs === null) {
      return null;
    }
    chain.push({ call: callNode, runs, argumentsMoved: passes === "moved" });
  }
  return chain;
}

/** What each way for a chain to end says about a value that is still unread. */
const REASON_BY_END: Record<ChainEnd, UnreadReason> = {
  settled: "unreadValue",
  notCalled: "noCaller",
  handedOver: "handedOver",
  again: "unreadValue",
  tooMany: "tooManyCallers",
};

/** What a call says about it, by how it passes its arguments. */
const REASON_BY_CALL: Record<Caller["passes"], UnreadReason | null> = {
  inPlace: null,
  spread: "spreadArguments",
  moved: "boundArguments",
  handedOver: "handedOver",
};

/** Why the value at the end of a chain is unread. The outermost call that says why comes first. */
function unreadReasonOf({ calls, end }: FilledIn): UnreadReason {
  const reasons = calls.flatMap(({ passes }) => REASON_BY_CALL[passes] ?? []);
  return reasons.at(-1) ?? REASON_BY_END[end];
}

/**
 * The reads whose key each call decides. A call that leaves a key unread
 * still gets an entry, since the read does run from there. A function
 * that calls itself gets none for that call: its other callers have one.
 */
export function readsFilledIn<N extends object>(
  keys: readonly Blank<N>[],
  source: CallerSource<N>,
): FoundByCallers<ReadFilledIn> {
  const found = new Map<string, readonly ReadFilledIn[]>();
  const { byCall, unreadCallers } = filledInByCallers(keys, source);
  for (const [call, filled] of byCall) {
    const reads = filled.flatMap((one): ReadFilledIn[] => {
      const { site, value, end } = one;
      if (end === "again" || isUndefined(value) || isWrittenInCall(one)) {
        return [];
      }
      const entries = textsOf(value);
      return entries === null
        ? [{ site, entries, unread: unreadReasonOf(one) }]
        : [{ site, entries }];
    });
    if (reads.length > 0) {
      found.set(call, reads);
    }
  }
  return { byCall: found, unreadCallers };
}

/**
 * Whether the read is in a callback that the call was written with, as in
 * `names.filter((name) => !process.env[name])`. The function around the
 * call lists that read already.
 */
function isWrittenInCall({ calls, end }: FilledIn): boolean {
  const [only] = calls;
  if (end !== "handedOver" || calls.length !== 1 || only === undefined) {
    return false;
  }
  const callback = spanOfKey(only.fn);
  const call = spanOfKey(only.call);
  return (
    callback !== null &&
    call !== null &&
    callback.file === call.file &&
    callback.start >= call.start &&
    callback.end <= call.end
  );
}
