/**
 * What gets an exception a route raises, and in what order it is tried:
 * the error handlers the app registers, and the framework, which responds
 * to some exceptions by itself. FastAPI sends an `HTTPException` with its
 * own handler, so an app's handler for `Exception` never sees one.
 */

import {
  type Answer,
  catchMatch,
  classUnread,
  type ExceptionRead,
  passesTests,
  unlikelier,
} from "./caughtOnTheWay.js";
import { runsForEveryRequest } from "./registeredUnder.js";

import type {
  BehavioralSummary,
  CaughtClasses,
  ConfidenceInfo,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

/** A wrapper's reference on the wrapped unit, beside the summary it points at. */
export interface ResolvedWrapper {
  reference: WrapperReference;
  summary: BehavioralSummary;
}

/** The exceptions a framework responds to by itself, and when its turn comes among the app's error handlers. */
export interface FrameworkCatches extends CaughtClasses {
  /**
   * `nearestClass` makes the framework's handler one more of the app's,
   * registered before them, so the one for the class nearest the
   * exception's gets it. `beforeDefault` puts it after the handlers that
   * list a class, and before one that lists none.
   */
  turn: "nearestClass" | "beforeDefault";
  /** The class every exception is under, `builtins.Exception`, which a handler lists to catch any. */
  everyExceptionIs: string;
}

/** What gets an exception a route raises. A framework that leaves every exception to the app has no `framework`. */
export interface RouteCatchers {
  handlers: readonly ResolvedWrapper[];
  /** The error handlers the run has no summary for. */
  unread?: readonly WrapperReference[] | undefined;
  framework?: FrameworkCatches | undefined;
}

/** The same catchers, with each handler that may not run for the unit taken to run. */
export function whereTheyRun({
  handlers,
  framework,
}: RouteCatchers): RouteCatchers {
  return {
    handlers: handlers.map(({ reference, summary }) => {
      const { mayNotRun: _doubt, conditions: _conditions, ...runs } = reference;
      return { reference: runs, summary };
    }),
    framework,
  };
}

/**
 * What gets an exception raised in a wrapper, or in the unit itself when
 * `from` is undefined. One raised outside the framework's error handling
 * goes past the framework and most of the app's handlers.
 */
export function reachedFrom(
  catchers: RouteCatchers,
  from: WrapperReference | undefined,
): RouteCatchers {
  const outside = from?.outsideErrorHandlers;
  if (outside === undefined) {
    return catchers;
  }
  const { handlers, framework } = catchers;
  return {
    handlers: handlers.filter(
      ({ reference: { catches, mayCatchAny } }) =>
        catches === undefined ||
        mayCatchAny === true ||
        catches.some((one) => outside.exceptFor.includes(one)),
    ),
    framework:
      framework === undefined ? undefined : { ...framework, catches: [] },
  };
}

/** One that is tried for an exception, with the classes it catches. */
type Tried =
  | { by: "app"; listed: WrapperReference; handler: ResolvedWrapper }
  | { by: "unread"; listed: WrapperReference }
  | { by: "framework"; listed: FrameworkCatches };

/**
 * A throw that ends a path, and whether it surely leaves the unit: a
 * handler around a call may have caught it. `doubt` is set where the
 * framework may not hand it to the error handlers at all, and `from` to
 * the wrapper it was raised in. `refusedInputs` has the parts of the
 * request the framework raised it for, when it did so before the code ran.
 */
export interface Throw {
  exception: ExceptionRead;
  sure: boolean;
  from?: WrapperReference | undefined;
  doubt?: ConfidenceInfo;
  refusedInputs?: string[] | undefined;
}

export type Catch = "sure" | "uncertain";

/** Whether one of the app's error handlers surely responds to the exception, may, or doesn't. The framework may respond before them. */
export function caughtOnRoute(
  catchers: RouteCatchers,
  exception: ExceptionRead,
): Catch | "no" {
  if (catchers.handlers.length === 0) {
    return "no";
  }

  const mayRespond = { app: false, framework: false };
  for (const one of triedFor(catchers, exception)) {
    if (one.by === "unread") {
      continue;
    }

    const answer = respondsTo(one, exception, catchers);
    if (answer === "yes") {
      const first = one.by === "app" ? "sure" : "no";
      const other = one.by === "app" ? "framework" : "app";
      return mayRespond[other] ? "uncertain" : first;
    }
    mayRespond[one.by] ||= answer === "maybe";
  }
  return mayRespond.app ? "uncertain" : "no";
}

/** An error handler the run has no summary for, when it may get the exception before anything that surely responds to it. */
export function unreadCatcher(
  catchers: RouteCatchers,
  exception: ExceptionRead,
): WrapperReference | undefined {
  if (catchers.unread === undefined || catchers.unread.length === 0) {
    return undefined;
  }

  for (const one of triedFor(catchers, exception)) {
    const answer = respondsTo(one, exception, catchers);
    if (one.by === "unread" && answer !== "no") {
      return one.listed;
    }

    if (answer === "yes") {
      return undefined;
    }
  }
  return undefined;
}

function respondsTo(
  one: Tried,
  exception: ExceptionRead,
  catchers: RouteCatchers,
): Answer {
  return one.by === "app"
    ? handlerCatches(one, exception, catchers)
    : matchOf(one, exception, catchers);
}

/**
 * Whether an error handler responds to this exception: its registration
 * lists the class, and where its paths test the class, the paths the
 * exception can take respond. One that hands the error on to the next
 * handler, or throws, does not respond.
 */
function handlerCatches(
  tried: Extract<Tried, { by: "app" }>,
  exception: ExceptionRead,
  catchers: RouteCatchers,
): Answer {
  const listed = matchOf(tried, exception, catchers);
  const paths = tried.handler.summary.transitions;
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
 * Whether one of those tried is handed the exception, going by the
 * classes it lists and the status it is for. A class the run couldn't
 * read is still under the one every exception is under. A handler that
 * may not run for the unit is handed nothing surely.
 */
function matchOf(
  one: Tried,
  exception: ExceptionRead,
  { framework }: RouteCatchers,
): Answer {
  const listsEvery =
    framework !== undefined &&
    classUnread(exception) &&
    one.listed.catches?.includes(framework.everyExceptionIs) === true;
  const answer = listsEvery ? "yes" : catchMatch(one.listed, exception);
  if (one.by === "framework") {
    return answer;
  }
  const withStatus = unlikelier(answer, statusMatch(one.listed, exception));
  return runsForEveryRequest(one.listed)
    ? withStatus
    : unlikelier(withStatus, "maybe");
}

/** Whether the exception has the status a handler is registered for, "maybe" where the run read no status on it. */
function statusMatch(
  { catchesStatus }: WrapperReference,
  exception: ExceptionRead,
): Answer {
  if (catchesStatus === undefined) {
    return "yes";
  }
  const status = exception.statusFields?.[catchesStatus.field];
  if (status === undefined) {
    return "maybe";
  }
  return status === catchesStatus.status ? "yes" : "no";
}

/**
 * The app's handlers that catch one throw. Where the framework picks the
 * nearest class or responds to some classes itself, they are tried in the
 * order `triedFor` gives. Otherwise each that lists no classes catches
 * it, and of those that list classes, the ones `catchersOf` finds. A
 * throw a handler around a call may have caught is caught uncertainly.
 */
export function catchersFor(
  catchers: RouteCatchers,
  one: Throw,
): Map<ResolvedWrapper, Catch> {
  const { handlers, framework } = catchers;
  const found = new Map<ResolvedWrapper, Catch>();
  if (handlers.length === 0) {
    return found;
  }

  const how = (catching: Catch): Catch => (one.sure ? catching : "uncertain");
  const add = (tried: readonly Tried[]): void => {
    for (const [handler, catching] of catchersOf(
      tried,
      one.exception,
      catchers,
    )) {
      found.set(handler, how(catching));
    }
  };
  const registered = handlers.map(ofApp);
  if (framework !== undefined || registered.some(picksNearestClass)) {
    add(triedFor(catchers, one.exception));
    return found;
  }

  for (const handler of handlers) {
    if (handler.reference.catches === undefined) {
      const runs = runsForEveryRequest(handler.reference);
      found.set(handler, how(runs ? "sure" : "uncertain"));
    }
  }
  add(registered.filter(listsClasses));
  return found;
}

/** One of the app's own error handlers, among those tried. */
type Registered = Exclude<Tried, { by: "framework" }>;

function picksNearestClass({ listed }: Registered): boolean {
  return listed.picksNearestClass === true;
}

function listsClasses({ listed }: Registered): boolean {
  return listed.catches !== undefined;
}

function ofApp(handler: ResolvedWrapper): Registered {
  return { by: "app", listed: handler.reference, handler };
}

function registeredOn({ handlers, unread = [] }: RouteCatchers): Registered[] {
  return [
    ...handlers.map(ofApp),
    ...unread.map((listed): Registered => ({ by: "unread", listed })),
  ];
}

/**
 * What is tried for this exception, in order. The handlers tried in the
 * order they were registered come first, as an object with its own
 * handlers takes the exception before the app does, and of those, one
 * that lists no class is the default left for the rest. The app's come
 * after, for the exception's own class first.
 */
function triedFor(catchers: RouteCatchers, exception: ExceptionRead): Tried[] {
  const { framework } = catchers;
  const registered = registeredOn(catchers);
  const inOrder = registered.filter((one) => !picksNearestClass(one));
  const own = (turn: FrameworkCatches["turn"]): Tried[] =>
    framework?.turn === turn && framework.catches?.length !== 0
      ? [{ by: "framework", listed: framework }]
      : [];
  return [
    ...inOrder.filter(listsClasses),
    ...own("beforeDefault"),
    ...inOrder.filter((one) => !listsClasses(one)),
    ...nearestClassFirst(
      [...own("nearestClass"), ...registered.filter(picksNearestClass)],
      exception,
      catchers,
    ),
  ];
}

/** Before any class, which is where Starlette and Flask look up a handler for the error's status. */
const STATUS_FIRST = -2;

/** Before any class the run read, since a class it didn't place may be nearer than any of them. */
const MAY_BE_NEARER = -1;

/**
 * Those tried, ordered by what each is for: the exception's status, its
 * own class, then each class it inherits from in turn, and last the ones
 * that list no class. Of two for one class, the later registration wins.
 */
function nearestClassFirst(
  tried: readonly Tried[],
  exception: ExceptionRead,
  catchers: RouteCatchers,
): Tried[] {
  if (tried.length < 2) {
    return [...tried];
  }

  const lineage = [
    exception.exceptionType,
    ...(exception.exceptionAncestors ?? []),
  ];
  const nearness = (one: Tried): number => {
    const { catches } = one.listed;
    if (catches === undefined) {
      return Number.POSITIVE_INFINITY;
    }

    if (one.by !== "framework" && one.listed.catchesStatus !== undefined) {
      return STATUS_FIRST;
    }

    if (catchMatch(one.listed, exception) === "maybe") {
      return matchOf(one, exception, catchers) === "yes"
        ? lineage.length
        : MAY_BE_NEARER;
    }
    const at = lineage.findIndex(
      (name) => name !== null && catches.includes(name),
    );
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  return tried
    .map((one, order) => ({ one, order, near: nearness(one) }))
    .sort((a, b) => a.near - b.near || b.order - a.order)
    .map(({ one }) => one);
}

/**
 * The app's handlers that may catch one throw. The first that surely
 * catches it ends the search, and is itself uncertain when one tried
 * before it may catch the throw. Of a throw whose class the run couldn't
 * read, a handler for one class says nothing, and neither does one the
 * framework comes before.
 */
function catchersOf(
  tried: readonly Tried[],
  exception: ExceptionRead,
  catchers: RouteCatchers,
): Array<[ResolvedWrapper, Catch]> {
  const found: Array<[ResolvedWrapper, Catch]> = [];
  const unread = catchers.framework !== undefined && classUnread(exception);
  let mayBeTaken = false;
  for (const one of tried) {
    const match =
      one.by === "unread" ? "no" : matchOf(one, exception, catchers);
    if (match === "no") {
      continue;
    }

    if (one.by === "app" && (match === "yes" || !unread)) {
      const surely = match === "yes" && !mayBeTaken;
      found.push([one.handler, surely ? "sure" : "uncertain"]);
    }

    if (match === "yes" || (unread && one.by === "framework")) {
      return found;
    }
    mayBeTaken = true;
  }
  return found;
}
