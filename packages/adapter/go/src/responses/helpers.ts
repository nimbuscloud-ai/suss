/**
 * Follows a call that passes the response, or a builder with it, into the
 * function it goes to. A helper is read once for every caller that gives
 * it the same things, and a function that calls itself is read until its
 * responses stop changing.
 */

import { IdMap, MAX_HELPER_PATHS } from "@suss/extractor";
import { isObserved } from "@suss/resolution";

import {
  heldAt,
  heldKey,
  noKeptValues,
  ownerOf,
  receiverIn,
} from "../builders.js";
import { receiverTypeName } from "../facts/items.js";
import { bodyReadingIn } from "../paths/bodyPaths.js";
import {
  givenBackBy,
  parameterKey,
  parameterSlots,
  passedFor,
  quietCalleeOf,
  runsLater,
} from "../terminals.js";
import { argumentsOf } from "../values/expressions.js";
import { readBody } from "./body.js";
import { fieldTests } from "./fieldTests.js";
import { heldByCaller, isRead, sharedConditions, valueKey } from "./state.js";

import type { RawBranch, RawTerminal } from "@suss/extractor";
import type { Builder, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type {
  GoResponsePatterns,
  GoResponseScope,
  PassedArgument,
} from "../terminals.js";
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

/** A function being read on the way to the one in hand. */
interface Frame {
  readonly key: string;
  readonly fn: GoNode;
  /** What the function was found to do so far, which a call back into it gets. */
  readonly soFar: BodyRead;
  readonly reached: Reached;
  calledBack: boolean;
}

/** What reading a function led to, which decides where else the same read can be used. */
interface Reached {
  /** The ids of the function and of every function called below it. */
  readonly functions: Set<number>;
  /** How many calls down the deepest of those calls is, counting from the unit. */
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
 * Where a function's read is kept for the run, or null when it isn't. A
 * literal's responses depend on the function it is written in. While
 * something observes the database, each unit has to ask its own questions,
 * since a kept read wouldn't show what it depended on.
 */
function keptReadsFor({
  run,
  patterns,
  outer,
  passed,
}: ScopeToRead): KeptReads | null {
  const takesLiteral = [...passed.values()].some(
    ({ node }) => node.type === "func_literal",
  );
  if (outer !== undefined || takesLiteral || isObserved(run.db)) {
    return null;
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
  frames: readonly Frame[],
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
    const isQuiet = quietCalleeOf(call, following) !== null;
    const handed = isQuiet ? [] : handedAt(call, following);
    open.add(call.id);
    const followed = followedAt(call, handed, following, frames);
    const circular =
      askedAgain.has(call.id) &&
      followed?.read?.results.some((held) => held !== null) === true;
    const kept =
      circular && followed !== null ? { ...followed, read: null } : followed;
    known.set(call, kept);
    return kept;
  };
  const following: FollowingScope = {
    ...scope,
    kept: noKeptValues(),
    follow,
    resultsOf: (call) => {
      const givenBack = givenBackBy(call, following);
      if (givenBack !== null) {
        return [givenBack];
      }
      const followed = follow(call);
      return followed === null || !isRead(followed)
        ? null
        : followed.read.results.map((held) =>
            held === null ? null : heldByCaller(held, followed),
          );
    },
  };
  return following;
}

/** Something a call passes that has the response in it: the argument at a position, or the receiver of a method. */
interface Handed {
  readonly position: number | "receiver";
  readonly held: Held;
}

function handedAt(call: GoNode, scope: GoResponseScope): Handed[] {
  const passed = argumentsOf(call).flatMap((argument, position): Handed[] => {
    const held = heldAt(argument, scope);
    return held === null ? [] : [{ position, held }];
  });
  const callee = call.childForFieldName("function");
  const operand =
    callee?.type === "selector_expression"
      ? callee.childForFieldName("operand")
      : null;
  const method = callee?.childForFieldName("field")?.text ?? "";
  const held = operand === null ? null : heldAt(operand, scope);
  const isReceiver =
    held?.kind === "lost" ||
    (held?.kind === "builder" && ownerOf(held, method) === null);
  return held !== null && isReceiver
    ? [{ position: "receiver", held }, ...passed]
    : passed;
}

/** A function a call goes to, and the scope around it when it is a literal. */
type Target = Pick<GoResponseScope, "fn" | "file" | "names" | "functionsOf"> & {
  readonly outer?: GoResponseScope;
};

/**
 * What a call that passes the response object or a builder on does with
 * it. A call to one function of the run is read there. Any other call and
 * one past the depth may send a response suss didn't read. So may a call
 * that runs later, on a builder whose fields may have changed by then, or
 * when it sets a status that isn't the first any more.
 */
function followedAt(
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
  frames: readonly Frame[],
): Followed | null {
  const literal = literalCalled(call, scope);
  if (literal === null && handed.length === 0) {
    return null;
  }
  const target = literal ?? functionCalled(call, scope);
  const reaching =
    target === null ? handed : handed.flatMap((one) => handedTo(target, one));
  if (literal === null && reaching.length === 0) {
    return null;
  }
  const isLater = runsLater(call);
  const isLost = reaching.some(
    ({ held }) => held.kind === "lost" || (held.kind === "builder" && isLater),
  );
  const given = target === null || isLost ? null : givenTo(target, reaching);
  if (target === null || given === null || isRunAgain(target, frames)) {
    return {
      call,
      read: null,
      passed: new Map(),
      from: new Map(),
      copied: new Set(),
    };
  }
  const { run, source, patterns } = scope;
  const passed = argumentsPassed(target, call, scope);
  const helper = readHelper(
    { run, source, patterns, ...target, given: given.given, passed },
    frames,
  );
  const read =
    isLater && helper !== null && changesEveryCaller(helper) ? null : helper;
  return { call, read, passed, from: given.from, copied: given.copied };
}

/**
 * Whether the function always responds, or can set a status and return.
 * Read where a `defer` is written, it would take the place of a response
 * sent below. A deferred `recover` helper does neither.
 */
function changesEveryCaller({ returned }: BodyRead): boolean {
  return (
    returned.length === 0 ||
    returned.some(({ ending }) => ending.state.marks.length > 0)
  );
}

/** What the function gets of something handed to the call. A method promoted from an embedded struct without the response gets nothing. */
function handedTo(target: Target, { position, held }: Handed): Handed[] {
  if (position !== "receiver" || held.kind !== "builder") {
    return [{ position, held }];
  }
  const receiver = receiverIn(held, receiverTypeName(target.fn) ?? "");
  return receiver === null ? [] : [{ position, held: receiver }];
}

/** Whether the function a literal is written in is being read a second time, where the literal's names are the first one's. */
function isRunAgain({ outer }: Target, frames: readonly Frame[]): boolean {
  return (
    outer !== undefined &&
    frames.filter(({ fn }) => fn.id === outer.fn.id).length > 1
  );
}

/** The function's paths, read without its caller, or null past the depth or when it has more paths than suss follows. */
function readHelper(
  scope: ScopeToRead,
  frames: readonly Frame[],
): BodyRead | null {
  const key = givenKey(scope);
  noteReached(frames, [scope.fn.id], frames.length);
  const open = frames.find((frame) => frame.key === key);
  if (open !== undefined) {
    open.calledBack = true;
    return withoutOwnTests(open.soFar);
  }

  if (frames.length >= MAX_HELPER_DEPTH) {
    return null;
  }
  const reads = keptReadsFor(scope);
  const known = reads?.get(key);
  if (known !== undefined && isSameUnder(known, frames)) {
    noteReached(frames, known.functions, frames.length + known.height);
    return known.read;
  }
  const reached: Reached = {
    functions: new Set([scope.fn.id]),
    deepest: frames.length,
  };
  const read = readInRounds(scope, key, frames, reached);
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
  frames: readonly Frame[],
  reached: Reached,
): BodyRead | null {
  const { fn } = scope;
  // A call back into the function first counts as never returning, and then as what the last round found.
  let soFar = neverReturns(scope);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const frame: Frame = { key, fn, soFar, reached, calledBack: false };
    const inside = followingScope(scope, [...frames, frame]);
    const read = withinLimits(readBody(inside));
    if (read === null || !frame.calledBack) {
      return read;
    }

    if (outcomesOf(read) === outcomesOf(soFar)) {
      return round === 0 ? null : soFar;
    }
    soFar = read;
  }
  return null;
}

function neverReturns(scope: ScopeToRead): BodyRead {
  return {
    scope: { ...scope, kept: noKeptValues() },
    ended: [],
    returned: [],
    results: [],
    made: new Set(),
  };
}

/** What makes two calls of a function read the same: the function, what it was given, and any literal it was passed. */
function givenKey(scope: ScopeToRead): string {
  const given = [...scope.given].map(
    ([key, held]) => `${key}=${heldKey(held)}`,
  );
  const passed = [...scope.passed].map(([key, { node }]) =>
    node.type === "func_literal" ? `${key}=${node.id}` : key,
  );
  return JSON.stringify([scope.fn.id, given, passed]);
}

/** What a function's paths send and leave behind, whatever their conditions, as text. */
function outcomesOf(read: BodyRead): string {
  const outcomes = new Set([
    ...read.ended.map(({ terminal }) => endedText(terminal)),
    ...read.returned.map((one) => returnedText(one, read.scope.run)),
  ]);
  return JSON.stringify([...outcomes].sort());
}

function endedText({ location: _where, ...terminal }: RawTerminal): string {
  return JSON.stringify(terminal);
}

function returnedText({ ending }: Returned, run: GoRun): string {
  const { marks, fields } = ending.state;
  const markTexts = marks.map((mark) =>
    mark.kind === "unread" ? mark.call.id : [mark.first, mark.last, mark.sends],
  );
  const fieldTexts = [...fields].map(([id, { set, rest }]) => [
    id,
    rest,
    [...set].map(([field, value]) => [field, valueKey(value, run)]),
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
 * What a call back into a function being read does. The inner call's
 * tests are written like the outer one's and can go the other way, so
 * only the tests of a builder's field are kept, for the call to settle.
 */
function withoutOwnTests(read: BodyRead): BodyRead {
  const stripped = (branch: RawBranch): RawBranch => ({
    ...branch,
    conditions: branch.conditions.filter((one) => fieldTests.has(one)),
  });
  return oncePerOutcome({
    ...read,
    ended: read.ended.map(stripped),
    returned: read.returned.map((one) => ({
      ...one,
      branch: stripped(one.branch),
    })),
  });
}

/** The function's paths with the ones that come out the same made into one, under the tests they share. */
function oncePerOutcome(read: BodyRead): BodyRead {
  return {
    ...read,
    ended: onePerOutcome(
      read.ended,
      ({ terminal }) => endedText(terminal),
      (one) => one,
      (_, branch) => branch,
    ),
    returned: onePerOutcome(
      read.returned,
      (one) => returnedText(one, read.scope.run),
      (one) => one.branch,
      (one, branch) => ({ ...one, branch }),
    ),
  };
}

function onePerOutcome<One>(
  paths: readonly One[],
  textOf: (one: One) => string,
  branchIn: (one: One) => RawBranch,
  withBranch: (one: One, branch: RawBranch) => One,
): One[] {
  const byText = new Map<string, One>();
  for (const path of paths) {
    const text = textOf(path);
    const known = byText.get(text);
    if (known === undefined) {
      byText.set(text, path);
      continue;
    }
    const branch = branchIn(known);
    const conditions = sharedConditions(
      branch.conditions,
      branchIn(path).conditions,
    );
    byText.set(text, withBranch(known, { ...branch, conditions }));
  }
  return [...byText.values()];
}

/** The one function of the run the call goes to, or null when it has none or several. */
function functionCalled(call: GoNode, scope: GoResponseScope): Target | null {
  const [only, ...more] = scope.functionsOf(call);
  const file = only?.names.path;
  const reading = file === undefined ? null : bodyReadingIn(scope.run, file);
  if (
    only === undefined ||
    more.length > 0 ||
    file === undefined ||
    reading?.functionsOf === undefined
  ) {
    return null;
  }
  const { names, functionsOf } = reading;
  return { fn: only.fn, file, names, functionsOf };
}

/**
 * A call of a helper's parameter that its caller passed a function
 * literal for, as `withID(c, func(id uint) { c.JSON(200, x) })` calls
 * `f(id)`. The literal is read where it was written, so the response
 * object it closes over is the caller's.
 */
function literalCalled(call: GoNode, scope: GoResponseScope): Target | null {
  const callee = call.childForFieldName("function");
  const passed = callee === null ? null : passedFor(callee, scope);
  if (passed === null || passed.node.type !== "func_literal") {
    return null;
  }
  const { file, names, functionsOf } = passed.scope;
  return { fn: passed.node, file, names, functionsOf, outer: passed.scope };
}

/** What a function's parameters and receiver are given, and where each builder came from. */
interface GivenTo {
  readonly given: Map<string, Held>;
  readonly from: Map<string, string>;
  readonly copied: Set<string>;
}

const VARIADIC = "variadic_parameter_declaration";

/**
 * What the function is given at each parameter. A builder is read there
 * under an id of its own, so one reading serves every caller. Null when
 * a builder goes somewhere the reader doesn't follow. A parameter written
 * without a name can't be used, so nothing is there.
 */
function givenTo(target: Target, handed: readonly Handed[]): GivenTo | null {
  const { fn, file } = target;
  const slots = parameterSlots(fn);
  const receiver = fn.childForFieldName("receiver")?.namedChildren[0];
  const to: GivenTo = { given: new Map(), from: new Map(), copied: new Set() };
  for (const { position, held } of handed) {
    const name =
      position === "receiver"
        ? (receiver?.childForFieldName("name") ?? null)
        : (slots[position] ?? null);
    const key = parameterKey(file, fn, name);
    if (held.kind !== "builder") {
      if (key !== null) {
        to.given.set(key, held);
      }
      continue;
    }
    const type = name?.parent?.childForFieldName("type");
    if (name?.parent?.type === VARIADIC) {
      return null;
    }

    if (key !== null) {
      const shared =
        type?.type === "pointer_type" ||
        (position !== "receiver" && held.pointer);
      to.given.set(key, builderGiven(held, `given:${key}`, shared, to));
    }
  }
  return to;
}

/** A builder under the id a function reads it by. When it isn't shared the function gets a copy, whose nested builders are still the caller's. */
function builderGiven(
  held: Builder,
  id: string,
  shared: boolean,
  to: GivenTo,
): Builder {
  const known = shared ? idGivenFor(held.id, to) : undefined;
  const under = known ?? id;
  to.from.set(under, held.id);
  if (!shared) {
    to.copied.add(under);
  }
  const keeps = [...held.keeps].map(
    ([field, inner]) =>
      [
        field,
        inner.kind === "builder"
          ? builderGiven(inner, `${id}.${field}`, true, to)
          : inner,
      ] as const,
  );
  return { ...held, id: under, pointer: shared, keeps: new Map(keeps) };
}

/** The id the function already reads the caller's builder by, when it was given the same one twice. */
function idGivenFor(callerId: string, to: GivenTo): string | undefined {
  return [...to.from].find(
    ([given, from]) => from === callerId && !to.copied.has(given),
  )?.[0];
}

/** Each named parameter of the function, with the argument the call passed for it. A variadic argument passes nothing at a position. */
function argumentsPassed(
  target: Target,
  call: GoNode,
  scope: GoResponseScope,
): Map<string, PassedArgument> {
  const passedArguments = argumentsOf(call);
  const passed = new Map<string, PassedArgument>();
  parameterSlots(target.fn).forEach((name, position) => {
    const key = parameterKey(target.file, target.fn, name);
    const node = passedArguments[position];
    if (
      key !== null &&
      node !== undefined &&
      node.type !== "variadic_argument"
    ) {
      passed.set(key, { node, scope });
    }
  });
  return passed;
}
