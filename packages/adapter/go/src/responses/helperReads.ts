/**
 * Reads each function the units call, once for all the calls that give it
 * the same things. What a function is found to do depends on what it is
 * given and on how deep the call is, and never on which unit was read
 * first or how often. Otherwise a file added to a project could change
 * the conditions of a handler in another file.
 *
 * Functions that call each other in a circle can't be read one by one.
 * The first of them the reader gets to is read in rounds. A call back
 * into a function that is still being read gets what the last round found
 * for it, and the rounds end when that is also what this round finds.
 * Each function of the circle is read once in a round.
 */

import { MAX_HELPER_PATHS } from "@suss/extractor";
import { isObserved } from "@suss/resolution";

import { heldKey, literalAt, noKeptValues } from "../builders.js";
import { onePerOutcome, withoutAll } from "./conditions.js";
import { valueKey } from "./values.js";

import type { RawBranch, RawCondition, RawTerminal } from "@suss/extractor";
import type { Closure, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponsePatterns, GoResponseScope } from "../terminals.js";
import type { BodyRead, Mark, Returned, ScopeToRead } from "./state.js";

/** How many helpers deep a hand-off is followed. A builder's methods take two or three of them. */
const MAX_HELPER_DEPTH = 8;

/** How many rounds a circle gets before what its functions do has to stop changing. */
const MAX_ROUNDS = 8;

/** A function being read on the way to the one in hand. */
interface Frame {
  readonly key: string;
  readonly fn: GoNode;
  readonly reached: Reached;
}

/** What reading a function led to, which decides where else the same read can be used. */
interface Reached {
  /** The ids of the function and of every function called below it. */
  readonly functions: Set<number>;
  /** How many calls down the deepest of those calls is, counting from the unit. */
  deepest: number;
  /** The functions below it that were called while they were being read, by their keys. */
  readonly calledBack: Set<string>;
  /** The keys of the functions below it that this round read in a circle, by where the read is kept. */
  readonly inCircle: Map<string, string>;
}

/** A read kept for the next call that gives the function the same things. */
interface KeptRead {
  readonly read: BodyRead | null;
  readonly functions: Set<number>;
  /** How many more calls down its deepest call is. */
  readonly height: number;
}

type KeptReads = Map<string, KeptRead>;

/** What the reader has found so far about the circles it is in. */
interface Circles {
  readonly thisRound: KeptReads;
  /** What each function was last found to do. */
  readonly last: Map<string, BodyRead | null>;
  /** What the calls back into a function got this round, as text. */
  readonly taken: Map<string, Set<string>>;
}

/** How the reader got to a function: the functions around it, and what its unit has read so far. */
export interface Trail {
  readonly frames: readonly Frame[];
  readonly circles: Circles;
  /** The reads only this unit can use. */
  readonly ownReads: KeptReads;
}

export function newTrail(): Trail {
  return {
    frames: [],
    circles: { thisRound: new Map(), last: new Map(), taken: new Map() },
    ownReads: new Map(),
  };
}

/** Two packs' patterns give a function different responses, so each has its own reads. */
const keptReads = new WeakMap<
  GoRun["db"],
  WeakMap<GoResponsePatterns, KeptReads>
>();

/**
 * Where a function's read is kept. What a literal does depends on the read
 * of the function it is written in, which is this unit's own. While
 * something observes the database, each unit has to ask its own questions,
 * since a read kept by another one wouldn't show what this one depends on.
 */
function keptReadsFor(
  { run, patterns }: ScopeToRead,
  literals: readonly Closure[],
  { ownReads }: Trail,
): KeptReads {
  if (literals.length > 0 || isObserved(run.db)) {
    return ownReads;
  }
  const byPatterns = keptReads.get(run.db) ?? new WeakMap();
  keptReads.set(run.db, byPatterns);
  const reads: KeptReads = byPatterns.get(patterns) ?? new Map();
  byPatterns.set(patterns, reads);
  return reads;
}

/** Reads the paths of a function's body, following its calls under this trail. */
type ReadPaths = (scope: ScopeToRead, trail: Trail) => BodyRead;

/** The function's paths, read without its caller, or null past the depth or when it has more paths than suss follows. */
export function readHelper(
  scope: ScopeToRead,
  trail: Trail,
  readPaths: ReadPaths,
): BodyRead | null {
  const { frames, circles } = trail;
  const { fn } = scope;
  const depth = frames.length;
  const key = givenKey(scope);
  noteReached(frames, [fn.id], depth);
  if (frames.some((frame) => frame.key === key)) {
    return calledBackInto(scope, key, trail);
  }

  if (depth >= MAX_HELPER_DEPTH) {
    return null;
  }
  const literals = literalsGiven(scope);
  const reads = keptReadsFor(scope, literals, trail);
  const place = placeOf(key, literals, frames);
  const settled = keptAt(reads, place, depth);
  const known =
    settled !== null && !callsInto(settled.functions, frames)
      ? settled
      : keptAt(circles.thisRound, place, depth);
  if (known !== null) {
    noteReached(frames, known.functions, depth + known.height);
    return known.read;
  }
  const reached: Reached = {
    functions: new Set([fn.id]),
    deepest: depth,
    calledBack: new Set(),
    inCircle: new Map(),
  };
  const frame = { key, fn, reached };
  const read = readInRounds(scope, frame, trail, readPaths);
  const { functions, deepest } = reached;
  const isCut = deepest >= MAX_HELPER_DEPTH;
  const at = isCut ? cutPlace(place, depth) : place;
  const kept = { read, functions, height: deepest - depth };
  if (callsInto(functions, frames)) {
    keepInCircle(at, frame, kept, trail);
  } else {
    reads.set(at, kept);
  }
  return read;
}

/** Whether one of the functions is being read, so that a call to it is a call back. */
function callsInto(
  functions: ReadonlySet<number>,
  frames: readonly Frame[],
): boolean {
  return frames.some(({ fn }) => functions.has(fn.id));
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

/** The read that fits at this depth, which is one that never got past the depth, or one that did from the same place. */
function keptAt(
  reads: KeptReads,
  place: string,
  depth: number,
): KeptRead | null {
  const whole = reads.get(place);
  return whole !== undefined && depth + whole.height < MAX_HELPER_DEPTH
    ? whole
    : (reads.get(cutPlace(place, depth)) ?? null);
}

function cutPlace(place: string, depth: number): string {
  return `${place}@${depth}`;
}

/**
 * Keeps a function's read for the rest of the round. The reads below it
 * can have called back into it, and those depend on whatever it calls.
 */
function keepInCircle(
  at: string,
  { key, reached: { inCircle, functions } }: Frame,
  kept: KeptRead,
  { frames, circles: { thisRound } }: Trail,
): void {
  thisRound.set(at, kept);
  for (const { reached } of frames) {
    reached.inCircle.set(at, key);
  }
  for (const below of inCircle.keys()) {
    for (const id of functions) {
      thisRound.get(below)?.functions.add(id);
    }
  }
}

/** What a call back into a function being read gets. In the first round that is nothing, as if the function never returned. */
function calledBackInto(
  scope: ScopeToRead,
  key: string,
  { frames, circles }: Trail,
): BodyRead | null {
  const last = circles.last.get(key);
  const read = last === undefined ? neverReturns(scope) : last;
  const taken = circles.taken.get(key) ?? new Set();
  circles.taken.set(key, taken.add(outcomesOf(read)));
  for (const { reached } of frames) {
    reached.calledBack.add(key);
  }
  return read === null ? null : withoutTests(read);
}

/**
 * Reads a function until every call back in its circle got what this round
 * found. A function whose circle starts above it is read once, and the
 * one it starts at does the rounds.
 */
function readInRounds(
  scope: ScopeToRead,
  frame: Frame,
  trail: Trail,
  readPaths: ReadPaths,
): BodyRead | null {
  const { frames, circles } = trail;
  const { reached, key } = frame;
  const inside = { ...trail, frames: [...frames, frame] };
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    const read = withinLimits(readPaths(scope, inside));
    circles.last.set(key, read);
    if (callsInto(reached.functions, frames)) {
      return read;
    }
    const back = [...reached.calledBack].filter((one) =>
      circles.taken.has(one),
    );
    const isSettled = back.every((one) => {
      const found = outcomesOf(circles.last.get(one) ?? null);
      return [...(circles.taken.get(one) ?? [])].every((it) => it === found);
    });
    const isLast = isSettled || round === MAX_ROUNDS;
    endRound(frame, circles, isLast);
    if (isLast) {
      return isSettled && (back.length === 0 || !doesNothing(read))
        ? read
        : null;
    }
  }
  return null;
}

/** Drops what the round found, and after the last one what the next round would have started from. */
function endRound(
  { key, reached }: Frame,
  { thisRound, last, taken }: Circles,
  isLast: boolean,
): void {
  for (const [at, one] of reached.inCircle) {
    thisRound.delete(at);
    if (isLast) {
      last.delete(one);
    }
  }
  for (const one of reached.calledBack) {
    taken.delete(one);
  }

  if (isLast) {
    last.delete(key);
  }
}

/** Whether no path of the function ends, as when each of them calls the function again. */
function doesNothing(read: BodyRead | null): boolean {
  return read !== null && read.ended.length + read.returned.length === 0;
}

function neverReturns(scope: ScopeToRead): BodyRead {
  return {
    scope: {
      ...scope,
      kept: noKeptValues(),
      readBack: new Map(),
      hasCaller: true,
    },
    ended: [],
    returned: [],
    failed: [],
    unlisted: [],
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

/** The literals the function can call, with the reads of the functions they are written in. The function can be one itself. */
function literalsGiven({ fn, outer, given, passed }: ScopeToRead): Closure[] {
  const itself: Closure[] =
    outer === undefined ? [] : [{ kind: "closure", literal: fn, scope: outer }];
  return [
    ...itself,
    ...[...given.values()].flatMap(literalsIn),
    ...[...passed.values()].flatMap(
      ({ node, scope }) => literalAt(node, scope) ?? [],
    ),
  ];
}

function literalsIn(held: Held): Closure[] {
  if (held.kind === "builder") {
    return [...held.keeps.values()].flatMap(literalsIn);
  }
  return held.kind === "closure" ? [held] : [];
}

const scopeIds = new WeakMap<GoResponseScope, number>();
let nextScopeId = 0;

function scopeId(scope: GoResponseScope): number {
  const known = scopeIds.get(scope);
  if (known !== undefined) {
    return known;
  }
  nextScopeId += 1;
  scopeIds.set(scope, nextScopeId);
  return nextScopeId;
}

/** Where a read is kept. Two reads of the function around a literal give the literal's names other values. */
function placeOf(
  key: string,
  literals: readonly Closure[],
  frames: readonly Frame[],
): string {
  const around = literals.map(({ scope }) => [
    scopeId(scope),
    isReadAgain(scope, frames),
  ]);
  return around.length === 0 ? key : JSON.stringify([key, around]);
}

/** Whether the function a literal is written in is being read a second time, where the literal's names are the first one's. */
export function isReadAgain(
  { fn: around }: GoResponseScope,
  frames: readonly Frame[],
): boolean {
  return frames.filter(({ fn }) => fn.id === around.id).length > 1;
}

/** What a function's paths send and leave behind, whatever their conditions, as text. */
function outcomesOf(read: BodyRead | null): string {
  if (read === null) {
    return "unread";
  }
  const outcomes = new Set([
    ...read.ended.map(({ terminal }) => endedText(terminal)),
    ...read.returned.map((one) => returnedText(one, read.scope.run)),
  ]);
  const failed = read.failed.map((one) => returnedText(one, read.scope.run));
  const readBack = [...read.readBack].map(([id, fields]) => [id, ...fields]);
  return JSON.stringify([
    [...outcomes].sort(),
    [...new Set(failed)].sort(),
    [...new Set(read.unlisted.map((gives) => JSON.stringify(gives)))].sort(),
    readBack.map(String).sort(),
    read.canPanicLate,
  ]);
}

function endedText({ location: _where, ...terminal }: RawTerminal): string {
  return JSON.stringify(terminal);
}

function markText(mark: Mark): unknown {
  if (mark.kind === "unread") {
    return mark.call.id;
  }

  return mark.kind === "stopped"
    ? mark.isSure
    : [mark.first, mark.last, mark.sends];
}

function returnedText({ ending, gives }: Returned, run: GoRun): string {
  const { marks, fields } = ending.state;
  const markTexts = marks.map(markText);
  const fieldTexts = [...fields].map(([id, { set, rest, pointedTo }]) => [
    id,
    rest,
    [...set].map(([field, value]) => [field, valueKey(value, run)]),
    [...pointedTo],
  ]);
  return JSON.stringify([markTexts, fieldTexts, gives]);
}

/** The function's paths when there are few enough to follow, with the ones that come out the same made into one when there aren't. */
function withinLimits(read: BodyRead): BodyRead | null {
  const isFewEnough = ({ ended, returned }: BodyRead) =>
    ended.length + returned.length <= MAX_HELPER_PATHS;
  if (isFewEnough(read)) {
    return read;
  }
  const fewer = oncePerOutcome(read);
  if (isFewEnough(fewer)) {
    return fewer;
  }
  const fewest = oncePerOutcome(withoutResults(read));
  return isFewEnough(fewest) ? fewest : null;
}

/** The function's paths without what they give back, so more of them come out the same. */
function withoutResults(read: BodyRead): BodyRead {
  const forgetting = (one: Returned): Returned => ({ ...one, gives: [] });
  return {
    ...read,
    returned: read.returned.map(forgetting),
    failed: read.failed.map(forgetting),
  };
}

/**
 * What a call back into a function being read does, without its tests. The
 * inner call's tests are written like the outer one's and can go the other
 * way, and the calls below it can respond where none of them is met.
 */
function withoutTests(read: BodyRead): BodyRead {
  const { ended, returned, failed, ...rest } = oncePerOutcome(read);
  const stripped = (branch: RawBranch): RawBranch => ({
    ...branch,
    conditions: branch.conditions.length === 0 ? [] : withoutAll([]),
  });
  const comingBack = (one: Returned): Returned => ({
    ...one,
    branch: stripped(one.branch),
  });
  return {
    ...rest,
    ended: ended.map(stripped),
    returned: returned.map(comingBack),
    failed: failed.map(comingBack),
  };
}

/** The function's paths with the ones that come out the same made into one, under the tests they share. */
function oncePerOutcome(read: BodyRead): BodyRead {
  const ended = read.ended.map((path) => ({
    path,
    conditions: path.conditions,
    text: endedText(path.terminal),
  }));
  const comingBack = (paths: readonly Returned[]) =>
    paths.map((path) => ({
      path,
      conditions: path.branch.conditions,
      text: returnedText(path, read.scope.run),
    }));
  const returned = comingBack(read.returned);
  const conditionsOf = (one: { conditions: readonly RawCondition[] }) =>
    one.conditions;
  const once = (
    paths: ReturnType<typeof comingBack>,
    others: readonly (readonly RawCondition[])[],
  ) =>
    onePerOutcome(paths, others).map(([path, conditions]) => ({
      ...path,
      branch: { ...path.branch, conditions },
    }));
  return {
    ...read,
    ended: onePerOutcome(ended, returned.map(conditionsOf)).map(
      ([path, conditions]) => ({ ...path, conditions }),
    ),
    returned: once(returned, ended.map(conditionsOf)),
    failed: once(comingBack(read.failed), returned.map(conditionsOf)),
  };
}
