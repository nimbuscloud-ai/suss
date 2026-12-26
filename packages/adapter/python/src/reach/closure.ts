/**
 * The functions a discovered unit reaches through the calls it makes,
 * each given a `library` summary of its own, so a question about what a
 * route reaches can be answered from the summaries alone.
 *
 * The walk is the same one the TypeScript adapter runs: seeds are entry
 * facts, each scanned body adds a `calls` fact per callee it could
 * follow, and the rules derive what is reachable until the set stops
 * growing. A call that could not be followed is recorded as an
 * unfollowed-call gap on the summary of the body it is in. DESIGN.md
 * lists how a callee is resolved and where the walk stops.
 */

import {
  functionCallBinding,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  placeReceivers,
  recordParameterGaps,
  StopList,
  sameDeclarations,
  TargetPlacements,
  unfollowedCallGap,
  worthRecording,
} from "@suss/behavioral-ir";
import { Database, evaluate, lit, rule, variable as v } from "@suss/datalog";
import {
  askedAhead,
  assembleSummary,
  copyOfSummary,
  SKIP_CHILDREN,
  walkDescendants,
} from "@suss/extractor";
import {
  type Dependencies,
  type DependencyLedger,
  keptVariants,
  noDependencies,
  plainKeyOf,
  type SubclassPlace,
  variantKey,
} from "@suss/resolution";

import {
  children,
  enclosingFunction,
  field,
  isAsync,
  isModule,
  rangeOf,
  resultUsedAsValue,
  runsAtModuleLoad,
  spanOf,
} from "../ast.js";
import {
  bodyContentOf,
  recognizedBodyEffects,
  recognizedCallIds,
  withBodyEffects,
} from "../discovery.js";
import { exitingBranches } from "../exits.js";
import { nodeId, readKey } from "../facts/values.js";
import { argparseFlagReads } from "../flags.js";
import {
  bodyValueNodes,
  calleeText,
  invocationSites,
} from "../paths/effects.js";
import { declaredRaisesIn } from "../paths/raisedResponses.js";
import { askFileSources } from "../provenance.js";
import { type SubscriptCall, subscriptCalls } from "../subscriptCalls.js";
import {
  askWrittenValues,
  forgetEvaluations,
  parameterDefaults,
} from "../values/evaluator.js";
import {
  onOwnReceiver,
  receiverConstructions,
  receiverOf,
} from "./receivers.js";
import {
  calleeSpellings,
  dispatchedCalls,
  functionNamed,
  methodOfSubscript,
  namedOutcomes,
  reachedFunctionOf,
  resolveCallee,
} from "./resolveCallee.js";

import type {
  BehavioralSummary,
  BodyPlacements,
  BoundaryBinding,
  DeclaredAt,
  ParameterCall,
  ReceiverOf,
  UnfollowedCall,
  ValueRef,
} from "@suss/behavioral-ir";
import type {
  ExtractorOptions,
  RawBranch,
  RawCodeStructure,
  RawEffect,
  RawParameter,
  SkippedFiles,
} from "@suss/extractor";
import type { CalleeOutcome } from "@suss/resolution";
import type { BoundPythonFile } from "../boundFiles.js";
import type { PyNode } from "../parser.js";
import type { StatusCallsOfRun } from "../paths/raisedResponses.js";
import type { WalkReplay } from "../reuse.js";
import type { Scope } from "../scope.js";
import type { StorageLookup } from "../storage.js";
import type { PythonTestIndex } from "../testCases.js";
import type {
  CalleeResolution,
  CalleeSpellings,
  CallSite,
  DispatchedCall,
  PythonSubclass,
  ReachedFunction,
  ResolveContext,
} from "./resolveCallee.js";

export interface ReachOptions {
  readonly files: readonly BoundPythonFile[];
  readonly roots: string[];
  readonly gapHandling: ExtractorOptions["gapHandling"];
  /** The storage patterns that apply to a file, for recognizing a body's database work. */
  readonly storageFor: (file: BoundPythonFile) => StorageLookup | undefined;
  /** The value facts the rules settle a callee from. */
  readonly facts: Database;
  /** The function each function key was read from. */
  readonly definitions: ReadonlyMap<string, PyNode>;
  /** What an earlier run's walk found where it is still valid, so those bodies are not scanned again. */
  readonly replay?: WalkReplay;
  /** Set when a cache is recording what each scanned body depended on. */
  readonly ledger?: DependencyLedger;
  /** Where the calls a test runner makes on a function's behalf come from, when a pack describes one. */
  readonly tests?: PythonTestIndex;
  /** The calls the run's packs say end a request, so a reached function that raises one says so. */
  readonly statusCalls?: StatusCallsOfRun;
  /** The files the run goes on without. A function in one of them is not entered. */
  readonly skipped: SkippedFiles;
}

/**
 * A call the runtime makes on a function's behalf, such as pytest
 * calling each fixture a test asks for by parameter name. `callee` is
 * the text the call is recorded under.
 */
export interface ImpliedCall {
  readonly callee: string;
  readonly target: ReachedFunction;
}

/** A function one scan followed, as a cache stores it. */
export interface StoredTarget {
  readonly key: string;
  readonly name: string;
  readonly exportPath: string[];
  readonly receiverClass?: PythonSubclass;
}

/** What one scan of a body found, in a form JSON keeps. */
export interface StoredScan {
  readonly followed: StoredTarget[];
  readonly stops: UnfollowedCall[];
  readonly targets: [string, DeclaredAt][];
  readonly argTargets: [string, [number, DeclaredAt][]][];
  readonly possibleTargets: [string, DeclaredAt[]][];
  readonly parameterCalls: ParameterCall[];
  readonly passedPositions: string[];
  readonly receivers: [string, ReceiverOf][];
}

/** A discovered unit's function, keyed the way its summary's span is. */
export interface Seed {
  readonly key: string;
  readonly file: BoundPythonFile;
  readonly node: PyNode;
}

export interface ReachedUnits {
  /** One `library` summary per reached function, in the order they were reached. */
  readonly summaries: BehavioralSummary[];
  /** Where each callee text a scanned body writes was placed, by the scanned function's key. */
  readonly targetsByKey: ReadonlyMap<string, ReadonlyMap<string, DeclaredAt>>;
  /** The calls each scanned body could not follow, by the scanned function's key. */
  readonly stopsByKey: ReadonlyMap<string, UnfollowedCall[]>;
  /** Where each identifier argument that is itself a project function was declared, by callee text and position, keyed by the scanned function's key. */
  readonly argTargetsByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>
  >;
  /** Where each function a table call may run is declared, by callee text, keyed by the scanned function's key. */
  readonly possibleTargetsByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly DeclaredAt[]>
  >;
  /** The calls each scanned body makes through one of its own parameters, by the scanned function's key. */
  readonly parameterCallsByKey: ReadonlyMap<string, readonly ParameterCall[]>;
  /** What each scanned body's followed method calls run on, by callee text, keyed by the scanned function's key. */
  readonly receiversByKey: ReadonlyMap<string, ReadonlyMap<string, ReceiverOf>>;
  /** The project functions each scanned body could step into, by the scanned function's key. */
  readonly callsByKey: ReadonlyMap<string, readonly string[]>;
  /** Every (function, position) some scanned body passed a named project function into, across the whole run. */
  readonly passedPositions: ReadonlySet<string>;
  /** Every body scanned or replayed, as a cache stores it. */
  readonly scans: ReadonlyMap<string, StoredScan>;
  /** What each body scanned in this run depended on. Empty unless recording. */
  readonly charges: ReadonlyMap<string, Dependencies>;
  /** Each reached function's summary before parameter gaps were added, for the cache. Empty unless recording or replaying. */
  readonly beforeGaps: ReadonlyMap<string, BehavioralSummary>;
}

const REACHABLE_RULES = [
  rule("reachable", [v("f")], [lit("entry", v("f"))]),
  rule(
    "reachable",
    [v("g")],
    [lit("reachable", v("f")), lit("calls", v("f"), v("g"))],
  ),
];

export function reachedFunctions(
  seeds: readonly Seed[],
  options: ReachOptions,
): ReachedUnits {
  const ctx: ResolveContext = {
    filesByPath: new Map(options.files.map((file) => [file.file, file])),
    roots: options.roots,
    facts: options.facts,
    definitions: options.definitions,
  };
  const db = new Database();
  const functionByKey = new Map<string, ReachedFunction>();
  const seedKeys = new Set<string>();
  const scanned = new Set<string>();
  const targetsByKey = new Map<string, ReadonlyMap<string, DeclaredAt>>();
  const stopsByKey = new Map<string, UnfollowedCall[]>();
  const argTargetsByKey = new Map<
    string,
    ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>
  >();
  const possibleTargetsByKey = new Map<
    string,
    ReadonlyMap<string, readonly DeclaredAt[]>
  >();
  const parameterCallsByKey = new Map<string, readonly ParameterCall[]>();
  const receiversByKey = new Map<string, ReadonlyMap<string, ReceiverOf>>();
  const callsByKey = new Map<string, string[]>();
  // Every (function, position) some scanned body passes a named project
  // function or a lambda it writes into. A variable does not count, so a
  // parameter call missing here is a gap even when a caller supplies one.
  const passedPositions = new Set<string>();
  const { replay, ledger, skipped } = options;
  const scans = new Map<string, StoredScan>();
  const charges = new Map<string, Dependencies>();
  const beforeGaps = new Map<string, BehavioralSummary>();
  const functionFor = (target: StoredTarget): ReachedFunction => {
    const found = replay?.functionOf(target) ?? null;
    if (found === null) {
      throw new ReplayFailed(target.key);
    }
    return found;
  };

  for (const seed of seeds) {
    seedKeys.add(seed.key);
    functionByKey.set(seed.key, {
      file: seed.file,
      node: seed.node,
      name: field(seed.node, "name")?.text ?? "<anon>",
      exportPath: [],
    });
    db.add("entry", [seed.key]);
  }

  for (;;) {
    evaluate(db, REACHABLE_RULES);
    const frontier = db
      .facts("reachable")
      .map(([key]) => String(key))
      .filter((key) => !scanned.has(key));
    if (frontier.length === 0) {
      break;
    }
    const round = frontier.flatMap((key): RoundEntry[] => {
      scanned.add(key);
      const stored = replay?.scanOf(key);
      if (stored !== undefined) {
        return [{ key, stored }];
      }
      const source = functionByKey.get(key);
      return source === undefined ? [] : [{ key, source }];
    });
    // Without a cache recording, every body in this round asks the rules
    // together, so evaluation runs once per round rather than once per body.
    const batched =
      ledger === undefined
        ? askedAhead(() => batchedReads(round, ctx), new Map())
        : new Map();
    const scanOf = (entry: RoundEntry): Scan | null =>
      "stored" in entry
        ? scanFromStored(entry.stored, functionFor)
        : skipped.read(
            entry.source.file.file,
            () =>
              scanOnce(
                entry.source,
                entry.key,
                ctx,
                options,
                batched.get(entry.key),
                charges,
              ),
            null,
          );

    for (const entry of round) {
      const key = entry.key;
      const scan = scanOf(entry);
      if (scan === null) {
        continue;
      }

      scans.set(key, "stored" in entry ? entry.stored : storedScan(scan));
      if (scan.stops.length > 0) {
        stopsByKey.set(key, scan.stops);
      }
      targetsByKey.set(key, scan.targets);
      argTargetsByKey.set(key, scan.argTargets);
      possibleTargetsByKey.set(key, scan.possibleTargets);
      if (scan.parameterCalls.length > 0) {
        parameterCallsByKey.set(key, scan.parameterCalls);
      }
      if (scan.receivers.size > 0) {
        receiversByKey.set(key, scan.receivers);
      }
      for (const position of scan.passedPositions) {
        passedPositions.add(position);
      }
      const called: string[] = [];
      // A method reached on a subclass is reached on its own class first,
      // so its own summary is there for callers its variant gets none for.
      const calledHere = scan.followed.flatMap((target) =>
        target.receiverClass === undefined
          ? [target]
          : [plainOf(target), target],
      );
      for (const target of calledHere) {
        const calleeKey = keyOf(target);
        if (!functionByKey.has(calleeKey)) {
          functionByKey.set(calleeKey, target);
        }
        db.add("calls", [key, calleeKey]);
        called.push(calleeKey);
      }
      if (called.length > 0) {
        callsByKey.set(key, called);
      }
    }
  }

  const reached = db
    .facts("reachable")
    .map(([keyAtom]) => String(keyAtom))
    .filter((key) => !seedKeys.has(key));
  // A recording run settles each function's values in its own charge,
  // right before its summary is built.
  if (ledger === undefined) {
    settleBodyValues(reached, functionByKey, options);
  }

  const placementsOf = (key: string): BodyPlacements => ({
    targets: targetsByKey.get(key),
    argTargets: argTargetsByKey.get(key),
    possibleTargets: possibleTargetsByKey.get(key),
  });
  const onSubclass = keptVariants(
    reached.flatMap((key) =>
      functionByKey.get(key)?.receiverClass === undefined
        ? []
        : [
            {
              key,
              differs: !sameDeclarations(
                placementsOf(key),
                placementsOf(plainKeyOf(key)),
              ),
              calls: callsByKey.get(key) ?? [],
            },
          ],
    ),
  );
  const summaries: BehavioralSummary[] = [];
  const summariesByKey = new Map<string, BehavioralSummary[]>();
  for (const key of reached) {
    const target = functionByKey.get(key);
    if (
      target === undefined ||
      (target.receiverClass !== undefined && !onSubclass.has(key))
    ) {
      continue;
    }
    const kept = replay?.summaryOf(key);
    if (kept !== undefined) {
      beforeGaps.set(key, kept);
      const summary = copyOfSummary(kept);
      summariesByKey.set(key, [summary]);
      summaries.push(summary);
      continue;
    }
    const build = (): BehavioralSummary => {
      const summary = assembleSummary(libraryUnit(target, options), {
        gapHandling: options.gapHandling,
      });
      if (target.receiverClass !== undefined) {
        summary.receiverClass = displayedClass(target.receiverClass, ctx);
      }
      if (options.gapHandling !== "silent") {
        summary.gaps.push(
          ...(stopsByKey.get(key) ?? []).map(unfollowedCallGap),
        );
      }
      placeCalls(summary, targetsByKey.get(key));
      placeArgTargets(summary, argTargetsByKey.get(key));
      placePossibleCalls(summary, possibleTargetsByKey.get(key));
      placeCalleeParameters(summary, parameterCallsByKey.get(key));
      placeReceivers(summary, receiversByKey.get(key));
      return summary;
    };
    const buildCharged = (): BehavioralSummary =>
      ledger === undefined
        ? build()
        : ledger.charging(chargeOf(charges, key), () => {
            forgetEvaluations(options.facts);
            ledger.readFile(target.file.file);
            askWrittenValues(bodyValueNodes(target.node), options.facts);
            return build();
          });
    const summary = skipped.read(target.file.file, buildCharged, null);
    if (summary === null) {
      continue;
    }

    if (ledger !== undefined) {
      beforeGaps.set(key, copyOfSummary(summary));
    }
    summariesByKey.set(key, [summary]);
    summaries.push(summary);
  }
  if (options.gapHandling !== "silent") {
    recordParameterGaps(parameterCallsByKey, summariesByKey, passedPositions);
  }

  return {
    summaries,
    targetsByKey,
    stopsByKey,
    argTargetsByKey,
    possibleTargetsByKey,
    parameterCallsByKey,
    receiversByKey,
    callsByKey,
    passedPositions,
    scans,
    charges,
    beforeGaps,
  };
}

/** A stored target whose node is no longer where the stored key says, which an earlier check should have caught. */
export class ReplayFailed extends Error {
  constructor(readonly key: string) {
    super(`The cache stored a function at ${key}, and nothing is there now.`);
  }
}

function chargeOf(
  charges: Map<string, Dependencies>,
  key: string,
): Dependencies {
  let charge = charges.get(key);
  if (charge === undefined) {
    charge = noDependencies();
    charges.set(key, charge);
  }
  return charge;
}

/** A body the round reaches: one to scan, or one an earlier run scanned. */
type RoundEntry =
  | { readonly key: string; readonly stored: StoredScan }
  | { readonly key: string; readonly source: ReachedFunction };

/** What one body's scan reads before it walks the calls. */
type BodyReads = BodyCalls & {
  spellings: CalleeSpellings;
  passed: ReadonlyMap<string, CalleeOutcome>;
  /** What each stopped call may run when it takes its function from a table, by call node id. */
  dispatched: ReadonlyMap<number, DispatchedCall>;
  /** The constructions a followed method call's receiver was made at, by call node id. */
  receivers: ReadonlyMap<number, ReceiverOf>;
  /** The subscripts that run a method, by node id. */
  subscriptCalls: ReadonlyMap<number, SubscriptCall>;
};

/**
 * The calls the rules settled on nothing, asked as one question about
 * whether each takes its function from a table. A method call,
 * `obj.method(x)`, runs the attribute written after the dot, so only a callee written
 * as a subscript, a call or a name can take its function from a table. A
 * call through the body's own parameter runs whatever the caller passed,
 * so it is left out.
 */
function dispatchedAmong(
  written: readonly { call: PyNode; site: CallSite }[],
  spellings: CalleeSpellings,
  ctx: ResolveContext,
): ReadonlyMap<number, DispatchedCall> {
  return dispatchedCalls(
    written.filter(({ call, site }) => {
      if (!ENTRY_CALLEE_TYPES.has(field(call, "function")?.type ?? "")) {
        return false;
      }
      const outcome = resolveCallee(call, site, ctx, spellings);
      return outcome.kind === "stopped" && outcome.reason !== "callerSupplied";
    }),
    ctx,
  );
}

/** The ways a callee can be written that let it take its function from a table. */
const ENTRY_CALLEE_TYPES = new Set(["subscript", "call", "identifier"]);

/** One round's calls read and asked about together, which is how a run without a cache asks them. */
function batchedReads(
  round: readonly RoundEntry[],
  ctx: ResolveContext,
): Map<string, BodyReads> {
  const bodies = round.flatMap((entry) =>
    "source" in entry
      ? [{ key: entry.key, source: entry.source, ...bodyOf(entry.source) }]
      : [],
  );
  const written = bodies.flatMap((body) => body.written);
  const spellings = calleeSpellings(written, ctx);
  const passed = namedOutcomes(
    bodies.flatMap(({ source, written }) =>
      written.flatMap(({ call }) => passedNameKeys(source.file, call)),
    ),
    ctx,
  );
  const dispatched = dispatchedAmong(written, spellings, ctx);
  const subscripts = subscriptCallsAmong(bodies, ctx);
  const receivers = receiversAmong(bodies, spellings, subscripts, ctx);
  return new Map(
    bodies.map((body) => [
      body.key,
      {
        body: body.body,
        written: body.written,
        subscripts: body.subscripts,
        subscriptCalls: subscripts,
        spellings,
        passed,
        dispatched,
        receivers,
      },
    ]),
  );
}

/**
 * The constructions behind the receivers of the method calls these bodies
 * follow into a function of the run. A call on the body's own receiver
 * is left out, since it runs on whatever object the body runs on.
 */
function receiversAmong(
  bodies: readonly ({ source: ReachedFunction } & BodyCalls)[],
  spellings: CalleeSpellings,
  subscriptCalls: ReadonlyMap<number, SubscriptCall>,
  ctx: ResolveContext,
): ReadonlyMap<number, ReceiverOf> {
  const runsMethod = ({ call, site }: CallAt): boolean =>
    call.type === "subscript"
      ? subscriptCalls.has(call.id)
      : resolveCallee(call, site, ctx, spellings).kind === "followed";
  const asked = bodies.flatMap(({ source, written, subscripts }) =>
    [...written, ...subscripts].flatMap((at) => {
      const receiver = receiverOf(at.call);
      return receiver === null ||
        onOwnReceiver(at.call, ctx.facts, source.file.file, source.node) !==
          null ||
        !runsMethod(at)
        ? []
        : [{ call: at.call, receiver, file: source.file }];
    }),
  );
  return receiverConstructions(asked, ctx.facts, ctx.filesByPath);
}

/** The subscripts in these bodies that run a method, asked about together, by node id. */
function subscriptCallsAmong(
  bodies: readonly BodyCalls[],
  ctx: ResolveContext,
): ReadonlyMap<number, SubscriptCall> {
  const written = bodies.flatMap(({ subscripts }) =>
    subscripts.map(({ call }) => call),
  );
  return new Map(
    subscriptCalls(written, ctx.facts).map((one) => [one.call.id, one]),
  );
}

/**
 * Scans one body. With a cache recording, the body's own reads are asked
 * about on their own and charged to it, with its file, since the
 * evaluator may read what the file declares around the body. The
 * functions it reaches are charged by key, since their spans go on its
 * summary.
 */
function scanOnce(
  source: ReachedFunction,
  key: string,
  ctx: ResolveContext,
  options: ReachOptions,
  read: BodyReads | undefined,
  charges: Map<string, Dependencies>,
): Scan {
  const scan = (reads: BodyReads): Scan =>
    scanBody(
      source,
      ctx,
      recognizedCallIds(
        reads.written.map(({ call }) => call),
        options.storageFor(source.file),
        options.facts,
      ),
      reads,
      options.tests?.impliedCalls(source) ?? [],
    );
  const ledger = options.ledger;
  if (ledger === undefined) {
    return scan(read ?? ownReads(source, ctx));
  }
  return ledger.charging(chargeOf(charges, key), () => {
    // Nothing an earlier body evaluated may be served to this one uncharged.
    forgetEvaluations(options.facts);
    ledger.readFile(source.file.file);
    const found = scan(ownReads(source, ctx));
    for (const target of found.followed) {
      ledger.touchKey(keyOf(target));
    }
    return found;
  });
}

/** One body's calls, asked about on their own. */
function ownReads(source: ReachedFunction, ctx: ResolveContext): BodyReads {
  const body = bodyOf(source);
  const spellings = calleeSpellings(body.written, ctx);
  const subscripts = subscriptCallsAmong([body], ctx);
  return {
    ...body,
    subscriptCalls: subscripts,
    spellings,
    passed: namedOutcomes(
      body.written.flatMap(({ call }) => passedNameKeys(source.file, call)),
      ctx,
    ),
    dispatched: dispatchedAmong(body.written, spellings, ctx),
    receivers: receiversAmong(
      [{ source, ...body }],
      spellings,
      subscripts,
      ctx,
    ),
  };
}

function storedScan(scan: Scan): StoredScan {
  return {
    followed: scan.followed.map((target) => ({
      key: keyOf(target),
      name: target.name,
      exportPath: target.exportPath,
      ...(target.receiverClass === undefined
        ? {}
        : { receiverClass: target.receiverClass }),
    })),
    stops: scan.stops,
    targets: [...scan.targets],
    argTargets: [...scan.argTargets].map(([callee, byPosition]) => [
      callee,
      [...byPosition],
    ]),
    possibleTargets: [...scan.possibleTargets].map(([callee, places]) => [
      callee,
      [...places],
    ]),
    parameterCalls: [...scan.parameterCalls],
    passedPositions: [...scan.passedPositions],
    receivers: [...scan.receivers],
  };
}

function scanFromStored(
  stored: StoredScan,
  functionFor: (target: StoredTarget) => ReachedFunction,
): Scan {
  return {
    followed: stored.followed.map(functionFor),
    stops: stored.stops,
    targets: new Map(stored.targets),
    argTargets: new Map(
      stored.argTargets.map(([callee, byPosition]) => [
        callee,
        new Map(byPosition),
      ]),
    ),
    possibleTargets: new Map(stored.possibleTargets),
    parameterCalls: stored.parameterCalls,
    passedPositions: new Set(stored.passedPositions),
    receivers: new Map(stored.receivers),
  };
}

/** The walk's key for a function, which is a variant's own when it runs on a subclass. */
function keyOf(target: ReachedFunction): string {
  const key = nodeId(target.file.file, target.node);
  return target.receiverClass === undefined
    ? key
    : variantKey(key, target.receiverClass);
}

/** The method running on the class it is written in. */
function plainOf(target: ReachedFunction): ReachedFunction {
  return reachedFunctionOf(target.file, target.node);
}

/** Where a call's callee is declared, with the subclass it runs on when it inherits it. */
function placeOf(target: ReachedFunction, ctx: ResolveContext): DeclaredAt {
  const place = { file: target.file.displayPath, span: spanOf(target.node) };
  return target.receiverClass === undefined
    ? place
    : { ...place, receiverClass: displayedClass(target.receiverClass, ctx) };
}

/** A subclass as a summary records it, by the path it prints for the class's file. */
function displayedClass(
  cls: PythonSubclass,
  ctx: ResolveContext,
): SubclassPlace {
  return {
    name: cls.name,
    file: ctx.filesByPath.get(cls.file)?.displayPath ?? cls.file,
  };
}

/**
 * Where the link step looks for a call's summary. A stop is placed at its
 * own call, where no summary can be, so nothing links it. A bare name
 * nothing declares is left unplaced, and the link step then matches it
 * by name in its own file. A method nothing declares is placed at its
 * call too, since a function of the same name in the caller's file is
 * never what `receiver.method()` runs.
 */
function placeCallee(
  placements: TargetPlacements,
  callee: string,
  outcome: CalleeResolution,
  call: PyNode,
  file: BoundPythonFile,
  ctx: ResolveContext,
): void {
  if (outcome.kind === "followed") {
    placements.place(callee, placeOf(outcome.target, ctx));
    return;
  }

  if (outcome.reason === "noDeclaration" && !isMethodCall(call)) {
    return;
  }

  placements.placeStop(callee, { file: file.displayPath, span: spanOf(call) });
}

function isMethodCall(call: PyNode): boolean {
  return field(call, "function")?.type === "attribute";
}

/**
 * What one pass over a body found: functions to walk into, stops,
 * where each callee was placed, where an identifier argument that is
 * itself a project function was placed (by callee text and position),
 * calls made through one of this body's own parameters, and the
 * (function, position) pairs this body passes a function into.
 */
interface Scan {
  readonly followed: ReachedFunction[];
  readonly stops: UnfollowedCall[];
  readonly targets: ReadonlyMap<string, DeclaredAt>;
  readonly argTargets: ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>;
  /** Where each function a table call may run is declared, by callee text. */
  readonly possibleTargets: ReadonlyMap<string, readonly DeclaredAt[]>;
  readonly parameterCalls: readonly ParameterCall[];
  readonly passedPositions: ReadonlySet<string>;
  /** What each followed method call runs on, by callee text. */
  readonly receivers: ReadonlyMap<string, ReceiverOf>;
}

const EMPTY_SCAN: Scan = {
  followed: [],
  stops: [],
  targets: new Map(),
  argTargets: new Map(),
  possibleTargets: new Map(),
  parameterCalls: [],
  passedPositions: new Set(),
  receivers: new Map(),
};

/** A body's calls, read before the round asks the rules about all of them at once. */
interface BodyCalls {
  readonly body: PyNode | null;
  readonly written: CallAt[];
  /** Every subscript, most of which take an entry out and run nothing. */
  readonly subscripts: CallAt[];
}

interface CallAt {
  readonly call: PyNode;
  readonly site: CallSite;
}

function bodyOf(source: ReachedFunction): BodyCalls {
  const { file, node } = source;
  // A module has no body field, so its own statements are the body.
  const body = isModule(node) ? node : field(node, "body");
  // The grammar writes a body on every def.
  /* istanbul ignore start */
  if (body === null) {
    return { body, written: [], subscripts: [] };
  }
  /* istanbul ignore stop */
  return {
    body,
    ...callsWritten(
      file,
      body,
      scopeAt(file, node),
      { owner: nodeId(file.file, node), receiverClass: source.receiverClass },
      { descendsInto: isModule(node) ? runsAtModuleLoad : outsideNestedDef },
    ),
  };
}

function outsideNestedDef(node: PyNode): boolean {
  return node.type !== "function_definition";
}

/**
 * Settles the values every reached body reads, one file at a time. Each
 * round of the rules runs over the whole project's facts, so batching a
 * file costs about the same as asking about one value, where asking per
 * summary would cost a round per argument. Batching the whole run into
 * one round derives far more on a large project than the per-file rounds
 * add up to.
 */
function settleBodyValues(
  reached: readonly string[],
  functionByKey: ReadonlyMap<string, ReachedFunction>,
  options: Pick<ReachOptions, "storageFor" | "facts" | "skipped">,
): void {
  const byFile = new Map<string, ReachedFunction[]>();
  for (const key of reached) {
    const target = functionByKey.get(key);
    if (target === undefined) {
      continue;
    }
    const listed = byFile.get(target.file.file) ?? [];
    listed.push(target);
    byFile.set(target.file.file, listed);
  }
  const { facts } = options;
  const settleFile = (targets: readonly ReachedFunction[]): void => {
    askWrittenValues(
      targets.flatMap((target) => bodyValueNodes(target.node)),
      facts,
    );
    const [first] = targets;
    if (facts !== undefined && first !== undefined) {
      askFileSources(
        targets.map((target) => target.node),
        facts,
        options.storageFor(first.file),
      );
    }
  };
  for (const [file, targets] of byFile) {
    options.skipped.read(file, () => settleFile(targets), undefined);
  }
}

/** The key an identifier argument joins on, or null when the argument is not a bare name. */
function passedNameKeyOf(
  file: BoundPythonFile,
  arg: PyNode | null,
): string | null {
  if (arg === null || arg.type !== "identifier") {
    return null;
  }
  return readKey(file.file, arg, enclosingFunction(arg));
}

/** Every bare name one call passes as an argument, since a project function is passed by its name. */
function passedNameKeys(file: BoundPythonFile, call: PyNode): string[] {
  const args = field(call, "arguments");
  if (args === null) {
    return [];
  }
  return children(args).flatMap((arg) => {
    const key = passedNameKeyOf(file, arg);
    return key === null ? [] : [key];
  });
}

function scanBody(
  source: ReachedFunction,
  ctx: ResolveContext,
  recognized: ReadonlySet<number>,
  read: BodyReads,
  implied: readonly ImpliedCall[],
): Scan {
  const followed: ReachedFunction[] = [];
  const stops = new StopList();
  const placements = new TargetPlacements();
  const parameterCalls: ParameterCall[] = [];
  const passedPositions = new Set<string>();
  const seen = new Set<string>();
  const parameterCallsSeen = new Set<string>();
  const { file, node } = source;
  const { written, spellings } = read;

  /* istanbul ignore start */
  if (read.body === null) {
    return EMPTY_SCAN;
  }
  /* istanbul ignore stop */

  const ownParameters = callParameterNames(node, source.exportPath.length > 1);

  const follow = (target: ReachedFunction): void => {
    const key = keyOf(target);
    if (!seen.has(key)) {
      seen.add(key);
      followed.push(target);
    }
  };

  // An identifier argument that is a project function joins a `passes`
  // fact to whichever parameter of the followed callee it calls through,
  // under a variant's key and its method's own, since either may summarize.
  const recordPassedArgs = (
    call: PyNode,
    callee: string,
    target: ReachedFunction | null,
  ): void => {
    const args = field(call, "arguments");
    if (args === null) {
      return;
    }
    const calleeKeys =
      target === null ? [] : [keyOf(target), keyOf(plainOf(target))];
    const passes = (position: number): void => {
      for (const calleeKey of calleeKeys) {
        passedPositions.add(`${calleeKey}#${position}`);
      }
    };
    children(args).forEach((arg, position) => {
      // A lambda written at the call is part of this body, which already
      // has its calls, so the callee calling it through that parameter is
      // no gap.
      if (arg.type === "lambda") {
        passes(position);
        return;
      }
      const nameKey = passedNameKeyOf(file, arg);
      if (nameKey === null) {
        return;
      }
      const resolved = functionNamed(nameKey, ctx, read.passed);
      if (resolved === null) {
        return;
      }
      follow(resolved);
      placements.placeArg(callee, position, placeOf(resolved, ctx));
      passes(position);
    });
  };

  // A call that may run any of several functions from a table is followed
  // into each, and placed as possible rather than at one declaration.
  const recordPossible = (
    call: PyNode,
    callee: string,
    dispatched: DispatchedCall,
  ): void => {
    dispatched.targets.forEach(follow);
    placements.placePossible(
      callee,
      dispatched.targets.map((target) => placeOf(target, ctx)),
    );
    recordPassedArgs(call, callee, null);
    if (dispatched.unresolved > 0 && !recognized.has(call.id)) {
      stops.add({ callee, reason: "unsettledValue" });
    }
  };

  const record = (call: PyNode, site: CallSite): void => {
    const callee = calleeText(call);
    const settled = resolveCallee(call, site, ctx, spellings);
    const dispatched =
      settled.kind === "stopped" ? read.dispatched.get(call.id) : undefined;
    const [only] = dispatched?.targets ?? [];
    if (dispatched !== undefined && only !== undefined && !dispatched.certain) {
      recordPossible(call, callee, dispatched);
      return;
    }
    const outcome: CalleeResolution =
      only === undefined ? settled : { kind: "followed", target: only };
    placeCallee(placements, callee, outcome, call, file, ctx);
    recordPassedArgs(
      call,
      callee,
      outcome.kind === "followed" ? outcome.target : null,
    );

    // A call that storage recognition already read is not reported as a stop.
    if (outcome.kind === "stopped") {
      if (!recognized.has(call.id) && worthRecording(outcome.reason)) {
        stops.add({
          callee,
          reason: outcome.reason,
          ...(resultUsedAsValue(call) ? { usedAsValue: true } : {}),
        });
      }
      if (
        outcome.reason === "callerSupplied" &&
        !parameterCallsSeen.has(callee)
      ) {
        const parameterIndex = ownParameters.indexOf(callee);
        if (parameterIndex !== -1) {
          parameterCallsSeen.add(callee);
          parameterCalls.push({ callee, parameterIndex });
        }
      }
      return;
    }
    followOnReceiver(call, callee, outcome.target);
  };

  const followOnReceiver = (
    call: PyNode,
    callee: string,
    target: ReachedFunction,
  ): void => {
    follow(target);
    placements.placeReceiver(
      callee,
      onOwnReceiver(call, ctx.facts, file.file, node) ??
        read.receivers.get(call.id) ??
        null,
    );
  };

  for (const { call, site } of written) {
    record(call, site);
  }

  for (const { call, site } of read.subscripts) {
    const subscript = read.subscriptCalls.get(call.id);
    const target =
      subscript === undefined ? null : methodOfSubscript(subscript, site, ctx);
    if (target !== null) {
      const callee = calleeText(call);
      placements.place(callee, placeOf(target, ctx));
      followOnReceiver(call, callee, target);
    }
  }

  for (const { callee, target } of implied) {
    placements.place(callee, {
      file: target.file.displayPath,
      span: spanOf(target.node),
    });
    follow(target);
  }

  return {
    followed,
    stops: stops.stops,
    targets: placements.targets,
    argTargets: placements.argTargets,
    possibleTargets: placements.possibleTargets,
    parameterCalls,
    passedPositions,
    receivers: placements.receivers,
  };
}

/** Every call and every subscript written in a body, with the scope it is written in. `descendsInto` says where the body ends: at a nested def for a function, at anything that runs later for a module. */
function callsWritten(
  file: BoundPythonFile,
  body: PyNode,
  outer: Scope,
  scanned: Pick<CallSite, "owner" | "receiverClass">,
  limit: { descendsInto: (node: PyNode) => boolean },
): Pick<BodyCalls, "written" | "subscripts"> {
  const found = { written: [] as CallAt[], subscripts: [] as CallAt[] };
  walkDescendants<PyNode, Scope>(body, outer, children, {
    at: (child, scope) => {
      if (child.type !== "call" && child.type !== "subscript") {
        return;
      }
      const among = child.type === "call" ? found.written : found.subscripts;
      among.push({ call: child, site: { file, scope, ...scanned } });
    },
    into: (child, scope) =>
      limit.descendsInto(child)
        ? (file.module.scopeFor.get(child.id) ?? scope)
        : SKIP_CHILDREN,
  });
  return found;
}

/** The binder's scope for a function, or the nearest one above a def it did not bind. */
function scopeAt(file: BoundPythonFile, node: PyNode): Scope {
  let current: PyNode | null = node;
  while (current !== null) {
    const scope = file.module.scopeFor.get(current.id);
    if (scope !== undefined) {
      return scope;
    }
    current = current.parent;
  }
  return file.module.moduleScope;
}

function identifiersUnder(node: PyNode, found: string[] = []): string[] {
  if (node.type === "identifier") {
    found.push(node.text);
    return found;
  }
  for (const child of children(node)) {
    if (
      child !== null &&
      child.type !== "attribute" &&
      child.type !== "subscript"
    ) {
      identifiersUnder(child, found);
    }
  }
  return found;
}

/**
 * A reached function's unit. A module export is built the same way, with
 * the binding that keys it by its module, so the two cannot drift apart.
 */
export function libraryUnit(
  target: ReachedFunction,
  options: Pick<ReachOptions, "storageFor" | "facts" | "tests" | "statusCalls">,
  binding: BoundaryBinding = functionCallBinding({
    transport: "in-process",
    recognition: "reachable",
  }),
): RawCodeStructure {
  const { file, node, name, exportPath } = target;
  const body = field(node, "body");
  const extra = recognizedBodyEffects(
    node,
    options.storageFor(file),
    options.facts,
  );
  const range = rangeOf(node);
  const parameters = positionalParameters(
    node,
    exportPath.length > 1,
    parameterDefaults(node, options.facts),
  );
  const flags = argparseFlagReads(
    node,
    file.module,
    parameters.map((parameter) => parameter.name),
  );
  const calls = invocationSites(node, options.facts);
  const responses =
    options.statusCalls === undefined
      ? []
      : declaredRaisesIn(body, file.module, options.facts, options.statusCalls);
  const branches = exitingBranches(
    node,
    file.module,
    calls,
    options.facts,
    responses,
  ) ?? [
    {
      conditions: [],
      terminal: {
        kind: "return",
        statusCode: null,
        body: null,
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: range,
      },
      effects: calls.map((call) => call.effect),
      location: range,
      isDefault: true,
    },
  ];
  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "library",
      file: file.displayPath,
      range,
      span: spanOf(node),
      exportName: exportPath[0] ?? name,
      exportPath,
    },
    boundaryBinding: binding,
    parameters,
    branches: branches.map((branch) =>
      withBodyEffects(withImpliedCalls(branch, target, options), extra),
    ),
    ...(flags.length === 0 ? {} : { extraInputReads: flags }),
    ...(isAsync(node) ? { rejects: true } : {}),
    bodyContent: body === null ? "absent" : bodyContentOf(body),
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** The branch with the calls made on the function's behalf in front, since they run before its body does. */
function withImpliedCalls(
  branch: RawBranch,
  target: ReachedFunction,
  options: Pick<ReachOptions, "tests">,
): RawBranch {
  const implied = options.tests?.impliedCalls(target) ?? [];
  if (implied.length === 0) {
    return branch;
  }
  return {
    ...branch,
    effects: [
      ...implied.map(
        ({ callee }): RawEffect => ({
          type: "invocation",
          callee,
          args: [],
          async: false,
        }),
      ),
      ...branch.effects,
    ],
  };
}

/**
 * Every parameter by position, with its own name for a role, as the
 * TypeScript walk writes a reached function's, and with the defaults
 * given for them.
 */
export function positionalParameters(
  node: PyNode,
  isMethod: boolean,
  defaults: ReadonlyMap<string, ValueRef> = new Map(),
): RawParameter[] {
  const parameters = field(node, "parameters");
  if (parameters === null) {
    return [];
  }
  const out: RawParameter[] = [];
  let position = 0;
  for (const param of children(parameters)) {
    const name = parameterName(param);
    if (name === null) {
      continue;
    }
    if (isMethod && position === 0 && (name === "self" || name === "cls")) {
      position += 1;
      continue;
    }
    const fallback = defaults.get(name);
    out.push({
      name,
      position,
      role: name,
      typeText: null,
      ...(fallback === undefined ? {} : { default: fallback }),
    });
    position += 1;
  }
  return out;
}

/**
 * A function's own parameters in call order, with a method's leading
 * `self` or `cls` left out, since a caller never passes it. A
 * `callerSupplied` call through a parameter joins a caller's argument by
 * this index. `positionalParameters` skips the receiver as well, but
 * still counts its position.
 */
function callParameterNames(node: PyNode, isMethod: boolean): string[] {
  const parameters = field(node, "parameters");
  if (parameters === null) {
    return [];
  }
  const names: string[] = [];
  for (const param of children(parameters)) {
    const name = parameterName(param);
    if (name === null) {
      continue;
    }
    if (isMethod && names.length === 0 && (name === "self" || name === "cls")) {
      continue;
    }
    names.push(name);
  }
  return names;
}

function parameterName(param: PyNode): string | null {
  if (param.type === "identifier") {
    return param.text;
  }
  const named = field(param, "name");
  if (named !== null && named.type === "identifier") {
    return named.text;
  }
  return identifiersUnder(param)[0] ?? null;
}
