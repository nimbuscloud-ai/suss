/**
 * Which parts of a handler suss read only in part.
 *
 * A finding that a handler produces an undeclared status, or never
 * produces a declared one, is a claim about every way the handler can
 * end. The claim holds only where suss read well enough. A path gated on
 * state some other code set (a field middleware put on the request,
 * `res.locals`) runs only on the routes that set it. A wrapper suss
 * could not read, or a throw the framework turns into a status, can end
 * the handler in ways no transition says. A middleware or filter that
 * was read and composed into the route counts like the handler's own
 * code. The README beside this file has the full rule.
 */

import {
  predicateRefs,
  readRefusedInputs,
  readsBesideTheRequest,
  readWrapperMetadata,
  UNREAD_INPUT,
  wrapperFor,
  wrapperOutcomesFor,
} from "@suss/behavioral-ir";

import { markedLow } from "../confidence.js";
import {
  extractResponseStatus,
  extractResponseStatusRange,
  hasOpaqueStatus,
  isSuccessStatus,
} from "../coverage/responseMatch.js";
import { outcomesCitedAt } from "../sideSummary.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  WrapperIndex,
  WrapperReference,
} from "@suss/behavioral-ir";

/**
 * Whether a condition tests state some other code set, so the path runs
 * only on the routes that set it. An opaque condition hides when a path
 * runs, never whether it can, so it does not count.
 */
function conditionUnread(handler: BehavioralSummary, p: Predicate): boolean {
  return predicateRefs(p).some((ref) => readsBesideTheRequest(handler, ref));
}

/**
 * Why a finding that a consumer leaves a status unhandled is low
 * confidence, when no pack terminal matched part of what the consumer
 * does. The part suss did not read may be where it handles the status.
 * Null when suss read all of it.
 */
export function consumerReadInPart(consumer: BehavioralSummary): string | null {
  if (!consumer.gaps.some((gap) => gap.type === "unreadOutcome")) {
    return null;
  }
  return "part of the consumer could not be read, so it may handle this status there";
}

/** Each finding marked low with the reason, or left alone when there is none. */
export function allMarkedLow(
  findings: readonly Finding[],
  reason: string | null,
): Finding[] {
  return reason === null
    ? [...findings]
    : findings.map((finding) => markedLow(finding, reason));
}

/**
 * Whether the run could not tell if a handler catches the throw behind
 * this outcome: an error handler that added it, or a `try` around the
 * code that raises it.
 */
function catchIsUncertain(transition: Transition): boolean {
  return readWrapperMetadata(transition)?.catchUncertain === true;
}

/**
 * Why the outcome may not be sent as recorded, whatever path leads to
 * it: a handler may catch it first, or its status may be another one.
 * Null when suss has no such doubt.
 */
export function outcomeDoubtReason(transition: Transition): string | null {
  if (catchIsUncertain(transition)) {
    return readWrapperMetadata(transition)?.from === undefined
      ? "a handler written around the code that sends this outcome may catch it first, and suss could not tell whether it does"
      : "an error handler adds this outcome, and suss could not tell whether it catches what the route throws";
  }
  return lowConfidenceReason(transition);
}

/** Why the provider may never send any of these outcomes as written, or null when it surely sends one. */
export function neverSentReason(
  provider: BehavioralSummary,
  transitionIds: readonly string[],
): string | null {
  return doubtInEach(provider, transitionIds, outcomeDoubtReason);
}

/** The first reason to doubt one of these outcomes, or null when there is one that nothing puts in doubt. */
function doubtInEach(
  provider: BehavioralSummary,
  transitionIds: readonly string[],
  doubtOf: (transition: Transition) => string | null,
): string | null {
  const reasons = provider.transitions
    .filter(({ id }) => transitionIds.includes(id))
    .map(doubtOf);
  return reasons.includes(null) ? null : (reasons[0] ?? null);
}

/** The role of an input that is a part of the request's path. */
const PATH_PARAMS = "pathParams";

/** Whether nothing but the path is known to cause the refusal. What suss couldn't read may be the path too. */
function mayOnlyBeThePath(inputs: readonly string[]): boolean {
  return (
    inputs.length > 0 &&
    inputs.every((one) => one === PATH_PARAMS || one === UNREAD_INPUT)
  );
}

/**
 * Why this client may never get an outcome the framework sends when a
 * value in the path doesn't fit the type the route declares. Clients
 * mostly fill the path with an id they got from the service, and suss
 * doesn't compare its type with the route's. Null for any other outcome.
 */
function pathValueFitsReason(transition: Transition): string | null {
  const inputs = readRefusedInputs(transition) ?? [];
  if (!mayOnlyBeThePath(inputs)) {
    return null;
  }

  if (!inputs.includes(PATH_PARAMS)) {
    return "suss couldn't read which part of the request makes the framework send this status, so the client may never cause it";
  }
  return inputs.includes(UNREAD_INPUT)
    ? "the framework sends this status when a value in the path has the wrong type, or for an input suss couldn't read. suss doesn't know which values the client puts in the path, so the status may never come"
    : "the framework sends this status only when a value in the path has the wrong type, and suss doesn't know which values the client puts there, so the status may never come";
}

/**
 * Each finding marked low when this client may never get any outcome it
 * cites, because the provider may never send it, or sends it only for a
 * path the client may never ask for.
 */
export function lowWhereNeverReceived(
  findings: readonly Finding[],
  provider: BehavioralSummary,
): Finding[] {
  return findings.flatMap((finding) =>
    allMarkedLow(
      [finding],
      doubtInEach(
        provider,
        outcomesCitedAt(finding.provider),
        (transition) =>
          outcomeDoubtReason(transition) ?? pathValueFitsReason(transition),
      ),
    ),
  );
}

/**
 * Each finding marked low when the provider may never send any outcome it
 * cites. The confidence of the whole summary doesn't show that doubt.
 */
export function lowWhereNeverSent(
  findings: readonly Finding[],
  provider: BehavioralSummary,
): Finding[] {
  return findings.flatMap((finding) =>
    allMarkedLow(
      [finding],
      neverSentReason(provider, outcomesCitedAt(finding.provider)),
    ),
  );
}

/**
 * Why a path may never run on this route, or null when suss read what
 * decides it. A reader checks the reason against the code.
 */
export function unreadConditionReason(
  handler: BehavioralSummary,
  transition: Transition,
): string | null {
  const doubt = outcomeDoubtReason(transition);
  if (doubt !== null) {
    return doubt;
  }
  const unread = transition.conditions.find((p) => conditionUnread(handler, p));
  if (unread === undefined) {
    return null;
  }
  return "the path depends on something other code sets before the handler runs, such as a field a middleware puts on the request, and suss did not read that code";
}

/**
 * Whether a path is gated on at least one condition suss could not read.
 * An error handler's outcome is gated on the handler catching the throw,
 * which counts when the run could not tell whether it does, and on the
 * status it sends, which counts when suss took a default for it.
 */
export function reachedThroughUnreadCondition(
  handler: BehavioralSummary,
  transition: Transition,
): boolean {
  return (
    outcomeDoubtReason(transition) !== null ||
    transition.conditions.some((p) => conditionUnread(handler, p))
  );
}

/**
 * Why composition doubts an outcome happens as written, such as an error
 * handler's default status sent for an error whose own status suss did
 * not read. Null when it has no doubt.
 */
function lowConfidenceReason(transition: Transition): string | null {
  const { confidence } = transition;
  if (confidence?.level !== "low") {
    return null;
  }
  return (
    confidence.reason ?? "suss read only part of what decides this outcome"
  );
}

/** No summaries to look a wrapper up in, so every wrapper counts as unread. */
export const NO_WRAPPER_SUMMARIES: WrapperIndex = new Map();

/** A wrapper that stops a request redirects it or refuses it, and never reports a success. */
export const LOWEST_SENT_IN_FRONT = 300;

/** Statuses a handler may send on a path no transition describes, and why. */
export interface UnreadStatuses {
  /** The lowest of them. Every status from it up is in doubt. */
  readonly from: number;
  /** Why, as a reason a finding about one of those statuses gives. */
  readonly reason: string;
}

/** Why a handler may send this status on a path no transition describes, or null when nothing puts it in doubt. */
export function whyItMaySend(
  doubts: readonly UnreadStatuses[],
  status: number,
): string | null {
  return doubts.find(({ from }) => status >= from)?.reason ?? null;
}

/**
 * The statuses that a library's middleware on the route may send, where
 * its pack lists them: 400 and 413 for `express.json()`. No outcome of
 * the route has one, since nothing in the code says whether it's sent. A
 * client that handles one is still right to, and so is a document that
 * declares it.
 */
export function librariesMaySend(
  handler: BehavioralSummary,
  wrappers: WrapperIndex,
): ReadonlySet<number> {
  const applied = readWrapperMetadata(handler)?.applied ?? [];
  return new Set(
    applied
      .filter((reference) => runsOnARoutePath(handler, reference, wrappers))
      .flatMap(({ library }) => library?.mayAlso?.statuses ?? []),
  );
}

/**
 * The statuses in doubt for a handler, empty when every path was read.
 * Any status, when no pack terminal matched part of what it produces or
 * one of its statuses could not be read. A redirect or a failure, when a
 * wrapper in front of it was not read, since a filter that stops a
 * request does not send a success. A failure, when it throws something
 * no error handler on the route surely catches, since the framework
 * turns that into a status. A call the walk could not follow in the
 * handler itself is left out, since a dependency it calls does not send
 * the response, unless the handler hands the whole request to it.
 */
export function statusesSentUnread(
  handler: BehavioralSummary,
  wrappers: WrapperIndex,
): readonly UnreadStatuses[] {
  if (handler.gaps.some((gap) => gap.type === "unreadOutcome")) {
    return [
      {
        from: 0,
        reason:
          "part of the handler could not be read, and it may send this status there",
      },
    ];
  }
  if (handler.transitions.some(hasOpaqueStatus)) {
    return [
      {
        from: 0,
        reason:
          "one of the handler's statuses could not be read, and it may be this one",
      },
    ];
  }

  const doubts: UnreadStatuses[] = handler.gaps
    .filter((gap) => gap.mayRespond === true)
    .map((hook) => {
      const where = hook.at === undefined ? "" : ` at ${hook.at}`;
      return {
        from: LOWEST_SENT_IN_FRONT,
        reason: `suss couldn't read what ${hook.callee ?? "a hook"}${where} does, and it runs in a hook on the route and may send this status`,
      };
    });
  for (const reference of readWrapperMetadata(handler)?.applied ?? []) {
    if (runsOnARoutePath(handler, reference, wrappers)) {
      doubts.push(...sentUnreadBy(reference, wrappers));
    }
  }
  if (handler.transitions.some(reachesTheFramework)) {
    doubts.push({
      from: 400,
      reason:
        "the handler throws something the route's error handlers don't surely catch, and the framework turns that into a status suss does not know",
    });
  }
  return doubts;
}

/** What one wrapper on the route may send that suss couldn't read. */
function sentUnreadBy(
  reference: WrapperReference,
  wrappers: WrapperIndex,
): UnreadStatuses[] {
  const { unread, name, file } = reference;
  if (unread?.runs === "inside") {
    return [
      {
        from: 0,
        reason: `the handler hands the request to ${name} (${file}), which suss did not read and which may send this status`,
      },
    ];
  }
  return unread !== undefined ||
    wrapperUnread(wrapperOutcomesFor(wrappers, reference))
    ? [
        {
          from: LOWEST_SENT_IN_FRONT,
          reason: `suss did not read all of ${name} (${file}), which runs on the route and may send this status`,
        },
      ]
    : [];
}

/**
 * What runs in front of a handler and sends responses suss couldn't
 * read, or null when there is none: a wrapper suss found and couldn't
 * follow to a function, or one some of whose own responses went unread.
 * A wrapper a pack lists is left out, since the pack says what it sends.
 */
export function sendsUnreadInFront(
  handler: BehavioralSummary,
  wrappers: WrapperIndex,
): string | null {
  const unread = (readWrapperMetadata(handler)?.applied ?? []).find(
    (reference) =>
      reference.unread !== undefined ||
      mayReplaceTheHandler(handler, reference, wrappers),
  );
  return unread === undefined ? null : `${unread.name} (${unread.file})`;
}

/** Whether a wrapper may send any response at all, a success among them, that suss couldn't read. */
function mayReplaceTheHandler(
  handler: BehavioralSummary,
  reference: WrapperReference,
  wrappers: WrapperIndex,
): boolean {
  if (reference.unresolved === true || reference.unread?.runs === "inside") {
    return true;
  }
  const wrapper = wrapperFor(wrappers, reference);
  return (
    wrapper !== undefined &&
    runsOnARoutePath(handler, reference, wrappers) &&
    (wrapper.gaps.some((gap) => gap.type === "unreadOutcome") ||
      wrapper.transitions.some(hasOpaqueStatus))
  );
}

/**
 * Whether suss has the body of every success a handler sends, so that a
 * field none of them includes is one the handler never sends. It doesn't
 * when part of the handler went unread, when a throw leaves the body to
 * the framework, or when something in front may send any response. A
 * guard suss couldn't follow doesn't count, since it refuses a request
 * and never sends the success. A shape suss couldn't settle is for the
 * reader of the shape to notice.
 */
export function everyBodyRead(
  handler: BehavioralSummary,
  wrappers: WrapperIndex,
): boolean {
  return (
    !handler.gaps.some((gap) => gap.type === "unreadOutcome") &&
    !handler.transitions.some(
      (t) => reachesTheFramework(t) || successWithoutBody(t),
    ) &&
    !(readWrapperMetadata(handler)?.applied ?? []).some((reference) =>
      mayReplaceTheHandler(handler, reference, wrappers),
    )
  );
}

const STATUSES_WITHOUT_BODY: ReadonlySet<number> = new Set([204, 205]);

/** Whether a response that may be a success has no body on record, for a status that usually comes with one. */
function successWithoutBody(transition: Transition): boolean {
  if (
    transition.output.type !== "response" ||
    transition.output.body !== null
  ) {
    return false;
  }
  const status = extractResponseStatus(transition);
  if (status !== null) {
    return isSuccessStatus(status) && !STATUSES_WITHOUT_BODY.has(status);
  }
  const range = extractResponseStatusRange(transition);
  return range === null || (range.min < 300 && range.max >= 200);
}

/**
 * Whether a wrapper runs on some path suss read. Middleware and filters
 * run on every request. An error handler registered for some exception
 * classes runs only for a throw of one of them, and composition added
 * its outcomes to the route exactly where some path throws one it may
 * catch. Where it added none, the handler could run only for a throw
 * from a call suss did not follow, which does not count here either.
 */
function runsOnARoutePath(
  handler: BehavioralSummary,
  reference: WrapperReference,
  wrappers: WrapperIndex,
): boolean {
  if (reference.onThrow !== true || reference.catches === undefined) {
    return true;
  }
  const own = wrapperFor(wrappers, reference);
  // With no outcomes to add, composition leaves no trace either way.
  if (own === undefined || own.transitions.length === 0) {
    return handler.transitions.some((t) => t.output.type === "throw");
  }
  return handler.transitions.some((transition) => {
    const from = readWrapperMetadata(transition)?.from;
    return from !== undefined && wrapperFor(wrappers, from) === own;
  });
}

/** Whether a path ends in a throw that no error handler on the route surely catches. */
function reachesTheFramework(transition: Transition): boolean {
  return (
    transition.output.type === "throw" &&
    readWrapperMetadata(transition)?.caught !== true
  );
}

/**
 * Whether a wrapper's outcomes are missing from the route it was
 * composed into: the run has no summary for it, part of it went unread,
 * or it makes a call suss could not follow where that call could send
 * the response. A filter that responds through a helper often does it
 * in that call. The call that hands the request on is left out, since
 * what runs there is the route's own handler.
 */
function wrapperUnread(wrapper: BehavioralSummary | undefined): boolean {
  if (wrapper === undefined) {
    return true;
  }
  const handsOnTo = new Set(
    wrapper.transitions.flatMap((t) =>
      t.output.type === "delegate" ? [t.output.to] : [],
    ),
  );
  return (
    wrapper.gaps.some(
      (gap) =>
        gap.type === "unreadOutcome" ||
        (gap.type === "unfollowedCall" &&
          gap.usedAsValue !== true &&
          !handsOnTo.has(gap.callee ?? "")),
    ) || wrapper.transitions.some(hasOpaqueStatus)
  );
}
