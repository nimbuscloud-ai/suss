/**
 * What a path goes through on its way, one step at a time, and where it
 * stands after a call to a helper comes back. The helper's paths that
 * responded end the caller's there, and the rest go on.
 */

import { handOffAt } from "@suss/extractor";

import { pathKeyOf } from "../paths/lowering.js";
import { linesOf, statusDoubtOf } from "../terminals.js";
import { conditionsAtCall, testText, withoutFieldTests } from "./fieldTests.js";
import {
  AT_START,
  conditionText,
  fieldsOf,
  firstUnread,
  hasSent,
  idByCaller,
  isSent,
  isStatus,
  resolvedIn,
  sharedByAll,
  sharedConditions,
  valueByCaller,
  valueKey,
  withFields,
  withMark,
} from "./state.js";
import {
  countsFor,
  fillAtCall,
  filledStatus,
  filledTerminal,
  fillOn,
  openStatusIn,
  sentTerminal,
  writtenOnPath,
} from "./written.js";

import type {
  HandOffCall,
  RawBranch,
  RawCondition,
  RawTerminal,
} from "@suss/extractor";
import type { SentValue } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope, StatusCode } from "../terminals.js";
import type {
  BodyRead,
  BuilderFields,
  Fields,
  Followed,
  FollowedRead,
  Mark,
  PathState,
  StatusMark,
  Step,
} from "./state.js";
import type { Fill } from "./written.js";

type StepsPast = {
  readonly [Kind in Step["kind"]]: (
    step: Extract<Step, { kind: Kind }>,
    state: PathState,
    scope: GoResponseScope,
  ) => PathState | null;
};

const STEPS_PAST: StepsPast = {
  status: (step, state, { run }) => {
    const status = filledStatus(step.first, fillOn(state, run));
    return withMark(state, { ...step, first: status, last: status });
  },
  responded: (_step, state) => state,
  unread: (step, state) => withMark(state, step),
  made: ({ id, fields, rest }, state) => {
    const written = [...fields].map(
      ([field, value]) => [field, resolvedIn(value, state.fields)] as const,
    );
    return withFields(state, id, {
      set: new Map(written),
      rest: { kind: rest },
    });
  },
  copied: ({ from, to }, state) =>
    withFields(state, to, fieldsOf(state.fields, from)),
  lost: ({ id }, state) =>
    withFields(state, id, { set: new Map(), rest: { kind: "unsettled" } }),
  set: ({ id, field, value }, state) => {
    const { set, rest } = fieldsOf(state.fields, id);
    const written = resolvedIn(value, state.fields);
    return withFields(state, id, {
      set: new Map([...set, [field, written]]),
      rest,
    });
  },
  called: ({ followed }, state, scope) =>
    landingOn(followed, state, scope).past,
};

/** What a path has done after these steps, or null when one of them never goes on. */
export function stateAfter(
  steps: readonly Step[],
  scope: GoResponseScope,
): PathState | null {
  let state: PathState | null = AT_START;
  for (const step of steps) {
    if (state === null) {
      return null;
    }
    // The table gives each kind the step of that kind, which TypeScript can't follow through the lookup.
    const past = STEPS_PAST[step.kind] as (
      step: Step,
      state: PathState,
      scope: GoResponseScope,
    ) => PathState | null;
    state = past(step, state, scope);
  }
  return state;
}

export function stepsUntil(
  steps: readonly Step[],
  followed: Followed,
): readonly Step[] {
  const at = steps.findIndex(
    (step) => step.kind === "called" && step.followed === followed,
  );
  return at === -1 ? steps : steps.slice(0, at);
}

/** Where a path stands once a call it reaches comes back. */
export interface Landing {
  readonly followed: FollowedRead;
  /** What the path had done before the call. */
  readonly before: PathState;
  /** The function's returning paths that end this one at the call, by their index. */
  readonly ends: ReadonlySet<number>;
  /** What the path has done after the call, or null when it always ends there. */
  readonly past: PathState | null;
}

/** One of a function's returning paths, in the terms of the caller's path that reached the call. */
interface CameBack {
  readonly index: number;
  readonly conditions: readonly RawCondition[];
  readonly marks: readonly Mark[];
  readonly fields: Fields;
}

/**
 * What the paths that return do to a path of the caller. Paths that a
 * test of a builder's field rules out are left out. When the rest sent
 * different statuses, or some sent none, each path that sent one ends the
 * caller's there and the caller goes on from the others. When they agree
 * the caller goes on from the call with what they sent.
 */
export function landingOn(
  followed: FollowedRead,
  before: PathState,
  scope: GoResponseScope,
): Landing {
  const { read, call } = followed;
  const fill = fillAtCall(followed, before, scope.run);
  const back = read.returned.flatMap(
    ({ branch, ending }, index): CameBack[] => {
      const conditions = conditionsAtCall(
        branch.conditions,
        followed,
        before,
        scope,
      );
      const { marks, fields } = ending.state;
      return conditions === null
        ? []
        : [
            {
              index,
              conditions,
              marks: marks.map((mark) => markAtCall(mark, call, fill)),
              fields: fieldsPast(followed, before.fields, fields),
            },
          ];
    },
  );
  const statuses = new Set(back.map(({ marks }) => sentText(marks)));
  const splits = statuses.size > 1 && !hasSent(before.marks);
  const ends = splits ? back.filter(({ marks }) => hasSent(marks)) : [];
  const goesOn = back.filter((one) => !ends.includes(one));
  return {
    followed,
    before,
    ends: new Set(ends.map((one) => one.index)),
    past: stateAfterCall(goesOn, followed, before, scope.run),
  };
}

function stateAfterCall(
  goesOn: readonly CameBack[],
  followed: FollowedRead,
  before: PathState,
  run: GoRun,
): PathState | null {
  if (goesOn.length === 0) {
    return null;
  }
  const passed = goesOn.map((one) => one.marks);
  const fields = goesOn.map((one) => one.fields);
  return {
    marks: [...before.marks, ...marksPast(passed, followed.call)],
    fields: joinedFields(fields, followed, run),
    cameBackWhen: [
      ...before.cameBackWhen,
      ...cameBackWhen(goesOn, followed.read, before),
    ],
  };
}

/** The tests every path that goes on took, less the ones the split adds itself and the ones an earlier call left. */
export function cameBackWhen(
  goesOn: readonly CameBack[],
  read: BodyRead,
  before: PathState,
): RawCondition[] {
  const known = new Set([
    ...sharedByAll(
      read.returned.map(({ branch }) => withoutFieldTests(branch.conditions)),
    ).map(conditionText),
    ...before.cameBackWhen.map(testText),
  ]);
  return sharedByAll(goesOn.map((one) => one.conditions)).filter(
    (condition) =>
      !known.has(conditionText(condition)) && !known.has(testText(condition)),
  );
}

/** The status a path already sent, as text, and "none" for a path that sent none. */
function sentText(marks: readonly Mark[]): string {
  const sent = marks.find(isSent);
  return sent === undefined ? "none" : JSON.stringify(sent.first);
}

function markAtCall(mark: Mark, call: GoNode, fill: Fill): Mark {
  if (mark.kind === "unread") {
    return { kind: "unread", call };
  }
  const first = filledStatus(mark.first, fill);
  return { ...mark, first, last: filledStatus(mark.last, fill), at: call };
}

/**
 * What the paths that come back leave for the caller: the first and last
 * status they set, with a hand-off to code suss didn't read on the side
 * of them any path had it. Paths that set different statuses, or that
 * don't all set one, leave a status suss can't name.
 */
function marksPast(each: readonly (readonly Mark[])[], call: GoNode): Mark[] {
  const unread: Mark = { kind: "unread", call };
  const writes = each.map((marks) => marks.filter(isStatus));
  if (writes.every((one) => one.length === 0)) {
    return each.some((marks) => firstUnread(marks) !== null) ? [unread] : [];
  }
  const agreed = (
    pick: (marks: readonly StatusMark[]) => StatusCode | undefined,
  ): StatusCode => {
    const picked = writes.map(pick);
    const [one] = picked;
    return new Set(picked.map((status) => JSON.stringify(status))).size === 1 &&
      one !== undefined
      ? one
      : { type: "dynamic", sourceText: call.text };
  };
  return [
    ...(each.some(unreadBeforeStatus) ? [unread] : []),
    {
      kind: "status",
      first: agreed((marks) => marks[0]?.first),
      last: agreed((marks) => marks.at(-1)?.last),
      sends: each.every(hasSent),
      at: call,
    },
    ...(each.some(unreadAfterStatus) ? [unread] : []),
  ];
}

function unreadBeforeStatus(marks: readonly Mark[]): boolean {
  const first = marks.findIndex(isStatus);
  return firstUnread(first === -1 ? marks : marks.slice(0, first)) !== null;
}

function unreadAfterStatus(marks: readonly Mark[]): boolean {
  const last = marks.map(isStatus).lastIndexOf(true);
  return last !== -1 && firstUnread(marks.slice(last)) !== null;
}

/** The caller's builders after a path of the called function: the ones it was given a pointer to as it left them, and the ones it made or copied. */
function fieldsPast(
  followed: FollowedRead,
  before: Fields,
  after: Fields,
): Fields {
  const past = new Map(before);
  for (const id of followed.copied) {
    const source = followed.from.get(id) ?? id;
    past.set(idByCaller(id, followed), fieldsOf(before, source));
  }
  for (const [id, { set, rest }] of after) {
    const base =
      rest.kind === "entry"
        ? fieldsOf(before, followed.from.get(rest.id) ?? rest.id)
        : { set: new Map<string, SentValue>(), rest };
    const lifted = [...set].map(
      ([field, value]) =>
        [field, valueByCaller(value, followed, before)] as const,
    );
    past.set(idByCaller(id, followed), {
      set: new Map([...base.set, ...lifted]),
      rest: base.rest,
    });
  }
  return past;
}

/** One set of fields for the paths that come back together. A path that returns `nil` never made the builder, so it says nothing of its fields. */
function joinedFields(
  each: readonly Fields[],
  followed: FollowedRead,
  run: GoRun,
): Fields {
  const [first = AT_START.fields, ...rest] = each;
  if (rest.length === 0) {
    return first;
  }
  const { call, read } = followed;
  const made = new Set([...read.made].map((id) => idByCaller(id, followed)));
  const ids = new Set(each.flatMap((fields) => [...fields.keys()]));
  return new Map(
    [...ids].map((id) => {
      const having = made.has(id)
        ? each.filter((fields) => fields.has(id))
        : each;
      return [id, joinedBuilder(id, having, call, run)];
    }),
  );
}

/** A builder's fields after several paths. A field they leave different values in is unsettled. */
function joinedBuilder(
  id: string,
  each: readonly Fields[],
  call: GoNode,
  run: GoRun,
): BuilderFields {
  const all = each.map((fields) => fieldsOf(fields, id));
  const written = new Set(all.flatMap(({ set }) => [...set.keys()]));
  const set = [...written].map((field): [string, SentValue] => {
    const text = `${call.text}.${field}`;
    const [value, ...others] = each.map((fields) =>
      resolvedIn({ kind: "field", id, field, text }, fields),
    );
    const agree =
      value !== undefined &&
      others.every((one) => valueKey(one, run) === valueKey(value, run));
    return [field, agree ? value : { kind: "unsettled", text }];
  });
  const [rest, ...rests] = all.map((one) => one.rest);
  const agree =
    rest !== undefined &&
    rests.every((one) => JSON.stringify(one) === JSON.stringify(rest));
  return { set: new Map(set), rest: agree ? rest : { kind: "unsettled" } };
}

/** A terminal at a call. `onReturn` is the index of the function's returning path that sent it. */
interface LandingTerminal extends RawTerminal {
  readonly onReturn?: number;
}

/** A branch that reaches a call, with the index of its landing, which the split at the call copies onto the branches it makes. */
export interface OnPath extends RawBranch {
  readonly landing?: number;
}

/**
 * The hand-off a call makes, or null when every path of the function
 * comes back with the same response or none. A path that sent a status
 * and came back is listed as one that ends the caller too, and
 * `landedBranches` keeps it where the path's landing says so.
 */
export function handOffOf(followed: FollowedRead): HandOffCall<GoNode> | null {
  const { call, read } = followed;
  const statuses = new Set(
    read.returned.map(({ ending }) => sentText(ending.state.marks)),
  );
  const sentOnReturn =
    statuses.size < 2
      ? []
      : read.returned.flatMap(({ branch, ending }, onReturn): RawBranch[] => {
          const sent = sentTerminal(ending.state.marks);
          const terminal: LandingTerminal | null =
            sent === null ? null : { ...sent, onReturn };
          return terminal === null ? [] : [{ ...branch, terminal }];
        });
  const ends = [...read.ended, ...sentOnReturn];
  if (ends.length === 0) {
    return null;
  }
  const statement = pathKeyOf(call) ?? call;
  // Field tests are settled at the call, and the caller's path gets the ones left from its landing.
  const returned = read.returned.map(({ branch }) => ({
    ...branch,
    conditions: withoutFieldTests(branch.conditions),
  }));
  const found = handOffAt(
    call,
    { line: statement.startPosition.row + 1 },
    [...ends, ...returned],
    linesOf(call),
  );
  return { ...found, site: { ...found.site, writesResponse: true } };
}

/** Each branch the split ended at a call, with what the function left open filled in from the path that got there. */
export function landedBranches(
  branches: readonly OnPath[],
  landings: readonly Landing[],
  scope: GoResponseScope,
): RawBranch[] {
  const sentOnReturn = new Map<string, RawBranch>();
  return branches.flatMap(({ landing: at, ...branch }): RawBranch[] => {
    const landing = at === undefined ? undefined : landings[at];
    if (landing === undefined) {
      return [branch];
    }
    const { onReturn, ...terminal } = branch.terminal as LandingTerminal;
    const { followed, before, ends } = landing;
    const conditions = conditionsAtCall(
      branch.conditions,
      followed,
      before,
      scope,
    );
    if (
      conditions === null ||
      (onReturn !== undefined && !ends.has(onReturn))
    ) {
      return [];
    }
    const found: RawBranch = {
      ...branch,
      conditions,
      terminal: terminalAtCall(terminal, landing, onReturn !== undefined),
    };
    if (onReturn === undefined) {
      return [found];
    }
    // Several ways to one status are one response, under the tests they share.
    const key = `${at} ${JSON.stringify(found.terminal)}`;
    const known = sentOnReturn.get(key);
    if (known === undefined) {
      sentOnReturn.set(key, found);
      return [found];
    }
    known.conditions = sharedConditions(known.conditions, conditions);
    return [];
  });
}

/**
 * What the function sends at the call, filled in. A status the caller
 * wrote earlier brings the caller's own doubt. A status the function
 * sent before it returned is in doubt when the caller handed the
 * response to code suss didn't read before the call.
 */
function terminalAtCall(
  terminal: RawTerminal,
  { followed, before }: Landing,
  sentOnReturn: boolean,
): RawTerminal {
  const { run } = followed.read.scope;
  const filled = filledTerminal(terminal, fillAtCall(followed, before, run));
  const open = openStatusIn(terminal.statusCode);
  if (open?.kind === "earlier" && before.marks.some(countsFor(open))) {
    const { statusDoubt: _ofFunction, ...rest } = filled;
    const { doubt } = writtenOnPath(before.marks, open);
    return doubt === undefined ? rest : { ...rest, statusDoubt: doubt };
  }
  const unread = sentOnReturn ? firstUnread(before.marks) : null;
  return unread === null
    ? filled
    : { ...filled, statusDoubt: statusDoubtOf(unread) };
}
