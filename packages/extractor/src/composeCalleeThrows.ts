/**
 * Adds to each unit that serves a request the ways a function it calls
 * can end that request instead.
 *
 * A route that calls a helper which raises `HTTPException(404)` sends a
 * 404 although nothing the route writes says so. The adapter records the
 * raise on the helper's summary, as a response or as a throw. The rules
 * follow the calls from one helper to the next, as far as no handler
 * around a call catches what it raises, and the route gets a transition
 * at its call for each raise that reaches it. A throw with no status the
 * framework sends counts only where an error handler surely catches it.
 * A `catch` that throws again what its calls raised adds a throw only
 * where a call couldn't pass that on. This package's DESIGN.md has more.
 */

import { createHash } from "node:crypto";

import {
  CallTargets,
  readWrapperMetadata,
  type WrapperIndex,
  withWrapperMetadata,
  wrapperFor,
  wrapperIndex,
} from "@suss/behavioral-ir";

import {
  catchMatch,
  classLibrariesOf,
  type ExceptionRead,
  handedOnBy,
  whyMaybeCaught,
  withoutClassLibraries,
} from "./caughtOnTheWay.js";
import {
  lowConfidence,
  routeCatchersOf,
  sendsResponses,
  uncaughtResponse,
  withContractStatusGaps,
  withDistinctIds,
} from "./composeWrappers.js";
import {
  canEndCaller,
  type HelperRaise,
  type Invocation,
  raisedByHelper,
  raiseGetsOut,
} from "./helperRaises.js";
import {
  caughtOnRoute,
  type RouteCatchers,
  whereTheyRun,
} from "./routeErrorHandlers.js";
import {
  anyFrameworkSendsFor,
  statusSentOn,
  uncaughtStatusOn,
} from "./thrownStatus.js";

import type {
  BehavioralSummary,
  ConfidenceInfo,
  Predicate,
  RaisedClass,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

type Output = Transition["output"];

/** A way a call ends its unit's request, and whether it surely can. */
interface AtCall {
  output: Output;
  /** On a throw, the class of what the call raised and the statuses it sets, for an error handler to read. */
  raised?: RaisedClass;
  sure: boolean;
  /** Set where the status sent is a fallback over a value suss didn't read, or the framework may not hand the throw on. */
  doubt?: ConfidenceInfo;
  /** Why a handler around the call may catch it, when the adapter said. */
  whyMaybeCaught?: string;
}

/** A route's error handlers: how many are registered, the ones the run has no summary for, and the rest beside what the framework catches. */
interface RouteHandlers {
  registered: number;
  unread: readonly WrapperReference[];
  read: RouteCatchers;
}

/** The unit whose calls are being read, with its error handlers. */
interface Caller {
  unit: BehavioralSummary;
  handlers: RouteHandlers;
  options: ComposeOptions;
}

/**
 * Every summary, with each unit that serves a request given a
 * transition for every way a helper it calls can end the request.
 */
export function composeCalleeThrows(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  const targets = new CallTargets(summaries);
  const raised = raisedByHelper(summaries, targets);
  const chain = wrapperIndex(summaries);
  return summaries.map((summary) =>
    servesRequests(summary)
      ? withCalleeThrows(summary, raised, targets, chain, options)
      : summary,
  );
}

/** A route, or code the framework runs around one. */
function servesRequests(summary: BehavioralSummary): boolean {
  return (
    summary.kind === "middleware" ||
    sendsResponses(summary.kind, summary.identity.boundaryBinding)
  );
}

function withCalleeThrows(
  unit: BehavioralSummary,
  raised: ReadonlyMap<BehavioralSummary, HelperRaise[]>,
  targets: CallTargets,
  chain: WrapperIndex,
  options: ComposeOptions,
): BehavioralSummary {
  const registered = (readWrapperMetadata(unit)?.applied ?? []).filter(
    (reference) => reference.onThrow === true,
  );
  const caller: Caller = {
    unit,
    handlers: {
      registered: registered.length,
      unread: registered.filter(
        (reference) => wrapperFor(chain, reference) === undefined,
      ),
      read: routeCatchersOf(unit, chain, options),
    },
    options,
  };
  // Passing a throw to `next` matters only where a rejection may not reach the handlers.
  const rejections = readWrapperMetadata(unit)?.rejections;
  const added = new Map<string, Transition>();
  const seen = new Set<string>();
  const dropping = new Set<string>();
  const ended = new Set<Transition>();
  for (const transition of unit.transitions) {
    transition.effects.forEach((effect, index) => {
      if (!canEndCaller(effect)) {
        return;
      }
      const site = `${effect.callee}@${effect.location?.start ?? ""}`;
      const under = callUnder(effect);
      const endsPath = effect.neverReturns === true;
      const callee = targets.reachedBy(effect, unit);
      const reached = callee === null ? undefined : raised.get(callee);
      if (reached === undefined || (seen.has(under) && !endsPath)) {
        return;
      }
      const past = raisesPast(effect, reached);
      const atCall = outputsAtCall(past, caller, endsPath);
      if (endsPath) {
        ended.add(transition);
      } else {
        seen.add(under);
        if (dropsWhatAHandlerMaySee(past, caller)) {
          dropping.add(under);
        }
      }
      const { conditions, ...way } = endsPath
        ? wayToItsEnd(transition, effect, atCall)
        : wayToTheCall(transition, effect, index);
      for (const { output, raised: thrown, sure, ...unsure } of atCall) {
        const doubt =
          unsure.doubt ??
          (unsure.whyMaybeCaught === undefined
            ? undefined
            : lowConfidence(unsure.whyMaybeCaught));
        const handedOn =
          rejections !== undefined &&
          output.type === "throw" &&
          handedOnBy(effect.caughtBy, thrown ?? { exceptionType: null });
        const id = transitionIdAtCall(unit, output, conditions, thrown);
        const key = `${site} ${id}`;
        const before = added.get(key);
        if (before !== undefined && (!sure || isSure(before))) {
          continue;
        }
        added.set(key, {
          id,
          conditions,
          output,
          ...way,
          ...(thrown === undefined ? {} : { raised: thrown }),
          ...(sure && !handedOn
            ? {}
            : {
                metadata: withWrapperMetadata(way.metadata, {
                  ...(sure ? {} : { catchUncertain: true }),
                  ...(handedOn ? { handedOn: true } : {}),
                }),
              }),
          ...(doubt === undefined ? {} : { confidence: doubt }),
        });
      }
    });
  }
  const own = withRethrowsSettled(
    ended.size === 0
      ? unit.transitions
      : unit.transitions.filter((transition) => !ended.has(transition)),
    dropping,
  );
  if (added.size === 0) {
    return own === unit.transitions ? unit : { ...unit, transitions: own };
  }
  const transitions = withDistinctIds([...own, ...added.values()]);
  // A status the contract declares that only a helper sends is produced.
  return options.gapHandling !== "silent"
    ? {
        ...unit,
        transitions,
        gaps: withContractStatusGaps(unit, transitions, []),
      }
    : { ...unit, transitions };
}

/** A transition for what a call throws, before it has the output. */
type Way = Omit<Transition, "id" | "output" | "raisedAtCalls">;

/** For a call that may come back: the tests around it, and that it throws this time. */
function wayToTheCall(
  transition: Transition,
  effect: Invocation,
  index: number,
): Way {
  return {
    conditions: [...(effect.preconditions ?? []), raisedAt(effect)],
    effects: transition.effects.slice(0, index + 1),
    location: effect.location ?? transition.location,
    isDefault: false,
  };
}

/**
 * For a call that never comes back: the path itself, which ends there. That
 * the call throws is a condition only beside another thing it can throw.
 */
function wayToItsEnd(
  transition: Transition,
  effect: Invocation,
  atCall: readonly AtCall[],
): Way {
  const { id: _id, output: _output, raisedAtCalls: _at, ...path } = transition;
  return {
    ...path,
    ...(atCall.length > 1
      ? { conditions: [...transition.conditions, raisedAt(effect)] }
      : {}),
    location: effect.location ?? transition.location,
  };
}

function isSure(transition: Transition): boolean {
  return readWrapperMetadata(transition)?.catchUncertain !== true;
}

/** What a helper raises that gets past the handlers around the call, less surely where one may catch it. */
function raisesPast(
  effect: Invocation,
  raises: readonly HelperRaise[],
): HelperRaise[] {
  return raises.flatMap((raise) => {
    const answer = raiseGetsOut(effect.caughtBy, raise);
    if (answer === "no") {
      return [];
    }
    const why =
      answer === "maybe" && raise.exception !== null
        ? whyMaybeCaught(effect.caughtBy, raise.exception, raise.arrival)
        : undefined;
    return [
      {
        ...raise,
        sure: raise.sure && answer === "yes",
        ...(why === undefined ? {} : { whyMaybeCaught: why }),
      },
    ];
  });
}

/**
 * What each outcome is at the call, each different one once, by status
 * and then by spelling, so the order does not depend on which summary
 * the run read first. A path that ends at the call keeps each of them, as
 * it keeps each throw the unit writes itself.
 */
function outputsAtCall(
  raises: readonly HelperRaise[],
  caller: Caller,
  endsPath: boolean,
): AtCall[] {
  const byKey = new Map<string, AtCall>();
  for (const raise of raises) {
    const atCall =
      outputAtCall(raise, caller) ??
      (endsPath ? { output: raise.output } : null);
    if (atCall !== null) {
      const { output, doubt = raise.doubt } = atCall;
      const handed = output.type === "throw" || mayBeHandled(raise, caller);
      const raised = handed ? classOf(raise) : undefined;
      const fields = raised?.statusFields;
      const respondedClass =
        output.type === "response" && raised !== undefined
          ? ` ${raised.exceptionType}`
          : "";
      const key =
        JSON.stringify(output) +
        respondedClass +
        (fields === undefined ? "" : ` ${JSON.stringify(fields)}`);
      const before = byKey.get(key);
      const sure = raise.sure || before?.sure === true;
      const kept = before === undefined || before.doubt !== undefined;
      const why = before?.whyMaybeCaught ?? raise.whyMaybeCaught;
      byKey.set(key, {
        output,
        ...(raised ? { raised } : {}),
        sure,
        ...(kept && doubt !== undefined ? { doubt } : {}),
        ...(sure || why === undefined ? {} : { whyMaybeCaught: why }),
      });
    }
  }
  return [...byKey]
    .sort(
      ([keyA, a], [keyB, b]) =>
        statusOf(a.output) - statusOf(b.output) || keyA.localeCompare(keyB),
    )
    .map(([, atCall]) => atCall);
}

/** The status an outcome sends, now or when nothing catches it, with one that has none last. */
function statusOf(output: Output): number {
  if (output.type === "response" && output.statusCode?.type === "literal") {
    return Number(output.statusCode.value);
  }
  return output.type === "throw" && output.statusWhenUncaught !== undefined
    ? output.statusWhenUncaught
    : Number.POSITIVE_INFINITY;
}

/**
 * The id `makeTransitionId` gives a raise the unit writes itself: the
 * unit's name, the status, and a hash of the conditions, so the id stays
 * the same until the call or what it raises changes. Two throws of one
 * class that set different statuses get different ids.
 */
function transitionIdAtCall(
  unit: BehavioralSummary,
  output: Output,
  conditions: readonly Predicate[],
  raised: RaisedClass | undefined,
): string {
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : "none";
  const fields = raised?.statusFields;
  // Hashed as the summary writes it, so a field composition takes off can't change the id.
  const written = withoutClassLibraries(output);
  const hashed =
    fields === undefined
      ? [conditions, written]
      : [conditions, written, fields];
  const hash = createHash("sha1")
    .update(JSON.stringify(hashed))
    .digest("hex")
    .slice(0, 7);
  return `${unit.identity.name}:throw:${status}:${hash}`;
}

/**
 * What a helper's ending is at the call in this unit. A wrapper, or a
 * route with error handlers, keeps a throw for composition to settle. A
 * route with neither gets the framework's status straight away. The
 * route's own framework says what status the fields of a throw send, and
 * a wrapper keeps the throw for the route to say.
 */
function outputAtCall(
  raise: HelperRaise,
  caller: Caller,
): { output: Output; doubt?: ConfidenceInfo } | null {
  const { output } = raise;
  if (output.type !== "throw") {
    return { output };
  }
  const { unit, handlers, options } = caller;
  const fields = raise.exception?.statusFields;
  const read = output.statusWhenUncaught ?? statusSentOn(unit, fields, options);
  const uncaught = uncaughtStatusOn(unit, output, classOf(raise), options);
  if (unit.kind === "middleware") {
    return uncaught !== undefined || anyFrameworkSendsFor(fields, options)
      ? { output }
      : null;
  }

  if (uncaught === undefined) {
    return surelyHandled(handlers, exceptionOfRaise(raise)) ? { output } : null;
  }
  // A rejection the framework never hands on stays a throw, and a fallback
  // status waits for composition to know the route's handlers.
  const rejections = readWrapperMetadata(unit)?.rejections;
  if (rejections?.reachHandlers === "no") {
    return { output };
  }
  if (handlers.registered > 0) {
    return read === undefined
      ? { output }
      : { output: { ...output, statusWhenUncaught: read } };
  }
  const doubt =
    uncaught.doubt ??
    (rejections === undefined ? undefined : lowConfidence(rejections.reason));
  return {
    output: uncaughtResponse(uncaught.statusCode),
    ...(doubt === undefined ? {} : { doubt }),
  };
}

function exceptionOfRaise(raise: HelperRaise): ExceptionRead {
  return raise.exception ?? { exceptionType: null };
}

/**
 * Whether an error handler may catch a raise, so it needs the raise's
 * class. The handlers are the route's, so a wrapper can't rule them out.
 */
function mayBeHandled(raise: HelperRaise, caller: Caller): boolean {
  return (
    raise.exception !== null &&
    (caller.unit.kind === "middleware" ||
      caughtOnRoute(caller.handlers.read, exceptionOfRaise(raise)) !== "no")
  );
}

/**
 * Whether an error handler on the route surely responds to the exception
 * where it runs. One that may not run counts, so what it sends is there
 * at low confidence. One the run has no summary for counts only when it
 * lists the class, since composition has nothing of it to add for a throw.
 */
function surelyHandled(
  { unread, read }: RouteHandlers,
  exception: ExceptionRead,
): boolean {
  return (
    unread.some(
      (handler) =>
        handler.catches !== undefined &&
        catchMatch(handler, exception) === "yes",
    ) || caughtOnRoute(whereTheyRun(read), exception) === "sure"
  );
}

/**
 * Whether a raise past the call goes unpassed there although an error
 * handler may see it. Code the framework runs around a route passes on
 * no throw without a status, and the route's handlers are not its own.
 */
function dropsWhatAHandlerMaySee(
  past: readonly HelperRaise[],
  caller: Caller,
): boolean {
  return past.some(
    (raise) =>
      outputAtCall(raise, caller) === null &&
      (caller.unit.kind === "middleware" || mayBeHandled(raise, caller)),
  );
}

/** A call, beside the handlers around it. A call folded with others is under their handlers as well on the paths that make them. */
function callUnder(effect: Invocation): string {
  const site = `${effect.callee}@${effect.location?.start ?? ""}`;
  return `${site} ${JSON.stringify(effect.caughtBy)}`;
}

/**
 * The unit's transitions, with a throw of what a `catch` caught left to
 * the calls in its `try` only where each of them passed on what it
 * raises. Otherwise the throw reaches the error handlers itself, and so
 * does a path's end at a call when the run doesn't know what it throws.
 */
function withRethrowsSettled(
  transitions: Transition[],
  dropping: ReadonlySet<string>,
): Transition[] {
  let changed = false;
  const settled = transitions.map((transition) => {
    if (
      transition.raisedAtCalls !== true ||
      !transition.effects.some(
        (effect) =>
          effect.type === "invocation" &&
          (effect.neverReturns === true ||
            (effect.caughtBy !== undefined && dropping.has(callUnder(effect)))),
      )
    ) {
      return transition;
    }
    changed = true;
    const { raisedAtCalls: _left, ...rest } = transition;
    return rest;
  });
  return changed ? settled : transitions;
}

/** The class of what a raise throws, with the statuses it sets, where the run read the class. */
function classOf(raise: HelperRaise): RaisedClass | undefined {
  const exception = raise.exception;
  if (exception === null || exception.exceptionType === null) {
    return undefined;
  }
  const {
    exceptionAncestors,
    ancestryIncomplete,
    mayBeSubclass,
    orClasses,
    statusFields,
  } = exception;
  return {
    exceptionType: exception.exceptionType,
    ...(exceptionAncestors === undefined
      ? {}
      : { exceptionAncestors: [...exceptionAncestors] }),
    ...(ancestryIncomplete === true ? { ancestryIncomplete: true } : {}),
    ...(mayBeSubclass === undefined ? {} : { mayBeSubclass }),
    ...classLibrariesOf(exception),
    ...(orClasses === undefined ? {} : { orClasses: [...orClasses] }),
    ...(statusFields === undefined
      ? {}
      : { statusFields: { ...statusFields } }),
    ...(exception.statusUnread === undefined
      ? {}
      : { statusUnread: [...exception.statusUnread] }),
  };
}

/** The condition a helper's ending comes under at the call: the call raised it. */
function raisedAt(effect: Invocation): Predicate {
  return {
    type: "opaque",
    sourceText: `${effect.callee} throws`,
    reason: "complexExpression",
  };
}
