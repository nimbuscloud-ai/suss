/**
 * Follows a call that passes the response, or a builder with it, into the
 * function it goes to. A helper is read once for every caller that gives
 * it the same things, and a function that calls itself is read until its
 * responses stop changing.
 */

import { IdMap, MAX_HELPER_PATHS } from "@suss/extractor";
import { isObserved } from "@suss/resolution";

import { heldKey, literalAt, noKeptValues } from "../builders.js";
import { givenBackBy, isQuiet } from "../terminals.js";
import { readBody } from "./body.js";
import { handedAsContexts } from "./contexts.js";
import {
  argumentsPassed,
  givenTo,
  handedAt,
  handedTo,
  targetsOf,
} from "./handing.js";
import { errorsSentAt } from "./passedOn.js";
import { canSend } from "./placing.js";
import { conditionsForOne, heldByCaller, isRead, withoutAll } from "./state.js";
import { valueKey } from "./values.js";

import type { RawBranch, RawCondition, RawTerminal } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponsePatterns, GoResponseScope } from "../terminals.js";
import type { Handed, Target } from "./handing.js";
import type {
  BodyRead,
  Followed,
  FollowingScope,
  Returned,
  ScopeToRead,
} from "./state.js";

/** How many helpers deep a hand-off is followed. A builder's methods take two or three of them. */
const MAX_HELPER_DEPTH = 8;

/** How many times a function that calls itself is read before its responses have to stop changing. */
const MAX_ROUNDS = 4;

/**
 * How many times one unit reads a function that was given the same things.
 * Functions that call each other are read again in each round of the ones
 * around them, which grows with every function in the circle.
 */
const MAX_READS = 16;

/** A function being read on the way to the one in hand. */
interface Frame {
  readonly key: string;
  readonly fn: GoNode;
  /** What the function was found to do so far, which a call back into it gets. */
  readonly soFar: BodyRead;
  readonly reached: Reached;
  calledBack: boolean;
}

/** How the reader got to a function: the functions around it, and what its unit has read so far. */
export interface Trail {
  readonly frames: readonly Frame[];
  /** How often the unit has read each function with the same things given. */
  readonly times: Map<string, number>;
  /** The unit's own reads, for a run that can't keep them for every unit. */
  readonly ownReads: KeptReads;
}

export function newTrail(): Trail {
  return { frames: [], times: new Map(), ownReads: new Map() };
}

/** What reading a function led to, which decides where else the same read can be used. */
interface Reached {
  /** The ids of the function and of every function called below it. */
  readonly functions: Set<number>;
  /** How many calls down the deepest of those calls is, counting from the unit. Infinite for one the unit read too often. */
  deepest: number;
}

/** A read kept for the next call that gives the function the same things. */
interface KeptRead {
  readonly read: BodyRead | null;
  readonly functions: ReadonlySet<number>;
  /** How many more calls down its deepest call is. */
  readonly height: number;
}

type KeptReads = Map<string, KeptRead>;

/** Two packs' patterns give a function different responses, so each has its own reads. */
const keptReads = new WeakMap<
  GoRun["db"],
  WeakMap<GoResponsePatterns, KeptReads>
>();

/**
 * Where a function's read is kept, or null when it isn't. A literal's
 * responses depend on the function it is written in. While something
 * observes the database, each unit has to ask its own questions, since a
 * read kept by another one wouldn't show what this one depends on.
 */
function keptReadsFor(
  { run, patterns, outer, given, passed }: ScopeToRead,
  { ownReads }: Trail,
): KeptReads | null {
  const takesLiteral =
    [...given.values()].some(({ kind }) => kind === "closure") ||
    [...passed.values()].some(
      ({ node, scope }) => literalAt(node, scope) !== null,
    );
  if (outer !== undefined || takesLiteral) {
    return null;
  }

  if (isObserved(run.db)) {
    return ownReads;
  }
  const byPatterns = keptReads.get(run.db) ?? new WeakMap();
  keptReads.set(run.db, byPatterns);
  const reads: KeptReads = byPatterns.get(patterns) ?? new Map();
  byPatterns.set(patterns, reads);
  return reads;
}

/** Whether a read comes out the same under these frames: none of its functions is being read there, and none of its calls is past the depth. */
function isSameUnder(
  { functions, height }: Omit<KeptRead, "read">,
  frames: readonly Frame[],
): boolean {
  return (
    frames.length + height < MAX_HELPER_DEPTH &&
    !frames.some(({ fn }) => functions.has(fn.id))
  );
}

function noteReached(
  frames: readonly Frame[],
  functions: Iterable<number>,
  deepest: number,
): void {
  for (const { reached } of frames) {
    for (const id of functions) {
      reached.functions.add(id);
    }
    reached.deepest = Math.max(reached.deepest, deepest);
  }
}

export function followingScope(
  scope: ScopeToRead,
  trail: Trail,
): FollowingScope {
  const known = new IdMap<GoNode, Followed | null>();
  const open = new Set<number>();
  const askedAgain = new Set<number>();
  const follow = (call: GoNode): Followed | null => {
    const found = known.get(call);
    if (found !== undefined) {
      return found;
    }

    // A literal the call is passed can read the name the call's result is given.
    if (open.has(call.id)) {
      askedAgain.add(call.id);
      return null;
    }
    const handed = isQuiet(call, following) ? [] : handedAt(call, following);
    open.add(call.id);
    const followed = followedAt(call, handed, following, trail);
    const givesBack = followed?.read?.results ?? followed?.givenBack ?? [];
    const circular =
      askedAgain.has(call.id) && givesBack.some((held) => held !== null);
    const kept = circular ? unfollowed(call, handed) : followed;
    known.set(call, kept);
    return kept;
  };
  const following: FollowingScope = {
    ...scope,
    kept: noKeptValues(),
    readBack: new Map(),
    follow,
    resultsOf: (call) => {
      const givenBack = givenBackBy(call, following);
      if (givenBack !== null) {
        return [givenBack];
      }
      const followed = follow(call);
      if (followed === null || !isRead(followed)) {
        return followed?.givenBack ?? null;
      }
      return followed.read.results.map((held) =>
        held === null ? null : heldByCaller(held, followed),
      );
    },
  };
  return following;
}

/**
 * What a call that hands the response object or a builder on does with
 * it. A call to one function of the run is read there. Any other call may
 * do anything with what it was handed, unless it takes it as a context and
 * no implementation in the run turns that back into the response.
 */
function followedAt(
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
  trail: Trail,
): Followed | null {
  if (handed.length === 0) {
    return null;
  }
  const targets = targetsOf(call, scope);
  const [only] = targets;
  if (targets.length === 1 && only !== undefined && only !== null) {
    return followedInto(only, call, handed, scope, trail);
  }
  const { contexts, givenBack } = handedAsContexts(call, handed, scope);
  const isPassedOn = targets.every(
    (target) =>
      target !== null &&
      leavesAlone(followedInto(target, call, contexts, scope, trail)),
  );
  const rest = handed.filter((one) => !contexts.includes(one));
  return isPassedOn
    ? { ...unfollowed(call, rest), givenBack }
    : unfollowed(call, handed);
}

/** A call that suss doesn't read, which may do anything with what it was handed. */
function unfollowed(call: GoNode, handed: readonly Handed[]): Followed {
  return {
    call,
    read: null,
    handed: handed.map(({ held }) => held),
    givenBack: null,
    passed: new Map(),
    from: new Map(),
    copied: new Set(),
  };
}

/** Whether the call sends nothing, changes no builder, and gives back nothing that has the response. */
function leavesAlone(followed: Followed | null): boolean {
  if (followed === null) {
    return true;
  }
  return (
    isRead(followed) &&
    !canSend(followed) &&
    followed.read.results.every((held) => held === null) &&
    followed.read.returned.every(({ ending }) => ending.state.fields.size === 0)
  );
}

/** What a call to a function of the run does with what it was handed. One past the depth may do anything with it. */
function followedInto(
  target: Target,
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
  trail: Trail,
): Followed | null {
  const reaching = handed.flatMap((one) => handedTo(target, one));
  if (reaching.length === 0) {
    return null;
  }
  const given = givenTo(target, call, reaching);
  if (given === null || isRunAgain(target, trail)) {
    return unfollowed(call, reaching);
  }
  const { run, source, patterns } = scope;
  const passed = argumentsPassed(target, call, scope);
  const errorsSent = errorsSentAt(call, target.fn, scope);
  const read = readHelper(
    {
      run,
      source,
      patterns,
      ...target,
      given: given.given,
      passed,
      errorsSent,
    },
    trail,
  );
  const { from, copied } = given;
  return { ...unfollowed(call, reaching), read, passed, from, copied };
}

/** Whether the function a literal is written in is being read a second time, where the literal's names are the first one's. */
function isRunAgain({ outer }: Target, { frames }: Trail): boolean {
  return (
    outer !== undefined &&
    frames.filter(({ fn }) => fn.id === outer.fn.id).length > 1
  );
}

/** The function's paths, read without its caller, or null past the depth or when it has more paths than suss follows. */
function readHelper(scope: ScopeToRead, trail: Trail): BodyRead | null {
  const { frames, times } = trail;
  const key = givenKey(scope);
  noteReached(frames, [scope.fn.id], frames.length);
  const open = frames.find((frame) => frame.key === key);
  if (open !== undefined) {
    open.calledBack = true;
    return withoutTests(open.soFar);
  }

  if (frames.length >= MAX_HELPER_DEPTH) {
    return null;
  }
  const reads = keptReadsFor(scope, trail);
  const known = reads?.get(key);
  if (known !== undefined && isSameUnder(known, frames)) {
    noteReached(frames, known.functions, frames.length + known.height);
    return known.read;
  }
  const count = (times.get(key) ?? 0) + 1;
  times.set(key, count);
  if (count > MAX_READS) {
    // Another unit may not read it this often, so nothing read on the way here is kept.
    noteReached(frames, [], Number.POSITIVE_INFINITY);
    return null;
  }
  const reached: Reached = {
    functions: new Set([scope.fn.id]),
    deepest: frames.length,
  };
  const read = readInRounds(scope, key, trail, reached);
  const { functions, deepest } = reached;
  const height = deepest - frames.length;
  if (isSameUnder({ functions, height }, frames)) {
    reads?.set(key, { read, functions, height });
  }
  return read;
}

/** Reads the function until what a call back into it gets is what the function does. */
function readInRounds(
  scope: ScopeToRead,
  key: string,
  trail: Trail,
  reached: Reached,
): BodyRead | null {
  const { fn } = scope;
  // A call back into the function first counts as never returning, and then as what the last round found.
  let soFar = neverReturns(scope);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const frame: Frame = { key, fn, soFar, reached, calledBack: false };
    const inside = followingScope(scope, {
      ...trail,
      frames: [...trail.frames, frame],
    });
    const read = withinLimits(readBody(inside));
    if (read === null || !frame.calledBack) {
      return read;
    }

    if (outcomesOf(read) === outcomesOf(soFar)) {
      return round === 0 ? null : read;
    }
    soFar = read;
  }
  return null;
}

function neverReturns(scope: ScopeToRead): BodyRead {
  return {
    scope: { ...scope, kept: noKeptValues(), readBack: new Map() },
    ended: [],
    returned: [],
    results: [],
    made: new Set(),
    readBack: new Map(),
    canPanicLate: false,
  };
}

/** What makes two calls of a function read the same: the function, what it was given, any literal it was passed, and whether its errors are sent. */
function givenKey(scope: ScopeToRead): string {
  const given = [...scope.given].map(
    ([key, held]) => `${key}=${heldKey(held)}`,
  );
  const passed = [...scope.passed].map(([key, argument]) => {
    const literal = literalAt(argument.node, argument.scope);
    return literal === null ? key : `${key}=${literal.literal.id}`;
  });
  return JSON.stringify([scope.fn.id, given, passed, scope.errorsSent]);
}

/** What a function's paths send and leave behind, whatever their conditions, as text. */
function outcomesOf(read: BodyRead): string {
  const outcomes = new Set([
    ...read.ended.map(({ terminal }) => endedText(terminal)),
    ...read.returned.map((one) => returnedText(one, read.scope.run)),
  ]);
  const readBack = [...read.readBack].map(([id, fields]) => [id, ...fields]);
  return JSON.stringify([
    [...outcomes].sort(),
    readBack.map(String).sort(),
    read.canPanicLate,
  ]);
}

function endedText({ location: _where, ...terminal }: RawTerminal): string {
  return JSON.stringify(terminal);
}

function returnedText({ ending }: Returned, run: GoRun): string {
  const { marks, fields } = ending.state;
  const markTexts = marks.map((mark) =>
    mark.kind === "unread" ? mark.call.id : [mark.first, mark.last, mark.sends],
  );
  const fieldTexts = [...fields].map(([id, { set, rest, pointedTo }]) => [
    id,
    rest,
    [...set].map(([field, value]) => [field, valueKey(value, run)]),
    [...pointedTo],
  ]);
  return JSON.stringify([markTexts, fieldTexts]);
}

/** The function's paths when there are few enough to follow, with the ones that come out the same made into one when there aren't. */
function withinLimits(read: BodyRead): BodyRead | null {
  if (read.ended.length + read.returned.length <= MAX_HELPER_PATHS) {
    return read;
  }
  const fewer = oncePerOutcome(read);
  return fewer.ended.length + fewer.returned.length <= MAX_HELPER_PATHS
    ? fewer
    : null;
}

/**
 * What a call back into a function being read does, without its tests. The
 * inner call's tests are written like the outer one's and can go the other
 * way, and the calls below it can respond where none of them is met.
 */
function withoutTests(read: BodyRead): BodyRead {
  const { ended, returned, ...rest } = oncePerOutcome(read);
  const stripped = (branch: RawBranch): RawBranch => ({
    ...branch,
    conditions: branch.conditions.length === 0 ? [] : withoutAll([]),
  });
  return {
    ...rest,
    ended: ended.map(stripped),
    returned: returned.map((one) => ({
      ...one,
      branch: stripped(one.branch),
    })),
  };
}

/** One of a function's paths, for putting the ones that come out the same together. */
interface Outcome<One> {
  readonly path: One;
  readonly branch: RawBranch;
  readonly text: string;
}

/** The function's paths with the ones that come out the same made into one, under the tests they share. */
function oncePerOutcome(read: BodyRead): BodyRead {
  const ended = read.ended.map((path) => ({
    path,
    branch: path,
    text: `ended ${endedText(path.terminal)}`,
  }));
  const returned = read.returned.map((path) => ({
    path,
    branch: path.branch,
    text: `returned ${returnedText(path, read.scope.run)}`,
  }));
  const all = [...ended, ...returned];
  return {
    ...read,
    ended: onePerOutcome(ended, all).map(([path, conditions]) => ({
      ...path,
      conditions,
    })),
    returned: onePerOutcome(returned, all).map(([path, conditions]) => ({
      ...path,
      branch: { ...path.branch, conditions },
    })),
  };
}

function onePerOutcome<One>(
  outcomes: readonly Outcome<One>[],
  all: readonly Outcome<unknown>[],
): [One, RawCondition[]][] {
  const byText = new Map<string, Outcome<One>[]>();
  for (const outcome of outcomes) {
    const { text } = outcome;
    byText.set(text, [...(byText.get(text) ?? []), outcome]);
  }
  const conditionsIn = (some: readonly Outcome<unknown>[]) =>
    some.map(({ branch }) => branch.conditions);
  return [...byText].flatMap(([text, same]): [One, RawCondition[]][] => {
    const [first] = same;
    const others = all.filter((one) => one.text !== text);
    const conditions = conditionsForOne(
      conditionsIn(same),
      conditionsIn(others),
    );
    return first === undefined ? [] : [[first.path, conditions]];
  });
}
