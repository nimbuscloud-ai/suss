/**
 * What a path goes through on its way, one step at a time, and what it
 * has done once a call to a helper comes back. The helper's paths that
 * responded end the caller's there, and the rest go on.
 */

import { handOffAt } from "@suss/extractor";

import { pathKeyOf } from "../paths/lowering.js";
import { linesOf } from "../terminals.js";
import { fitsTests, sharedResults } from "./callResults.js";
import { conditionsForOne, onePerOutcome } from "./conditions.js";
import { conditionsAtCall, openTests, testText } from "./fieldTests.js";
import {
  AT_START,
  copyOf,
  EVERY_BUILDER,
  fieldsOf,
  firstUnread,
  hasSent,
  hasStopped,
  idByCaller,
  isSent,
  isStatus,
  readAt,
  resolvedIn,
  UNSETTLED,
  valueByCaller,
  withFields,
  withMark,
} from "./state.js";
import { valueKey } from "./values.js";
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

import type { HandOffCall, RawBranch, RawCondition } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope, StatusCode } from "../terminals.js";
import type { Results } from "./callResults.js";
import type {
  BuilderFields,
  CalledStep,
  Fields,
  FollowedRead,
  Mark,
  PathState,
  StatusMark,
  Step,
} from "./state.js";
import type { SentValue } from "./values.js";
import type { Fill, OpenTerminal } from "./written.js";

type StepsPast = {
  readonly [Kind in Step["kind"]]: (
    step: Extract<Step, { kind: Kind }>,
    state: PathState,
    scope: GoResponseScope,
  ) => PathState | null;
};

const STEPS_PAST: StepsPast = {
  status: (step, state, scope) => {
    if (step.isFlush === true && hasSent(state.marks)) {
      return { ...state, flushedAfterSend: true };
    }
    const mark = settledMark(step, fillOn(state, scope));
    return mark === null ? state : withMark(state, mark);
  },
  responded: (_step, state) => state,
  unread: (step, state) => withMark(state, step),
  stopped: (step, state) => withMark(state, step),
  made: ({ id, fields, rest }, state, scope) => {
    const written = [...fields].map(
      ([field, value]) => [field, readAt(value, state.fields, scope)] as const,
    );
    return withFields(state, id, {
      set: new Map(written),
      rest: { kind: rest },
      pointedTo: new Set(),
    });
  },
  copied: ({ from, to }, state, scope) =>
    withFields(state, to, copyOf(from, state.fields, scope)),
  lost: ({ id }, state) =>
    id === EVERY_BUILDER
      ? { ...state, fields: new Map([[EVERY_BUILDER, UNSETTLED]]) }
      : withFields(state, id, {
          ...UNSETTLED,
          pointedTo: fieldsOf(state.fields, id).pointedTo,
        }),
  pointedTo: ({ id, field }, state) => {
    const { set, rest, pointedTo } = fieldsOf(state.fields, id);
    return withFields(state, id, {
      set: new Map([...set, [field, unsettledField(field)]]),
      rest,
      pointedTo: new Set([...pointedTo, field]),
    });
  },
  set: ({ id, field, value }, state, scope) => {
    const { set, rest, pointedTo } = fieldsOf(state.fields, id);
    const written = pointedTo.has(field)
      ? unsettledField(field)
      : readAt(value, state.fields, scope);
    return withFields(state, id, {
      set: new Map([...set, [field, written]]),
      rest,
      pointedTo,
    });
  },
  called: (step, state, scope) => landingOn(step, state, scope).past,
  deferred: ({ steps }, state, scope) => {
    const fill = fillOn(state, scope);
    const ready = steps.flatMap((step): Step | Step[] =>
      step.kind === "status" ? (settledMark(step, fill) ?? []) : step,
    );
    return { ...state, deferred: [...ready, ...state.deferred] };
  },
};

function unsettledField(field: string): SentValue {
  return { kind: "unsettled", text: field };
}

/** What a path has done after these steps, or null when one of them never goes on. */
export function stateAfter(
  steps: readonly Step[],
  scope: GoResponseScope,
  from: PathState = AT_START,
): PathState | null {
  let state: PathState | null = from;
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

/**
 * What a path has done once its function has left, after the calls it
 * deferred have run. A status one of them sets was filled in where the
 * `defer` is, and a value it left open is still the one from there.
 */
export function stateLeaving(
  state: PathState,
  scope: GoResponseScope,
): PathState {
  const start: PathState = { ...state, deferred: [] };
  return state.deferred.reduce(
    (before, step) =>
      step.kind === "status"
        ? withMark(before, step)
        : (stateAfter([step], scope, before) ?? before),
    start,
  );
}

/** A path that returns an error, by the time its caller gets it. The status in the error was read when it was made, so only the marks change. */
export function stateOnceReturned(
  state: PathState,
  scope: GoResponseScope,
): PathState {
  return { ...state, marks: stateLeaving(state, scope).marks };
}

/** What a call that a path reaches does to it. */
export interface Landing {
  readonly followed: FollowedRead;
  /** What the path had done before the call. */
  readonly before: PathState;
  /** The function's returning paths that end this one at the call, by their index. */
  readonly ends: ReadonlySet<number>;
  /** What the path has done after the call, or null when it always ends there. */
  readonly past: PathState | null;
  /** The conditions of each of the function's paths that the caller goes on from. */
  readonly goesOnWhen: readonly (readonly RawCondition[])[];
}

/** A path past a call, in the terms of the caller's path that reached it: one of the function's returning paths, or one that left the call out. */
interface PastCall {
  readonly conditions: readonly RawCondition[];
  readonly marks: readonly Mark[];
  readonly fields: Fields;
  readonly gives: Results;
}

interface CameBack extends PastCall {
  readonly index: number;
}

/**
 * What the paths that return do to a path of the caller. Paths that a
 * test of a builder's field rules out are left out. When the rest sent
 * different statuses, or some sent none, each path that sent one ends the
 * caller's there and the caller goes on from the others. When they agree
 * the caller goes on from the call with what they sent. A call that runs
 * after a test sends nothing when the test leaves it out, so its paths
 * never all agree with that one.
 */
export function landingOn(
  step: CalledStep,
  reached: PathState,
  scope: GoResponseScope,
): Landing {
  const { followed, after, mayHaveRun, hasFailed = false } = step;
  const { read, call } = followed;
  const { ran = [], leftOut = [] } = mayHaveRun ?? {};
  const before = isChangedMeanwhile(followed, reached.fields)
    ? withMark(reached, { kind: "unread", call })
    : reached;
  const fill = fillAtCall(followed, before, scope);
  const conditionsOf = ({ conditions }: RawBranch) => {
    const atCall = conditionsAtCall(conditions, followed, before, scope);
    return atCall === null ? null : [...ran, ...atCall];
  };
  const returning = [...read.returned, ...(hasFailed ? read.failed : [])];
  const back = returning.flatMap((one, index): CameBack[] => {
    const { branch, ending, gives } = one;
    const conditions = conditionsOf(branch);
    const { marks, fields } = ending.state;
    return conditions === null
      ? []
      : [
          {
            index,
            gives,
            conditions,
            marks: marks.flatMap((mark) => markAtCall(mark, call, fill)),
            fields: fieldsPast(followed, before.fields, fields, scope),
          },
        ];
  });
  const splits =
    disagree(
      back.map(({ marks }) => marks),
      after,
    ) && !hasSent(before.marks);
  const ends = splits ? back.filter(({ marks }) => hasSent(marks)) : [];
  const fits = whatFits(step);
  const goesOn: PastCall[] = [
    ...leftOut.map((conditions) => ({
      conditions,
      marks: [],
      fields: before.fields,
      gives: [],
    })),
    ...back.filter((one) => !ends.includes(one) && fits(one.gives)),
  ];
  const ended = [
    ...read.ended
      .filter((branch) => !(hasFailed && canFail(branch)))
      .flatMap((branch) => {
        const conditions = conditionsOf(branch);
        return conditions === null ? [] : [conditions];
      }),
    ...ends.map(({ conditions }) => conditions),
  ];
  return {
    followed,
    before,
    ends: new Set(ends.map((one) => one.index)),
    past: stateAfterCall(
      { goesOn, ended, unlisted: unlistedIn(step) },
      followed,
      before,
      scope.run,
    ),
    goesOnWhen: goesOn.map((one) => one.conditions),
  };
}

/**
 * Which paths of the called function the caller's tests allow. All of
 * them, when a way out that isn't listed fits the tests too: the caller
 * may go on from that one, and its own paths would be missing.
 */
function whatFits(step: CalledStep): (gives: Results) => boolean {
  const { followed, tested = [] } = step;
  const fits = (gives: Results) => fitsTests(gives, followed.call, tested);
  return unlistedIn(step).some(fits) ? () => true : fits;
}

function unlistedIn({ followed, hasFailed = false }: CalledStep): Results[] {
  const { unlisted, failed } = followed.read;
  return [...unlisted, ...(hasFailed ? [] : failed.map(({ gives }) => gives))];
}

/**
 * Whether something has a pointer to a field that the function stores a
 * value in and reads back, and so can change it in between. A field the
 * function only reads is unsettled already, and the rest don't matter.
 */
function isChangedMeanwhile(followed: FollowedRead, fields: Fields): boolean {
  return [...followed.read.readBack].some(([id, names]) => {
    const { pointedTo } = fieldsOf(fields, idByCaller(id, followed));
    return [...names].some((name) => pointedTo.has(name));
  });
}

/** The paths of a function a caller goes on from, and the conditions of the ones that end it. */
interface CallPaths {
  readonly goesOn: readonly PastCall[];
  readonly ended: readonly (readonly RawCondition[])[];
  readonly unlisted: readonly Results[];
}

function stateAfterCall(
  paths: CallPaths,
  followed: FollowedRead,
  before: PathState,
  run: GoRun,
): PathState | null {
  const { goesOn, unlisted } = paths;
  if (goesOn.length === 0) {
    return null;
  }
  const passed = goesOn.map((one) => one.marks);
  const fields = goesOn.map((one) => one.fields);
  return {
    marks: [
      ...before.marks,
      ...marksPast(passed, followed.call),
      ...stopsPast(passed),
    ],
    fields: joinedFields(fields, followed, run),
    cameBackWhen: [...before.cameBackWhen, ...cameBackWhen(paths, before)],
    deferred: before.deferred,
    gaveBack: new Map([
      ...before.gaveBack,
      [
        followed.call.id,
        sharedResults([...goesOn.map(({ gives }) => gives), ...unlisted]),
      ],
    ]),
  };
}

/** The tests every path that goes on took, less the ones an earlier call left. */
function cameBackWhen(
  { goesOn, ended }: CallPaths,
  before: PathState,
): RawCondition[] {
  const known = new Set(before.cameBackWhen.map(testText));
  const shared = conditionsForOne(
    goesOn.map((one) => one.conditions),
    ended,
  );
  return shared.filter((condition) => !known.has(testText(condition)));
}

/** Whether the paths of a call sent different statuses, or some sent none, as one does that left the call out after its tests. */
function disagree(
  each: readonly (readonly Mark[])[],
  after: CalledStep["after"],
): boolean {
  const all = after.length === 0 ? each : [...each, []];
  return new Set(all.map(sentText)).size > 1;
}

/** The status a path already sent, as text, and "none" for a path that sent none. */
function sentText(marks: readonly Mark[]): string {
  const sent = marks.find(isSent);
  return sent === undefined ? "none" : JSON.stringify(sent.first);
}

function markAtCall(mark: Mark, call: GoNode, fill: Fill): Mark[] {
  if (mark.kind === "stopped") {
    return [mark];
  }

  if (mark.kind === "unread") {
    return [{ ...mark, call }];
  }
  const settled = settledMark(mark, fill);
  return settled === null ? [] : [{ ...settled, at: call }];
}

/** Whether a status goes ahead of the response and leaves it still to send. `101` is the one of its hundred that ends it. */
function isInformational(status: StatusCode): boolean {
  const code = status?.type === "literal" ? Number(status.value) : 0;
  return code >= 100 && code < 200 && code !== 101;
}

/** The mark with its statuses filled in, or null when they all go ahead of the response. */
function settledMark(mark: StatusMark, fill: Fill): StatusMark | null {
  const first = filledStatus(mark.first, fill);
  const last = filledStatus(mark.last, fill);
  if (!mark.sends || (!isInformational(first) && !isInformational(last))) {
    return { ...mark, first, last };
  }

  if (isInformational(first) && isInformational(last)) {
    return null;
  }
  // A status between the two may be the one sent, and the mark doesn't have it.
  const unknown: StatusCode = { type: "dynamic", sourceText: mark.at.text };
  return { ...mark, first: unknown, last: unknown };
}

/**
 * What the paths that come back leave for the caller: the first and last
 * status they set, with a hand-off to code suss didn't read on the side
 * of them any path had it. Paths that set different statuses, or that
 * don't all set one, leave a status suss doesn't know.
 */
function marksPast(each: readonly (readonly Mark[])[], call: GoNode): Mark[] {
  const [first] = each.flat().filter((mark) => mark.kind === "unread");
  const unread: Mark = first ?? { kind: "unread", call };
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

/** Whether the paths that come back stopped the handlers after this one, which only all of them make sure of. */
function stopsPast(each: readonly (readonly Mark[])[]): Mark[] {
  const stopped = each.map(hasStopped);
  return stopped.every((one) => one === "never")
    ? []
    : [{ kind: "stopped", isSure: stopped.every((one) => one === "always") }];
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
  scope: GoResponseScope,
): Fields {
  const isEveryLost = after.has(EVERY_BUILDER);
  const past = new Map(
    isEveryLost ? [[EVERY_BUILDER, UNSETTLED] as const] : before,
  );
  for (const id of isEveryLost ? [] : followed.copied) {
    const source = followed.from.get(id) ?? id;
    past.set(idByCaller(id, followed), copyOf(source, before, scope));
  }
  for (const [id, left] of after) {
    if (id !== EVERY_BUILDER) {
      const under = idByCaller(id, followed);
      past.set(under, builderPast(under, left, followed, before, scope));
    }
  }
  return past;
}

/** One builder's fields as a called function left them, in its caller's terms. The caller has the builder under `id`. */
function builderPast(
  id: string,
  { set, rest, pointedTo }: BuilderFields,
  followed: FollowedRead,
  before: Fields,
  scope: GoResponseScope,
): BuilderFields {
  const base = (): BuilderFields => {
    if (rest.kind !== "entry") {
      return { ...UNSETTLED, rest };
    }
    const source = followed.from.get(rest.id) ?? rest.id;
    return source === id ? fieldsOf(before, id) : copyOf(source, before, scope);
  };
  const came = base();
  const lifted = [...set].map(
    ([field, value]) =>
      [
        field,
        came.pointedTo.has(field)
          ? unsettledField(field)
          : valueByCaller(value, followed, before, scope),
      ] as const,
  );
  return {
    set: new Map([...came.set, ...lifted]),
    rest: came.rest,
    pointedTo: new Set([...came.pointedTo, ...pointedTo]),
  };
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
        ? each.filter((fields) => fields.has(id) || fields.has(EVERY_BUILDER))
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
  return {
    set: new Map(set),
    rest: agree ? rest : { kind: "unsettled" },
    pointedTo: new Set(all.flatMap(({ pointedTo }) => [...pointedTo])),
  };
}

/** A terminal at a call. */
interface LandingTerminal extends OpenTerminal {
  /** The index of the function's returning path that sent it. */
  readonly onReturn?: number;
  /** Set when sending it can fail and the function returns the error, so its caller can find out. */
  readonly mayFail?: true;
  /** Set on a path that hands the request on, which is listed as a response so the split ends the caller there. */
  readonly handsOn?: true;
}

export function canFail({ terminal }: RawBranch): boolean {
  return (terminal as LandingTerminal).mayFail === true;
}

/** Marks a function's branch as one its caller can find out has failed, or takes the mark off. */
export function withMayFail(branch: RawBranch, mayFail: boolean): RawBranch {
  const { mayFail: _before, ...terminal } = branch.terminal as LandingTerminal;
  const marked: LandingTerminal = { ...terminal, mayFail: true };
  return { ...branch, terminal: mayFail ? marked : terminal };
}

/** The branch as the split takes it. The split ends a caller at a response, and would go on past a hand-on. */
function endingItsCaller(branch: RawBranch): RawBranch {
  if (branch.terminal.kind !== "delegate") {
    return branch;
  }
  const terminal: LandingTerminal = {
    ...branch.terminal,
    kind: "response",
    handsOn: true,
  };
  return { ...branch, terminal };
}

/** The terminal without what was noted on it for the split. */
function asWritten({
  onReturn: _onReturn,
  handsOn,
  ...terminal
}: LandingTerminal): OpenTerminal {
  return handsOn === true ? { ...terminal, kind: "delegate" } : terminal;
}

/**
 * The hand-off a call makes, or null when every path of the function
 * comes back with the same response or none. A path that sent a status
 * and came back is listed as one that ends the caller too, and
 * `landedBranches` keeps it where the landing says so. The paths that go
 * on aren't listed, since the state of a path past the call has them.
 */
export function handOffOf({
  followed,
  after,
}: CalledStep): HandOffCall<GoNode> | null {
  const { call, read } = followed;
  const splits = disagree(
    read.returned.map(({ ending }) => ending.state.marks),
    after,
  );
  const sentOnReturn = splits
    ? read.returned.flatMap(({ branch, ending }, onReturn): RawBranch[] => {
        const sent = sentTerminal(ending.state.marks);
        const terminal: LandingTerminal | null =
          sent === null ? null : { ...sent, onReturn };
        return terminal === null ? [] : [{ ...branch, terminal }];
      })
    : [];
  const ends = [...read.ended.map(endingItsCaller), ...sentOnReturn];
  if (ends.length === 0) {
    return null;
  }
  const statement = pathKeyOf(call) ?? call;
  const found = handOffAt(
    call,
    { line: statement.startPosition.row + 1 },
    ends,
    linesOf(call),
  );
  return { ...found, site: { ...found.site, writesResponse: true } };
}

/**
 * The branches the split ended at a call, with what the function left open
 * filled in from the path that got there. Paths of the function that send
 * the same thing become one, or every call of it would multiply the
 * caller's branches by them. A test this function's own caller can settle
 * keeps two of them apart, since it may leave one of them out.
 */
export function landedBranches(
  branches: readonly RawBranch[],
  landing: Landing,
  scope: GoResponseScope,
): RawBranch[] {
  const { followed, before, ends, goesOnWhen } = landing;
  const landed = branches.flatMap((branch): RawBranch[] => {
    const sent: LandingTerminal = branch.terminal;
    const { onReturn } = sent;
    const conditions = conditionsAtCall(
      branch.conditions,
      followed,
      before,
      scope,
    );
    const isEnded = onReturn === undefined || ends.has(onReturn);
    return conditions === null || !isEnded
      ? []
      : [
          {
            ...branch,
            conditions,
            terminal: terminalAtCall(asWritten(sent), landing, scope),
          },
        ];
  });
  const outcomes = landed.map((path) => {
    const { conditions, terminal } = path;
    // One reason to doubt a status is enough. A certain status stays a
    // branch of its own, since one shared with a doubtful path would be in doubt.
    const { statusDoubt, ...sent } = terminal;
    const isInDoubt = statusDoubt !== undefined;
    const text = JSON.stringify([sent, isInDoubt, openTests(conditions)]);
    return { path, conditions, text };
  });
  return onePerOutcome(outcomes, goesOnWhen).map(([branch, conditions]) => ({
    ...branch,
    conditions,
  }));
}

/**
 * What the function sends at the call, filled in. When the caller already
 * sent a status, only the caller's own doubt counts. Otherwise code suss
 * didn't read on either side can have sent one. A status the caller sent
 * is also what a path that hands the request on responds with.
 */
function terminalAtCall(
  { isError, ...terminal }: OpenTerminal,
  { followed, before }: Landing,
  scope: GoResponseScope,
): OpenTerminal {
  if (terminal.kind === "delegate") {
    return sentTerminal(before.marks) ?? terminal;
  }
  const state = isError === true ? stateOnceReturned(before, scope) : before;
  const isStillError = isError === true && !hasSent(state.marks);
  const filled: OpenTerminal = {
    ...filledTerminal(terminal, fillAtCall(followed, state, scope)),
    ...(isStillError ? { isError } : {}),
  };
  const open = openStatusIn(terminal.statusCode);
  if (open?.kind !== "earlier") {
    return filled;
  }
  const { statusDoubt: ofFunction, ...rest } = filled;
  const { doubt: ofCaller } = writtenOnPath(state.marks, open);
  const isCallers =
    open.keeps === "first" && before.marks.some(countsFor(open));
  const doubt = isCallers ? ofCaller : (ofFunction ?? ofCaller);
  return doubt === undefined ? rest : { ...rest, statusDoubt: doubt };
}
