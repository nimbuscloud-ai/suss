/**
 * The call facts in a set of summaries, and the reach questions asked
 * over them as datalog rules.
 *
 * A summary records a call five ways: an invocation effect the run
 * resolved, one that may run any of several functions from a table, a
 * wrapper the framework runs on the way in, a caller unit's binding to
 * the export it calls, and a function passed to a callee that calls its
 * parameter. Each becomes a one-hop fact, the `calls` rules join them,
 * and a reach question is the fixpoint over `calls`, with the path that
 * `compareChains` puts first kept as the tag on each fact. A node is a
 * function, keyed by its location, because a function bound to several
 * exports has several summaries and a call into any of them is a call into it.
 */

import {
  BOUNDARY_ROLE,
  bindingIs,
  boundaryKey,
  displayLabel,
  readTestMetadata,
  referencedFileKey,
  summaryFileKey,
  summaryIdentifier,
  wrapperChain,
  wrapperFor,
  wrapperIndex,
} from "@suss/behavioral-ir";
import {
  constant,
  Database,
  evaluate,
  lit,
  notLit,
  rule,
  variable as v,
} from "@suss/datalog";
import { parseChannel } from "@suss/ir-core";

import { compareChains } from "./callChains.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  FunctionCallSemantics,
  MessageBusSemantics,
} from "@suss/behavioral-ir";
import type { BodyMatch, Rule, TagAlgebra, Tuple } from "@suss/datalog";

/** What `functionOf` returns. */
export type FunctionKey = string;

/**
 * How a call was recorded. `written` is a call expression in the
 * caller's body. `bound` comes only from the caller's binding to an
 * export, so there is no call expression to point at. `passed` is a
 * function the caller hands to a callee, which calls it through a
 * parameter. `wraps` is a wrapper the framework runs in front of the
 * caller, which appears nowhere in the caller's body. `possible` is a
 * call that takes its function out of a table, or picks a member by a
 * computed name, and may run this function or another one listed. `sent`
 * is a job the caller puts on a channel, which its consumer runs later.
 */
export type CallRecord =
  | "written"
  | "bound"
  | "passed"
  | "wraps"
  | "possible"
  | "sent";

export interface CallHop {
  callee: string;
  /** Null when the call is to an export nothing here provides. */
  to: FunctionKey | null;
  recorded: CallRecord;
  /**
   * Set when the call starts a task beside the caller, as Go's
   * `go refresh()` does. The caller may be done before the task runs.
   */
  inBackground?: true;
}

/** The calls from one function to another, in the order they are made. */
export type CallPath = readonly CallHop[];

/** The callees along a path, as an answer prints them. */
export function callSpellings(path: CallPath): string[] {
  return path.map((hop) => hop.callee);
}

export interface CallFacts {
  /** Every summary of each function, in the order the run wrote them. */
  units: ReadonlyMap<FunctionKey, BehavioralSummary[]>;
  /**
   * Every call from one function to another, for a caller that walks the
   * graph itself. Asking a reach question per unit would run one fixpoint
   * per unit, which is too slow on a project with a thousand routes.
   */
  edges(): CallEdge[];
  /** The direct callers of a function, one entry per caller and call spelling. */
  callersOf(target: ReachTarget): DirectCall[];
  /** Every function that ends up calling into the target, with the best path. */
  reaching(target: ReachTarget): Map<FunctionKey, CallPath>;
  /** Every function these ones end up calling, with the best path. */
  reachedFrom(start: Iterable<FunctionKey>): Map<FunctionKey, CallPath>;
  /**
   * What each start ends up calling, asked for every start in one
   * fixpoint, so a caller with one question per test pays for one. With
   * `pastMocks`, a hop into something the start's test replaces with a
   * mock is not taken.
   */
  reachedFromEach(
    starts: Iterable<FunctionKey>,
    options?: ReachOptions,
  ): Map<FunctionKey, Reached>;
}

export interface ReachOptions {
  /** Refuse a hop into something the start's test replaces with a mock. */
  pastMocks?: boolean;
  /**
   * Take only the calls the start runs itself: no `possible` one, and no
   * `sent` one, since a test that enqueues a job runs it only if the
   * test drains the queue.
   */
  certainOnly?: boolean;
  /**
   * Leave out what runs in a task a call starts, which may not have run
   * by the time the start is done.
   */
  withoutTasks?: boolean;
  /**
   * With `false`, say which functions each start reaches and leave every
   * path empty. Keeping the best path for every pair costs most of
   * the question, and a caller that only charges a function does not
   * print the chain.
   */
  paths?: boolean;
}

/** What one start reaches, each with the best path to it. */
export interface Reached {
  functions: ReadonlyMap<FunctionKey, CallPath>;
  /**
   * The exports it reaches by calling a function bound to them, which is
   * how a call into a package no summary here provides is recorded.
   */
  keys: ReadonlyMap<string, CallPath>;
}

/** Where a reach question ends. */
export interface ReachTarget {
  /** The target functions. They are left out of the answer themselves. */
  functions: ReadonlyArray<FunctionKey>;
  /** The package exports they provide, which a caller can be bound to. */
  keys: ReadonlyArray<string>;
  /** Functions that touch the target directly, when it is a boundary. */
  at?: ReadonlyArray<FunctionKey>;
}

export interface CallEdge extends CallHop {
  from: FunctionKey;
  to: FunctionKey;
  /** The call as the caller's source writes it, which a printed chain shows. */
  callee: string;
  /** When several records give the same call, one that surely runs here is kept. */
  recorded: CallRecord;
}

export interface DirectCall {
  caller: FunctionKey;
  /** The call as the caller's source writes it, or the export's label when only the binding records the call. */
  callee: string;
  /** Set when the call takes its function from a table and may run another one instead. */
  possible?: true;
}

export function readCallFacts(
  summaries: ReadonlyArray<BehavioralSummary>,
): CallFacts {
  const byId = new Map(
    summaries.map((summary) => [summaryIdentifier(summary), summary]),
  );
  const chain = wrapperIndex(summaries);
  const units = new Map<FunctionKey, BehavioralSummary[]>();
  const waited = noCalls();
  const started = noCalls();
  const possible: Array<[FunctionKey, FunctionKey, string]> = [];
  const wraps: Array<[FunctionKey, FunctionKey, string]> = [];
  const boundTo: Array<[FunctionKey, string, string]> = [];
  const provides: Array<[FunctionKey, string]> = [];
  const channels: ChannelFacts = { sends: [], receives: [] };
  const mocks: MockFacts = { module: [], name: [], member: [] };
  const placed: PlaceFacts = { inModule: [], named: [], memberNamed: [] };

  for (const summary of summaries) {
    const fn = functionOf(summary);
    if (!units.has(fn)) {
      placeFunction(fn, summary, placed);
    }
    units.set(fn, [...(units.get(fn) ?? []), summary]);
    addMockFacts(fn, summary, mocks);
    addChannelFacts(fn, summary, channels);
    for (const reference of wrapperChain(summary)) {
      const wrapper = wrapperFor(chain, reference);
      if (wrapper !== undefined) {
        wraps.push([fn, functionOf(wrapper), reference.name]);
      }
    }
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (effect.type !== "invocation") {
          continue;
        }
        const to =
          effect.summary === undefined ? undefined : byId.get(effect.summary);
        const made = effect.startsTask === true ? started : waited;
        if (to !== undefined) {
          made.invocation.push([fn, functionOf(to), effect.callee]);
        }
        for (const id of effect.possibleSummaries ?? []) {
          const maybe = byId.get(id);
          if (maybe !== undefined) {
            possible.push([fn, functionOf(maybe), effect.callee]);
          }
        }
        if (effect.calleeParameter !== undefined) {
          made.callsParameter.push([
            fn,
            effect.calleeParameter,
            `${summary.identity.name}, which calls it as ${effect.callee}`,
          ]);
        }
        if (to === undefined || effect.argsSummary === undefined) {
          continue;
        }
        for (const [position, summaryId] of Object.entries(
          effect.argsSummary,
        )) {
          const passedTo = byId.get(summaryId);
          if (passedTo !== undefined) {
            made.passes.push([
              fn,
              functionOf(to),
              Number(position),
              functionOf(passedTo),
            ]);
          }
        }
      }
    }

    const binding = summary.identity.boundaryBinding;
    if (!bindingIs(binding, "function-call")) {
      continue;
    }
    const key = boundaryKey(binding);
    if (key === null) {
      continue;
    }
    if (BOUNDARY_ROLE[summary.kind] === "provider") {
      provides.push([fn, key]);
    } else {
      boundTo.push([fn, key, displayLabel(binding)]);
      placeExport(key, binding.semantics, placed);
    }
  }

  // Each question adds its own facts before evaluating, so each one gets
  // a fresh database loaded with the same base facts.
  const database = ({
    certainOnly = false,
    withoutTasks = false,
  }: ReachOptions = {}): Database => {
    const db = new Database();
    for (const fact of waited.invocation) {
      db.add("invocation", fact);
    }
    for (const fact of waited.passes) {
      db.add("passes", fact);
    }
    for (const fact of waited.callsParameter) {
      db.add("callsParameter", fact);
    }
    if (!withoutTasks) {
      addStarted(db, started);
    }
    for (const fact of certainOnly ? [] : possible) {
      db.add("possible", fact);
    }
    for (const fact of wraps) {
      db.add("wraps", fact);
    }
    for (const fact of boundTo) {
      db.add("boundTo", fact);
    }
    for (const fact of provides) {
      db.add("provides", fact);
    }
    for (const fact of certainOnly ? [] : channels.sends) {
      db.add("sends", fact);
    }
    for (const fact of channels.receives) {
      db.add("receives", fact);
    }
    return db;
  };

  // Only the question that honours mocks needs to know where each
  // function lives, so the other questions never load these facts.
  const pastMocks = (db: Database): Database => {
    for (const fact of mocks.module) {
      db.add("mocksModule", fact);
    }
    for (const fact of mocks.name) {
      db.add("mocksName", fact);
    }
    for (const fact of mocks.member) {
      db.add("mocksMember", fact);
    }
    for (const fact of placed.inModule) {
      db.add("inModule", fact);
    }
    for (const fact of placed.named) {
      db.add("named", fact);
    }
    for (const fact of placed.memberNamed) {
      db.add("memberNamed", fact);
    }
    return db;
  };

  return {
    units,
    edges: () => callEdges(database()),
    callersOf: (target) => directCallers(database(), target),
    reaching: (target) => reachingFunctions(database(), target),
    reachedFrom: (start) => reachedFunctions(database(), start),
    reachedFromEach: (starts, options) => {
      const db = database(options);
      return reachedFromEachStart(
        options?.pastMocks === true ? pastMocks(db) : db,
        starts,
        options?.paths !== false,
      );
    },
  };
}

interface MockFacts {
  module: Array<[FunctionKey, string]>;
  name: Array<[FunctionKey, string]>;
  member: Array<[FunctionKey, string, string]>;
}

/** The calls written in the summaries that link to a function, or that pass or call a parameter. */
interface WrittenCalls {
  invocation: Array<[FunctionKey, FunctionKey, string]>;
  passes: Array<[FunctionKey, FunctionKey, number, FunctionKey]>;
  callsParameter: Array<[FunctionKey, number, string]>;
}

function noCalls(): WrittenCalls {
  return { invocation: [], passes: [], callsParameter: [] };
}

function addStarted(db: Database, calls: WrittenCalls): void {
  for (const fact of calls.invocation) {
    db.add("starts", fact);
  }
  for (const fact of calls.passes) {
    db.add("passesToTask", fact);
  }
  for (const fact of calls.callsParameter) {
    db.add("startsParameter", fact);
  }
}

/** Where each function and bound export lives, which is what a mock is matched against. */
interface PlaceFacts {
  inModule: Array<[string, string]>;
  named: Array<[string, string]>;
  /** The subset of `named` that is a member of an object, which a spy can replace. */
  memberNamed: Array<[string, string]>;
}

/** A test's mocks, from what its pack recorded, as facts about the test's function. */
function addMockFacts(
  fn: FunctionKey,
  summary: BehavioralSummary,
  facts: MockFacts,
): void {
  for (const mock of readTestMetadata(summary)?.mocks ?? []) {
    if (mock.module === undefined) {
      if (mock.name !== undefined) {
        facts.name.push([fn, mock.name]);
      }
      continue;
    }

    // A package is mocked by its name, and a file by its path in the
    // test's own project, so both spellings are offered.
    const owner = summary.location.workspace;
    for (const module of [mock.module, referencedFileKey(owner, mock.module)]) {
      if (mock.name !== undefined) {
        facts.member.push([fn, module, mock.name]);
        continue;
      }
      facts.module.push([fn, module]);
    }
  }
}

/**
 * The channels a function sends to, and the ones it consumes, each by
 * the channel's boundary key and its bus part. A side that does not say
 * which bus has the empty string there, which the `sent` rules read as
 * agreeing with any bus.
 */
interface ChannelFacts {
  sends: Array<[FunctionKey, string, string, string]>;
  receives: Array<[FunctionKey, string, string]>;
}

function addChannelFacts(
  fn: FunctionKey,
  summary: BehavioralSummary,
  facts: ChannelFacts,
): void {
  const own = summary.identity.boundaryBinding;
  if (summary.kind !== "library" && bindingIs(own, "message-bus")) {
    const channel = channelFact(own);
    if (channel !== null) {
      facts.receives.push([fn, ...channel]);
    }
  }

  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (
        effect.type !== "interaction" ||
        effect.interaction.class !== "message-send" ||
        !bindingIs(effect.binding, "message-bus")
      ) {
        continue;
      }
      const channel = channelFact(effect.binding);
      if (channel !== null) {
        facts.sends.push([
          fn,
          ...channel,
          effect.callee ?? displayLabel(effect.binding),
        ]);
      }
    }
  }
}

/** The key and bus part of a channel, or null when the binding does not say which channel. */
function channelFact(
  binding: BoundaryBinding & { semantics: MessageBusSemantics },
): [string, string] | null {
  const key = boundaryKey(binding);
  if (key === null || binding.semantics.channel === null) {
    return null;
  }
  return [key, parseChannel(binding.semantics.channel).bus ?? ""];
}

/**
 * A function is in its file and in its workspace package, since a mock
 * gives a relative import as the file and a package import by name.
 * Its name is the last part of a dotted name, the member a spy replaces.
 */
function placeFunction(
  fn: FunctionKey,
  summary: BehavioralSummary,
  facts: PlaceFacts,
): void {
  facts.inModule.push([fn, summaryFileKey(summary)]);
  if (summary.location.workspace !== undefined) {
    facts.inModule.push([fn, summary.location.workspace]);
  }
  const name = summary.identity.name;
  facts.named.push([fn, lastSegment(name)]);
  if (name.includes(".")) {
    facts.memberNamed.push([fn, lastSegment(name)]);
  }
}

function placeExport(
  key: string,
  semantics: FunctionCallSemantics,
  facts: PlaceFacts,
): void {
  if (semantics.package !== undefined) {
    facts.inModule.push([key, semantics.package]);
  }
  const path = semantics.exportPath ?? [];
  const name = path.at(-1) ?? semantics.exportName;
  if (name !== undefined) {
    facts.named.push([key, name]);
  }
  if (name !== undefined && path.length > 1) {
    facts.memberNamed.push([key, name]);
  }
}

function lastSegment(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

/**
 * A function's key is its location, since every summary of one function
 * shares it. A copy for one construction of its receiver is a function of
 * its own, so a route that uses one repository reaches only that one's tables.
 */
export function functionOf(summary: BehavioralSummary): FunctionKey {
  const key = writtenFunctionOf(summary);
  return summary.receiverConstruction === undefined
    ? key
    : `${key} on ${summary.receiverConstruction}`;
}

/** The function as written, the same for every copy made of it for one construction of its receiver. */
export function writtenFunctionOf(summary: BehavioralSummary): FunctionKey {
  const { file, range, workspace } = summary.location;
  return [workspace ?? "", file, range.start, range.end].join(" ");
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const F = v("f");
const G = v("g");
const K = v("k");
const L = v("l");
const T = v("t");
const W = v("w");
const B = v("b");
const I = v("i");

const CALLS: Rule[] = [
  rule(
    "calls",
    [F, G, L, constant("written")],
    [lit("invocation", F, G, L)],
    "calls-written",
  ),
  rule(
    "calls",
    [F, G, L, constant("bound")],
    [lit("boundTo", F, K, L), lit("provides", G, K)],
    "calls-bound",
  ),
  // Nothing in F's body calls G. The framework runs G on the way into
  // F, so a request through F does what G does before F starts.
  rule(
    "calls",
    [F, G, L, constant("wraps")],
    [lit("wraps", F, G, L)],
    "calls-wraps",
  ),
  // F passes G to B at position I, and B calls its parameter I. This join
  // makes a callback reachable through the function it was passed to. L
  // is the description B's summary recorded for that call.
  rule(
    "calls",
    [F, G, L, constant("passed")],
    [lit("passes", F, B, I, G), lit("callsParameter", B, I, L)],
    "calls-passed",
  ),
  rule(
    "calls",
    [F, G, L, constant("started")],
    [lit("starts", F, G, L)],
    "calls-started",
  ),
  // The task is what B runs, or what B starts itself, or both.
  ...[
    ["passesToTask", "callsParameter"],
    ["passes", "startsParameter"],
    ["passesToTask", "startsParameter"],
  ].map(([passes, callsParameter]) =>
    rule(
      "calls",
      [F, G, L, constant("passedToTask")],
      [lit(passes, F, B, I, G), lit(callsParameter, B, I, L)],
      "calls-passed-to-task",
    ),
  ),
  rule(
    "calls",
    [F, G, L, constant("possible")],
    [lit("possible", F, G, L)],
    "calls-possible",
  ),
  // F sends to a channel G consumes. The buses agree when they match or
  // when either side does not say which bus, the empty string here.
  rule(
    "calls",
    [F, G, L, constant("sent")],
    [lit("sends", F, K, B, L), lit("receives", G, K, B)],
    "calls-sent",
  ),
  rule(
    "calls",
    [F, G, L, constant("sent")],
    [lit("sends", F, K, constant(""), L), lit("receives", G, K, B)],
    "calls-sent-any-bus",
  ),
  rule(
    "calls",
    [F, G, L, constant("sent")],
    [lit("sends", F, K, B, L), lit("receives", G, K, constant(""))],
    "calls-sent-to-any-bus",
  ),
  rule("provided", [K], [lit("provides", G, K)], "provided"),
];

// When a summary provides the export, the calls-bound rule already links
// the caller to that provider. The reaches-bound rule covers an export no
// summary provides, so a chain can still end at it.
const REACHING: Rule[] = [
  ...CALLS,
  rule("reaches", [F], [lit("atTarget", F)], "reaches-at"),
  rule(
    "reaches",
    [F],
    [lit("target", T), lit("calls", F, T, L, W)],
    "reaches-into",
  ),
  rule(
    "reaches",
    [F],
    [lit("targetKey", K), lit("boundTo", F, K, L), notLit("provided", K)],
    "reaches-bound",
  ),
  rule(
    "reaches",
    [F],
    [lit("reaches", G), lit("calls", F, G, L, W)],
    "reaches-through",
  ),
];

const REACHED: Rule[] = [
  ...CALLS,
  rule(
    "reached",
    [G],
    [lit("start", F), lit("calls", F, G, L, W)],
    "reached-from",
  ),
  rule(
    "reached",
    [G],
    [lit("reached", F), lit("calls", F, G, L, W)],
    "reached-onward",
  ),
];

const S = v("s");
const X = v("x");
const M = v("m");
const N = v("n");

// The same walk as REACHED, keyed by the start so one fixpoint covers
// every start. A hop into a function or export the start's test mocks
// is refused. A spy on an object replaces a member, never a function.
const REACHED_EACH: Rule[] = [
  ...CALLS,
  rule(
    "refused",
    [S, X],
    [lit("mocksModule", S, M), lit("inModule", X, M)],
    "refused-module",
  ),
  rule(
    "refused",
    [S, X],
    [lit("mocksName", S, N), lit("memberNamed", X, N)],
    "refused-name",
  ),
  rule(
    "refused",
    [S, X],
    [lit("mocksMember", S, M, N), lit("inModule", X, M), lit("named", X, N)],
    "refused-member",
  ),
  rule(
    "reachedBy",
    [S, G],
    [lit("start", S), lit("calls", S, G, L, W), notLit("refused", S, G)],
    "reached-by-from",
  ),
  rule(
    "reachedBy",
    [S, G],
    [lit("reachedBy", S, F), lit("calls", F, G, L, W), notLit("refused", S, G)],
    "reached-by-onward",
  ),
  rule(
    "reachedKey",
    [S, K],
    [lit("start", S), lit("boundTo", S, K, L), notLit("refused", S, K)],
    "reached-key-from",
  ),
  rule(
    "reachedKey",
    [S, K],
    [lit("reachedBy", S, F), lit("boundTo", F, K, L), notLit("refused", S, K)],
    "reached-key-onward",
  ),
];

type Recorded = Pick<CallHop, "recorded" | "inBackground">;

const WRITTEN: Recorded = { recorded: "written" };

/** How a call was recorded, by a `calls` fact's kind slot. */
const RECORDED_AS: Record<string, Recorded> = {
  written: WRITTEN,
  bound: { recorded: "bound" },
  passed: { recorded: "passed" },
  wraps: { recorded: "wraps" },
  possible: { recorded: "possible" },
  sent: { recorded: "sent" },
  started: { recorded: "written", inBackground: true },
  passedToTask: { recorded: "passed", inBackground: true },
};

/** Unknown kinds fall back to "written". */
function recordedAs(kind: unknown): Recorded {
  return RECORDED_AS[String(kind)] ?? WRITTEN;
}

/** The hop recorded by the `calls` fact at `index` in a rule body. */
function callAt(body: readonly BodyMatch[], index: number): CallHop {
  const match = body[index];
  if (match?.kind !== "fact") {
    return { callee: "", to: null, recorded: "written" };
  }
  return {
    callee: String(match.tuple[2]),
    to: String(match.tuple[1]),
    ...recordedAs(match.tuple[3]),
  };
}

/** The hop recorded by the `boundTo` fact at `index`. No summary provides its export, so it has no function. */
function bindingAt(body: readonly BodyMatch[], index: number): CallHop {
  const match = body[index];
  return {
    callee: match?.kind === "fact" ? String(match.tuple[2]) : "",
    to: null,
    recorded: "bound",
  };
}

const PATH_OF: Record<
  string,
  (body: readonly BodyMatch[], tags: readonly CallPath[]) => CallPath
> = {
  "calls-written": () => [],
  "calls-bound": () => [],
  "calls-passed": () => [],
  "calls-started": () => [],
  "calls-passed-to-task": () => [],
  "calls-wraps": () => [],
  "calls-possible": () => [],
  "calls-sent": () => [],
  "calls-sent-any-bus": () => [],
  "calls-sent-to-any-bus": () => [],
  provided: () => [],
  "reaches-at": () => [],
  "reaches-into": (body) => [callAt(body, 1)],
  "reaches-bound": (body) => [bindingAt(body, 1)],
  "reaches-through": (body, tags) => [callAt(body, 1), ...tags[0]],
  "reached-from": (body) => [callAt(body, 1)],
  "reached-onward": (body, tags) => [...tags[0], callAt(body, 1)],
  "refused-module": () => [],
  "refused-name": () => [],
  "refused-member": () => [],
  "reached-by-from": (body) => [callAt(body, 1)],
  "reached-by-onward": (body, tags) => [...tags[0], callAt(body, 1)],
  "reached-key-from": (body) => [bindingAt(body, 1)],
  "reached-key-onward": (body, tags) => [...tags[0], bindingAt(body, 1)],
};

/** Keeps the path `compareChains` puts first. */
const SUREST_PATH: TagAlgebra<CallPath> = {
  asserted: [],
  absent: [],
  combine: (tags, derivation) =>
    PATH_OF[derivation.rule.name ?? ""](derivation.body, tags),
  merge: (stored, incoming) =>
    compareChains(incoming, stored) < 0 ? incoming : stored,
};

function pathsOf(db: Database, relation: string): Map<FunctionKey, CallPath> {
  const paths = new Map<FunctionKey, CallPath>();
  for (const tuple of db.facts(relation)) {
    paths.set(String(tuple[0]), db.tagOf(relation, tuple) as CallPath);
  }
  return paths;
}

function reachingFunctions(
  db: Database,
  target: ReachTarget,
): Map<FunctionKey, CallPath> {
  for (const fn of target.functions) {
    db.add("target", [fn]);
  }
  for (const key of target.keys) {
    db.add("targetKey", [key]);
  }
  for (const fn of target.at ?? []) {
    db.add("atTarget", [fn]);
  }
  evaluate(db, REACHING, SUREST_PATH);
  const paths = pathsOf(db, "reaches");
  for (const fn of target.functions) {
    paths.delete(fn);
  }
  return paths;
}

function reachedFunctions(
  db: Database,
  start: Iterable<FunctionKey>,
): Map<FunctionKey, CallPath> {
  const from = new Set(start);
  for (const fn of from) {
    db.add("start", [fn]);
  }
  evaluate(db, REACHED, SUREST_PATH);
  const paths = pathsOf(db, "reached");
  for (const fn of from) {
    paths.delete(fn);
  }
  return paths;
}

const NO_PATH: CallPath = [];

function reachedFromEachStart(
  db: Database,
  starts: Iterable<FunctionKey>,
  withPaths: boolean,
): Map<FunctionKey, Reached> {
  const answers = new Map<
    FunctionKey,
    { functions: Map<FunctionKey, CallPath>; keys: Map<string, CallPath> }
  >();
  for (const fn of starts) {
    db.add("start", [fn]);
    answers.set(fn, { functions: new Map(), keys: new Map() });
  }
  if (withPaths) {
    evaluate(db, REACHED_EACH, SUREST_PATH);
  } else {
    evaluate(db, REACHED_EACH);
  }
  const pathOf = (relation: string, tuple: Tuple): CallPath =>
    withPaths ? (db.tagOf(relation, tuple) as CallPath) : NO_PATH;
  for (const tuple of db.facts("reachedBy")) {
    const [start, reached] = [String(tuple[0]), String(tuple[1])];
    if (start !== reached) {
      answers.get(start)?.functions.set(reached, pathOf("reachedBy", tuple));
    }
  }
  for (const tuple of db.facts("reachedKey")) {
    answers
      .get(String(tuple[0]))
      ?.keys.set(String(tuple[1]), pathOf("reachedKey", tuple));
  }
  return answers;
}

/** Every derived call, once per caller, target function and call spelling. */
function callEdges(db: Database): CallEdge[] {
  evaluate(db, CALLS);
  const edges = new Map<string, CallEdge>();
  for (const tuple of db.facts("calls")) {
    const edge = {
      from: String(tuple[0]),
      to: String(tuple[1]),
      callee: String(tuple[2]),
      ...recordedAs(tuple[3]),
    };
    const key = `${edge.from} ${edge.to} ${edge.callee}`;
    const already = edges.get(key);
    if (already !== undefined && surelyRunsHere(already)) {
      continue;
    }
    edges.set(key, edge);
  }
  return [...edges.values()];
}

/** The records of a call that may run something else, or that runs later. */
const MAY_NOT_RUN_HERE: ReadonlySet<CallRecord> = new Set(["possible", "sent"]);

function surelyRunsHere({ recorded, inBackground }: Recorded): boolean {
  return inBackground !== true && !MAY_NOT_RUN_HERE.has(recorded);
}

/**
 * One entry per caller function and call spelling. A caller already found
 * through an invocation effect is not listed again from its binding,
 * since the binding records the same call a second way.
 */
function directCallers(db: Database, target: ReachTarget): DirectCall[] {
  const own = new Set(target.functions);
  const calls: DirectCall[] = [];
  const seen = new Set<string>();
  // Bound callers come from the boundTo facts below, which record the
  // callee as the export's label. A wrapped unit does not call its
  // wrapper, so wraps facts are skipped too.
  evaluate(db, CALLS);
  for (const fn of target.functions) {
    for (const tuple of db.lookup("calls", 1, fn)) {
      if (tuple[3] === "bound" || tuple[3] === "wraps") {
        continue;
      }
      const caller = String(tuple[0]);
      const callee = String(tuple[2]);
      if (own.has(caller) || seen.has(`${caller} ${callee}`)) {
        continue;
      }
      seen.add(`${caller} ${callee}`);
      calls.push({
        caller,
        callee,
        ...(tuple[3] === "possible" ? { possible: true as const } : {}),
      });
    }
  }

  const placed = new Set(calls.map((call) => call.caller));
  for (const key of target.keys) {
    for (const tuple of db.lookup("boundTo", 1, key)) {
      const caller = String(tuple[0]);
      if (own.has(caller) || placed.has(caller)) {
        continue;
      }
      placed.add(caller);
      calls.push({ caller, callee: String(tuple[2]) });
    }
  }
  return calls;
}
