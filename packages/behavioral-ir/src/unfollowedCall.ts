/**
 * Named reasons for the calls a walk stops at.
 *
 * An adapter follows a call by resolving its callee to a function with
 * a body. When that fails the edge is dropped, and a unit whose body is
 * full of dropped edges produces the same empty summary as a unit that
 * does nothing. The reasons here give each kind of stop a name every
 * adapter shares, and say which kinds leave a gap in the summary. Each
 * adapter classifies stops in its own language.
 */

import type { Gap } from "./index.js";

/**
 * Why the walk stopped.
 *
 * `noBody`: a declaration without a body, such as an interface method.
 * `unsettledValue`: a value declared as something other than a function, with a part that could not be read.
 * `multipleSources`: the callee reaches two functions, so no single body can be followed.
 * `outsideRun`: declared in a dependency this run never read.
 * `noDeclaration`: nothing declares the callee.
 * `callerSupplied`: a parameter, so the call runs whatever the caller passed in.
 * `multipleReceivers`: a registration whose receiver resolves to more than one value.
 * `unboundParameter`: a parameter that no caller in the run passes a function to by name.
 * `definedAtLoadTime`: a method the project defines while the file loads.
 * `behindUnreadAncestor`: an ancestor the run did not read comes before the project's own definition.
 * `selfCallInMixin`: a call on `self` in a mixin that does not define the method, so the class that mixes it in decides what runs.
 * `unsettledJob`: a call that enqueues a background job, where the run could not settle which job.
 * `handedBlock`: a call in a block a file hands to a method as it loads, where that method decides whether the block runs.
 * `unreadHook`: a hook registered on the route's app, where the run could not read its event or resolve its function.
 * `unfollowedHook`: a hook one route sets for itself, whose function the run could not resolve.
 * `callInHook`: a call in a hook that is given the request or the reply, and lands in a package.
 * `unlistedInPack`: a library's own guard or middleware that may send something its pack doesn't list.
 * `tooManyTypes`: a method of a value that may be any of more types than a walk follows.
 * `unreadType`: a method of a value that may be a type this run could not read in full.
 * `tooManyPassed`: a parameter that callers pass more functions to than a walk follows.
 * `unsettledArgument`: a call that passes on a function the run could not settle.
 */
export type UnfollowedReason =
  | "noBody"
  | "unsettledValue"
  | "multipleSources"
  | "outsideRun"
  | "noDeclaration"
  | "callerSupplied"
  | "multipleReceivers"
  | "unboundParameter"
  | "definedAtLoadTime"
  | "behindUnreadAncestor"
  | "selfCallInMixin"
  | "unsettledJob"
  | "handedBlock"
  | "unreadHook"
  | "unfollowedHook"
  | "callInHook"
  /** Something the framework runs before a route's handler, such as a guard, that no summary describes. */
  | "unreadBeforeRoute"
  /** The same, for something that runs before the handler and again on what it sends. */
  | "unreadAroundRoute"
  /** The same, for something that runs only after an error. */
  | "unreadOnError"
  /** The same, for something the route's own handler hands the request to. */
  | "unreadInsideRoute"
  | "unlistedInPack"
  | "tooManyTypes"
  | "unreadType"
  | "tooManyPassed"
  | "unsettledArgument";

/** One call the walk met and could not follow. */
export interface UnfollowedCall {
  /** The callee as the source writes it, such as `this.dao.getEditions`. */
  readonly callee: string;
  readonly reason: UnfollowedReason;
  /** The file's name and the line, `app.ts:12`, for a call written outside the unit. */
  readonly at?: string;
  /** How many candidates the walk reached where it needed exactly one. */
  readonly candidates?: number;
  /** How many candidates a walk follows, when this call has more. */
  readonly limit?: number;
  /** True when every place the unit makes this call uses its result as a value. */
  readonly usedAsValue?: boolean;
  /** What the framework calls something it runs around a route, such as "guard". */
  readonly wrapperKind?: string;
  /** True for something that may not run for this route. */
  readonly mayNotRun?: boolean;
  /** Why something may happen that the pack doesn't list, or that a wrapper's summary doesn't have, as part of a sentence. */
  readonly because?: string;
}

/**
 * Whether a stop of this kind leaves a gap. Three kinds do not, because
 * nothing about them suggests the callee is the project's own code, and
 * a gap would add noise without pointing anywhere useful. The run
 * already describes a call into a dependency as a boundary crossing. A
 * call on an untyped value could go anywhere. A call on a parameter
 * runs whichever function each caller passes.
 */
const RECORDED: Record<UnfollowedReason, boolean> = {
  noBody: true,
  unsettledValue: true,
  multipleSources: true,
  outsideRun: false,
  noDeclaration: false,
  callerSupplied: false,
  multipleReceivers: true,
  unboundParameter: true,
  definedAtLoadTime: true,
  behindUnreadAncestor: true,
  selfCallInMixin: true,
  unsettledJob: true,
  handedBlock: true,
  unreadHook: true,
  unfollowedHook: true,
  callInHook: true,
  unreadBeforeRoute: true,
  unreadAroundRoute: true,
  unreadOnError: true,
  unreadInsideRoute: true,
  unlistedInPack: true,
  tooManyTypes: true,
  unreadType: true,
  tooManyPassed: true,
  unsettledArgument: true,
};

export function worthRecording(reason: UnfollowedReason): boolean {
  return RECORDED[reason];
}

/**
 * The calls one body stops at, one entry per reason and callee however
 * many times the body makes the call. An entry keeps `usedAsValue` only
 * while every one of those calls uses the result as a value, since one
 * call written as a statement may be where the unit sends its response.
 */
export class StopList {
  readonly stops: UnfollowedCall[] = [];
  private readonly indexOf = new Map<string, number>();

  add(stop: UnfollowedCall): void {
    const key = `${stop.reason}:${stop.callee}`;
    const at = this.indexOf.get(key);
    if (at === undefined) {
      this.indexOf.set(key, this.stops.length);
      this.stops.push(stop);
      return;
    }

    const earlier = this.stops[at] as UnfollowedCall;
    if (earlier.usedAsValue === true && stop.usedAsValue !== true) {
      const { usedAsValue: _, ...asStatement } = earlier;
      this.stops[at] = asStatement;
    }
  }
}

const STOP_SENTENCE: Record<
  UnfollowedReason,
  (stop: UnfollowedCall) => string
> = {
  noBody: ({ callee }) =>
    `The call to ${callee} lands on a declaration without a body. What runs there is missing from this summary`,
  unsettledValue: ({ callee }) =>
    `The call to ${callee} goes through a value suss couldn't work out. What runs there is missing from this summary`,
  multipleSources: ({ callee }) =>
    `The call to ${callee} reaches a value with more than one possible source. What runs there is missing from this summary`,
  outsideRun: ({ callee }) =>
    `The call to ${callee} lands in a package whose source isn't in this run. What runs there is missing from this summary`,
  noDeclaration: ({ callee }) =>
    `The call to ${callee} has no declaration this run could find. What runs there is missing from this summary`,
  callerSupplied: ({ callee }) =>
    `The call to ${callee} runs the function this unit's caller passed in. What happens there depends on the call site`,
  multipleReceivers: ({ callee, candidates }) =>
    `The call to ${callee} is made on a receiver this run reads as ${candidates ?? "several"} different values. The registration doesn't pair with anything, since suss can't tell which one it's on`,
  unboundParameter: ({ callee }) =>
    `The call to ${callee} runs through a parameter, and the callers in this run don't pass it a function by name. What runs there is missing from this summary`,
  definedAtLoadTime: ({ callee }) =>
    `The call to ${callee} lands on a method the project defines with define_method, which this reader doesn't follow. What runs there is missing from this summary`,
  behindUnreadAncestor: ({ callee }) =>
    `The call to ${callee} could land in an ancestor this run didn't read, which comes before the project's own definition. What runs there is missing from this summary`,
  selfCallInMixin: ({ callee }) =>
    `The call to ${callee} is made on self in a mixin that doesn't define it. It runs whatever the class that mixes it in provides, and that is missing from this summary`,
  unsettledJob: ({ callee }) =>
    `The call to ${callee} enqueues a background job, and suss couldn't work out which job. What the job does is missing from this summary`,
  handedBlock: ({ callee }) =>
    `The call to ${callee} is in a block the file hands to another method as it loads, and that method decides whether the block runs. What runs there is missing from this summary`,
  unreadHook: ({ callee, at }) =>
    `The call to ${callee}${at === undefined ? "" : ` at ${at}`} registers a hook that may change what this route sends, and suss couldn't read it. Any response it sends is missing from this summary`,
  unfollowedHook: ({ callee }) =>
    `The call to ${callee} is a hook this route sets, and suss couldn't follow it to one function. Any response it sends is missing from this summary`,
  callInHook: ({ callee, at }) =>
    `The call to ${callee}${at === undefined ? "" : ` at ${at}`} is in a hook that runs for this route, and suss couldn't follow it. Any response it sends or error it throws is missing from this summary`,
  tooManyTypes: ({ callee, candidates, limit }) =>
    `The call to ${callee} may run a method of any of ${candidates ?? "many"} types, and suss follows up to ${limit ?? "a few"}. What runs there is missing from this summary`,
  unreadType: ({ callee }) =>
    `The call to ${callee} may run a method of a type suss didn't read. Some of what runs there may be missing from this summary`,
  tooManyPassed: ({ callee, candidates, limit }) =>
    `The call to ${callee} may run any of the ${candidates ?? "many"} functions callers pass in, and suss follows up to ${limit ?? "a few"}. What runs there is missing from this summary`,
  unsettledArgument: ({ callee }) =>
    `The call to ${callee} passes on a function suss couldn't work out. What that function does may be missing from this summary`,
  unreadBeforeRoute: (stop) =>
    stop.because === undefined
      ? `The ${stop.wrapperKind ?? "wrapper"} ${stop.callee} ${runsOrMay(stop)} before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary`
      : `The ${stop.wrapperKind ?? "wrapper"} ${stop.callee} ${runsOrMay(stop)} before this route's handler, and ${stop.because}. Any other response it sends is missing from this summary`,
  unreadAroundRoute: (stop) =>
    `The ${stop.wrapperKind ?? "wrapper"} ${stop.callee} ${runsOrMay(stop)} around this route's handler, and may respond first or change what the handler sends. suss didn't read it, so what it does is missing from this summary`,
  unreadOnError: (stop) =>
    `The ${stop.wrapperKind ?? "error handler"} ${stop.callee} ${runsOrMay(stop)} when this route throws, and may change what the route sends. suss didn't read it, so what it sends is missing from this summary`,
  unreadInsideRoute: ({ callee, wrapperKind }) =>
    `This route's handler hands the request to the ${wrapperKind ?? "wrapper"} ${callee}, which may respond. suss didn't read it, so any response it sends is missing from this summary`,
  unlistedInPack: (stop) =>
    `The library's ${stop.callee} ${runsOrMay(stop)} before this route's handler, and ${stop.because ?? "it may respond in ways its pack doesn't list"}. Any other response it sends is missing from this summary`,
};

function runsOrMay({ mayNotRun }: UnfollowedCall): string {
  return mayNotRun === true ? "may run" : "runs";
}

/** The stops at a hook that can respond before the unit's own body does. */
const MAY_RESPOND: ReadonlySet<UnfollowedReason> = new Set([
  "unreadHook",
  "unfollowedHook",
  "callInHook",
]);

export function unfollowedCallGap(stop: UnfollowedCall): Gap {
  return {
    type: "unfollowedCall",
    conditions: [],
    consequence: "unknown",
    description: STOP_SENTENCE[stop.reason](stop),
    callee: stop.callee,
    ...(stop.usedAsValue === true ? { usedAsValue: true } : {}),
    ...(MAY_RESPOND.has(stop.reason) ? { mayRespond: true } : {}),
    ...(stop.at === undefined ? {} : { at: stop.at }),
  };
}
