/**
 * Folds the code registered around a unit, such as middleware, into what
 * the unit does.
 *
 * A wrapper is a meta-function: it takes a unit and returns a unit. The
 * call to its continuation comes through as a `delegate` transition, so
 * a path that ends before that call is a response the caller gets
 * instead of the unit's own, and a path that reaches it hands the
 * request on without responding. The responses are added beside the
 * unit's own outcomes. The pass-throughs are dropped, because the unit's
 * outcomes already say what happens on them. This package's DESIGN.md
 * works through an example and lists what composition does not read.
 */

import {
  BOUNDARY_ROLE,
  exchangesHttpResponses,
  readHttpMetadata,
  readWrapperMetadata,
  unfollowedCallGap,
  withAppliedWrappers,
  withHttpMetadata,
  withinScope,
  withWrapperMetadata,
  wrapperFor,
  wrapperIndex,
  wrapperOutcomesFor,
} from "@suss/behavioral-ir";

import {
  classUnread,
  type ExceptionRead,
  thrownClassOf,
} from "./caughtOnTheWay.js";
import { contractStatusGaps } from "./contractStatusGaps.js";
import {
  canRun,
  ruledOutByRegistration,
  underRegistration,
} from "./registeredUnder.js";
import {
  type Catch,
  catchersFor,
  caughtOnRoute,
  type FrameworkCatches,
  pathRuns,
  type ResolvedWrapper,
  type RouteCatchers,
  reachedFrom,
  type Throw,
  unreadCatcher,
} from "./routeErrorHandlers.js";
import {
  type ThrowOutput,
  type UncaughtStatus,
  uncaughtStatusOn,
} from "./thrownStatus.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  CodeUnitKind,
  ConfidenceInfo,
  Gap,
  RejectionReach,
  Transition,
  UnfollowedCall,
  UnfollowedReason,
  UnreadWrapper,
  WrapperIndex,
  WrapperReference,
} from "@suss/behavioral-ir";

/**
 * Whether to keep gaps at all. A run that asked for none has none on
 * the summaries coming in, and composition adds none either.
 */
export interface ComposeOptions {
  gapHandling?: "strict" | "permissive" | "silent";
  /**
   * For each framework, by the name a route's binding gives it as its
   * recognition, the fields of a thrown value its own error handler sends
   * as the status, in the order it tries them.
   */
  thrownStatusFields?: Readonly<Record<string, readonly string[]>>;
  /** For each framework, the status its own error handler sends for a thrown value that sets none of those fields. */
  thrownStatusFallbacks?: Readonly<Record<string, number>>;
  /** For each framework that responds to some exceptions before the app's error handlers may, which ones. */
  frameworkCatches?: Readonly<Record<string, FrameworkCatches>>;
}

/**
 * Every summary, with the ones that record wrappers replaced by their
 * composition. An HTTP handler with no wrappers, or one whose wrappers
 * this run has no summaries for, changes only where the framework itself
 * deals with a throw: the status it sends, or a rejection it never hands
 * on. Another summary with no wrappers, such as a function a route
 * calls, passes its throws on and comes back untouched.
 */
export function composeWrappers(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  const chain = wrapperIndex(summaries);
  return summaries.map((summary) => composeOne(summary, chain, options));
}

function composeOne(
  summary: BehavioralSummary,
  chain: WrapperIndex,
  options: ComposeOptions,
): BehavioralSummary {
  const applied = readWrapperMetadata(summary)?.applied ?? [];
  const covering = coveringWrappers(applied, summary.identity.boundaryBinding);
  const composed = composedWith(covering, summary, chain, options);
  const unread = options.gapHandling === "silent" ? [] : unreadGaps(covering);
  return unread.length === 0
    ? composed
    : { ...composed, gaps: [...composed.gaps, ...unread] };
}

/** The unit with what the wrappers that cover it send beside its own outcomes. */
function composedWith(
  covering: WrapperReference[],
  summary: BehavioralSummary,
  chain: WrapperIndex,
  options: ComposeOptions,
): BehavioralSummary {
  const keepGaps = options.gapHandling !== "silent";
  const recorded = readWrapperMetadata(summary);
  const applied = recorded?.applied ?? [];
  // A registration whose pattern this unit's path never matches is not
  // one of its wrappers, so it goes from the list a reader is shown as
  // well as from the composition.
  const narrowed =
    covering.length === applied.length
      ? summary
      : {
          ...summary,
          metadata: withAppliedWrappers(summary.metadata, covering),
        };

  const wrappers = covering.flatMap((reference): ResolvedWrapper[] => {
    const found = wrapperOutcomesFor(chain, reference);
    return found === undefined ? [] : [{ reference, summary: found }];
  });
  const settling: Settling = {
    wrappers,
    catchers: {
      ...catchersOn(
        summary,
        wrappers.filter((wrapper) => wrapper.reference.onThrow === true),
        options,
      ),
      unread: covering.filter(
        (reference) =>
          reference.onThrow === true &&
          !wrappers.some((wrapper) => wrapper.reference === reference),
      ),
    },
    sentUncaught: (thrown, raised) =>
      uncaughtStatusOn(summary, thrown, raised, options),
    rejections: recorded?.rejections,
  };
  if (wrappers.length === 0) {
    return settledWithoutWrappers(narrowed, settling, keepGaps);
  }

  const responses = settledUncaught(respondedInstead(wrappers), settling);
  const unitOwn = settledUncaught(summary.transitions, settling);
  const own = [...responses, ...unitOwn];
  const handled = handledThrows(
    settling.catchers,
    thrownBy(own, settling.rejections),
  );
  const transitions = beside(summary, unitOwn, responses, handled);
  if (!keepGaps) {
    return transitions === summary.transitions
      ? narrowed
      : { ...narrowed, transitions };
  }
  const gaps = withUnreadRaises(
    withContractStatusGaps(summary, own, [
      ...everyHandlerOutcome(wrappers),
      ...handled,
    ]),
    own,
    settling.catchers,
  );
  if (transitions === summary.transitions && gaps === summary.gaps) {
    return narrowed;
  }
  return { ...narrowed, transitions, gaps };
}

/**
 * A gap for each wrapper that may send something the route's outcomes
 * don't have: one suss couldn't read, and a library's whose pack doesn't
 * list every status. Two of one kind and name leave one.
 */
function unreadGaps(applied: readonly WrapperReference[]): Gap[] {
  const gaps = applied
    .flatMap((reference) => unreadStop(reference) ?? [])
    .map(unfollowedCallGap);
  return [...new Map(gaps.map((gap) => [gapKey(gap), gap])).values()];
}

const UNREAD_REASON: Record<UnreadWrapper["runs"], UnfollowedReason> = {
  before: "unreadBeforeRoute",
  around: "unreadAroundRoute",
  onThrow: "unreadOnError",
  inside: "unreadInsideRoute",
};

function unreadStop({
  name,
  unread,
  library,
  mayNotRun,
}: WrapperReference): UnfollowedCall | null {
  const maybe = mayNotRun === undefined ? {} : { mayNotRun: true };
  if (unread !== undefined) {
    const { callee, kind, runs, because } = unread;
    return {
      callee,
      reason: UNREAD_REASON[runs],
      wrapperKind: kind,
      ...(because === undefined ? {} : { because }),
      ...maybe,
    };
  }

  const mayAlso = library?.mayAlso;
  return mayAlso === undefined || mayAlso.statuses !== undefined
    ? null
    : {
        callee: name,
        reason: "unlistedInPack",
        because: mayAlso.because,
        ...maybe,
      };
}

/**
 * The unit's own outcomes with the wrappers' beside them, outermost
 * first. An error handler runs only where a path ends by throwing, in
 * the unit or in a wrapper in front of it.
 */
function beside(
  summary: BehavioralSummary,
  unitOwn: Transition[],
  responses: readonly Transition[],
  handled: readonly Transition[],
): Transition[] {
  if (
    responses.length === 0 &&
    handled.length === 0 &&
    unitOwn === summary.transitions
  ) {
    return summary.transitions;
  }
  return withDistinctIds([...responses, ...unitOwn, ...handled]);
}

/**
 * The transitions with each throw settled against the route's error
 * handlers. A throw one of them surely catches is marked `caught`. A
 * throw the framework responds to by itself, such as a missing record
 * Rails sends as 404, is turned into that response where no handler
 * catches it. Where a handler only may catch it, the throw and the
 * response both stay, and the response is low confidence if the run has
 * no summary of that handler. The same array comes back when nothing
 * changed.
 */
function settledUncaught(
  transitions: Transition[],
  settling: Settling,
): Transition[] {
  let changed = false;
  const settled = transitions.flatMap((transition): Transition[] => {
    const catchers = reachedFrom(settling.catchers, raisedIn(transition));
    const handled = raisedResponseSettled(transition, catchers);
    if (handled !== null) {
      changed = true;
      return handled;
    }

    if (transition.output.type !== "throw") {
      return [transition];
    }

    // A rejection the framework never hands on stays a throw.
    const rejections = rejectionsOf(transition, settling.rejections);
    const doubt =
      rejections === undefined ? undefined : lowConfidence(rejections.reason);
    if (rejections?.reachHandlers === "no") {
      const kept = withDoubt(transition, doubt);
      changed ||= kept !== transition;
      return [kept];
    }

    // Composition passes on what it raises at the calls before it. With
    // no wrapper around the unit, no handler caught it either.
    if (transition.raisedAtCalls === true) {
      if (settling.wrappers.length === 0) {
        return [transition];
      }
      changed = true;
      return [markedCaught(transition)];
    }

    const exception = exceptionOf(transition);
    const caught = caughtOnRoute(catchers, exception);
    const unread = unreadHandlerFor(catchers, exception);
    if (caught === "sure") {
      changed = true;
      return [withDoubt(markedCaught(transition), doubt)];
    }

    const uncaught = settling.sentUncaught(
      transition.output,
      transition.raised,
    );
    if (uncaught === undefined) {
      return [transition];
    }

    changed = true;
    const response = [uncaught.doubt, doubt, unread].reduce(withDoubt, {
      ...transition,
      output: uncaughtResponse(uncaught.status),
    });
    return caught === "uncertain" || unread !== undefined
      ? [transition, response]
      : [response];
  });
  return changed ? settled : transitions;
}

/** What settling a unit's throws needs: its wrappers, what catches a throw, the status the framework sends for one nothing catches, and what the unit says of rejections. */
interface Settling {
  wrappers: readonly ResolvedWrapper[];
  catchers: RouteCatchers;
  sentUncaught: (
    thrown: ThrowOutput,
    raised: Transition["raised"],
  ) => UncaughtStatus | undefined;
  rejections: RejectionReach | undefined;
}

/** Whether the code serves a route, so a throw nothing catches ends in a response. A client bound to a route doesn't. */
export function sendsResponses(
  kind: CodeUnitKind,
  binding: BoundaryBinding | null,
): boolean {
  return (
    BOUNDARY_ROLE[kind] === "provider" &&
    binding !== null &&
    exchangesHttpResponses(binding)
  );
}

/**
 * A unit no wrapper of the run runs around, with each throw the
 * framework sends a status for turned into that response, and each
 * rejection it never hands on marked as such.
 */
function settledWithoutWrappers(
  summary: BehavioralSummary,
  settling: Settling,
  keepGaps: boolean,
): BehavioralSummary {
  if (!sendsResponses(summary.kind, summary.identity.boundaryBinding)) {
    return summary;
  }
  const settled = settledUncaught(summary.transitions, settling);
  const transitions =
    settled === summary.transitions ? settled : withDistinctIds(settled);
  const gaps = keepGaps
    ? withUnreadRaises(
        transitions === summary.transitions
          ? summary.gaps
          : withContractStatusGaps(summary, transitions, []),
        transitions,
        settling.catchers,
      )
    : summary.gaps;
  return transitions === summary.transitions && gaps === summary.gaps
    ? summary
    : { ...summary, transitions, gaps };
}

/**
 * The gaps with one for each raise whose class the run couldn't read,
 * where the framework responds to some classes itself. The raise may be
 * of one of those or go to an error handler, so its status is unknown.
 */
function withUnreadRaises(
  gaps: Gap[],
  transitions: readonly Transition[],
  catchers: RouteCatchers,
): Gap[] {
  if (catchers.framework === undefined) {
    return gaps;
  }
  const places = transitions.flatMap((transition) => {
    const recorded = readWrapperMetadata(transition);
    const { output, location, raisedAtCalls } = transition;
    if (
      output.type !== "throw" ||
      raisedAtCalls === true ||
      recorded?.caught === true ||
      !mayGoAnywhere(transition, catchers)
    ) {
      return [];
    }
    // The wrapper by name, since its file is an absolute path until the CLI
    // shortens it, and the CLI doesn't look inside a sentence.
    const by = recorded?.from?.name;
    return [
      by === undefined
        ? `is raised on line ${location.start}`
        : `\`${by}\` raises on line ${location.start}`,
    ];
  });
  return places.length === 0
    ? gaps
    : [
        ...gaps,
        ...[...new Set(places)].map(
          (place): Gap => ({
            type: "unreadOutcome",
            conditions: [],
            consequence: "unknown",
            description: `suss couldn't tell which error ${place}, so it doesn't know what status this route sends for it`,
          }),
        ),
      ];
}

/**
 * Whether the run can't say what gets a raise, since its class didn't
 * read. One outside the error handling that no handler gets is an error
 * nothing catches, whatever its class.
 */
function mayGoAnywhere(
  transition: Transition,
  catchers: RouteCatchers,
): boolean {
  const from = raisedIn(transition);
  const exception = exceptionOf(transition);
  return (
    classUnread(exception) &&
    (from?.outsideErrorHandlers === undefined ||
      caughtOnRoute(reachedFrom(catchers, from), exception) !== "no")
  );
}

/**
 * A raise the framework sends as a response, FastAPI's `HTTPException`
 * among them, settled against the route's error handlers. One that a
 * handler catches is a throw it handles, sent as the response only where
 * the handler may not catch it. Null for any other transition, and for a
 * raise no handler catches.
 */
function raisedResponseSettled(
  transition: Transition,
  catchers: RouteCatchers,
): Transition[] | null {
  const { output, raised } = transition;
  if (output.type !== "response" || raised === undefined) {
    return null;
  }
  const caught = caughtOnRoute(catchers, raised);
  const unread = unreadHandlerFor(catchers, raised);
  if (caught === "no" && unread === undefined) {
    return null;
  }
  const status = output.statusCode;
  const thrown: Transition = {
    ...transition,
    output: {
      type: "throw",
      exceptionType: raised.exceptionType,
      message: null,
      ...(status?.type === "literal"
        ? { statusWhenUncaught: Number(status.value) }
        : {}),
    },
  };
  return caught === "sure"
    ? [markedCaught(thrown)]
    : [withDoubt(transition, unread), thrown];
}

/**
 * Why a status the framework sends for this exception is in doubt, when
 * the route has an error handler that may catch it and the run has no
 * summary of what that one sends.
 */
function unreadHandlerFor(
  catchers: RouteCatchers,
  exception: ExceptionRead,
): ConfidenceInfo | undefined {
  const catching = unreadCatcher(catchers, exception);
  return catching === undefined
    ? undefined
    : lowConfidence(
        `suss didn't read ${catching.name}, which may catch this error and send something else`,
      );
}

/** The response the framework sends for a throw nothing catches. */
export function uncaughtResponse(status: number): Transition["output"] {
  return {
    type: "response",
    statusCode: { type: "literal", value: status },
    body: null,
    headers: {},
  };
}

function markedCaught(transition: Transition): Transition {
  return {
    ...transition,
    metadata: withWrapperMetadata(transition.metadata, {
      ...readWrapperMetadata(transition),
      caught: true,
    }),
  };
}

/** What the run knows of what a transition throws: the class the adapter read beside it, else what the output says. */
export function exceptionOf(transition: Transition): ExceptionRead {
  if (transition.raised !== undefined) {
    return transition.raised;
  }
  const { output } = transition;
  return output.type === "throw"
    ? thrownClassOf(output)
    : { exceptionType: null };
}

/** What catches a throw on the route: its error handlers, each beside the summary its registration points at, and the framework. */
export function routeCatchersOf(
  unit: BehavioralSummary,
  chain: WrapperIndex,
  options: ComposeOptions,
): RouteCatchers {
  const registered = (readWrapperMetadata(unit)?.applied ?? []).filter(
    (reference) => reference.onThrow === true,
  );
  const handlers = coveringWrappers(
    registered,
    unit.identity.boundaryBinding,
  ).flatMap((reference) => {
    const found = wrapperFor(chain, reference);
    return found === undefined ? [] : [{ reference, summary: found }];
  });
  return catchersOn(unit, handlers, options);
}

function catchersOn(
  unit: BehavioralSummary,
  handlers: readonly ResolvedWrapper[],
  options: ComposeOptions,
): RouteCatchers {
  const recognition = unit.identity.boundaryBinding?.recognition;
  return {
    handlers,
    framework:
      recognition === undefined
        ? undefined
        : options.frameworkCatches?.[recognition],
  };
}

/**
 * What each wrapper responds with instead of handing the request on. A
 * pass-through is left out: the unit's own outcomes already say what
 * happens once the request gets through, and what the wrapper did on
 * the way is in the summary the chain points at.
 */
function respondedInstead(wrappers: readonly ResolvedWrapper[]): Transition[] {
  return wrappers.flatMap((wrapper) => {
    const { reference, summary } = wrapper;
    if (reference.onThrow === true) {
      return [];
    }
    const outcomes = attribute(
      summary.transitions.filter((t) => t.output.type !== "delegate"),
      wrapper,
    );
    return reference.outsideErrorHandlers === undefined
      ? outcomes
      : outcomes.map(withoutItsStatus);
  });
}

/** A raise the framework never sees, so the status it has for the exception isn't sent. Any other outcome is as it was. */
function withoutItsStatus(transition: Transition): Transition {
  const { output, raised } = transition;
  if (output.type === "throw") {
    const { statusWhenUncaught: _never, ...thrown } = output;
    return { ...transition, output: thrown };
  }
  return output.type === "response" && raised !== undefined
    ? {
        ...transition,
        output: {
          type: "throw",
          exceptionType: raised.exceptionType,
          message: null,
        },
      }
    : transition;
}

/** The wrapper a transition was raised in, or undefined for one of the unit's own. */
function raisedIn(transition: Transition): WrapperReference | undefined {
  return readWrapperMetadata(transition)?.from;
}

/**
 * The throws an error handler sees. One composition already passed on at
 * the calls before it is left out, and so is a rejection the framework
 * never hands on.
 */
function thrownBy(
  transitions: readonly Transition[],
  unit: RejectionReach | undefined,
): Throw[] {
  return transitions.flatMap((t): Throw[] => {
    if (t.output.type !== "throw" || t.raisedAtCalls === true) {
      return [];
    }
    const rejections = rejectionsOf(t, unit);
    if (rejections?.reachHandlers === "no") {
      return [];
    }
    const doubt = doubtOfThrow(t, rejections);
    return [
      {
        exception: exceptionOf(t),
        sure: !mayBeCaught(t),
        from: raisedIn(t),
        refusedInput: readHttpMetadata(t)?.refusedInput,
        ...(doubt === undefined ? {} : { doubt }),
      },
    ];
  });
}

/**
 * Why a handler's outcome for this throw may not happen: the framework
 * may not hand the throw on, the wrapper that throws may not run, or a
 * handler before it may catch it, for the reason the throw already gives.
 */
function doubtOfThrow(
  transition: Transition,
  rejections: RejectionReach | undefined,
): ConfidenceInfo | undefined {
  if (rejections !== undefined) {
    return lowConfidence(rejections.reason);
  }
  const mayNotRun = readWrapperMetadata(transition)?.from?.mayNotRun;
  if (mayNotRun !== undefined) {
    return lowConfidence(mayNotRun);
  }
  return mayBeCaught(transition) && transition.confidence?.level === "low"
    ? transition.confidence
    : undefined;
}

function mayBeCaught(transition: Transition): boolean {
  return readWrapperMetadata(transition)?.catchUncertain === true;
}

/** Every outcome of every wrapper the framework calls with a throw. */
function everyHandlerOutcome(
  wrappers: readonly ResolvedWrapper[],
): Transition[] {
  return wrappers.flatMap((wrapper) =>
    wrapper.reference.onThrow === true
      ? attribute(wrapper.summary.transitions, wrapper)
      : [],
  );
}

/**
 * What the error handlers that catch one of these throws respond with.
 * A handler that lists no classes catches any throw. Where a handler's
 * paths test the class, a throw goes only through the paths it passes,
 * and a path that sends a field of the error sends what that throw set.
 * An outcome a throw only may reach is marked as such.
 */
function handledThrows(
  catchers: RouteCatchers,
  thrown: readonly Throw[],
): Transition[] {
  const catching = thrown.map((one) => ({
    one,
    by: catchersFor(reachedFrom(catchers, one.from), one),
  }));
  const chosen = oncePerHandler(
    catchers.handlers,
    catchesAny(catching.map(({ by }) => by)),
  );
  return [...chosen].flatMap(([wrapper]) => outcomesThrough(wrapper, catching));
}

/** The outcomes of one handler's paths, one for each different response a throw it catches gets through a path. */
function outcomesThrough(
  wrapper: ResolvedWrapper,
  catching: readonly { one: Throw; by: ReadonlyMap<ResolvedWrapper, Catch> }[],
): Transition[] {
  const kept = new Map<string, Transition>();
  wrapper.summary.transitions.forEach((path, at) => {
    for (const { one, by } of catching) {
      const how = catchBySummary(by, wrapper.summary);
      const runs = how === undefined ? "no" : pathRuns(path, one.exception);
      if (runs === "no" || ruledOutByRegistration(path, wrapper.reference)) {
        continue;
      }

      const sure = how === "sure" && runs === "yes";
      const settled = withDoubt(
        attributed(
          withErrorStatus(path, one.exception),
          wrapper.reference,
          !sure,
        ),
        one.doubt,
      );
      const key = `${at} ${JSON.stringify(settled.output)}`;
      const before = kept.get(key);
      const surer =
        before === undefined || doubts(settled) < doubts(before)
          ? settled
          : before;
      const sameInput =
        before === undefined ||
        readHttpMetadata(before)?.refusedInput === one.refusedInput;
      kept.set(
        key,
        sentBecauseOf(surer, sameInput ? one.refusedInput : undefined),
      );
    }
  });
  return [...kept.values()];
}

/** The outcome with the part of the request that made the framework raise what the handler caught, or without one. */
function sentBecauseOf(
  outcome: Transition,
  refusedInput: string | undefined,
): Transition {
  const http = readHttpMetadata(outcome);
  return http?.refusedInput === refusedInput
    ? outcome
    : {
        ...outcome,
        metadata: withHttpMetadata(outcome.metadata, { ...http, refusedInput }),
      };
}

/** How many reasons there are to doubt an outcome happens as written. */
function doubts(transition: Transition): number {
  const lowConfidence = transition.confidence?.level === "low" ? 1 : 0;
  return lowConfidence + (mayBeCaught(transition) ? 1 : 0);
}

/** How surely any registration of this handler catches a throw. */
function catchBySummary(
  by: ReadonlyMap<ResolvedWrapper, Catch>,
  summary: BehavioralSummary,
): Catch | undefined {
  let found: Catch | undefined;
  for (const [wrapper, how] of by) {
    if (wrapper.summary === summary && found !== "sure") {
      found = how;
    }
  }
  return found;
}

/**
 * The path with the status it sends for this exception, where the path
 * sends a field of the error. A status the throw set is sent as it is.
 * Without one, the path's fallback is a default taken over a value suss
 * could not read, so the outcome is low confidence.
 */
function withErrorStatus(
  path: Transition,
  exception: ExceptionRead,
): Transition {
  const fields = path.handedError?.statusFrom;
  const { output } = path;
  if (fields === undefined || output.type !== "response") {
    return path;
  }
  const status = fields
    .map((field) => exception.statusFields?.[field])
    .find((one) => one !== undefined);
  if (status !== undefined) {
    return { ...path, output: withStatus(output, status) };
  }
  const fallback = path.handedError?.fallbackStatus;
  if (fallback === undefined) {
    return path;
  }
  const named = fields.join(" or ");
  return {
    ...path,
    output: withStatus(output, fallback),
    confidence: {
      source: "inferred_static",
      level: "low",
      reason: `the error handler sends ${fallback} when the error has no ${named}, and suss didn't read ${named} on the error that reaches it`,
    },
  };
}

function withStatus(
  output: Extract<Transition["output"], { type: "response" }>,
  status: number,
): Transition["output"] {
  return { ...output, statusCode: { type: "literal", value: status } };
}

/**
 * Each handler that catches a throw once, however many times it was
 * registered, through the registration that catches surely if one does.
 * Rails runs one handler per raise.
 */
function oncePerHandler(
  handlers: readonly ResolvedWrapper[],
  caught: ReadonlyMap<ResolvedWrapper, Catch>,
): Map<ResolvedWrapper, Catch> {
  const byHandler = new Map<BehavioralSummary, [ResolvedWrapper, Catch]>();
  for (const handler of handlers) {
    const how = caught.get(handler);
    if (how === undefined) {
      continue;
    }

    const earlier = byHandler.get(handler.summary);
    if (
      earlier === undefined ||
      (earlier[1] === "uncertain" && how === "sure")
    ) {
      byHandler.set(handler.summary, [handler, how]);
    }
  }
  return new Map(byHandler.values());
}

/** Each handler that catches one of several throws, given what catches each, and whether any catches it surely. */
function catchesAny(
  each: readonly ReadonlyMap<ResolvedWrapper, Catch>[],
): Map<ResolvedWrapper, Catch> {
  const caught = new Map<ResolvedWrapper, Catch>();
  for (const by of each) {
    for (const [handler, how] of by) {
      if (caught.get(handler) !== "sure") {
        caught.set(handler, how);
      }
    }
  }
  return caught;
}

/**
 * The unit's gaps with the declared-contract comparison redone over the
 * composed transitions. The first comparison ran over the handler's own
 * body before anything around it was read, so a 401 that the contract
 * declares and the middleware produces shows up there as never produced.
 * Running the same comparison over the uncomposed transitions gives those
 * earlier gaps back, so they can be removed without parsing descriptions.
 *
 * An error handler's outcomes count as produced whether or not a path
 * through the handler was seen to throw, since anything the handler
 * calls can throw at runtime and the error handler responds for it.
 */
export function withContractStatusGaps(
  summary: BehavioralSummary,
  composed: readonly Transition[],
  handled: readonly Transition[],
): Gap[] {
  const contract = readHttpMetadata(summary)?.declaredContract;
  const binding = summary.identity.boundaryBinding;
  if (
    contract === undefined ||
    (binding !== null && !exchangesHttpResponses(binding))
  ) {
    return summary.gaps;
  }
  const declared = {
    framework: contract.framework ?? "declared",
    responses: contract.responses,
  };
  const stale = new Set(
    contractStatusGaps(declared, summary.transitions).map(gapKey),
  );
  const gaps = [
    ...summary.gaps.filter((gap) => !stale.has(gapKey(gap))),
    ...contractStatusGaps(declared, [...composed, ...handled]),
  ];
  const unchanged =
    gaps.length === summary.gaps.length &&
    gaps.every((gap, i) => gapKey(gap) === gapKey(summary.gaps[i] as Gap));
  return unchanged ? summary.gaps : gaps;
}

function gapKey(gap: Gap): string {
  return `${gap.type}|${gap.description}`;
}

/**
 * The registrations that reach a boundary. A wrapper registered with a
 * pattern runs only for the boundaries inside it, and one that can't be
 * shown to be inside is left out rather than assumed in. One whose
 * conditions no request can meet never runs. An app can register
 * hundreds of wrappers under a few patterns, so each pattern is tested
 * once.
 */
export function coveringWrappers(
  registered: readonly WrapperReference[],
  binding: BoundaryBinding | null,
): WrapperReference[] {
  const covers = new Map<string, boolean>();
  return registered.filter((reference) => {
    if (!canRun(reference)) {
      return false;
    }
    const { scope } = reference;
    if (scope === undefined) {
      return true;
    }
    const known = covers.get(scope);
    if (known !== undefined) {
      return known;
    }
    const within = binding !== null && withinScope(binding, scope);
    covers.set(scope, within);
    return within;
  });
}

/** Marks each outcome with the wrapper that produced it. */
function attribute(
  transitions: readonly Transition[],
  { reference, summary }: ResolvedWrapper,
  catchUncertain = false,
): Transition[] {
  const rejections = readWrapperMetadata(summary)?.rejections;
  return transitions
    .filter((transition) => !ruledOutByRegistration(transition, reference))
    .map((transition) =>
      attributed(transition, reference, catchUncertain, rejections),
    );
}

/**
 * A wrapper's outcome on the unit it runs around, under the conditions of its registration.
 * A throw keeps what its own summary says of rejections. An outcome is low confidence
 * when the wrapper may not run for the unit, or tests the request's path first.
 */
function attributed(
  transition: Transition,
  reference: WrapperReference,
  catchUncertain: boolean,
  rejections?: RejectionReach,
): Transition {
  const tested = readWrapperMetadata(transition)?.tested;
  const marked: Transition = {
    ...underRegistration(transition, reference),
    metadata: withWrapperMetadata(transition.metadata, {
      from: producerOf(transition, reference),
      ...(tested === undefined ? {} : { tested }),
      ...(catchUncertain || mayBeCaught(transition)
        ? { catchUncertain: true }
        : {}),
      ...(rejections !== undefined && transition.output.type === "throw"
        ? { rejections }
        : {}),
    }),
  };
  const doubt = reference.mayNotRun ?? otherPathsDoubt(transition, reference);
  return doubt === undefined ? marked : withDoubt(marked, lowConfidence(doubt));
}

/** Why an outcome that depends on the request's path may never happen on this one route. */
function otherPathsDoubt(
  transition: Transition,
  { name }: WrapperReference,
): string | undefined {
  const test = readWrapperMetadata(transition)?.testsRequestPath;
  return test === undefined
    ? undefined
    : `${name} tests the request's path first, in \`${test}\`, and suss didn't work out whether this route passes that test`;
}

/**
 * The wrapper as an outcome of it records it. A library's list is left
 * out, since the outcome is one of the list's. A refusal the library may
 * not send counts as one from a wrapper that may not run, so an error
 * handler's response to it is in doubt too.
 */
function producerOf(
  { confidence }: Transition,
  // The outcome has the conditions already, so this copy leaves them out.
  {
    library,
    unread: _unread,
    conditions: _conditions,
    ...reference
  }: WrapperReference,
): WrapperReference {
  return library !== undefined && confidence?.level === "low"
    ? { ...reference, mayNotRun: confidence.reason }
    : reference;
}

/** The transition at low confidence for this reason, unless it is low for another already. */
export function withDoubt(
  transition: Transition,
  doubt: ConfidenceInfo | undefined,
): Transition {
  if (doubt === undefined || transition.confidence?.level === "low") {
    return transition;
  }
  return { ...transition, confidence: doubt };
}

export function lowConfidence(reason: string): ConfidenceInfo {
  return { source: "inferred_static", level: "low", reason };
}

/** What the unit, or the wrapper a throw came from, says of rejections. A throw passed to `next` is no rejection. */
function rejectionsOf(
  transition: Transition,
  unit: RejectionReach | undefined,
): RejectionReach | undefined {
  const recorded = readWrapperMetadata(transition);
  return recorded?.handedOn === true
    ? undefined
    : (recorded?.rejections ?? unit);
}

/**
 * The same transitions with any repeated id made unique, since a reader
 * keying on one would otherwise lose all but the last. Ids repeat when
 * two wrappers in different files share a name.
 */
export function withDistinctIds(
  transitions: readonly Transition[],
): Transition[] {
  const seen = new Map<string, number>();
  return transitions.map((transition) => {
    const taken = seen.get(transition.id);
    seen.set(transition.id, (taken ?? 0) + 1);
    return taken === undefined
      ? transition
      : { ...transition, id: `${transition.id}#${taken + 1}` };
  });
}
