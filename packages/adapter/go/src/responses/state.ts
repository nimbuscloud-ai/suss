/**
 * What the response reader remembers about a path: the statuses it set,
 * the calls that may have sent something, and the fields of each builder.
 * A function read as a helper is one `BodyRead`, and a call of it is a
 * `Followed`, which turns the helper's ids into its caller's.
 */

import { LOST } from "../builders.js";
import { parameterIn, valueAt } from "./values.js";

import type { ConditionInfo, RawBranch, RawCondition } from "@suss/extractor";
import type { Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type {
  FieldsReadBack,
  GoResponseScope,
  PassedArgument,
  StatusCode,
} from "../terminals.js";
import type { BuilderStep } from "./builderSteps.js";
import type { Results, ResultsByCall, TestedValue } from "./callResults.js";
import type { EitherWay } from "./shortCircuit.js";
import type { SentValue } from "./values.js";

/** Where a path that ends without a terminal leaves the function: a return, or the end of the body. */
export interface Ending {
  /** The return statement, or null for the end of the body. */
  readonly statement: GoNode | null;
  readonly at: GoNode;
  /** What the path did on the way. */
  readonly state: PathState;
}

/** A function's paths: those that end it with a response, a panic or an exit, and those that return to the caller. */
export interface BodyRead {
  readonly scope: GoResponseScope;
  readonly ended: readonly RawBranch[];
  readonly returned: readonly Returned[];
  /** The paths that return the error of a response that may not have been sent. Only a caller that tests the error goes on from them. */
  readonly failed: readonly Returned[];
  /** What the ways out give back that aren't listed as paths, such as the one after a panic that is stopped. */
  readonly unlisted: readonly Results[];
  /** Which of the function's results are the response object or a builder. */
  readonly results: readonly (Held | null)[];
  /** The builders the function makes, itself or through a call. */
  readonly made: ReadonlySet<string>;
  /** The fields it or a function it calls stored a value in and read back. */
  readonly readBack: FieldsReadBack;
  /** Whether it can panic after it sent a status. */
  readonly canPanicLate: boolean;
}

export interface Returned {
  readonly branch: RawBranch;
  readonly ending: Ending;
  readonly gives: Results;
}

/**
 * What a path remembers passing: a status set, or a hand-off to code
 * suss didn't read. A helper can set more than one status, so a status
 * mark has the first one it set and the last, and a terminal takes the
 * one its library keeps.
 */
export type Mark = StatusMark | UnreadMark | StopMark;

/** A call that keeps the handlers after this one from running. */
export interface StopMark {
  readonly kind: "stopped";
  /** Whether every way to this point made the call. */
  readonly isSure: boolean;
}

/** Code that may have sent a status, in a way suss didn't read. */
export interface UnreadMark {
  readonly kind: "unread";
  readonly call: GoNode;
  /** What to say about a status this puts in doubt, when it isn't that the call was handed the response. */
  readonly why?: string;
}

export interface StatusMark {
  readonly kind: "status";
  readonly first: StatusCode;
  readonly last: StatusCode;
  /** Whether setting it sent it, as net/http's `WriteHeader` does. */
  readonly sends: boolean;
  /** Set when the status is only sent on paths where `at`'s returned error isn't nil. */
  readonly onError?: true;
  /** Set for a flush call, which does nothing once the path has already sent its header. */
  readonly isFlush?: true;
  readonly at: GoNode;
}

export function isStatus(mark: Mark): mark is StatusMark {
  return mark.kind === "status";
}

export function isSent(mark: Mark): mark is StatusMark {
  return isStatus(mark) && mark.sends;
}

export function hasSent(marks: readonly Mark[]): boolean {
  return marks.some(isSent);
}

/** Whether a path stopped the handlers after it from running. */
export function hasStopped(
  marks: readonly Mark[],
): "always" | "sometimes" | "never" {
  const stops = marks.filter((mark) => mark.kind === "stopped");
  if (stops.length === 0) {
    return "never";
  }
  return stops.some(({ isSure }) => isSure) ? "always" : "sometimes";
}

export function firstUnread(marks: readonly Mark[]): GoNode | null {
  const found = marks.find((mark) => mark.kind === "unread");
  return found?.kind === "unread" ? found.call : null;
}

/** The fields a builder has at one point of a path. */
export interface BuilderFields {
  readonly set: ReadonlyMap<string, SentValue>;
  /** What the fields not in `set` have. `entry` is what the builder had when the function started. */
  readonly rest:
    | { readonly kind: "zero" | "unsettled" }
    | { readonly kind: "entry"; readonly id: string };
  /** The fields a pointer was taken to, which it can write at any time after. */
  readonly pointedTo: ReadonlySet<string>;
}

export type Fields = ReadonlyMap<string, BuilderFields>;

/** What a path has done by one point: the marks it passed, and the fields of each builder it changed. */
export interface PathState {
  readonly marks: readonly Mark[];
  readonly fields: Fields;
  /** The tests under which its calls came back, where some of a function's paths would have ended it. */
  readonly cameBackWhen: readonly RawCondition[];
  /** What the calls it deferred may do, which they do as the function leaves. */
  readonly deferred: readonly Step[];
  /** What the functions it called gave back, where every path it can have come back on gives the same. */
  readonly gaveBack: ResultsByCall;
  /** Set when the path ran a flush after its header had already been sent. */
  readonly flushedAfterSend?: true;
}

export const AT_START: PathState = {
  marks: [],
  fields: new Map(),
  cameBackWhen: [],
  deferred: [],
  gaveBack: new Map(),
};

/** What a path passes. `responded` is a response sent where the path goes on, as in the header of an `if`. */
export type Step =
  | Mark
  | BuilderStep
  | {
      readonly kind: "responded";
      readonly call: GoNode;
      /** Whether the call made an error that the framework responds with. */
      readonly isError: boolean;
    }
  | CalledStep
  | { readonly kind: "deferred"; readonly steps: readonly Step[] };

/** A call of a function the reader followed. */
export interface CalledStep {
  readonly kind: "called";
  readonly followed: FollowedRead;
  /** The tests the call runs after, when it is on the right of a `&&` or a `||`. */
  readonly after: readonly ConditionInfo<GoNode>[];
  /** Set on a path that doesn't say how those tests came out. */
  readonly mayHaveRun?: EitherWay;
  /** Set on a path that found out from the function's error that its response failed. */
  readonly hasFailed?: boolean;
  /** What the path's tests say about the values its calls gave back. */
  readonly tested?: readonly TestedValue[];
}

/** A call that hands the response object or a builder to a function, and what that function does. */
export interface Followed {
  readonly call: GoNode;
  /** The function's paths, or null when the reader couldn't follow the call. */
  readonly read: BodyRead | null;
  /** What the call gives the function that keeps the response, less what a function suss didn't read takes as a context. */
  readonly handed: readonly Held[];
  /** What each result may be where suss didn't read the function, or null where it doesn't know. */
  readonly givenBack: readonly (Held | null)[] | null;
  readonly passed: ReadonlyMap<string, PassedArgument>;
  /** The caller's id for each builder the function was given, by the id it is read under there. */
  readonly from: ReadonlyMap<string, string>;
  /** The ones it was given a copy of, whose fields it changes for itself. */
  readonly copied: ReadonlySet<string>;
}

export interface FollowedRead extends Followed {
  readonly read: BodyRead;
}

export function isRead(followed: Followed): followed is FollowedRead {
  return followed.read !== null;
}

export type ScopeToRead = Omit<
  GoResponseScope,
  "resultsOf" | "kept" | "readBack" | "hasCaller"
>;

/** A scope whose calls the reader follows, each read once. */
export interface FollowingScope extends GoResponseScope {
  readonly follow: (call: GoNode) => Followed | null;
}

export function withMark(state: PathState, mark: Mark): PathState {
  return { ...state, marks: [...state.marks, mark] };
}

export function withFields(
  state: PathState,
  id: string,
  fields: BuilderFields,
): PathState {
  return { ...state, fields: new Map([...state.fields, [id, fields]]) };
}

/**
 * The id a step uses to change every builder there is, for code that may
 * have got hold of any of them. A builder with no fields of its own at a
 * point of a path has the ones listed under this.
 */
export const EVERY_BUILDER = "*";

/** A builder's fields at a point of a path, which are the ones it came with where the path hasn't changed it. */
export function fieldsOf(fields: Fields, id: string): BuilderFields {
  return (
    fields.get(id) ??
    fields.get(EVERY_BUILDER) ?? {
      set: new Map(),
      rest: { kind: "entry", id },
      pointedTo: new Set(),
    }
  );
}

/** The fields of a builder that can have anything in them. */
export const UNSETTLED: BuilderFields = {
  set: new Map(),
  rest: { kind: "unsettled" },
  pointedTo: new Set(),
};

export function resolvedIn(value: SentValue, fields: Fields): SentValue {
  if (value.kind !== "field") {
    return value;
  }
  const { set, rest } = fieldsOf(fields, value.id);
  const written = set.get(value.field);
  if (written !== undefined) {
    return written;
  }
  return rest.kind === "entry"
    ? { ...value, id: rest.id }
    : { kind: rest.kind, text: value.text };
}

/**
 * What a value is at a point of a path. Reading a field the function
 * stored something in is noted, since a pointer its caller has to that
 * field can have changed it in between.
 */
export function readAt(
  value: SentValue,
  fields: Fields,
  { readBack }: GoResponseScope,
): SentValue {
  const found = resolvedIn(value, fields);
  if (
    value.kind === "field" &&
    found.kind !== "unsettled" &&
    fieldsOf(fields, value.id).set.has(value.field)
  ) {
    noteReadBack(readBack, value.id, [value.field]);
  }
  return found;
}

export function noteReadBack(
  readBack: FieldsReadBack,
  id: string,
  fields: Iterable<string>,
): void {
  readBack.set(id, new Set([...(readBack.get(id) ?? []), ...fields]));
}

/** A copy of a builder, which reads back every field the function stored something in. */
export function copyOf(
  id: string,
  fields: Fields,
  { readBack }: GoResponseScope,
): BuilderFields {
  const { set, rest } = fieldsOf(fields, id);
  noteReadBack(readBack, id, set.keys());
  return { set, rest, pointedTo: new Set() };
}

/** A value a called function read or left in a field, in the terms of the `scope` that calls it. */
export function valueByCaller(
  value: SentValue,
  followed: Followed,
  before: Fields,
  scope: GoResponseScope,
): SentValue {
  const parameter = parameterIn(value);
  const passed =
    parameter === null ? undefined : followed.passed.get(parameter);
  if (passed !== undefined) {
    return readAt(valueAt(passed.node, passed.scope), before, scope);
  }

  if (value.kind !== "field") {
    return value;
  }
  const id = followed.from.get(value.id) ?? value.id;
  return readAt({ ...value, id }, before, scope);
}

/** The caller's id for a builder of the function it called. A copy, or a builder made there, is a new one to the caller. */
export function idByCaller(id: string, followed: FollowedRead): string {
  const { from, copied, read, call } = followed;
  return copied.has(id) || read.made.has(id)
    ? `${call.id}\u0002${id}`
    : (from.get(id) ?? id);
}

/** What a called function gives back, in its caller's terms. A function literal it wrote itself has names the caller can't read, so that one is lost. */
export function heldByCaller(held: Held, followed: FollowedRead): Held {
  if (held.kind === "closure") {
    return isWrittenIn(held.scope, followed.read.scope.fn) ? LOST : held;
  }

  if (held.kind !== "builder") {
    return held;
  }
  const keeps = [...held.keeps].map(
    ([field, one]) => [field, heldByCaller(one, followed)] as const,
  );
  return {
    ...held,
    id: idByCaller(held.id, followed),
    keeps: new Map(keeps),
  };
}

function isWrittenIn(scope: GoResponseScope, fn: GoNode): boolean {
  return (
    scope.fn.id === fn.id ||
    (scope.outer !== undefined && isWrittenIn(scope.outer, fn))
  );
}

/** A field a step can change, with null for every field the builder has. */
interface Change {
  readonly id: string;
  readonly field: string | null;
}

type ChangesOf = {
  readonly [Kind in Step["kind"]]: (
    step: Extract<Step, { kind: Kind }>,
  ) => Change[];
};

const CHANGES_OF: ChangesOf = {
  status: () => [],
  responded: () => [],
  unread: () => [],
  stopped: () => [],
  deferred: () => [],
  made: ({ id }) => [{ id, field: null }],
  copied: ({ to }) => [{ id: to, field: null }],
  lost: ({ id }) => [{ id, field: null }],
  pointedTo: ({ id, field }) => [{ id, field }],
  set: ({ id, field }) => [{ id, field }],
  called: ({ followed }) =>
    [...followed.read.returned, ...followed.read.failed].flatMap(({ ending }) =>
      [...ending.state.fields].flatMap(([changed, { set, rest }]): Change[] => {
        const id = idByCaller(changed, followed);
        return rest.kind === "entry" && rest.id === changed
          ? [...set.keys()].map((field) => ({ id, field }))
          : [{ id, field: null }];
      }),
    ),
};

export function changedBy(step: Step): Change[] {
  // The table gives each kind the step of that kind, which TypeScript can't follow through the lookup.
  return (CHANGES_OF[step.kind] as (step: Step) => Change[])(step);
}
