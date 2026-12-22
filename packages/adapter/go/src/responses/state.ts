/**
 * What the response reader remembers about a path: the statuses it set,
 * the calls that may have sent something, and the fields of each builder.
 * A function read as a helper is one `BodyRead`, and a call of it is a
 * `Followed`, which turns the helper's ids into its caller's.
 */

import { scalarOf } from "@suss/values";

import { nodeKey } from "../facts/names.js";
import { evaluatedValue } from "../values/evaluator.js";
import { parameterIn, valueAt } from "./values.js";

import type { RawBranch, RawCondition } from "@suss/extractor";
import type { Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type {
  GoResponseScope,
  PassedArgument,
  StatusCode,
} from "../terminals.js";
import type { BuilderStep } from "./builderSteps.js";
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
  /** Which of the function's results are the response object or a builder. */
  readonly results: readonly (Held | null)[];
  /** The builders the function makes, itself or through a call. */
  readonly made: ReadonlySet<string>;
}

export interface Returned {
  readonly branch: RawBranch;
  readonly ending: Ending;
}

/**
 * What a path remembers passing: a status set, or a hand-off to code
 * suss didn't read. A helper can set more than one status, so a status
 * mark has the first one it set and the last, and a terminal takes the
 * one its library keeps.
 */
export type Mark =
  | StatusMark
  | { readonly kind: "unread"; readonly call: GoNode };

export interface StatusMark {
  readonly kind: "status";
  readonly first: StatusCode;
  readonly last: StatusCode;
  /** Whether setting it sent it, as net/http's `WriteHeader` does. */
  readonly sends: boolean;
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
}

export type Fields = ReadonlyMap<string, BuilderFields>;

/** What a path has done by one point: the marks it passed, and the fields of each builder it changed. */
export interface PathState {
  readonly marks: readonly Mark[];
  readonly fields: Fields;
  /** The tests under which its calls came back, where some of a function's paths would have ended it. */
  readonly cameBackWhen: readonly RawCondition[];
}

export const AT_START: PathState = {
  marks: [],
  fields: new Map(),
  cameBackWhen: [],
};

/** What a path passes. `responded` is a response sent where the path goes on, as in the header of an `if`. */
export type Step =
  | Mark
  | BuilderStep
  | { readonly kind: "responded" }
  | { readonly kind: "called"; readonly followed: FollowedRead };

/** A call that hands the response object or a builder to a function, and what that function does. */
export interface Followed {
  readonly call: GoNode;
  /** The function's paths, or null when the reader couldn't follow the call. */
  readonly read: BodyRead | null;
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

export type ScopeToRead = Omit<GoResponseScope, "resultsOf" | "kept">;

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

/** A builder's fields at a point of a path, which are the ones it came with where the path hasn't changed it. */
export function fieldsOf(fields: Fields, id: string): BuilderFields {
  return fields.get(id) ?? { set: new Map(), rest: { kind: "entry", id } };
}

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

/** A value a called function read or left in a field, in its caller's terms. */
export function valueByCaller(
  value: SentValue,
  followed: Followed,
  before: Fields,
): SentValue {
  const parameter = parameterIn(value);
  const passed =
    parameter === null ? undefined : followed.passed.get(parameter);
  if (passed !== undefined) {
    return resolvedIn(valueAt(passed.node, passed.scope), before);
  }

  if (value.kind !== "field") {
    return value;
  }
  const id = followed.from.get(value.id) ?? value.id;
  return resolvedIn({ ...value, id }, before);
}

/** The caller's id for a builder of the function it called. A copy, or a builder made there, is a new one to the caller. */
export function idByCaller(id: string, followed: FollowedRead): string {
  const { from, copied, read, call } = followed;
  return copied.has(id) || read.made.has(id)
    ? `${call.id}\u0002${id}`
    : (from.get(id) ?? id);
}

export function heldByCaller(held: Held, followed: FollowedRead): Held {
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

/** A text two values share when they send the same thing. */
export function valueKey(value: SentValue, run: GoRun): string {
  if (value.kind !== "written") {
    return JSON.stringify(value);
  }
  const settled = scalarOf(evaluatedValue(value.node, run.db));
  return settled === null
    ? nodeKey(value.file.path, value.node)
    : JSON.stringify(settled);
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
  made: ({ id }) => [{ id, field: null }],
  copied: ({ to }) => [{ id: to, field: null }],
  lost: ({ id }) => [{ id, field: null }],
  set: ({ id, field }) => [{ id, field }],
  called: ({ followed }) =>
    followed.read.returned.flatMap(({ ending }) =>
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

export function sharedConditions(
  one: readonly RawCondition[],
  other: readonly RawCondition[],
): RawCondition[] {
  const keys = new Set(other.map(conditionText));
  return one.filter((condition) => keys.has(conditionText(condition)));
}

export function sharedByAll(
  each: readonly (readonly RawCondition[])[],
): readonly RawCondition[] {
  const [first = [], ...rest] = each;
  return rest.reduce(sharedConditions, first);
}

export function conditionText({ polarity, sourceText }: RawCondition): string {
  return `${polarity}:${sourceText}`;
}

/** Each branch once, since two paths can come out the same once their calls are filled in. */
export function withoutCopies(branches: readonly RawBranch[]): RawBranch[] {
  const seen = new Set<string>();
  return branches.filter((branch) => {
    const key = JSON.stringify(branch);
    const first = !seen.has(key);
    seen.add(key);
    return first;
  });
}
