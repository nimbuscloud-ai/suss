/**
 * What a Go handler responds with, one branch per path through its body.
 * A call a pack's terminal pattern matches ends a path with the response
 * it sends, and a path that already sent one sends nothing more. A call
 * that passes the response object, or a builder with it in a field, to a
 * function of the run is followed into it, up to eight calls deep. A
 * call that hands either one to code suss can't follow leaves a path
 * that then returns with a response suss didn't read.
 *
 * A function is read without its caller. A status it takes from a
 * parameter, or from a builder it was given, stays open until the call
 * fills it in. DESIGN.md says how each case is read.
 */

import {
  enumerateWithCalls,
  handOffAt,
  IdMap,
  IdSet,
  MAX_HELPER_PATHS,
  reachingEnd,
  sharedGatingConditions,
  splitAtHandOffs,
  unmodeledFlowCondition,
} from "@suss/extractor";
import { isObserved } from "@suss/resolution";
import { scalarOf } from "@suss/values";

import {
  builderStepsIn,
  heldAt,
  heldInLocal,
  heldKey,
  joined,
  noKeptValues,
  openText,
  openValueIn,
  ownerOf,
  parameterIn,
  parameterStepsIn,
  receiverIn,
  valueAt,
} from "./builders.js";
import { factSourceOf } from "./factSource.js";
import { receiverTypeName } from "./facts/items.js";
import { nodeKey, parameterNamesIn } from "./facts/names.js";
import { bodyReadingIn, unitConditionReader } from "./paths/bodyPaths.js";
import { goExitsOf } from "./paths/exits.js";
import { lowerGoBody, pathKeyOf } from "./paths/lowering.js";
import { predicateOf } from "./paths/predicates.js";
import {
  addressKey,
  askAboutCallsOf,
  bareTerminal,
  bodyOfValue,
  endingPattern,
  givenBackBy,
  linesOf,
  ownCalls,
  parameterKey,
  parameterSlots,
  passedFor,
  quietCalleeOf,
  runsLater,
  statusDoubtOf,
  statusOfValue,
  statusWritePatternsOf,
  statusWritesIn,
  terminalCallsIn,
  terminalOf,
  unitObjects,
  unreadSendTerminal,
  writtenStatusRule,
} from "./terminals.js";
import { evaluatedValue } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";

import type {
  ConditionInfo,
  HandOffCall,
  RawBranch,
  RawCondition,
  RawParameter,
  RawTerminal,
  TerminalPattern,
} from "@suss/extractor";
import type {
  Builder,
  BuilderStep,
  Held,
  OpenField,
  OpenValue,
  PlacedStep,
  SentValue,
} from "./builders.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { GoLowering } from "./paths/lowering.js";
import type {
  GoResponsePatterns,
  GoResponseScope,
  GoStatusWrite,
  GoTerminalCall,
  PassedArgument,
  StatusCode,
  WrittenStatus,
  WrittenStatusRule,
} from "./terminals.js";

/** How many helpers deep a hand-off is followed. A builder's methods take two or three of them. */
const MAX_HELPER_DEPTH = 8;

/** How many times a function that calls itself is read before its responses have to stop changing. */
const MAX_ROUNDS = 4;

/** What the response reader needs of the unit a route serves. */
export interface GoResponseReading {
  readonly run: GoRun;
  /** The file the handler is written in. */
  readonly file: string;
  readonly patterns: GoResponsePatterns;
  /** The handler's parameters, with the roles its route gave them. */
  readonly parameters: readonly RawParameter[];
}

export interface GoResponses {
  readonly branches: RawBranch[];
  /**
   * Returns on paths that sent nothing, when the pack declares no
   * terminal for a return. A summary counts them, so a handler the pack
   * can't describe doesn't look like one that sends nothing.
   */
  readonly unmatchedReturns: number;
}

/** One branch per path through the handler, or null when the run didn't read its file. */
export function goResponseBranches(
  fn: GoNode,
  reading: GoResponseReading,
): GoResponses | null {
  const { run, file, patterns, parameters } = reading;
  const body = bodyReadingIn(run, file);
  if (body === null || body.functionsOf === undefined) {
    return null;
  }
  const scope = followingScope(
    {
      run,
      fn,
      file,
      names: body.names,
      source: factSourceOf(run.db),
      functionsOf: body.functionsOf,
      patterns,
      given: unitObjects(fn, file, parameters, addressesOf(patterns)),
      passed: new Map(),
    },
    [],
  );
  const read = readBody(scope);
  let unmatchedReturns = 0;
  const returned = read.returned.flatMap(({ branch, ending }): RawBranch[] => {
    const terminal = unitEnding(ending, patterns);
    if (terminal === null) {
      unmatchedReturns += ending.statement === null ? 0 : 1;
      return [];
    }
    return [{ ...branch, terminal, location: terminal.location }];
  });
  const branches = [...read.ended, ...returned].map((branch) => ({
    ...branch,
    terminal: settledTerminal(branch.terminal, run),
  }));
  return { branches: withoutCopies(branches), unmatchedReturns };
}

/** The addresses a pack's patterns find the response object at. */
function addressesOf(patterns: GoResponsePatterns): Set<string> {
  const addresses = [
    ...patterns.terminals.map((pattern) => pattern.match),
    ...statusWritePatternsOf(patterns),
  ].flatMap((addressed) =>
    "parameterPosition" in addressed || "parameterRole" in addressed
      ? [addressKey(addressed)]
      : [],
  );
  return new Set(addresses.flatMap((one) => (one === null ? [] : [one])));
}

/** Where a path that ends without a terminal leaves the function: a return, or the end of the body. */
interface Ending {
  /** The return statement, or null for the end of the body. */
  readonly statement: GoNode | null;
  readonly at: GoNode;
  /** What the path did on the way. */
  readonly state: PathState;
}

/** What the unit sends where a path ends without a terminal, or null when the pack reads nothing there. */
function unitEnding(
  ending: Ending,
  patterns: GoResponsePatterns,
): RawTerminal | null {
  const { marks } = ending.state;
  const pattern = endingPattern(
    ending.statement === null ? "functionFallthrough" : "returnStatement",
    patterns,
  );
  const sent = pattern === null ? sentTerminal(marks) : null;
  if (sent !== null) {
    return sent;
  }
  const unread = firstUnread(marks);
  if (unread !== null && !hasSent(marks)) {
    return unreadSendTerminal(ending.at, unread);
  }
  return pattern === null
    ? null
    : terminalOf(
        pattern,
        ending.at,
        { status: null, body: null },
        writtenFor(pattern, null, marks, patterns),
      );
}

/** The response of a path whose status write already sent it, or null for a path without one. */
function sentTerminal(marks: readonly Mark[]): RawTerminal | null {
  const sent = marks.find(isSent);
  if (sent === undefined) {
    return null;
  }
  const { status, doubt } = writtenOnPath(marks, {
    keeps: "first",
    otherwise: null,
    onlySent: true,
  });
  return {
    ...bareTerminal("response", sent.at),
    statusCode: status,
    ...(doubt === undefined ? {} : { statusDoubt: doubt }),
  };
}

/** A function's paths: those that end it with a response, a panic or an exit, and those that return to the caller. */
interface BodyRead {
  readonly scope: GoResponseScope;
  readonly ended: readonly RawBranch[];
  readonly returned: readonly Returned[];
  /** Which of the function's results are the response object or a builder. */
  readonly results: readonly (Held | null)[];
  /** The builders the function makes, itself or through a call. */
  readonly made: ReadonlySet<string>;
}

interface Returned {
  readonly branch: RawBranch;
  readonly ending: Ending;
}

/**
 * What a path remembers passing: a status set, or a hand-off to code
 * suss didn't read. A helper can set more than one status, so a status
 * mark has the first one it set and the last, and a terminal takes the
 * one its library keeps.
 */
type Mark = StatusMark | { readonly kind: "unread"; readonly call: GoNode };

interface StatusMark {
  readonly kind: "status";
  readonly first: StatusCode;
  readonly last: StatusCode;
  /** Whether setting it sent it, as net/http's `WriteHeader` does. */
  readonly sends: boolean;
  readonly at: GoNode;
}

function isStatus(mark: Mark): mark is StatusMark {
  return mark.kind === "status";
}

function isSent(mark: Mark): mark is StatusMark {
  return isStatus(mark) && mark.sends;
}

function hasSent(marks: readonly Mark[]): boolean {
  return marks.some(isSent);
}

/** The fields a builder has at one point of a path. */
interface BuilderFields {
  readonly set: ReadonlyMap<string, SentValue>;
  /** What the fields not in `set` have. `entry` is what the builder had when the function started. */
  readonly rest:
    | { readonly kind: "zero" | "unsettled" }
    | { readonly kind: "entry"; readonly id: string };
}

type Fields = ReadonlyMap<string, BuilderFields>;

/** What a path has done by one point: the marks it passed, and the fields of each builder it changed. */
interface PathState {
  readonly marks: readonly Mark[];
  readonly fields: Fields;
  /** The tests under which its calls came back, where some of a function's paths would have ended it. */
  readonly cameBackWhen: readonly RawCondition[];
}

const AT_START: PathState = { marks: [], fields: new Map(), cameBackWhen: [] };

/** What a path passes. `responded` is a response sent where the path goes on, as in the header of an `if`. */
type Step =
  | Mark
  | BuilderStep
  | { readonly kind: "responded" }
  | { readonly kind: "called"; readonly followed: FollowedRead };

/** One path to a place that hasn't sent a response yet, and what it did on the way. */
interface PathAt {
  readonly conditions: RawCondition[];
  readonly state: PathState;
}

/** The paths to one place, and the nodes with steps each passed, at the same index. */
interface PathsTo {
  readonly paths: readonly (readonly ConditionInfo<GoNode>[])[];
  readonly marks: readonly (readonly GoNode[])[];
}

/** A call that hands the response object or a builder to a function, and what that function does. */
interface Followed {
  readonly call: GoNode;
  /** The function's paths, or null when the reader couldn't follow the call. */
  readonly read: BodyRead | null;
  readonly passed: ReadonlyMap<string, PassedArgument>;
  /** The caller's id for each builder the function was given, by the id it is read under there. */
  readonly from: ReadonlyMap<string, string>;
  /** The ones it was given a copy of, whose fields it changes for itself. */
  readonly copied: ReadonlySet<string>;
}

interface FollowedRead extends Followed {
  readonly read: BodyRead;
}

function isRead(followed: Followed): followed is FollowedRead {
  return followed.read !== null;
}

type ScopeToRead = Omit<GoResponseScope, "resultsOf" | "kept">;

/** A scope whose calls the reader follows, each read once. */
interface FollowingScope extends GoResponseScope {
  readonly follow: (call: GoNode) => Followed | null;
}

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

function followingScope(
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

/** One condition reader for every function of a run, so a helper read for each of its callers reads its conditions once. */
const conditionReaders = new WeakMap<
  GoRun["db"],
  ReturnType<typeof unitConditionReader>
>();

function conditionReaderOf(run: GoRun): ReturnType<typeof unitConditionReader> {
  const known = conditionReaders.get(run.db);
  if (known !== undefined) {
    return known;
  }
  const reader = unitConditionReader(run.db);
  conditionReaders.set(run.db, reader);
  return reader;
}

function readBody(scope: FollowingScope): BodyRead {
  const { fn, run } = scope;
  askAboutCallsOf(run, scope.file, fn);
  const terminals = firstPerStatement(terminalCallsIn(scope));
  const writes = statusWritesIn(scope);
  const reserved = new IdSet([
    ...terminals.flatMap((one) => [one.call, one.matched]),
    ...writes.map((one) => one.call),
  ]);
  const exits = goExitsOf(fn, scope.names);
  const followed = ownCalls(fn)
    .filter((call) => !reserved.has(call))
    .flatMap((call) => scope.follow(call) ?? []);
  const handOffs = followed
    .filter(isRead)
    .flatMap((one) => {
      const handOff = handOffOf(one);
      return handOff === null ? [] : [{ ...handOff, followed: one }];
    })
    .sort((one, other) => evaluationOrder(one.call, other.call));
  const written: PlacedStep<Step>[] = [
    ...writes.map((one) => ({ node: one.call, step: stepOfStatus(one) })),
    ...terminals
      .filter((one) => !endsItsPath(one))
      .map((one) => ({ node: one.call, step: { kind: "responded" } as const })),
    ...followed.map((one) => ({ node: one.call, step: stepOfCall(one) })),
    ...parameterStepsIn(scope),
    ...builderStepsIn(scope),
  ];
  const placed = [...written, ...loopSteps(written, fn)].sort((one, other) =>
    evaluationOrder(one.node, other.node),
  );
  const ownStatements = [
    ...new IdSet([
      ...terminals.map((one) => one.statement),
      ...exits.map((exit) => exit.statement),
    ]),
  ].sort((one, other) => one.startIndex - other.startIndex);
  const endsByCall = new IdSet([
    ...terminals.filter(endsItsPath).map((one) => one.statement),
    ...exits
      .filter((exit) => exit.kind !== "return")
      .map((exit) => exit.statement),
  ]);
  const enumerated = enumerateWithCalls({
    body: fn.childForFieldName("body"),
    own: ownStatements,
    calls: handOffs.map((one) => one.call),
    marks: placed.map((one) => one.node),
    lower: (asked) => lowerGoBody(fn, { terminals: asked, endsByCall }),
  });
  const stepsAt = new IdMap<GoNode, Step[]>();
  placed.forEach((one, index) => {
    const key = enumerated.markKeys[index];
    if (key !== undefined) {
      stepsAt.set(key, [...(stepsAt.get(key) ?? []), one.step]);
    }
  });
  const unfollowed = unfollowedFlow(enumerated.lowered);
  // Where no path says it passed a step, what the step changes is unsettled from the start.
  const isPlaced = unfollowed === null && enumerated.degraded === null;
  const atStart = placed
    .filter((_, index) => !isPlaced || enumerated.markKeys[index] === undefined)
    .flatMap(unsettledBy);
  const pathsTo = (node: GoNode | null): PathsTo => {
    if (unfollowed !== null) {
      return {
        paths: [[unmodeledFlowCondition<GoNode>(unfollowed)]],
        marks: [[]],
      };
    }
    return node === null
      ? { paths: enumerated.fallthrough, marks: enumerated.fallthroughMarks }
      : {
          paths: enumerated.byTerminal.get(node) ?? [],
          marks: enumerated.marks.get(node) ?? [],
        };
  };
  const readCondition = conditionReaderOf(run);
  const conditionsOf = (path: PathsTo["paths"][number]): RawCondition[] =>
    path.map((info) => {
      const condition = readCondition(info);
      noteFieldTest(condition, info.expression, scope, placed);
      return condition;
    });
  const conditionsAt = (
    path: PathsTo["paths"][number],
    { cameBackWhen }: PathState,
  ): RawCondition[] => [...conditionsOf(path), ...cameBackWhen];
  const placedIn = (node: GoNode | null): Pick<RawBranch, "loopAround"> => {
    const loopAround =
      node === null ? undefined : enumerated.placement.get(node)?.loopAround;
    return loopAround === undefined ? {} : { loopAround };
  };
  // What a body whose paths weren't followed has still done by a node.
  const stepsRunBy = (at: GoNode | null): Step[] => {
    const hasRun = (statement: GoNode) =>
      hasRunBy(at, statement, fn, enumerated.lowered.gotoLabels);
    return [
      ...writes
        .filter(({ call }) => hasRun(call.parent ?? call))
        .map(stepOfStatus),
      ...terminals
        .filter((one) => endsItsPath(one) && hasRun(one.statement))
        .map(() => ({ kind: "responded" }) as const),
    ];
  };
  // A path that sent a response earlier sends nothing more. The steps a
  // terminal's own statement takes count as passed, so its own is left out.
  const onPaths = (at: GoNode | null): PathAt[] => {
    const { paths, marks } = pathsTo(at);
    const certain = isPlaced ? [] : stepsRunBy(at);
    return paths.flatMap((path, index) => {
      const passed = (marks[index] ?? []).flatMap((key) =>
        (stepsAt.get(key) ?? []).filter(
          (step) => key.id !== at?.id || step.kind !== "responded",
        ),
      );
      const steps = [...certain, ...passed];
      const state = steps.some((step) => step.kind === "responded")
        ? null
        : stateAfter([...atStart, ...steps], scope);
      return state === null
        ? []
        : [{ conditions: conditionsAt(path, state), state }];
    });
  };

  const sendingAt = idMapOf(terminals.map((one) => [one.statement, one]));
  const exitAt = idMapOf(exits.map((exit) => [exit.statement, exit]));
  const own: RawBranch[] = [];
  const returnedAt = (statement: GoNode | null, at: GoNode): Returned[] =>
    onPaths(statement).map(({ conditions, state }) => ({
      branch: {
        ...branchOf(conditions, bareTerminal("return", at), at),
        ...placedIn(statement),
      },
      ending: { statement, at, state },
    }));
  const returned: Returned[] = [];
  for (const statement of ownStatements) {
    const sends = sendingAt.get(statement);
    const exit = exitAt.get(statement);
    if (sends !== undefined) {
      own.push(
        ...onPaths(statement).map(({ conditions, state }) => ({
          ...branchOf(conditions, terminalOn(state, sends, scope), sends.call),
          ...placedIn(statement),
        })),
      );
      continue;
    }

    if (exit?.kind === "return") {
      returned.push(...returnedAt(statement, statement));
      continue;
    }

    if (exit !== undefined) {
      const kind = exit.kind === "panic" ? "throw" : "exit";
      own.push(
        ...onPaths(statement).map(({ conditions }) => ({
          ...branchOf(conditions, bareTerminal(kind, statement), statement),
          ...placedIn(statement),
        })),
      );
    }
  }
  returned.push(...returnedAt(null, fn));

  // A call past what the lowering placed has no key, and no path reaches it.
  const pathsToHandOff = handOffs.map((_, index): PathsTo => {
    const key = enumerated.keys[index];
    return key === undefined ? { paths: [], marks: [] } : pathsTo(key);
  });
  const landings: Landing[] = [];
  const reaching = pathsToHandOff.flatMap(({ paths, marks }, index) => {
    const { site, followed: one } = handOffs[
      index
    ] as (typeof handOffs)[number];
    return paths.flatMap((path, at): OnPath[] => {
      const steps = (marks[at] ?? []).flatMap(
        (node) => stepsAt.get(node) ?? [],
      );
      const state = stateAfter([...atStart, ...stepsUntil(steps, one)], scope);
      if (state === null) {
        return [];
      }
      landings.push(landingOn(one, state, scope));
      return [
        {
          conditions: conditionsAt(path, state),
          ...reachingEnd(site),
          effects: [],
          ...placedIn(enumerated.keys[index] ?? null),
          isDefault: false,
          landing: landings.length - 1,
        },
      ];
    });
  });
  const sites = handOffs.map(({ site }, index) => ({
    ...site,
    preconditions: sharedGatingConditions(
      pathsToHandOff[index]?.paths ?? [],
      (expression) => predicateOf(expression, run.db),
    ),
  }));
  const endings = new Map(returned.map((one) => [one.branch.terminal, one]));
  const split = splitAtHandOffs(
    [...own, ...returned.map((one) => one.branch), ...reaching],
    sites,
  );
  const returnStatements = exits.flatMap((exit) =>
    exit.kind === "return" ? [exit.statement] : [],
  );
  const results = resultsIn(returnStatements, scope);
  const made = madeIn(placed);
  const givenBack = new Set(results.flatMap(buildersIn));
  const isGoneAfter = (id: string) =>
    scope.passed.has(id) || (made.has(id) && !givenBack.has(id));
  const endingFor = ({ state, ...ending }: Ending): Ending => ({
    ...ending,
    state: {
      ...state,
      fields: new Map([...state.fields].filter(([id]) => !isGoneAfter(id))),
    },
  });
  return {
    scope,
    ended: withoutCopies(
      landedBranches(
        split.filter((branch) => !endings.has(branch.terminal)),
        landings,
        scope,
      ),
    ),
    returned: split.flatMap((branch) => {
      const one = endings.get(branch.terminal);
      return one === undefined
        ? []
        : [{ branch, ending: endingFor(one.ending) }];
    }),
    results,
    made: new Set([...made].filter((id) => givenBack.has(id))),
  };
}

/** The ids of the builders a result is or has in a field. */
function buildersIn(held: Held | null): string[] {
  return held?.kind === "builder"
    ? [held.id, ...[...held.keeps.values()].flatMap(buildersIn)]
    : [];
}

/** Orders two nodes of one function by which runs first: the one written before, or the inner one of two that end together. */
function evaluationOrder(one: GoNode, other: GoNode): number {
  return one.endIndex - other.endIndex || other.startIndex - one.startIndex;
}

/** A status a deferred call sets comes after the others, so where it is written it only puts them in doubt. */
function stepOfStatus({ call, status, sends }: GoStatusWrite): Mark {
  return runsLater(call)
    ? { kind: "unread", call }
    : { kind: "status", first: status, last: status, sends, at: call };
}

/**
 * Whether a statement has run by the time a later node does, whatever path
 * led there, for a body whose paths suss didn't follow. That is true of an
 * earlier statement of a block around the node, unless a `goto` can land
 * between the two. A null node is the end of the function.
 */
function hasRunBy(
  at: GoNode | null,
  statement: GoNode,
  fn: GoNode,
  gotoLabels: readonly GoNode[],
): boolean {
  const { parent: list, endIndex } = statement;
  const from = at === null ? fn.endIndex : at.startIndex;
  const isAround =
    at === null
      ? list?.parent?.parent?.id === fn.id
      : from >= endIndex && at.endIndex <= (list?.endIndex ?? endIndex);
  const isLandedIn = gotoLabels.some(
    (label) =>
      label.parent?.id === list?.id &&
      label.startIndex >= endIndex &&
      label.startIndex <= from,
  );
  return isAround && !isLandedIn;
}

function stepOfCall(followed: Followed): Step {
  return isRead(followed)
    ? { kind: "called", followed }
    : { kind: "unread", call: followed.call };
}

/** A response written as a statement of its own ends the path there, and one written in a header or an assignment is remembered. */
function endsItsPath(terminal: GoTerminalCall): boolean {
  return terminal.statement.type === "expression_statement";
}

/** Why the lowering's paths aren't followed, or null when they are. Each place then gets one path under that reason. */
function unfollowedFlow(lowered: GoLowering): string | null {
  if (lowered.unplacedBreaks.length > 0) {
    return "a break that ends a switch from where its case cannot be followed";
  }
  if (lowered.gotoLabels.length > 0) {
    return "a goto, whose paths past its label are not followed here";
  }
  return null;
}

function branchOf(
  conditions: RawCondition[],
  terminal: RawTerminal,
  at: GoNode,
): RawBranch {
  return {
    conditions,
    terminal,
    effects: [],
    location: linesOf(at),
    isDefault: conditions.length === 0,
  };
}

/** The first terminal written in each statement, since a path ends at the first response it sends. */
function firstPerStatement(
  terminals: readonly GoTerminalCall[],
): GoTerminalCall[] {
  const seen = new IdSet<GoNode>();
  return terminals.filter((one) => {
    const first = !seen.has(one.statement);
    seen.add(one.statement);
    return first;
  });
}

function firstUnread(marks: readonly Mark[]): GoNode | null {
  const found = marks.find((mark) => mark.kind === "unread");
  return found?.kind === "unread" ? found.call : null;
}

/** The status the path's earlier writes give a terminal of the pattern whose own status is `own`, or null when none can change it. */
function writtenFor(
  pattern: TerminalPattern,
  own: StatusCode,
  marks: readonly Mark[],
  patterns: GoResponsePatterns,
): WrittenStatus | null {
  const rule = writtenStatusRule(pattern, own, patterns);
  if (rule === null) {
    return null;
  }
  const written = writtenOnPath(marks, rule);
  return rule.keeps === "last" && marks.some(countsFor(rule))
    ? written
    : { ...written, status: orEarlier(rule, written.status) };
}

/** Whether a mark is a status the rule can keep. */
function countsFor({
  onlySent,
}: WrittenStatusRule): (mark: Mark) => mark is StatusMark {
  return onlySent ? isSent : isStatus;
}

/** A status that gives way to one written before the function was called. */
function orEarlier(rule: WrittenStatusRule, otherwise: StatusCode): StatusCode {
  const { keeps, onlySent } = rule;
  const open: OpenValue = { kind: "earlier", keeps, onlySent, otherwise };
  return { type: "dynamic", sourceText: openText(open) };
}

/**
 * The status set by the write the library keeps, or the rule's own where
 * the path wrote none. A hand-off to code suss didn't read puts that
 * status in doubt where a status the code set would be the one sent:
 * before the kept write when the library keeps the first, after it when
 * it keeps the last, and anywhere when the path wrote none. A terminal's
 * own status is not in doubt for a hand-off alone.
 */
function writtenOnPath(
  marks: readonly Mark[],
  rule: WrittenStatusRule,
): WrittenStatus {
  const counts = countsFor(rule);
  const writes = marks.flatMap((mark, index) =>
    counts(mark) ? [{ mark, index }] : [],
  );
  const kept = rule.keeps === "first" ? writes[0] : writes.at(-1);
  if (kept === undefined && rule.onlySent) {
    return { status: rule.otherwise };
  }
  const status = kept === undefined ? rule.otherwise : kept.mark[rule.keeps];
  const outranksKept = (index: number) =>
    kept === undefined ||
    (rule.keeps === "first" ? index < kept.index : index > kept.index);
  const handed = marks.find(
    (mark, index) => mark.kind === "unread" && outranksKept(index),
  );
  return handed?.kind === "unread"
    ? { status, doubt: statusDoubtOf(handed.call) }
    : { status };
}

function idMapOf<V>(entries: readonly [GoNode, V][]): IdMap<GoNode, V> {
  const map = new IdMap<GoNode, V>();
  for (const [node, value] of entries) {
    map.set(node, value);
  }
  return map;
}

type EarlierStatus = Extract<OpenValue, { kind: "earlier" }>;

/** How an open status or body is filled in. */
interface Fill {
  readonly run: GoRun;
  readonly value: (open: SentValue) => SentValue;
  readonly earlier: (open: EarlierStatus) => StatusCode;
}

function filledStatus(status: StatusCode, fill: Fill): StatusCode {
  const open = openStatusIn(status);
  if (open === null) {
    return status;
  }
  return open.kind === "earlier"
    ? fill.earlier(open)
    : statusOfValue(fill.value(open), fill.run);
}

function openStatusIn(status: StatusCode): OpenValue | null {
  return status?.type === "dynamic" ? openValueIn(status.sourceText) : null;
}

function filledTerminal(terminal: RawTerminal, fill: Fill): RawTerminal {
  const { body } = terminal;
  const open = openValueIn(body?.typeText);
  return {
    ...terminal,
    statusCode: filledStatus(terminal.statusCode, fill),
    body:
      open === null
        ? body
        : bodyOfValue(fill.value(open), factSourceOf(fill.run.db)),
  };
}

/** Fills in what a function left open from the fields its own builders have at a point of a path. */
function fillOn(state: PathState, run: GoRun): Fill {
  const fill: Fill = {
    run,
    value: (open) => resolvedIn(open, state.fields),
    earlier: (open) => orEarlier(open, filledStatus(open.otherwise, fill)),
  };
  return fill;
}

/** Fills in what a called function left open, from what its caller passed and had done by then. */
function fillAtCall(followed: Followed, before: PathState, run: GoRun): Fill {
  const fill: Fill = {
    run,
    value: (open) => valueByCaller(open, followed, before.fields),
    earlier: (open) =>
      before.marks.some(countsFor(open))
        ? writtenOnPath(before.marks, open).status
        : orEarlier(open, filledStatus(open.otherwise, fill)),
  };
  return fill;
}

/** The terminal with nothing left open, since a handler's caller is outside the run. A doubt only says something about a number. */
function settledTerminal(terminal: RawTerminal, run: GoRun): RawTerminal {
  const fill: Fill = {
    run,
    value: (open) =>
      open.kind === "field" || open.kind === "parameter"
        ? { kind: "unsettled", text: open.text }
        : open,
    earlier: ({ otherwise }) => filledStatus(otherwise, fill),
  };
  const { statusDoubt, ...settled } = filledTerminal(terminal, fill);
  return statusDoubt === undefined || settled.statusCode?.type !== "literal"
    ? settled
    : { ...settled, statusDoubt };
}

function terminalOn(
  state: PathState,
  sends: GoTerminalCall,
  { run, patterns }: GoResponseScope,
): RawTerminal {
  const { pattern, status } = sends;
  const written = writtenFor(pattern, status, state.marks, patterns);
  return filledTerminal(
    terminalOf(pattern, sends.call, sends, written),
    fillOn(state, run),
  );
}

/** A builder's fields at a point of a path, which are the ones it came with where the path hasn't changed it. */
function fieldsOf(fields: Fields, id: string): BuilderFields {
  return fields.get(id) ?? { set: new Map(), rest: { kind: "entry", id } };
}

function resolvedIn(value: SentValue, fields: Fields): SentValue {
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
function valueByCaller(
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
function idByCaller(id: string, followed: FollowedRead): string {
  const { from, copied, read, call } = followed;
  return copied.has(id) || read.made.has(id)
    ? `${call.id}\u0002${id}`
    : (from.get(id) ?? id);
}

function heldByCaller(held: Held, followed: FollowedRead): Held {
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

function withMark(state: PathState, mark: Mark): PathState {
  return { ...state, marks: [...state.marks, mark] };
}

function withFields(
  state: PathState,
  id: string,
  fields: BuilderFields,
): PathState {
  return { ...state, fields: new Map([...state.fields, [id, fields]]) };
}

/** What a path has done after these steps, or null when one of them never goes on. */
function stateAfter(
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

function stepsUntil(
  steps: readonly Step[],
  followed: Followed,
): readonly Step[] {
  const at = steps.findIndex(
    (step) => step.kind === "called" && step.followed === followed,
  );
  return at === -1 ? steps : steps.slice(0, at);
}

/** Every builder the steps make in this function, by the ids it uses. */
function madeIn(placed: readonly PlacedStep<Step>[]): Set<string> {
  return new Set(
    placed.flatMap(({ step }) => {
      if (step.kind === "called") {
        const { copied, read } = step.followed;
        return [...copied, ...read.made].map((id) =>
          idByCaller(id, step.followed),
        );
      }

      if (step.kind === "made") {
        return [step.id];
      }
      return step.kind === "copied" ? [step.to] : [];
    }),
  );
}

/** Which results the function gives back the response object or a builder in, from every return it writes. A `nil` says nothing. */
function resultsIn(
  statements: readonly GoNode[],
  scope: FollowingScope,
): (Held | null)[] {
  const each = statements.map((statement) => {
    const values = statement.namedChildren.find(
      (child) => child.type === "expression_list",
    )?.namedChildren;
    if (values === undefined) {
      return parameterNamesIn(scope.fn.childForFieldName("result")).map(
        (name) => heldInLocal(name, scope),
      );
    }
    const [only] = values;
    return values.length === 1 && only?.type === "call_expression"
      ? (scope.resultsOf?.(only) ?? [])
      : values.map((value) =>
          value.type === "nil" ? undefined : heldAt(value, scope),
        );
  });
  const width = Math.max(0, ...each.map((values) => values.length));
  return Array.from({ length: width }, (_, at) =>
    joined(
      each.flatMap((values) => {
        const held = values[at];
        return held === undefined ? [] : [held];
      }),
    ),
  );
}

/** Where a path stands once a call it reaches comes back. */
interface Landing {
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
function landingOn(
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
function cameBackWhen(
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

/** A text two values share when they send the same thing. */
function valueKey(value: SentValue, run: GoRun): string {
  if (value.kind !== "written") {
    return JSON.stringify(value);
  }
  const settled = scalarOf(evaluatedValue(value.node, run.db));
  return settled === null
    ? nodeKey(value.file.path, value.node)
    : JSON.stringify(settled);
}

/** A terminal at a call. `onReturn` is the index of the function's returning path that sent it. */
interface LandingTerminal extends RawTerminal {
  readonly onReturn?: number;
}

/** A branch that reaches a call, with the index of its landing, which the split at the call copies onto the branches it makes. */
interface OnPath extends RawBranch {
  readonly landing?: number;
}

/**
 * The hand-off a call makes, or null when every path of the function
 * comes back with the same response or none. A path that sent a status
 * and came back is listed as one that ends the caller too, and
 * `landedBranches` keeps it where the path's landing says so.
 */
function handOffOf(followed: FollowedRead): HandOffCall<GoNode> | null {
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
function landedBranches(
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

function sharedConditions(
  one: readonly RawCondition[],
  other: readonly RawCondition[],
): RawCondition[] {
  const keys = new Set(other.map(conditionText));
  return one.filter((condition) => keys.has(conditionText(condition)));
}

function sharedByAll(
  each: readonly (readonly RawCondition[])[],
): readonly RawCondition[] {
  const [first = [], ...rest] = each;
  return rest.reduce(sharedConditions, first);
}

function conditionText({ polarity, sourceText }: RawCondition): string {
  return `${polarity}:${sourceText}`;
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

/** Each branch once, since two paths can come out the same once their calls are filled in. */
function withoutCopies(branches: readonly RawBranch[]): RawBranch[] {
  const seen = new Set<string>();
  return branches.filter((branch) => {
    const key = JSON.stringify(branch);
    const first = !seen.has(key);
    seen.add(key);
    return first;
  });
}

/** A test of a builder's field against a literal, for the caller to settle from what the field had at the call. */
interface FieldTest extends Comparison {
  /** The scope whose terms `value` is in. */
  readonly scope: GoResponseScope;
  readonly value: Exclude<OpenValue, EarlierStatus>;
  /** The literal the field is compared with, null for `nil`. */
  readonly literal: string | number | boolean | null;
}

interface Comparison {
  readonly compares: "equal" | "less" | "atMost";
  /** Whether the condition is true where the comparison is. */
  readonly whenTrue: boolean;
}

const fieldTests = new WeakMap<RawCondition, FieldTest>();

function withoutFieldTests(
  conditions: readonly RawCondition[],
): RawCondition[] {
  return conditions.filter((condition) => !fieldTests.has(condition));
}

/** A condition's text with the field it tests, since two builders' tests can be written the same. */
function testText(condition: RawCondition): string {
  const test = fieldTests.get(condition);
  return JSON.stringify([conditionText(condition), test?.value ?? null]);
}

const COMPARISONS: Record<string, Comparison> = {
  "==": { compares: "equal", whenTrue: true },
  "!=": { compares: "equal", whenTrue: false },
  "<": { compares: "less", whenTrue: true },
  ">=": { compares: "less", whenTrue: false },
  "<=": { compares: "atMost", whenTrue: true },
  ">": { compares: "atMost", whenTrue: false },
};

/** Remembers what a condition tests, when it tests a builder's field as the function got it. */
function noteFieldTest(
  condition: RawCondition,
  expression: GoNode | null,
  scope: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): void {
  const test = expression === null ? null : fieldTestIn(expression, scope);
  if (
    expression === null ||
    test === null ||
    changedBefore(expression, test.value, scope, placed)
  ) {
    return;
  }
  const whenTrue = test.whenTrue === (condition.polarity === "positive");
  fieldTests.set(condition, { ...test, scope, whenTrue });
}

interface TestedField extends Omit<FieldTest, "scope"> {
  readonly value: OpenField;
}

const FIELD_TESTS: Record<
  string,
  (expression: GoNode, scope: GoResponseScope) => TestedField | null
> = {
  parenthesized_expression: (expression, scope) => {
    const [inner] = expression.namedChildren;
    return inner === undefined ? null : fieldTestIn(inner, scope);
  },
  unary_expression: (expression, scope) => {
    const operand = expression.childForFieldName("operand");
    const inner =
      operand === null || expression.childForFieldName("operator")?.text !== "!"
        ? null
        : fieldTestIn(operand, scope);
    return inner === null ? null : { ...inner, whenTrue: !inner.whenTrue };
  },
  selector_expression: (expression, scope) => {
    const value = valueAt(expression, scope);
    return value.kind === "field"
      ? { value, literal: true, compares: "equal", whenTrue: true }
      : null;
  },
  binary_expression: (expression, scope) => {
    const operator = expression.childForFieldName("operator")?.text ?? "";
    const comparison = COMPARISONS[operator];
    const left = expression.childForFieldName("left");
    const right = expression.childForFieldName("right");
    if (comparison === undefined || left === null || right === null) {
      return null;
    }
    const value = valueAt(left, scope);
    if (value.kind !== "field") {
      return null;
    }

    if (right.type === "nil") {
      return { value, literal: null, ...comparison };
    }
    const literal = scalarOf(evaluatedValue(right, scope.run.db));
    return literal === null ? null : { value, literal, ...comparison };
  },
};

function fieldTestIn(
  expression: GoNode,
  scope: GoResponseScope,
): TestedField | null {
  return FIELD_TESTS[expression.type]?.(expression, scope) ?? null;
}

/** Whether the function may have written the field by the time the test runs, so the test doesn't see what the caller left there. */
function changedBefore(
  test: GoNode,
  value: OpenField,
  { fn }: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): boolean {
  return (
    loopsAround(test, fn).length > 0 ||
    placed.some(
      ({ node, step }) =>
        node.startIndex < test.startIndex && mayWrite(step, value),
    )
  );
}

function mayWrite(step: Step, { id, field }: OpenField): boolean {
  return (
    step.kind === "unread" ||
    changedBy(step).some(
      (one) => one.id === id && (one.field === null || one.field === field),
    )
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

function changedBy(step: Step): Change[] {
  // The table gives each kind the step of that kind, which TypeScript can't follow through the lookup.
  return (CHANGES_OF[step.kind] as (step: Step) => Change[])(step);
}

/**
 * What a loop's body can change, placed at the loop itself. A path past
 * the loop doesn't say how often the body ran, so from there on a field
 * the body sets is one suss can't settle.
 */
function loopSteps(
  placed: readonly PlacedStep<Step>[],
  fn: GoNode,
): PlacedStep<Step>[] {
  return placed.flatMap((one) => {
    const steps = unsettledBy(one);
    const loops = steps.length === 0 ? [] : loopsAround(one.node, fn);
    return loops.flatMap((node) => steps.map((step) => ({ node, step })));
  });
}

/** Steps that leave each field this one can change unsettled. */
function unsettledBy({ node, step }: PlacedStep<Step>): Step[] {
  return changedBy(step).map(({ id, field }) =>
    field === null
      ? { kind: "lost", id }
      : {
          kind: "set",
          id,
          field,
          value: { kind: "unsettled", text: node.text },
        },
  );
}

/** The loops of the function whose body the node runs in. */
function loopsAround(node: GoNode, fn: GoNode): GoNode[] {
  const loops: GoNode[] = [];
  for (
    let at = node;
    at.parent !== null && at.parent.id !== fn.id;
    at = at.parent
  ) {
    if (at.parent.type === "for_statement" && at.fieldName === "body") {
      loops.push(at.parent);
    }
  }
  return loops;
}

/**
 * A function's conditions at a call, or null when one of them can't hold
 * there. A test of a builder's field that the path settles goes away, and
 * one that depends on a builder the caller was given itself becomes the
 * caller's.
 */
function conditionsAtCall(
  conditions: readonly RawCondition[],
  followed: FollowedRead,
  before: PathState,
  scope: GoResponseScope,
): RawCondition[] | null {
  const { read } = followed;
  const kept: RawCondition[] = [];
  for (const condition of conditions) {
    const test = fieldTests.get(condition);
    if (test === undefined || test.scope !== read.scope) {
      kept.push(condition);
      continue;
    }
    const value = valueByCaller(test.value, followed, before.fields);
    const isTrue = COMPARES[test.compares](value, test.literal, read.scope.run);
    if (isTrue !== null && isTrue !== test.whenTrue) {
      return null;
    }

    if (isTrue === null) {
      const still = { ...condition };
      if (value.kind === "field" || value.kind === "parameter") {
        fieldTests.set(still, { ...test, scope, value });
      }
      kept.push(still);
    }
  }
  return kept;
}

const ZEROES: ReadonlySet<FieldTest["literal"]> = new Set([null, 0, "", false]);

/** The expressions that are never `nil`. */
const NEVER_NIL: ReadonlySet<string> = new Set([
  "composite_literal",
  "func_literal",
]);

/** Compares a value with a literal, or gives null when suss can't tell. */
type Compare = (
  value: SentValue,
  literal: FieldTest["literal"],
  run: GoRun,
) => boolean | null;

const COMPARES: Record<Comparison["compares"], Compare> = {
  equal: equalsLiteral,
  less: byNumber((one, other) => one < other),
  atMost: byNumber((one, other) => one <= other),
};

function byNumber(compare: (one: number, other: number) => boolean): Compare {
  return (value, literal, run) => {
    const settled =
      value.kind === "written"
        ? scalarOf(evaluatedValue(value.node, run.db))
        : null;
    const number = value.kind === "zero" ? 0 : settled;
    return typeof number === "number" && typeof literal === "number"
      ? compare(number, literal)
      : null;
  };
}

function equalsLiteral(
  value: SentValue,
  literal: FieldTest["literal"],
  run: GoRun,
): boolean | null {
  if (value.kind === "zero") {
    return ZEROES.has(literal);
  }

  if (value.kind !== "written") {
    return null;
  }
  const { node } = value;
  if (literal !== null) {
    const settled = scalarOf(evaluatedValue(node, run.db));
    return settled === null ? null : settled === literal;
  }

  if (node.type === "nil") {
    return true;
  }
  const built =
    node.type === "unary_expression" ? node.childForFieldName("operand") : node;
  return NEVER_NIL.has(built?.type ?? "") ? false : null;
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
