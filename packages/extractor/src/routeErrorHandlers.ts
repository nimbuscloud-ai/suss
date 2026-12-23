/**
 * Which of a route's error handlers respond to an exception, and in what
 * order they are tried.
 */

import {
  type Answer,
  catchMatch,
  type ExceptionRead,
  passesTests,
  unlikelier,
} from "./caughtOnTheWay.js";
import { runsForEveryRequest } from "./registeredUnder.js";

import type {
  BehavioralSummary,
  ConfidenceInfo,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

/** A wrapper's reference on the wrapped unit, beside the summary it points at. */
export interface ResolvedWrapper {
  reference: WrapperReference;
  summary: BehavioralSummary;
}

/**
 * A throw that ends a path, and whether it surely leaves the unit: a
 * handler around a call may have caught it. `doubt` is set where the
 * framework may not hand it to the error handlers at all.
 */
export interface Throw {
  exception: ExceptionRead;
  sure: boolean;
  doubt?: ConfidenceInfo;
}

export type Catch = "sure" | "uncertain";

/** Whether one of the route's error handlers surely catches the throw, may catch it, or cannot. */
export function caughtOnRoute(
  handlers: readonly ResolvedWrapper[],
  exception: ExceptionRead,
): Catch | "no" {
  const matches = handlers.map((handler) => handlerCatches(handler, exception));
  if (matches.includes("yes")) {
    return "sure";
  }
  return matches.includes("maybe") ? "uncertain" : "no";
}

/**
 * Whether an error handler responds to this exception: its registration
 * lists the class, and where its paths test the class, the paths the
 * exception can take respond. One that hands the error on to the next
 * handler, or throws, does not respond.
 */
export function handlerCatches(
  handler: ResolvedWrapper,
  exception: ExceptionRead,
): Answer {
  const answer = catchesByClass(handler, exception);
  return answer === "yes" && !runsForEveryRequest(handler.reference)
    ? "maybe"
    : answer;
}

function catchesByClass(
  handler: ResolvedWrapper,
  exception: ExceptionRead,
): Answer {
  const listed = catchMatch(handler.reference, exception);
  const paths = handler.summary.transitions;
  if (listed === "no" || !paths.some((t) => t.handedError !== undefined)) {
    return listed;
  }
  const taken = paths.filter((path) => pathRuns(path, exception) !== "no");
  return unlikelier(listed, allRespond(taken));
}

/** Whether every one of these paths responds, none does, or some do. */
function allRespond(paths: readonly Transition[]): Answer {
  const responding = paths.filter(responds).length;
  if (responding === 0) {
    return "no";
  }
  return responding === paths.length ? "yes" : "maybe";
}

function responds(path: Transition): boolean {
  return path.output.type !== "delegate" && path.output.type !== "throw";
}

/**
 * Whether a path through an error handler runs for this exception, by the
 * class tests on it alone. The handler's paths divide what it is handed
 * between them, so a condition of another kind decides which path runs,
 * not whether one does. One with no tests runs for any.
 */
export function pathRuns(path: Transition, exception: ExceptionRead): Answer {
  return passesTests(path.handedError?.tests ?? [], exception);
}

/**
 * The handlers that catch one throw. Each that lists no classes catches
 * it, and of those that list classes, the ones `catchersOf` finds. Where
 * the framework picks the nearest class, the handlers are tried in the
 * order `triedFor` gives. A throw a handler around a call may have caught
 * is caught uncertainly.
 */
export function catchersFor(
  handlers: readonly ResolvedWrapper[],
  one: Throw,
): Map<ResolvedWrapper, Catch> {
  const found = new Map<ResolvedWrapper, Catch>();
  const how = (catching: Catch): Catch => (one.sure ? catching : "uncertain");
  if (handlers.some((handler) => handler.reference.picksNearestClass)) {
    const tried = triedFor(handlers, one.exception);
    for (const [handler, catching] of catchersOf(tried, one.exception)) {
      found.set(handler, how(catching));
    }
    return found;
  }

  for (const handler of handlers) {
    if (handler.reference.catches === undefined) {
      const runs = runsForEveryRequest(handler.reference);
      found.set(handler, how(runs ? "sure" : "uncertain"));
    }
  }

  const listing = handlers.filter(
    (handler) => handler.reference.catches !== undefined,
  );
  for (const [handler, catching] of catchersOf(listing, one.exception)) {
    found.set(handler, how(catching));
  }
  return found;
}

/**
 * The handlers in the order the framework tries them for this exception.
 * Those tried in the order they were registered come first, as an object
 * with its own handlers takes the exception before the app does, and of
 * those, one that lists no class is the default left for the rest. The
 * app's come after, for the exception's own class first.
 */
function triedFor(
  handlers: readonly ResolvedWrapper[],
  exception: ExceptionRead,
): ResolvedWrapper[] {
  const inOrder = handlers.filter(
    (handler) => !handler.reference.picksNearestClass,
  );
  return [
    ...inOrder.filter((handler) => handler.reference.catches !== undefined),
    ...inOrder.filter((handler) => handler.reference.catches === undefined),
    ...nearestClassFirst(
      handlers.filter((handler) => handler.reference.picksNearestClass),
      exception,
    ),
  ];
}

/**
 * Handlers ordered by the class each lists: the exception's own, then
 * each class it inherits from in turn, and last the ones that list no
 * class. A handler that may list a class the run did not place goes
 * first, since that class may be nearer than any read. Of two for one
 * class, the later registration wins.
 */
function nearestClassFirst(
  handlers: readonly ResolvedWrapper[],
  exception: ExceptionRead,
): ResolvedWrapper[] {
  const lineage = [
    exception.exceptionType,
    ...(exception.exceptionAncestors ?? []),
  ];
  const nearness = (handler: ResolvedWrapper): number => {
    const listed = handler.reference.catches;
    if (listed === undefined) {
      return Number.POSITIVE_INFINITY;
    }

    if (catchMatch(handler.reference, exception) === "maybe") {
      return -1;
    }
    const at = lineage.findIndex(
      (name) => name !== null && listed.includes(name),
    );
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  return handlers
    .map((handler, order) => ({ handler, order, near: nearness(handler) }))
    .sort((a, b) => a.near - b.near || b.order - a.order)
    .map(({ handler }) => handler);
}

/**
 * The handlers that may catch one throw, tried in the order they are
 * listed. The first that surely catches it ends the search, and is
 * itself uncertain when a handler tried before it may catch the throw.
 * One that doesn't run for every request leaves the throw to the next.
 */
function catchersOf(
  handlers: readonly ResolvedWrapper[],
  exception: ExceptionRead,
): Array<[ResolvedWrapper, Catch]> {
  const found: Array<[ResolvedWrapper, Catch]> = [];
  for (const handler of handlers) {
    const match = catchMatch(handler.reference, exception);
    if (match === "yes" && runsForEveryRequest(handler.reference)) {
      found.push([handler, found.length === 0 ? "sure" : "uncertain"]);
      return found;
    }

    if (match !== "no") {
      found.push([handler, "uncertain"]);
    }
  }
  return found;
}
